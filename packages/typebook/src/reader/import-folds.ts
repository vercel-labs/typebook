/** A fold's state belongs to its rendered block, including while its tab is hidden. */
export function importFoldState(): ReadonlyMap<string, boolean> {
  return new Map([...document.querySelectorAll<HTMLButtonElement>('[data-import-toggle]:not([hidden])')]
    .map((button) => [button.getAttribute('aria-controls')!, button.getAttribute('aria-expanded') === 'true']))
}

export function initializeImportFolds(saved: ReadonlyMap<string, boolean> = new Map()): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-import-toggle][hidden]')) {
    const fold = button.closest<HTMLElement>('.import-fold')!
    const content = fold.querySelector<HTMLElement>('.import-fold-content')!
    // A page may assemble several Markdown renders. Their semantic keys can
    // repeat; control ids are assigned once against the complete document.
    const key = fold.dataset.importKey!
    let id = key, occurrence = 0
    while (document.getElementById(id) || document.getElementById(`${id}-toggle`)) id = `${key}-${++occurrence}`
    content.id = id
    button.id = `${id}-toggle`
    button.setAttribute('aria-controls', id)
    button.hidden = false
    setImportsExpanded(button, saved.get(id) ?? fold.hasAttribute('data-import-expanded'))
  }
}

export function setImportsExpanded(button: HTMLButtonElement, expanded: boolean): void {
  const fold = button.closest('.import-fold')!
  fold.querySelector<HTMLElement>('.import-fold-content')!.hidden = !expanded
  fold.querySelector<HTMLElement>('.import-fold-summary')!.hidden = expanded
  button.setAttribute('aria-expanded', String(expanded))
  button.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${button.dataset.importCount} import ${button.dataset.importCount === '1' ? 'declaration' : 'declarations'}`)
  button.textContent = expanded ? '▾' : '▸'
}

/** Callouts and line addresses reveal their destination before focus or scrolling. */
export function revealImportTarget(target: Element | null): boolean {
  const content = target?.closest<HTMLElement>('.import-fold-content')
  const button = content?.parentElement?.querySelector<HTMLButtonElement>('[data-import-toggle]')
  if (!content?.hidden || !button) return false
  setImportsExpanded(button, true)
  return true
}

function hashTarget(): HTMLElement | null {
  let id: string
  try { id = decodeURIComponent(location.hash.slice(1)) } catch { return null }
  return id ? document.getElementById(id) : null
}

export function revealImportHash(scroll = false): boolean {
  const target = hashTarget()
  if (!revealImportTarget(target)) return false
  if (scroll) target!.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}

export function startImportFolds(): void {
  const target = hashTarget()
  const beforeTop = target?.getBoundingClientRect().top
  initializeImportFolds()
  if (!revealImportHash(true) && target && beforeTop !== undefined) {
    // Collapsing imports above a cold fragment target after the browser already
    // scrolled to it shifts the target upward; restore its viewport offset.
    const afterTop = target.getBoundingClientRect().top
    if (Math.abs(afterTop - beforeTop) > 1 && (scrollY > 0 || afterTop < 0))
      scrollBy(0, afterTop - beforeTop)
  }
  // A live edit keeps an explicit collapse, even if an earlier navigation left
  // the address pointing inside it. Only navigating there again reveals it.
  document.addEventListener('reader-updated', () => initializeImportFolds())
  addEventListener('hashchange', () => revealImportHash(true))
  window.navigation?.addEventListener('currententrychange', (event) => {
    if (event.from.url !== location.href) revealImportHash(true)
  })
  // Reveal before ordinary fragment navigation, including browsers without the
  // Navigation API and links whose destination is already the current hash.
  document.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!link) return
    const url = new URL(link.href)
    if (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return
    let id: string
    try { id = decodeURIComponent(url.hash.slice(1)) } catch { return }
    revealImportTarget(document.getElementById(id))
  })
}
