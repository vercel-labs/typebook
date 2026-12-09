import type { SearchResult } from './catalog.ts'

export type SearchWorkerRequest =
  | { readonly kind: 'initialize'; readonly catalogUrl: string }
  | { readonly kind: 'search'; readonly id: number; readonly query: string }

export type SearchWorkerResponse =
  | {
      readonly kind: 'results'
      readonly id: number
      readonly results: readonly SearchResult[]
    }
  | {
      readonly kind: 'query-error'
      readonly id: number
      readonly message: string
    }
  | { readonly kind: 'failed'; readonly message: string }
