import { LitElement, nothing } from 'lit'
import './link-component.ts'
import { customElement, property } from 'lit/decorators.js'
import { lightDOM } from '../decorators.ts'
import type { RelatedDocumentationContent } from '../../search/model/related-documentation.ts'
import {
  plainLinkLabel,
  relatedDocumentationView,
  type RenderLinkLabel,
} from './view.ts'

/** Native links participate in the containing document or shadow root. */
@customElement('harness-related-documentation')
@lightDOM
export class RelatedDocumentation extends LitElement {
  @property({ attribute: false }) accessor content:
    | RelatedDocumentationContent
    | undefined
  @property({ attribute: false }) accessor renderLabel: RenderLinkLabel =
    plainLinkLabel

  override render() {
    if (!this.content?.items.length) return nothing
    return relatedDocumentationView(this.content, this.renderLabel)
  }
}
