import { LitElement, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import type { DocumentationDestination } from '../../search/model/catalog.ts'
import { lightDOM } from '../decorators.ts'
import {
  documentationLinkView,
  plainLinkLabel,
  type RenderLinkLabel,
  type DocumentationLinkLayout,
} from './view.ts'

/** A resolved destination, or a published native anchor awaiting a property update. */
@customElement('harness-documentation-link')
@lightDOM
export class DocumentationLink extends LitElement {
  @property({ attribute: false }) accessor destination:
    | DocumentationDestination
    | undefined
  @property({ attribute: false }) accessor renderLabel: RenderLinkLabel =
    plainLinkLabel
  @property() accessor layout: DocumentationLinkLayout = 'standalone'

  protected override shouldUpdate() {
    return this.destination !== undefined || this.hasUpdated
  }

  protected override willUpdate() {
    // Published anchors remain intact until a caller supplies a destination.
    if (!this.hasUpdated) this.replaceChildren()
  }

  override render() {
    if (!this.destination) return nothing
    return documentationLinkView(
      this.destination,
      this.renderLabel,
      this.layout,
    )
  }
}
