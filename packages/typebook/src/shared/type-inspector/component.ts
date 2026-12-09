import { LitElement, html, nothing, unsafeCSS } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { classMap } from 'lit/directives/class-map.js'
import { ref } from 'lit/directives/ref.js'
import { when } from 'lit/directives/when.js'
import { inspectionFragment } from './fragment.ts'
import { InspectionReading } from './reading-sequence.ts'
import { loadDemandView, prepareInspectionFragment } from './demand-view.ts'
import type { InspectionFragment } from './content.ts'
import '../expansion-controls/component.ts'
import { expansionAction } from '../expansion-controls/expansion-state.ts'
import type { ExpansionControlsState } from '../expansion-controls/state.ts'
import type { InspectionAction, InspectionPresentation } from './content.ts'
import { inspectionIcon } from './icons.ts'
import styles from './inspector.css'
import { inspectionColumns } from './layout.ts'
import { typesPending } from '../types-pending.ts'

const expansionDescriptions: ExpansionControlsState['descriptions'] = {
  first: { label: 'Reset type', title: 'Reset type' },
  '-1': { label: 'Collapse type', title: 'Collapse type' },
  '1': { label: 'Expand type', title: 'Expand type' },
  last: { label: 'Fully expand type', title: 'Fully expand type' },
}

export interface Inspection {
  readonly presentation: InspectionPresentation
  readonly origin: HTMLElement
}

@customElement('harness-type-inspector')
export class TypeInspector extends LitElement {
  static override readonly styles = [
    unsafeCSS(styles),
    unsafeCSS(`:host { --inspection-columns: ${inspectionColumns.preview}; }`),
  ]

  @property({ attribute: false }) accessor inspection: Inspection | undefined
  @property({ attribute: false }) accessor retryLoad: (() => void) | undefined
  /** Stands in for a preview whose first answer is outstanding (PreviewController). */
  @property({ type: Boolean, reflect: true, attribute: 'data-pending' }) accessor pending = false
  @state() accessor #target: HTMLElement | undefined
  #reading: InspectionReading<InspectionFragment> | undefined

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has('inspection')) return
    this.#reading?.cancel()
    const content = this.inspection?.presentation
    this.#reading =
      content &&
      new InspectionReading(
        content.views,
        content.expansion,
        loadDemandView,
        prepareInspectionFragment,
        () => this.requestUpdate(),
      )
  }

  override disconnectedCallback(): void {
    this.#reading?.cancel()
    super.disconnectedCallback()
  }

  override render() {
    if (this.pending) return html`<div class="surface"><div class="pending" role="status">${typesPending}</div></div>`
    if (this.retryLoad)
      return html`<div class="surface">
        <div class="documentation" role="alert">Type information could not be loaded.</div>
        <div class="actions"><button type="button" @click=${this.retryLoad}>Retry</button></div>
      </div>`
    const content = this.inspection?.presentation
    const reading = this.#reading
    if (!content || !reading) return nothing
    return html`
      <div class="surface">
        <div
          ${ref(this.#setTarget)}
          class=${classMap({ preview: content.clipped })}
          @click=${this.#navigate}
          @command=${this.#changeLevel}
        >
          ${when(content.subject?.owner || content.subject?.kind === 'type parameter', () => html`<div class="context">${content.subject!.kind} ${when(content.subject!.owner, () => html`· <code>${content.subject!.owner}</code>`)}</div>`)}
          <div class="signature" aria-busy=${reading.requesting}>${inspectionFragment(reading.view, this.#retry)}${when(reading.view.annotation, () => html`<div class="annotation">${reading.view.annotation}</div>`)}</div>
          ${when(
            reading.view.notice && (reading.view.notice.about === 'shown' || content.mode === 'inline'),
            () => html`<p class="limit">${reading.view.notice!.text}</p>`,
          )}
          ${when(reading.failed, () => html`<div role="alert">Type information could not be loaded. <button type="button" @click=${this.#retryLevel}>Retry</button></div>`)}
          ${content.documentation.map((section) => html`<div class="documentation">${inspectionFragment(section, this.#retry)}</div>`)}
        </div>
        ${when(
          content.mode === 'inline',
          () => html`<button
            type="button"
            class="close"
            aria-label="Close type inspector"
            title="Close type inspector"
            command="--close-inspection"
            .commandForElement=${this.inspection?.origin}
          >${inspectionIcon('close')}</button>`,
        )}
        ${when(
          content.actions.length > 0,
          () => html`<div class="actions">
            ${content.actions.map((action) => this.#renderAction(action))}
          </div>`,
        )}
      </div>
    `
  }

  #retry = (): void => {
    this.requestUpdate()
  }

  #setTarget(element: Element | undefined): void {
    if (element instanceof HTMLElement) this.#target = element
    else this.#target = undefined
  }

  #renderAction(action: InspectionAction) {
    if (action.kind === 'levels')
      return html`<harness-expansion-controls
        .expansion=${{
          level: this.#reading!.controlsLevel,
          availability: this.#reading!.availability,
          descriptions: expansionDescriptions,
          target: this.#target,
          pending: this.#reading!.requesting,
        }}
      ></harness-expansion-controls>`
    if (action.kind === 'copy')
      return html`<button type="button" aria-label="Copy type" title="Copy type" @click=${this.#copy}>${inspectionIcon('copy')}<span>${this.#copied ? 'Copied' : 'Copy'}</span></button>`
    if (action.kind === 'open-inspection')
      return html`<button
        type="button"
        aria-label="Show full type"
        title="Show full type below this line"
        command="--open-inspection"
        .commandForElement=${this.inspection?.origin}
      >${inspectionIcon('expand')}<span>Show full type</span></button>`
    return html`<a
      href=${action.destination}
      aria-label="Go to definition"
      title="Go to definition"
      @click=${this.#navigate}
    >${inspectionIcon('definition')}Definition</a>`
  }

  #navigate(event: MouseEvent): void {
    if (event.target instanceof Element && event.target.closest('a[href]'))
      this.dispatchEvent(new Event('inspector-navigate'))
  }

  #changeLevel(event: CommandEvent): void {
    const reading = this.#reading
    if (!reading) return
    const action = expansionAction(
      event.command,
      reading.controlsLevel,
      reading.availability,
    )
    if (action) void reading.select(action)
  }

  @state() accessor #copied = false

  #copy = async (): Promise<void> => {
    const text = this.#reading?.view.text ?? ''
    try {
      await navigator.clipboard.writeText(text)
      this.#copied = true
      setTimeout(() => (this.#copied = false), 2000)
    } catch {
      // The type stays selectable in the inspector.
    }
  }

  #retryLevel = (): void => {
    void this.#reading?.retry()
  }

  /** The reading level shown. */
  get readingLevel(): number {
    return this.#reading?.level ?? 0
  }

  /** The text of the level shown. */
  get readingText(): string {
    return this.#reading?.view.text ?? ''
  }

  get readingAvailability(): { readonly next: boolean; readonly multiple: boolean } {
    return this.#reading?.availability ?? { next: false, multiple: false }
  }

  /** Expands through the reading sequence until `level` is shown or no further level exists. */
  async expandTo(level: number): Promise<void> {
    await this.updateComplete
    while (this.#reading && this.#reading.level < level && this.#reading.availability.next) {
      const before = this.#reading.level
      await this.#reading.select('1')
      if (this.#reading.level === before) break
    }
  }

  get firstControl(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(
      'button:not(:disabled), a[href]',
    )
  }
}
