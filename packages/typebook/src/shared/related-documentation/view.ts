import { html, nothing, type TemplateResult } from 'lit'
import { unsafeHTML } from 'lit/directives/unsafe-html.js'
import type { DocumentationDestination } from '../../search/model/catalog.ts'
import type {
  DocumentationItem,
  RelatedDocumentationContent,
} from '../../search/model/related-documentation.ts'
import { siteIcon } from '../../icons.ts'
import {
  destinationPresentation,
  presentLink,
  presentBreadcrumb,
  type LinkPresentation,
} from './presentation.ts'

/** The caller may decorate labels, for example with search match evidence. */
export type RenderLinkLabel = (label: string) => string | TemplateResult
export const plainLinkLabel: RenderLinkLabel = (label) => label
export type DocumentationLinkLayout =
  | 'standalone'
  | 'inline'
  | 'inline-code'
  | 'inline-content'

/** Render one resolved destination as a native link, without group layout. */
export function documentationLinkView(
  destination: DocumentationDestination,
  renderLabel: RenderLinkLabel,
  layout: DocumentationLinkLayout,
) {
  let icon = ''
  if (
    layout === 'standalone' ||
    (destination.kind !== 'guide' &&
      destination.url !== '' &&
      !destination.url.startsWith('#'))
  )
    icon = siteIcon(destinationPresentation(destination).icon, 14).trim()
  return linkView(presentLink(destination), renderLabel, icon, layout)
}

export function documentationLinkElementView(
  destination: DocumentationDestination,
  renderLabel: RenderLinkLabel,
  content: TemplateResult | typeof nothing,
  layout: DocumentationLinkLayout,
) {
  return html`<harness-documentation-link
    layout=${layout}
    .destination=${destination}
    .renderLabel=${renderLabel}
  >${content}</harness-documentation-link>`
}

export function relatedDocumentationView(
  content: RelatedDocumentationContent,
  renderLabel: RenderLinkLabel,
) {
  return documentationGroupView(
    content.accessibleName,
    content.items.map((item) => {
      if (item.kind === 'api-breadcrumb')
        return documentationBreadcrumbView(item, renderLabel)
      return documentationLinkElementView(
        item,
        renderLabel,
        nothing,
        'standalone',
      )
    }),
  )
}

export function documentationGroupView(
  accessibleName: string,
  items: readonly TemplateResult[],
) {
  return html`<nav class="documentation-related" aria-label=${accessibleName}>${items}</nav>`
}

export function documentationBreadcrumbView(
  item: Extract<DocumentationItem, { readonly kind: 'api-breadcrumb' }>,
  renderLabel: RenderLinkLabel,
) {
  const view = presentBreadcrumb(item)
  return html`<span class="documentation-breadcrumb">
    ${unsafeHTML(siteIcon(view.icon, 14))}
    ${view.parts.map(
      (part, index) =>
        html`${
          index
            ? html`
                <span class="separator" aria-hidden="true">/</span>
              `
            : nothing
        }${linkView(part, renderLabel, '', 'standalone')}`,
    )}
  </span>`
}

function linkView(
  part: LinkPresentation,
  renderLabel: RenderLinkLabel,
  icon: string,
  layout: DocumentationLinkLayout,
) {
  const label = renderLabel(part.label)
  let text = label
  if (part.code && layout !== 'inline-code' && layout !== 'inline-content')
    text = html`<code>${label}</code>`
  if (part.url === null) return html`<span>${text}</span>`
  let className = 'documentation-link documentation-link-inline'
  if (layout === 'standalone')
    className = 'documentation-link documentation-link-standalone'
  if (icon) className += ' documentation-link-with-icon'
  return html`<a class=${className} href=${part.url}
    aria-label=${part.accessibleName} title=${part.accessibleName}
  >${unsafeHTML(icon)}${text}</a>`
}
