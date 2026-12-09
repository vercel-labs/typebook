/**
 * Where a definition's controls sit, decided from the rendered text, as the
 * original reader's `components/declaration/layout.ts` (DeclarationLayout) did:
 * a container width cannot say whether the signature's glyphs run under the
 * controls. While no glyph does, the controls float over the definition's top
 * corner (`overlay`); once one would, they become a header row, and the body
 * starts below them (`header`). The definition is measured again whenever its
 * text, its controls or its size change, and when the signature scrolls.
 */
export class DefinitionLayout {
  readonly #definition: HTMLElement
  readonly #observer = new ResizeObserver(() => this.schedule())
  #frame = 0

  constructor(definition: HTMLElement) {
    this.#definition = definition
  }

  connect(): void {
    this.#definition.addEventListener('scroll', this.schedule, true)
    for (const part of this.#definition.querySelectorAll<HTMLElement>('.definition-body, .definition-controls'))
      this.#observer.observe(part)
    // Glyph widths change when the code face arrives, though no box need change size.
    void document.fonts?.ready.then(this.schedule)
    this.schedule()
  }

  disconnect(): void {
    this.#definition.removeEventListener('scroll', this.schedule, true)
    this.#observer.disconnect()
    cancelAnimationFrame(this.#frame)
    this.#frame = 0
  }

  /** Measures once in the next frame, however many changes ask for it. */
  readonly schedule = (): void => {
    if (this.#frame || !this.#definition.isConnected) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0
      this.#measure()
    })
  }

  #measure(): void {
    const definition = this.#definition
    const controls = definition.querySelector<HTMLElement>('.definition-controls')
    const body = definition.querySelector<HTMLElement>('.definition-body')
    const code = body?.querySelector<HTMLElement>('.signature code')
    if (!controls || !body || !code) return
    // Glyphs are compared as if the body had no top padding, so the result is the
    // same in either layout and does not alternate between them.
    const inset = parseFloat(getComputedStyle(body).paddingTop)
    const actions = controls.getBoundingClientRect()
    const top = definition.getBoundingClientRect().top
    definition.style.setProperty('--definition-controls-space', `${actions.bottom - top}px`)
    const overlaps = (rect: DOMRect) =>
      rect.top - inset < actions.bottom && rect.bottom - inset > top && rect.right > actions.left && rect.left < actions.right
    const text = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let collision = false
    while (!collision && text.nextNode()) {
      range.selectNodeContents(text.currentNode)
      const rects = [...range.getClientRects()]
      if (rects.length && rects[0]!.top - inset >= actions.bottom) break
      collision = rects.some(overlaps)
    }
    definition.dataset.controlsLayout = collision ? 'header' : 'overlay'
  }
}
