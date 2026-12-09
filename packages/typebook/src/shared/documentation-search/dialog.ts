import { LitElement, html, unsafeCSS } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import { ref } from 'lit/directives/ref.js'
import { dialogLightDismissFallback } from '../compat/dialog-light-dismiss.ts'
import {
  DocumentationSearch,
  type DocumentationSearchConfiguration,
} from './component.ts'
import styles from './dialog.css'

/** Modal shell; retrieval and result interactions belong to DocumentationSearch. */
@customElement('harness-search-dialog')
export class DocumentationSearchDialog extends LitElement {
  static override readonly styles = unsafeCSS(styles)

  @state() accessor #query = ''
  @state() accessor #searchPage: URL | null = null
  #configured = false
  #stale = false
  readonly #lightDismiss = dialogLightDismissFallback()

  async show(
    configuration: DocumentationSearchConfiguration,
    searchPage: URL,
  ): Promise<void> {
    this.#searchPage = searchPage
    await this.updateComplete
    const view = this.renderRoot.querySelector<DocumentationSearch>(
      'harness-documentation-search',
    )!
    if (!this.#configured) {
      view.configure(configuration)
      this.#configured = true
    } else if (this.#stale) view.refresh()
    this.#stale = false
    this.#dialog.showModal()
    await view.updateComplete
    view.focusQuery()
  }

  /**
   * The catalog the view searched was replaced. An open dialog asks again now;
   * a closed one asks when it is next shown, so a dormant dialog starts no work.
   */
  refresh(): void {
    if (!this.#configured) return
    if (this.#dialog.open) this.#view?.refresh()
    else this.#stale = true
  }

  get #view(): DocumentationSearch | null {
    return this.renderRoot.querySelector<DocumentationSearch>('harness-documentation-search')
  }

  get #dialog(): HTMLDialogElement {
    return this.renderRoot.querySelector<HTMLDialogElement>('dialog')!
  }

  override render() {
    const searchPage = new URL(this.#searchPage ?? location.href)
    searchPage.searchParams.set('q', this.#query)
    return html`<dialog ${ref(this.#lightDismiss)} closedby="any" aria-label="Search documentation" @click=${this.#navigate}>
      <harness-documentation-search compact @search-query=${this.#queryChanged}></harness-documentation-search>
      <footer>
        <a href=${searchPage.href}>Open search page</a>
        <form method="dialog"><button type="submit">Close</button></form>
      </footer>
    </dialog>`
  }

  #queryChanged(event: CustomEvent<string>): void {
    this.#query = event.detail
  }

  #navigate(event: MouseEvent): void {
    if (
      event.composedPath().some((target) => target instanceof HTMLAnchorElement)
    ) {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
        this.#dialog.close()
    }
  }
}
