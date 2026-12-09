import type { DocumentationReference } from './model/related-documentation.ts'
import type {
  DocumentationDestination,
  PublishedSymbol,
  PublishedGuide,
  PublishedFile,
} from './model/catalog.ts'
export type {
  DocumentationDestination,
  PublishedSource,
  PublishedSymbol,
  PublishedGuide,
  PublishedFile,
  DeclarationRange,
  DocumentationRecord as SearchRecord,
  DocumentationCatalog as SearchCatalog,
} from './model/catalog.ts'

/** Result identity and context; full prose and declaration data stay in retrieval. */
export type SearchResultRecord =
  | Omit<PublishedSymbol, 'text' | 'source'>
  | Omit<
      PublishedGuide,
      'text' | 'explains' | 'navigationLabels' | 'paragraphs' | 'within'
    >
  | Omit<PublishedFile, 'text'>

export type MatchEvidence =
  | {
      readonly kind: 'title'
      readonly label: string
      readonly terms: readonly string[]
    }
  | {
      readonly kind: 'exact' | 'prefix' | 'initials'
      readonly field: 'name' | 'path'
    }
  | {
      readonly kind: 'subsequence'
      readonly positions: readonly number[]
      readonly score: number
    }
  | { readonly kind: 'spelling'; readonly distance: number }
  | {
      readonly kind: 'corrected-owner'
      readonly owner: string
      readonly distance: number
    }
  | { readonly kind: 'text'; readonly terms: readonly string[] }

export interface SearchResult {
  readonly reference: DocumentationReference
  readonly record: SearchResultRecord
  readonly evidence: readonly MatchEvidence[]
  readonly excerpt: string
  readonly primary: DocumentationDestination
  readonly primaryWithin: DocumentationDestination | null
  readonly related: readonly DocumentationDestination[]
}
