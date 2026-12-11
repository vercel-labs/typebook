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
  const parking = row.querySelector<HTMLElement>('[data-source-parking]')!
  const members = [...row.querySelectorAll<HTMLElement>('[data-tab-member]')]
  const links = members.map((member) => member.querySelector<HTMLAnchorElement>('[data-file-link]')!)
  const inlineOpens = members.map((member) => member.querySelector<HTMLAnchorElement>('[data-source-open]')!)
  const picker = explorer.querySelector<HTMLElement>('[data-file-picker]')!
  const choices = [...picker.querySelectorAll<HTMLButtonElement>('[data-pick-file]')]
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
    { row, trigger, panel: parking, members },
    marksFor(current),
  )

  function setTruncatablePath(target: HTMLElement, value: string): void {
    const cut = value.lastIndexOf('/')
    if (cut < 0) {
      const fileSpan = page.createElement('span')
      fileSpan.className = 'tab-file'
      fileSpan.textContent = value
      target.replaceChildren(fileSpan)
      return
    }
    const dirSpan = page.createElement('span')
    dirSpan.className = 'tab-directory'
    dirSpan.textContent = value.slice(0, cut)
    const fileSpan = page.createElement('span')
    fileSpan.className = 'tab-file'
    fileSpan.textContent = value.slice(cut)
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
    for (const [at, choice] of choices.entries()) {
      if (at === index) choice.setAttribute('aria-current', 'true')
      else choice.removeAttribute('aria-current')
      choice.autofocus = at === index
    }
    for (const [at, panel] of panels.entries()) panel.hidden = at !== index
    if (currentLink) {
      currentLink.href = activeLink.getAttribute('href') ?? '#'
      currentLink.title = `Open ${fullPath} in Files`
      currentLink.setAttribute('aria-label', `Open ${fullPath} in Files`)
    }
    if (currentName) setTruncatablePath(currentName, fullPath)
    const copyLabel = copyButton?.querySelector('span')
    if (copyLabel) copyLabel.textContent = 'Copy'
  }

  function returnFocusFromPicker(preferredIndex?: number): void {
    const active = page.activeElement
    // WebKit can blur a clicked picker control to body; treat that as picker focus.
    const inPicker = picker.contains(active) || active === trigger || active === page.body
    if (!inPicker) return

    const targetIndex = preferredIndex ?? current
    const targetMember = members[targetIndex]
    const targetLink = links[targetIndex]
    const target =
      preferredIndex !== undefined && targetMember?.parentNode === row
        ? targetLink
        : row.hasAttribute(disclosingAttribute)
          ? trigger
          : members[current]?.parentNode === row
            ? links[current]
            : row
    target?.focus({ preventScroll: true })
  }

  function dismiss(preferredIndex?: number): void {
    returnFocusFromPicker(preferredIndex)
    if (picker.matches(':popover-open')) picker.hidePopover()
  }

  function choose(index: number, fromPicker = false): void {
    if (index < 0 || index >= members.length) return
    handoffAbort?.abort()
    reflect(index)
    more.mark(marksFor(index))

    if (!fromPicker) return
    const wait = new AbortController()
    handoffAbort = wait
    more.whenDecided(() => {
      if (handoffAbort === wait) handoffAbort = undefined
      dismiss(index)
    }, wait.signal)
  }

  // Intercept plain clicks on file links in the row; preserve modifier-clicks to Files.
  row.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('[data-file-link]') : null
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    const index = links.indexOf(link)
    if (index >= 0) choose(index, false)
  }, { signal })

  picker.addEventListener('click', (event) => {
    const choice = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-pick-file]') : null
    if (choice) {
      choose(Number(choice.dataset.pickFile), true)
      return
    }
    if (event.target instanceof Element && event.target.closest('[data-picker-close]')) {
      handoffAbort?.abort()
      dismiss()
    }
  }, { signal })

  page.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && picker.matches(':popover-open') && !event.defaultPrevented) {
      event.preventDefault()
      handoffAbort?.abort()
      dismiss()
    }
  }, { signal })

  reflect(current)

  return {
    dispose() {
      handoffAbort?.abort()
      events.abort()
      if (picker.matches(':popover-open')) picker.hidePopover()
      more.dispose()
    },
  }
}

/**
 * A source explorer's file row. Its published markup is a `<nav>` of native
 * Files links that works without JavaScript; while connected, `@design-axioms/layout/more`
 * places overflowing members behind an inert parking surface while `More` opens
 * a full-path chooser popover.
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
