import type { SearchResult } from '../search/catalog.ts'
import { createSearchClient, type SearchClient } from '../search/worker-client.ts'
import { DocumentationSearch, type DocumentationSearchConfiguration } from '../shared/documentation-search/component.ts'
import { DocumentationSearchDialog } from '../shared/documentation-search/dialog.ts'
import { endpoint } from './context.ts'

/**
 * Search in this reader: the original reader's search views and worker over a
 * catalog of what this reader currently presents. The header link opens the
 * modal; `search.html?q=…` is the full page. Both share one lazily started
 * worker. When the sources change, the next answer comes from a new catalog:
 * open views ask again, and answers from the old one are discarded.
 */
export function startSearch(): void {
  const trigger = document.querySelector<HTMLAnchorElement>('[data-reader-search]')
  const searchPage = new URL(trigger?.href ?? 'search.html', location.href)
  const service = searchService()
  const configuration = (initialQuery: string): DocumentationSearchConfiguration => ({
    search: (query) => service.search(query),
    baseUrl: new URL('./', searchPage),
    initialQuery,
  })

  const page = document.querySelector('main harness-documentation-search')
  if (page instanceof DocumentationSearch) startSearchPage(page, configuration)

  let modal: DocumentationSearchDialog | undefined
  document.addEventListener('reader-sources-changed', () => {
    service.replace()
    if (page instanceof DocumentationSearch) page.refresh()
    modal?.refresh()
  })
  addEventListener('pagehide', (event) => {
    if (!event.persisted) service.dispose()
  })
  if (!trigger) return

  const open = () => {
    if (!modal) {
      modal = new DocumentationSearchDialog()
      document.body.append(modal)
    }
    void modal.show(configuration(''), searchPage)
  }
  trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    open()
  })
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.altKey || event.shiftKey || event.isComposing) return
      const command = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      const slash = !event.ctrlKey && !event.metaKey && event.key === '/'
      if (!command && !slash) return
      const editing = event
        .composedPath()
        .some(
          (target) =>
            target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable),
        )
      if (slash && editing) return
      event.preventDefault()
      open()
    },
    { capture: true },
  )
}

interface SearchService {
  search(query: string): Promise<readonly SearchResult[]>
  /** The sources changed: the next search loads the current catalog. */
  replace(): void
  dispose(): void
}

/** One worker per page, started by the first search and replaced when the sources change. */
function searchService(): SearchService {
  let client: SearchClient | undefined
  return {
    search(query) {
      client ??= createSearchClient({ workerUrl: endpoint('search-worker.js'), catalogUrl: endpoint('search-catalog') })
      return client.search(query)
    },
    replace() {
      // Pending answers from the old catalog reject; their views have already asked again.
      const previous = client
      client = undefined
      queueMicrotask(() => previous?.dispose())
    },
    dispose() {
      client?.dispose()
      client = undefined
    },
  }
}

/**
 * The full page keeps its query in the address, alongside the navigation
 * entry's other reading state, so Back and reload return to the same results,
 * scrolled and focused where the reader left them. Both the document's load
 * (when the browser applies its own scroll restoration) and the results must be
 * in place before the reader's place is restored; either may come first.
 */
function startSearchPage(view: DocumentationSearch, configuration: (query: string) => DocumentationSearchConfiguration): void {
  view.addEventListener('search-query', (event) => {
    const url = new URL(location.href)
    url.searchParams.set('q', (event as CustomEvent<string>).detail)
    history.replaceState(history.state, '', url)
  })
  const returning = parseSearchEntry(history.state)
  if (returning) {
    const settled = new Promise((resolve) => view.addEventListener('search-settled', resolve, { once: true }))
    const loaded = document.readyState === 'complete' ? undefined : new Promise((resolve) => addEventListener('load', resolve, { once: true }))
    void Promise.all([settled, loaded]).then(() => {
      scrollTo({ top: returning.scroll, behavior: 'instant' })
      if (returning.focus)
        view.shadowRoot?.querySelector<HTMLAnchorElement>(`a[href="${CSS.escape(returning.focus)}"]`)?.focus({ preventScroll: true })
    })
  }
  addEventListener('pagehide', () => {
    const focused = view.shadowRoot?.activeElement
    const entry: SearchEntry = { scroll: scrollY, focus: focused instanceof HTMLAnchorElement ? focused.href : undefined }
    history.replaceState({ ...(isRecord(history.state) ? history.state : {}), search: entry }, '')
  })
  view.configure(configuration(new URL(location.href).searchParams.get('q') ?? ''))
}

interface SearchEntry {
  readonly scroll: number
  readonly focus: string | undefined
}

function parseSearchEntry(state: unknown): SearchEntry | undefined {
  const entry = isRecord(state) ? state['search'] : undefined
  if (!isRecord(entry) || typeof entry['scroll'] !== 'number') return undefined
  return { scroll: entry['scroll'], focus: typeof entry['focus'] === 'string' ? entry['focus'] : undefined }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
