interface JsonReader extends HTMLElement {
  value: unknown
  label: string | null
  identity: string | null
}

/** Lazy-load `@design-axioms/instruments/json` (and legacy `<typebook-json>`) for JSON guide blocks, JSON files in Files, and bare elements. */
export function startJsonViews(): void {
  let loaded: Promise<unknown> | undefined
  const connect = async () => {
    if (!document.querySelector('[data-json-view], axm-json, typebook-json')) return
    loaded ??= import(new URL('./json-view.js', import.meta.url).href)
    try {
      await loaded
    } catch {
      loaded = undefined
      return
    }
    for (const container of document.querySelectorAll<HTMLElement>('[data-json-view]')) applyView(container)
  }
  void connect()
  document.addEventListener('reader-updated', () => { void connect() })
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-json-mode]') : null
    const figure = button?.closest<HTMLElement>('[data-json-block]')
    if (!button || !figure) return
    const mode = button.dataset['jsonMode'] === 'source' ? 'source' : 'rendered'
    setBlockMode(figure, mode)
  })
}

function applyView(container: HTMLElement): void {
  const reader = container.querySelector<JsonReader>('axm-json, typebook-json')
  if (!reader || !customElements.get(reader.tagName.toLowerCase())) return
  const raw = container.dataset['json']
  if (raw === undefined) return
  try {
    const parsed: unknown = JSON.parse(raw)
    reader.label = container.dataset['jsonLabel'] ?? null
    reader.identity = container.dataset['jsonIdentity'] ?? null
    reader.value = parsed
  } catch {
    // Keep the fallback source visible if the data attribute could not be parsed.
  }
  if (container.hasAttribute('data-json-block')) {
    const mode = container.dataset['jsonMode'] === 'source' ? 'source' : 'rendered'
    setBlockMode(container, mode)
  }
}

function setBlockMode(figure: HTMLElement, mode: 'rendered' | 'source'): void {
  figure.dataset['jsonMode'] = mode
  const rendered = figure.querySelector<HTMLElement>('[data-json-panel="rendered"]')
  const source = figure.querySelector<HTMLElement>('[data-json-panel="source"]')
  if (rendered) rendered.hidden = mode !== 'rendered'
  if (source) source.hidden = mode !== 'source'
  for (const button of figure.querySelectorAll<HTMLButtonElement>('[data-json-mode]'))
    button.ariaPressed = String(button.dataset['jsonMode'] === mode)
}
