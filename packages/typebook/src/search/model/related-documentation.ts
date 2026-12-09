import type { DocumentationDestination } from './catalog.ts'

export interface ApiBreadcrumbPart {
  readonly label: string
  readonly destination: DocumentationDestination | null
}

export type DocumentationItem =
  | DocumentationDestination
  | {
      readonly kind: 'api-breadcrumb'
      readonly parts: readonly ApiBreadcrumbPart[]
    }

export interface RelatedDocumentationContent {
  readonly accessibleName: string
  readonly items: readonly DocumentationItem[]
}

/** Resolved index relationships, small enough to embed in a page or worker response. */
export interface DocumentationReference {
  readonly id: string
  readonly title: string
  readonly items: readonly DocumentationItem[]
}

/** Produce a group for the reader's current destination, preserving owner context. */
export function documentationLinks(
  reference: DocumentationReference,
  current: DocumentationDestination | null,
): RelatedDocumentationContent {
  const items: DocumentationItem[] = []
  const seen = new Set<string>()
  for (const item of reference.items) {
    if (item.kind === 'api-breadcrumb') {
      const parts = item.parts.filter(
        (part) => !part.destination || part.destination.url !== current?.url,
      )
      if (!parts.length) continue
      const identity = JSON.stringify(parts)
      if (seen.has(identity)) continue
      seen.add(identity)
      items.push({ kind: 'api-breadcrumb', parts })
    } else {
      if (item.url === current?.url || seen.has(item.url)) continue
      seen.add(item.url)
      items.push(item)
    }
  }
  return { accessibleName: `Related to ${reference.title}`, items }
}

/** Search ranks destination choices; breadcrumb owners supply navigation context. */
export function documentationDestinations(
  reference: DocumentationReference,
): readonly DocumentationDestination[] {
  return reference.items.flatMap((item) => {
    if (item.kind !== 'api-breadcrumb') return [item]
    const destination = item.parts.at(-1)?.destination
    if (!destination) return []
    return [destination]
  })
}

/** Resolve URLs at the host boundary without changing the reference's identity. */
export function mapDocumentationLinkUrls(
  content: RelatedDocumentationContent,
  resolve: (url: string) => string,
): RelatedDocumentationContent {
  const destination = (
    link: DocumentationDestination,
  ): DocumentationDestination => ({ ...link, url: resolve(link.url) })
  return {
    ...content,
    items: content.items.map((item) => {
      if (item.kind !== 'api-breadcrumb') return destination(item)
      return {
        ...item,
        parts: item.parts.map((part) => {
          if (!part.destination) return part
          return { ...part, destination: destination(part.destination) }
        }),
      }
    }),
  }
}
