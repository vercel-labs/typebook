import type { SearchResult } from './catalog.ts'
import type {
  SearchWorkerRequest,
  SearchWorkerResponse,
} from './worker-protocol.ts'

export interface SearchClient {
  search(query: string): Promise<readonly SearchResult[]>
  dispose(): void
}

export function createSearchClient({
  workerUrl,
  catalogUrl,
}: {
  workerUrl: URL
  catalogUrl: URL
}): SearchClient {
  return new WorkerSearchClient(workerUrl, catalogUrl)
}

interface PendingSearch {
  readonly resolve: (results: readonly SearchResult[]) => void
  readonly reject: (error: Error) => void
}

class WorkerSearchClient implements SearchClient {
  readonly #worker: Worker
  readonly #listeners = new AbortController()
  readonly #pending = new Map<number, PendingSearch>()
  #nextId = 0
  #failure: Error | null = null

  constructor(workerUrl: URL, catalogUrl: URL) {
    this.#worker = new Worker(workerUrl, { name: 'documentation-search' })
    this.#worker.addEventListener('message', this.#receive, {
      signal: this.#listeners.signal,
    })
    this.#worker.addEventListener('error', this.#workerError, {
      signal: this.#listeners.signal,
    })
    this.#worker.addEventListener('messageerror', this.#messageError, {
      signal: this.#listeners.signal,
    })
    try {
      this.#send({ kind: 'initialize', catalogUrl: catalogUrl.href })
    } catch (error) {
      this.#stop(searchError(error, 'Search worker could not start'))
      throw error
    }
  }

  search(query: string): Promise<readonly SearchResult[]> {
    if (this.#failure) return Promise.reject(this.#failure)
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      try {
        this.#send({ kind: 'search', id, query })
      } catch (error) {
        this.#stop(searchError(error, 'Search request could not be sent'))
      }
    })
  }

  dispose(): void {
    this.#stop(new Error('Search client disposed'))
  }

  #send(message: SearchWorkerRequest): void {
    this.#worker.postMessage(message)
  }

  #receive = (event: MessageEvent<SearchWorkerResponse>): void => {
    const message = event.data
    if (message.kind === 'failed') {
      this.#stop(new Error(message.message))
      return
    }
    const pending = this.#pending.get(message.id)
    if (!pending) return
    this.#pending.delete(message.id)
    if (message.kind === 'results') pending.resolve(message.results)
    else pending.reject(new Error(message.message))
  }

  #workerError = (event: ErrorEvent): void => {
    event.preventDefault()
    this.#stop(new Error(event.message || 'Search worker failed'))
  }

  #messageError = (): void => {
    this.#stop(new Error('Search worker response could not be read'))
  }

  #stop(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    this.#listeners.abort()
    this.#worker.terminate()
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
  }
}

function searchError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error
  return new Error(fallback)
}
