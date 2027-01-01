interface ProseReader extends HTMLElement {
  text: string
  previous: string | null
}

/** Lazy-load `@design-axioms/instruments/prose` (and legacy `<typebook-prose>`) for authored prose diffs and bare elements. */
export function startProseDiffs(): void {
  let loaded: Promise<unknown> | undefined
  const connect = async () => {
    if (!document.querySelector('[data-prose-diff], axm-prose, typebook-prose')) return
    loaded ??= import(new URL('./prose-diff.js', import.meta.url).href)
    try {
      await loaded
    } catch {
      loaded = undefined
      return
    }
    for (const figure of document.querySelectorAll<HTMLElement>('[data-prose-diff]')) apply(figure)
  }
  void connect()
  document.addEventListener('reader-updated', () => { void connect() })
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-diff-mode]') : null
    const figure = button?.closest<HTMLElement>('[data-prose-diff]')
    if (!button || !figure) return
    figure.dataset['diffMode'] = button.dataset['diffMode']
    apply(figure)
  })
}

function apply(figure: HTMLElement): void {
  const reader = figure.querySelector<ProseReader>('axm-prose, typebook-prose')
  if (!reader || !customElements.get(reader.tagName.toLowerCase())) return
  const before = JSON.parse(figure.dataset['before']!) as string
  const after = JSON.parse(figure.dataset['after']!) as string
  const mode = figure.dataset['diffMode'] ?? 'changes'
  reader.text = mode === 'before' ? before : after
  reader.previous = mode === 'changes' ? before : null
  for (const button of figure.querySelectorAll<HTMLButtonElement>('[data-diff-mode]')) button.ariaPressed = String(button.dataset['diffMode'] === mode)
}
