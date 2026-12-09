import type { DocumentationDestination } from '../../search/model/catalog.ts'
import type { DocumentationItem } from '../../search/model/related-documentation.ts'
import type { SiteIcon } from '../../icons.ts'

export interface LinkPresentation {
  readonly url: string | null
  readonly label: string
  readonly accessibleName: string
  readonly code: boolean
}

export type ItemPresentation =
  | {
      readonly kind: 'link'
      readonly icon: SiteIcon
      readonly link: LinkPresentation
    }
  | {
      readonly kind: 'breadcrumb'
      readonly icon: SiteIcon
      readonly parts: readonly LinkPresentation[]
    }

export function destinationPresentation(
  destination: DocumentationDestination,
): { readonly label: string; readonly icon: SiteIcon } {
  switch (destination.kind) {
    case 'guide':
      return { label: 'Guide', icon: 'compass' }
    case 'api':
      return { label: 'API reference', icon: 'book-open' }
    case 'definition':
      return { label: 'Definition', icon: 'code-xml' }
    case 'file':
      return { label: 'File', icon: 'code-xml' }
  }
}

export function presentLink(
  destination: DocumentationDestination,
): LinkPresentation {
  const category = destinationPresentation(destination)
  let label = destination.label
  let accessibleName = `${category.label}: ${label}`
  if (destination.kind === 'definition' || destination.kind === 'file')
    label = destination.label.split('/').at(-1) ?? destination.label
  if (destination.kind === 'definition')
    accessibleName = `Source definition: ${destination.symbol} in ${destination.label}`
  return {
    url: destination.url,
    label,
    accessibleName,
    code: destination.kind !== 'guide',
  }
}

export function presentItem(item: DocumentationItem): ItemPresentation {
  if (item.kind !== 'api-breadcrumb')
    return {
      icon: destinationPresentation(item).icon,
      kind: 'link',
      link: presentLink(item),
    }
  return presentBreadcrumb(item)
}

export function presentBreadcrumb(
  item: Extract<DocumentationItem, { readonly kind: 'api-breadcrumb' }>,
): Extract<ItemPresentation, { readonly kind: 'breadcrumb' }> {
  return {
    icon: 'book-open',
    kind: 'breadcrumb',
    parts: item.parts.map((part) => {
      if (part.destination)
        return { ...presentLink(part.destination), label: part.label }
      return { url: null, label: part.label, accessibleName: '', code: true }
    }),
  }
}
