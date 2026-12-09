import { LitElement, html, nothing, unsafeCSS } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { repeat } from 'lit/directives/repeat.js'
import { unsafeHTML } from 'lit/directives/unsafe-html.js'
import { siteIcon } from '../../icons.ts'
import { relatedContent } from './destinations.ts'
import { destinationPresentation } from '../related-documentation/presentation.ts'
import '../related-documentation/component.ts'
import relatedStyles from '../related-documentation/related-documentation.css'
import { composeResults, type ResultGroup } from './groups.ts'
import type {
  DocumentationDestination,
  SearchResult,
} from '../../search/catalog.ts'
import styles from './search.css'
import { matchSegments, passageSegments } from './matches.ts'
import { matchReason, nameRefinement, supportingText } from './presentation.ts'

export interface DocumentationSearchConfiguration {
  readonly search: (query: string) => Promise<readonly SearchResult[]>
  readonly baseUrl: URL
  readonly initialQuery: string
}

@customElement('harness-documentation-search')
export class DocumentationSearch extends LitElement {
  static override readonly styles = [
    unsafeCSS(styles),
    unsafeCSS(relatedStyles),
  ]

  @property({ type: Boolean }) accessor compact = false

  @state() accessor #configuration: DocumentationSearchConfiguration | null =
    null
  @state() accessor #query = ''
  @state() accessor #results: readonly SearchResult[] = []
  @state() accessor #error: string | null = null
  @state() accessor #pending = false
  @state() accessor #visibleCount = 30
  #revision = 0

  override connectedCallback(): void {
    super.connectedCallback()
    if (this.#configuration) this.#changeQuery(this.#query)
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback()
    this.#revision++
  }

  configure(configuration: DocumentationSearchConfiguration): void {
    this.#configuration = configuration
    this.#error = null
    this.#changeQuery(configuration.initialQuery)
  }

  focusQuery(): void {
    this.renderRoot.querySelector<HTMLInputElement>('input')?.focus()
  }

  /**
   * Asks again for the current query, keeping the shown results until the new
   * answer replaces them, so a focused result keeps its place. A newer query or
   * refresh supersedes this one.
   */
  refresh(): void {
    const configuration = this.#configuration
    if (!configuration || !this.#query.trim()) return
    const revision = ++this.#revision
    this.#error = null
    this.#pending = true
    void this.#search(configuration.search, this.#query, revision)
  }

  fail(message: string): void {
    this.#error = message
  }

  override render() {
    const composition = composeResults(this.#results.slice(0, this.#limit()))
    const refinement = nameRefinement(composition.leading, this.#query)
    return html`
      <form role="search" @submit=${this.#submit}>
        <label for="query">Search documentation</label>
        <input id="query" type="search" autocomplete="off" spellcheck="false"
          placeholder="A symbol, a task, or a file"
          .value=${this.#query} ?disabled=${!this.#configuration}
          aria-describedby="search-help" @input=${this.#input}
          @keydown=${this.#inputKeydown} />
        <p id="search-help" class="muted">Search guides, API reference, and source files.</p>
      </form>
      ${this.#error ? html`<p role="alert">${this.#error} <button @click=${() => location.reload()}>Try again</button></p>` : nothing}
      <p class="status muted" ?data-has-results=${this.#results.length > 0} role="status" aria-live="polite">${this.#status()}</p>
      ${refinement ? html`<p class="refinement">Names close to <code>${this.#query}</code> · <button type="button" @click=${() => this.#refineQuery(refinement)}>Search <strong>${refinement}</strong> →</button></p>` : nothing}
      <ol class="results" aria-busy=${this.#pending} @keydown=${this.#resultKeydown}>
        ${composition.leading ? this.#result(composition.leading, true) : nothing}
        ${repeat(
          composition.groups,
          (group) => `${group.kind}:${group.name}`,
          (group) => this.#group(group),
        )}
      </ol>
      ${
        !this.compact && this.#results.length > this.#visibleCount
          ? html`<button class="more" type="button" @click=${() => {
              this.#visibleCount += 30
            }}>Show more results</button>`
          : nothing
      }
    `
  }

  #group(group: ResultGroup) {
    const overview = group.overview
    return html`<li class="result-group">
      <div class="group-heading"><h2>${group.name}</h2>
        ${overview ? html`<a class="primary overview-link" href=${this.#url(overview.record.destination)}>Module overview ↗</a>` : nothing}
      </div>
      ${
        overview
          ? html`<div class="group-overview" data-record=${overview.record.id}>
        ${this.#description(overview)}${this.#destinations({
          ...overview,
          primary: overview.record.destination,
          primaryWithin: null,
        })}
      </div>`
          : nothing
      }
      <ol>${repeat(
        group.results,
        (result) => result.record.id,
        (result) => this.#result(result, false),
      )}</ol>
    </li>`
  }

  #result(result: SearchResult, leading: boolean) {
    const record = result.record
    const destination = destinationPresentation(result.primary)
    let label = result.primary.label
    // A class may have a static and an instance member of one name. The static
    // one is named as TypeScript writes it, so the two results read differently.
    let modifier = ''
    if (record.kind === 'symbol' && result.primary.kind === 'api') {
      label = record.name
      if (record.static) modifier = 'static '
    }
    if (record.kind === 'file') label = record.title
    const reason = matchReason(result)
    return html`<li class=${leading ? 'result leading' : 'result'} data-record=${record.id}>
      ${record.kind === 'file' ? html`<p class="context"><code>${this.#matched(result, record.path.slice(0, record.path.lastIndexOf('/')))}</code></p>` : nothing}
      <div class="result-heading">
        <a class="primary" data-kind=${result.primary.kind} href=${this.#url(result.primary)} aria-label=${`${destination.label}: ${modifier}${result.primary.label}`}>
          ${result.primary.kind !== 'api' ? unsafeHTML(siteIcon(destination.icon, 14)) : nothing}${modifier ? html`<span class="modifier">${modifier}</span>` : nothing}${this.#matched(result, label)}
        </a>
      </div>
      ${result.primaryWithin ? html`<p class="context">In <a href=${this.#url(result.primaryWithin)}>${result.primaryWithin.label}</a></p>` : nothing}
      ${record.kind !== 'file' ? this.#description(result) : nothing}
      ${reason ? html`<p class="reason">${reason}</p>` : nothing}
      ${this.#destinations(result)}
    </li>`
  }

  #description(result: SearchResult) {
    const text = supportingText(result)
    if (!text || text === result.primary.label) return nothing
    return html`<p class="excerpt">${passageSegments(result, text).map(
      (segment) => {
        if (segment.matched)
          return html`<mark class="passage-match">${segment.text}</mark>`
        return segment.text
      },
    )}</p>`
  }

  #destinations(result: SearchResult) {
    const content = relatedContent(result, (url) => this.#resolveUrl(url))
    if (!content.items.length) return nothing
    return html`<harness-related-documentation
      .content=${content}
      .renderLabel=${(label: string) => html`${this.#matched(result, label)}`}
    ></harness-related-documentation>`
  }

  #limit(): number {
    if (this.compact) return 12
    return this.#visibleCount
  }

  #matched(result: SearchResult, label: string) {
    return matchSegments(result, label, this.#query).map((segment) => {
      if (segment.matched) return html`<mark>${segment.text}</mark>`
      return segment.text
    })
  }

  #url(destination: DocumentationDestination): string {
    return this.#resolveUrl(destination.url)
  }

  #resolveUrl(url: string): string {
    const configuration = this.#configuration
    if (!configuration) return '#'
    return new URL(url, configuration.baseUrl).href
  }

  #status(): string {
    if (this.#error) return ''
    if (!this.#configuration) return 'Loading search…'
    if (!this.#query.trim()) return 'Enter a symbol, task, or file name.'
    if (this.#pending) return 'Searching…'
    if (!this.#results.length)
      return 'No results. Try a shorter name or describe what you want to do.'
    if (this.#results.length > this.#limit())
      return `Showing ${this.#limit()} of ${this.#results.length} results`
    if (this.#results.length === 1) return '1 result'
    return `${this.#results.length} results`
  }

  #changeQuery(query: string): void {
    this.#query = query
    this.#visibleCount = 30
    this.#results = []
    this.#error = null
    const revision = ++this.#revision
    const configuration = this.#configuration
    this.#pending = Boolean(query.trim() && configuration)
    this.dispatchEvent(
      new CustomEvent<string>('search-query', { detail: query }),
    )
    if (this.#pending && configuration)
      void this.#search(configuration.search, query, revision)
  }

  async #search(
    search: DocumentationSearchConfiguration['search'],
    query: string,
    revision: number,
  ): Promise<void> {
    try {
      const results = await search(query)
      if (revision !== this.#revision) return
      this.#results = results
    } catch {
      if (revision !== this.#revision) return
      this.#error = 'Search could not load. Reload to try again.'
    }
    this.#pending = false
    await this.updateComplete
    if (revision === this.#revision) this.dispatchEvent(new CustomEvent('search-settled'))
  }

  #input(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return
    this.#changeQuery(event.target.value)
  }

  #refineQuery(query: string): void {
    this.#changeQuery(query)
    this.renderRoot.querySelector<HTMLInputElement>('input')?.focus()
  }

  #submit(event: SubmitEvent): void {
    event.preventDefault()
    if (this.#pending) return
    this.renderRoot.querySelector<HTMLAnchorElement>('.primary')?.click()
  }

  #inputKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return
    if (event.key === 'ArrowDown' && this.#results.length) {
      event.preventDefault()
      this.renderRoot.querySelector<HTMLAnchorElement>('.primary')?.focus()
    }
  }

  #resultKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'Escape' && !this.compact) {
      this.renderRoot.querySelector<HTMLInputElement>('input')?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const links = [
      ...this.renderRoot.querySelectorAll<HTMLAnchorElement>('.primary'),
    ]
    const focused = this.shadowRoot?.activeElement
    if (!(focused instanceof HTMLAnchorElement)) return
    const current = links.indexOf(focused)
    if (current < 0) return
    event.preventDefault()
    let next = current + 1
    if (event.key === 'ArrowUp') next = current - 1
    if (next < 0)
      this.renderRoot.querySelector<HTMLInputElement>('input')?.focus()
    else links[Math.min(next, links.length - 1)]?.focus()
  }
}
