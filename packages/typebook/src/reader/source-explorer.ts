import {
  disclosingAttribute,
  installMore,
  type More,
} from '@design-axioms/layout/more'

interface SourcePickerController {
  dispose(): void
}

function mountSourcePicker(explorer: HTMLElement): SourcePickerController {
  const row = explorer.querySelector<HTMLElement>('[data-source-row]')!
  const trigger = row.querySelector<HTMLButtonElement>('[data-source-more]')!
  const panel = row.querySelector<HTMLElement>('[data-source-panel]')!
  const members = [...row.querySelectorAll<HTMLElement>('[data-tab-member]')]
  const links = members.map((member) => member.querySelector<HTMLAnchorElement>('[data-file-link]')!)
  const inlineOpens = members.map((member) => member.querySelector<HTMLAnchorElement>('[data-source-open]')!)
  const panels = [...explorer.querySelectorAll<HTMLElement>('[data-file-panel]')]
  const currentLink = explorer.querySelector<HTMLAnchorElement>('[data-current-file-link]')
  const currentName = explorer.querySelector<HTMLElement>('[data-current-file-name]')
  const copyButton = explorer.querySelector<HTMLButtonElement>('[data-copy-code]')
  const page = explorer.ownerDocument
  const events = new AbortController()
  const { signal } = events

  let current = Math.max(0, links.findIndex((link) => link.getAttribute('aria-current') === 'true'))
  let handoffAbort: AbortController | undefined

  const marksFor = (index: number) => members.map((_, at) => at === index)
  const more: More = installMore(
    { row, trigger, panel, members },
    marksFor(current),
  )

  function setTruncatablePath(target: HTMLElement, value: string): void {
    const cut = value.lastIndexOf('/')
    const filename = cut < 0 ? value : value.slice(cut + 1)
    let split = cut
    if (filename.length > 14) {
      const start = Math.max(1, filename.length - 14)
      const end = Math.max(start, filename.length - 8)
      let tailStart = filename.length - 11
      for (let i = start; i <= end; i++) {
        const ch = filename[i]
        if (ch === '-' || ch === '_' || ch === '.') {
          tailStart = i
          break
        }
      }
      split = value.length - (filename.length - tailStart)
    }
    if (split <= 0) {
      const fileSpan = page.createElement('span')
      fileSpan.className = 'tab-file'
      fileSpan.textContent = value
      target.replaceChildren(fileSpan)
      return
    }
    const dirSpan = page.createElement('span')
    dirSpan.className = 'tab-directory'
    dirSpan.textContent = value.slice(0, split)
    const fileSpan = page.createElement('span')
    fileSpan.className = 'tab-file'
    fileSpan.textContent = value.slice(split)
    target.replaceChildren(dirSpan, fileSpan)
  }

  function reflect(index: number): void {
    current = index
    const activeLink = links[index]!
    const fullPath = activeLink.dataset.filePath ?? activeLink.textContent?.trim() ?? ''

    for (const [at, member] of members.entries()) {
      if (at === index) member.setAttribute('data-active', '')
      else member.removeAttribute('data-active')
    }
    for (const [at, link] of links.entries()) {
      if (at === index) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
    for (const [at, open] of inlineOpens.entries()) open.hidden = at !== index
    for (const [at, codePanel] of panels.entries()) codePanel.hidden = at !== index
    if (currentLink) {
      currentLink.href = activeLink.getAttribute('href') ?? '#'
      currentLink.title = `Open ${fullPath} in Files`
      currentLink.setAttribute('aria-label', `Open ${fullPath} in Files`)
    }
    if (currentName) setTruncatablePath(currentName, fullPath)
    const copyLabel = copyButton?.querySelector('span')
    if (copyLabel) copyLabel.textContent = 'Copy'
  }

  function continueFocusAfterPanel(preferredIndex: number): void {
    const active = page.activeElement
    // WebKit can blur a clicked popover control to body, or leave focus on a
    // prior inline link on mouse clicks; only bail if focus moved outside the explorer.
    if (active !== null && active !== page.body && !explorer.contains(active)) return

    const targetMember = members[preferredIndex]
    const target =
      targetMember?.parentNode === row
        ? links[preferredIndex]
        : row.hasAttribute(disclosingAttribute)
          ? trigger
          : row
    target?.focus({ preventScroll: true })
  }

  function choose(index: number): void {
    if (index < 0 || index >= members.length) return
    const fromPanel = members[index]!.parentNode === panel
    handoffAbort?.abort()
    reflect(index)

    // Close the popover and release focus from any other inline member (e.g. macOS
    // WebKit mouse clicks that do not move focus) before asking More to promote the
    // chosen member; otherwise More's focus-retention rule pins the wrong member.
    if (fromPanel) {
      if (panel.matches(':popover-open')) panel.hidePopover()
      const active = page.activeElement
      if (active instanceof HTMLElement && active !== trigger && row.contains(active)) {
        trigger.focus({ preventScroll: true })
      }
    }
    more.mark(marksFor(index))

    if (!fromPanel) return
    const wait = new AbortController()
    handoffAbort = wait
    more.whenDecided(() => {
      if (handoffAbort === wait) handoffAbort = undefined
      continueFocusAfterPanel(index)
    }, wait.signal)
  }

  // Intercept plain clicks on file links in the row or its popover panel; preserve modifier-clicks to Files.
  row.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('[data-file-link]') : null
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    const index = links.indexOf(link)
    if (index >= 0) choose(index)
  }, { signal })

  reflect(current)

  return {
    dispose() {
      handoffAbort?.abort()
      events.abort()
      if (panel.matches(':popover-open')) panel.hidePopover()
      more.dispose()
    },
  }
}

/**
 * A source explorer's file row. Its published markup is a `<nav>` of native
 * Files links that works without JavaScript; while connected, `@design-axioms/layout/more`
 * moves overflowing members directly into its native popover panel behind `More`.
 */
class SourceTabs extends HTMLElement {
  #controller: SourcePickerController | undefined

  connectedCallback(): void {
    if (this.#controller) return
    const explorer = this.closest<HTMLElement>('[data-source-explorer]')
    if (explorer) this.#controller = mountSourcePicker(explorer)
  }

  disconnectedCallback(): void {
    this.#controller?.dispose()
    this.#controller = undefined
  }
}

export function startSourceExplorers(): void {
  if (!customElements.get('harness-source-tabs')) {
    customElements.define('harness-source-tabs', SourceTabs)
  }
}
