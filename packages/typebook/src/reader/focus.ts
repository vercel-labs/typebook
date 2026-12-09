/**
 * The focused control, named so the same control can be found again in markup
 * that replaced it: a definition's expansion control, an element with an id, or
 * a link by its address.
 */
export function focusKey(): string | undefined {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !document.querySelector('main')?.contains(active)) return undefined
  if (active.localName === 'harness-expansion-controls') {
    // A method's permalink belongs to the row enclosing the expandable signature.
    const id = active.closest('harness-declaration')?.closest('[id]')?.id
    const action = (active.shadowRoot?.activeElement as HTMLElement | null)?.dataset.action
    if (id && action) return `control:${id}:${action}`
  }
  if (active.matches('harness-type-inspector[data-mode="inline"]')) return 'inspector'
  if (active.matches('.inspectable[data-at]')) {
    const file = active.closest<HTMLElement>('[data-inspection-file]')?.dataset.inspectionFile
    if (file) return `name:${file}:${active.dataset.at}`
  }
  if (active.id) return `id:${active.id}`
  const href = active.getAttribute('href')
  return href ? `href:${href}` : undefined
}

export function restoreFocus(key: string | undefined): void {
  if (!key) return
  if (key === 'inspector') {
    document.querySelector<HTMLElement>('main harness-type-inspector[data-mode="inline"]')?.focus({ preventScroll: true })
    return
  }
  const [kind, ...rest] = key.split(':')
  const value = rest.join(':')
  if (kind === 'control') {
    const separator = value.lastIndexOf(':')
    const controls = document
      .getElementById(value.slice(0, separator))
      ?.querySelector<HTMLElement & { updateComplete: Promise<unknown> }>('harness-expansion-controls')
    void controls?.updateComplete.then(() =>
      controls.shadowRoot
        ?.querySelector<HTMLButtonElement>(`button[data-action="${value.slice(separator + 1)}"]`)
        ?.focus({ preventScroll: true }),
    )
    return
  }
  let target: HTMLElement | null = null
  if (kind === 'id') target = document.getElementById(value)
  if (kind === 'name') {
    const separator = value.lastIndexOf(':')
    target = document.querySelector(
      `[data-inspection-file="${CSS.escape(value.slice(0, separator))}"] .inspectable[data-at="${value.slice(separator + 1)}"]`,
    )
  }
  if (kind === 'href') target = document.querySelector(`main [href="${CSS.escape(value)}"]`)
  target?.focus({ preventScroll: true })
}
