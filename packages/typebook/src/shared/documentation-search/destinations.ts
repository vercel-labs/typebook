import type { SearchResult } from '../../search/catalog.ts'
import {
  documentationLinks,
  mapDocumentationLinkUrls,
  type RelatedDocumentationContent,
} from '../../search/model/related-documentation.ts'

export function relatedContent(
  result: SearchResult,
  resolveUrl: (url: string) => string,
): RelatedDocumentationContent {
  return mapDocumentationLinkUrls(
    documentationLinks(result.reference, result.primary),
    resolveUrl,
  )
}
