import type { SearchCatalog } from './catalog.ts'
import {
  createDocumentationSearch,
  type DocumentationSearch,
} from './retrieval.ts'
import type {
  SearchWorkerRequest,
  SearchWorkerResponse,
} from './worker-protocol.ts'

interface SearchWorkerScope {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<SearchWorkerRequest>) => void,
  ): void
  postMessage(message: SearchWorkerResponse): void
}

const scope = globalThis as unknown as SearchWorkerScope
let search: Promise<DocumentationSearch> | null = null

scope.addEventListener('message', (event) => {
  const message = event.data
  if (message.kind === 'initialize') {
    if (search) return
    search = loadSearch(message.catalogUrl)
    void search.catch((error: unknown) => {
      scope.postMessage({ kind: 'failed', message: errorMessage(error) })
    })
    return
  }
  void answer(message)
})

async function loadSearch(catalogUrl: string): Promise<DocumentationSearch> {
  // oxlint-disable-next-line custom-chat-rules/require-safe-fetch -- Browser worker loads this documentation site's generated catalog.
  const response = await fetch(catalogUrl, { cache: 'no-store' })
  if (!response.ok) throw new Error(`Search catalog: HTTP ${response.status}`)
  const catalog: SearchCatalog = await response.json()
  if (catalog.version !== 4 || !Array.isArray(catalog.records))
    throw new Error('Unsupported search catalog')
  return createDocumentationSearch(catalog)
}

async function answer(
  request: Extract<SearchWorkerRequest, { kind: 'search' }>,
): Promise<void> {
  try {
    if (!search) throw new Error('Search worker is not initialized')
    const engine = await search
    scope.postMessage({
      kind: 'results',
      id: request.id,
      results: engine.search(request.query),
    })
  } catch (error) {
    scope.postMessage({
      kind: 'query-error',
      id: request.id,
      message: errorMessage(error),
    })
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return 'Search worker failed'
}
