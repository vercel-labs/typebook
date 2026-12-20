import { defineAxiomaticLayout, registerAuthoredComposition, type ShellChangeDetail } from '@design-axioms/layout'
import { setImportsExpanded, startImportFolds } from './import-folds.ts'
import { chooseMarkdownView, markdownView, type MarkdownView } from './markdown-view.ts'

let started = false

/**
 * Heavy reader-shell and layout runtime: `@design-axioms/layout` custom
 * elements and Shell docking, navigation collapse, Getting started journey
 * menu, Markdown view toggles, and collapsible import folds. Loaded only on
 * pages carrying those landmarks so editorial pages pay 0 KB for layout JS.
 */
export function startShell(): void {
  if (started) return
  started = true
  defineAxiomaticLayout()
  startNavigationShell()
  startNavigationCollapse()
  startJourneyMenu()
  startMarkdownViews()
  startImportFolds()
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const imports = target?.closest<HTMLButtonElement>('[data-import-toggle]')
    if (imports) setImportsExpanded(imports, imports.getAttribute('aria-expanded') !== 'true')
  })
}

/**
 * A Markdown file in Files is shown rendered or as its source, as in the original;
 * markdown-view.ts decides which for each navigation entry.
 */
function startMarkdownViews(): void {
  const show = (view: MarkdownView) => {
    const rendered = document.getElementById('file-rendered')
    const source = document.getElementById('file-source')
    if (!rendered || !source) return
    rendered.hidden = view !== 'rendered'
    source.hidden = view !== 'source'
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-markdown-view]'))
      button.ariaPressed = String(button.dataset.markdownView === view)
  }
  const apply = () => show(markdownView(history.state, location.hash))
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-markdown-view]') : null
    if (!button || !document.getElementById('file-rendered')) return
    const chosen = chooseMarkdownView(history.state, new URL(location.href), button.dataset.markdownView === 'source' ? 'source' : 'rendered')
    history.replaceState(chosen.state, '', chosen.url)
    show(markdownView(history.state, location.hash))
  })
  // A line followed in this document, and Back and Forward within it, show each entry's own view.
  addEventListener('hashchange', apply)
  addEventListener('popstate', apply)
  document.addEventListener('reader-updated', apply)
  apply()
}

/**
 * Registers `.page-layout[data-axm="Shell" i]` so core Shell owns docking,
 * CommandEvent symmetric collapse/re-dock, popover disclosure, and focus
 * continuity. Persists `reader-navigation-collapsed` in sessionStorage via
 * `axm-shell-change` and updates `#page-menu` visibility when the outline changes.
 */
function startNavigationShell(): void {
  const shell = document.querySelector<HTMLElement>('.page-layout[data-axm="Shell" i]')
  if (!shell) return
  if (document.documentElement.dataset.navigationCollapsed !== undefined) {
    shell.setAttribute('data-axm-shell-collapsed', '')
  }
  const pageMenu = document.getElementById('page-menu')
  const outlineTrigger = document.querySelector<HTMLButtonElement>('.outline-trigger')
  const hasOutline = () => Boolean(document.querySelector('[data-reader-part="outline"] .page-outline li'))
  let hadOutline = hasOutline()
  const syncOutline = () => {
    const nowHasOutline = hasOutline()
    if (nowHasOutline && !hadOutline && outlineTrigger) {
      // Ensure Shell captures origHidden: false if a live update adds an outline to an outline-less page.
      outlineTrigger.hidden = false
    }
    if (pageMenu) pageMenu.hidden = !nowHasOutline
    if (!hadOutline && outlineTrigger) outlineTrigger.hidden = !nowHasOutline
    hadOutline = nowHasOutline
  }
  if (outlineTrigger) outlineTrigger.hidden = !hadOutline
  syncOutline()

  const registration = registerAuthoredComposition(shell)

  shell.addEventListener('axm-shell-change', (event) => {
    const { collapsed } = (event as CustomEvent<ShellChangeDetail>).detail
    if (collapsed) document.documentElement.dataset.navigationCollapsed = ''
    else delete document.documentElement.dataset.navigationCollapsed
    try {
      sessionStorage.setItem('reader-navigation-collapsed', String(collapsed))
    } catch {
      // The collapsed choice still applies to this page.
    }
  })

  const saveScroll = () => {
    const menu = document.getElementById('site-menu')
    const layout = document.querySelector<HTMLElement>('.page-layout')
    if (!menu || !layout?.dataset.section) return
    try {
      sessionStorage.setItem(
        'reader-navigation-scroll',
        JSON.stringify({ section: layout.dataset.section, top: menu.scrollTop }),
      )
    } catch {
      // Storage is optional; navigation continues without scroll persistence.
    }
  }
  addEventListener('pageswap', saveScroll)
  addEventListener('pagehide', saveScroll)

  document.addEventListener('reader-updated', () => {
    syncOutline()
    registration.refresh()
  })
}

/** Closes open branches that do not lead to the current page. */
function startNavigationCollapse(): void {
  const update = () => {
    const button = document.getElementById('collapse-navigation') as HTMLButtonElement | null
    if (!button) return
    // The header stays across live updates; the tree it acts on is the page's own (Files has none).
    button.hidden = !document.querySelector('.documentation-tree')
    button.disabled = otherBranches().length === 0
  }
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('#collapse-navigation')) return
    for (const branch of otherBranches()) branch.open = false
    update()
  })
  document.addEventListener('toggle', update, true)
  document.addEventListener('reader-updated', update)
  update()
}

function otherBranches(): HTMLDetailsElement[] {
  return [...document.querySelectorAll<HTMLDetailsElement>('.documentation-tree details[open]')].filter(
    (branch) =>
      !branch.querySelector('[aria-current="page"]') &&
      !branch.parentElement?.querySelector(':scope > [aria-current="page"]'),
  )
}

/**
 * Getting started's journeys open from the current journey's button, and each is a
 * link, so the page works them without this. Here opening moves focus to the
 * current journey, and the arrow keys, Home and End move among them, as in a menu.
 */
function startJourneyMenu(): void {
  const choices = () => [...document.querySelectorAll<HTMLAnchorElement>('#journey-menu a')]
  document.addEventListener(
    'toggle',
    (event) => {
      if (!(event.target instanceof HTMLElement) || event.target.id !== 'journey-menu' || (event as ToggleEvent).newState !== 'open') return
      const all = choices()
      ;(all.find((choice) => choice.ariaCurrent === 'true') ?? all[0])?.focus()
    },
    true,
  )
  document.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const trigger = target?.closest<HTMLButtonElement>('.journey-trigger')
    if (trigger) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      // The button's own action opens the menu beside it.
      if (!document.getElementById('journey-menu')?.matches(':popover-open')) trigger.click()
      return
    }
    if (!target?.closest('#journey-menu')) return
    const all = choices()
    const at = all.indexOf(target as HTMLAnchorElement)
    const next =
      event.key === 'ArrowDown' ? all[(at + 1) % all.length]
      : event.key === 'ArrowUp' ? all[(at - 1 + all.length) % all.length]
      : event.key === 'Home' ? all[0]
      : event.key === 'End' ? all.at(-1)
      : undefined
    if (!next) return
    event.preventDefault()
    next.focus()
  })
}
