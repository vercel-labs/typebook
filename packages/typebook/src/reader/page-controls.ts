import { registerAuthoredComposition, type ShellChangeDetail } from '@design-axioms/layout'
import { startImportFolds, setImportsExpanded } from './import-folds.ts'
import { chooseMarkdownView, markdownView, type MarkdownView } from './markdown-view.ts'

/** Page-level behavior. Listeners are delegated so replaced page parts keep working. */
export function startPageControls(): void {
  installSpeculationRules()
  startNavigationShell()
  startNavigationCollapse()
  startTheme()
  startJourneyMenu()
  startMarkdownViews()
  showPackageManager()
  startImportFolds()
  document.addEventListener('reader-updated', showPackageManager)
  // A page restored from the back/forward cache, or another tab, may hold an older choice.
  addEventListener('pageshow', (event) => {
    if (event.persisted) followStoredPackageManager()
  })
  addEventListener('storage', (event) => {
    if (event.key === 'reader-package-manager') followStoredPackageManager()
  })
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const copy = target?.closest<HTMLButtonElement>('[data-copy-code], [data-copy-source]')
    if (copy) return void copyCode(copy)
    const imports = target?.closest<HTMLButtonElement>('[data-import-toggle]')
    if (imports) return setImportsExpanded(imports, imports.getAttribute('aria-expanded') !== 'true')
    const expand = target?.closest<HTMLButtonElement>('[data-expand-image]')
    if (expand) return expandImage(expand)
    const manager = target?.closest<HTMLButtonElement>('[data-package-manager-choice]')
    if (manager) return choosePackageManager(manager.dataset.packageManagerChoice === 'npm' ? 'npm' : 'pnpm')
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

/** Commands are shown for one package manager at a time, the reader's choice, on every page. */
function choosePackageManager(manager: 'pnpm' | 'npm'): void {
  document.documentElement.dataset.packageManager = manager
  try {
    localStorage.setItem('reader-package-manager', manager)
  } catch {
    // The choice still applies to this page.
  }
  showPackageManager()
}

function followStoredPackageManager(): void {
  try {
    if (localStorage.getItem('reader-package-manager') === 'npm') document.documentElement.dataset.packageManager = 'npm'
    else delete document.documentElement.dataset.packageManager
  } catch {
    // Without storage, the page keeps the choice it has.
  }
  showPackageManager()
}

/** Every pnpm/npm control states the current choice, which the page's styles already show. */
function showPackageManager(): void {
  const manager = document.documentElement.dataset.packageManager === 'npm' ? 'npm' : 'pnpm'
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-package-manager-choice]'))
    button.ariaPressed = String(button.dataset.packageManagerChoice === manager)
}

/**
 * Registers `.page-layout[data-axm="Shell"]` so core Shell owns docking,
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

function installSpeculationRules(): void {
  if (location.protocol !== 'https:') return
  if (typeof HTMLScriptElement.supports !== 'function' || !HTMLScriptElement.supports('speculationrules')) return
  if (document.querySelector('script[type="speculationrules"]')) return
  const script = document.createElement('script')
  script.type = 'speculationrules'
  script.textContent = JSON.stringify({
    prefetch: [{ where: { and: [{ href_matches: '/**/*.html' }, { not: { selector_matches: '[download]' } }] }, eagerness: 'conservative' }],
  })
  document.head.append(script)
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
    (branch) => !branch.querySelector('[aria-current="page"]'),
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

type Theme = 'light' | 'dark' | 'os'
function applyImageTheme(theme: Theme): void {
  // Explicit reader choices override the operating system; System uses native media matching.
  const media = theme === 'os' ? '(prefers-color-scheme: dark)' : theme === 'dark' ? 'all' : 'not all'
  for (const source of document.querySelectorAll<HTMLSourceElement>('picture[data-theme-picture] > source'))
    source.media = media
}

const labels: Record<Theme, string> = { light: 'Light', dark: 'Dark', os: 'System' }

function startTheme(): void {
  let currentTheme: Theme = 'os'
  let pointerSelection = false
  const apply = (theme: Theme) => {
    currentTheme = theme
    applyImageTheme(theme)
    if (theme === 'os') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    const trigger = document.querySelector<HTMLButtonElement>('.theme-trigger')
    if (trigger) {
      trigger.ariaLabel = `Theme: ${labels[theme]}`
      trigger.title = `Theme: ${labels[theme]}`
    }
    for (const choice of document.querySelectorAll<HTMLInputElement>('input[name="reader-theme"]'))
      choice.checked = choice.value === theme
  }
  const stored = (): Theme => {
    try {
      const value = localStorage.getItem('reader-theme')
      return value === 'light' || value === 'dark' ? value : 'os'
    } catch {
      return 'os'
    }
  }
  const select = (theme: Theme) => {
    try {
      if (theme === 'os') localStorage.removeItem('reader-theme')
      else localStorage.setItem('reader-theme', theme)
    } catch {
      // Storage is optional; the choice still applies to this page.
    }
    apply(theme)
  }
  apply(stored())
  document.addEventListener('reader-updated', () => applyImageTheme(currentTheme))
  addEventListener('pageshow', (event) => {
    if (event.persisted) apply(stored())
  })
  addEventListener('storage', (event) => {
    if (event.key === 'reader-theme') apply(stored())
  })
  document.addEventListener('pointerdown', (event) => {
    pointerSelection = event.target instanceof Element && Boolean(event.target.closest('#theme-menu .theme-choice'))
  })
  document.addEventListener('keydown', (event) => {
    pointerSelection = false
    const input = event.target
    if (event.key === 'Enter' && input instanceof HTMLInputElement && input.name === 'reader-theme') {
      document.getElementById('theme-menu')?.hidePopover()
    }
  })
  document.addEventListener('change', (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.name !== 'reader-theme' || !input.checked) return
    const theme: Theme = input.value === 'light' || input.value === 'dark' ? input.value : 'os'
    select(theme)
  })
  document.addEventListener('click', (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.name !== 'reader-theme') return
    if (!pointerSelection) return
    pointerSelection = false
    document.getElementById('theme-menu')?.hidePopover()
  })
}

/** The text a Copy button takes: a code panel's code, or a source listing's whole file without its line numbers. */
function copiedText(button: HTMLButtonElement): string {
  if (button.dataset.copySource === undefined) {
    const panel = button.closest('.code-block, [data-json-block]') ?? button.closest('[data-source-explorer]')?.querySelector('[data-file-panel]:not([hidden])')
    return codeText(panel?.querySelector('[data-json-panel="source"] pre') ?? panel?.querySelector('pre'))
  }
  const lines = [...(button.closest('.source-listing')?.querySelectorAll('.source-line .line-text') ?? [])].map((line) => line.textContent ?? '')
  return lines.length ? `${lines.join('\n')}\n` : ''
}

/**
 * A code panel's code. Rows that are about the code and not part of it (a note of
 * omitted fields, a command's output) are marked, and are left out with their line breaks.
 */
function codeText(code: Element | null | undefined): string {
  if (!code) return ''
  if (!code.querySelector('[data-uncopied]')) return code.textContent ?? ''
  const copy = code.cloneNode(true) as Element
  for (const row of copy.querySelectorAll('[data-uncopied]')) row.remove()
  return copy.textContent ?? ''
}

async function copyCode(button: HTMLButtonElement): Promise<void> {
  const code = copiedText(button)
  const label = button.querySelector('span')
  try {
    await navigator.clipboard.writeText(code)
    if (copiedText(button) !== code) return
    if (label) label.textContent = 'Copied'
  } catch {
    if (copiedText(button) !== code) return
    if (label) label.textContent = 'Select to copy'
  }
  setTimeout(() => {
    if (label) label.textContent = 'Copy'
  }, 2000)
}

function expandImage(button: HTMLButtonElement): void {
  const image = button.parentElement?.querySelector('img')
  if (!image) return
  let dialog = document.getElementById('image-dialog') as HTMLDialogElement | null
  if (!dialog) {
    dialog = document.createElement('dialog')
    dialog.id = 'image-dialog'
    dialog.className = 'image-dialog'
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || (event.target instanceof Element && event.target.closest('[data-close]')))
        dialog?.close()
    })
    document.body.append(dialog)
  }
  dialog.replaceChildren()
  const close = document.createElement('button')
  close.type = 'button'
  close.dataset.close = ''
  close.className = 'image-dialog-close'
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', 'currentColor')
  icon.setAttribute('stroke-width', '1.5')
  icon.setAttribute('stroke-linecap', 'round')
  icon.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M18 6 6 18M6 6l12 12')
  icon.append(path)
  close.append(icon, 'Close')
  const toolbar = document.createElement('div')
  toolbar.className = 'image-dialog-toolbar'
  toolbar.append(close)
  const copy = (image.closest('picture') ?? image).cloneNode(true) as HTMLElement
  const expanded = copy instanceof HTMLImageElement ? copy : copy.querySelector('img')!
  expanded.loading = 'eager'
  dialog.setAttribute('aria-label', image.alt)
  dialog.append(toolbar, copy)
  dialog.showModal()
}
