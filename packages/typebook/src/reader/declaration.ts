import { ExpansionControls } from '../shared/expansion-controls/component.ts'
import { expansionAction, type ExpansionAvailability } from '../shared/expansion-controls/expansion-state.ts'
import type { ExpansionControlsState } from '../shared/expansion-controls/state.ts'
import type { DeclarationState, PreparedView } from '../reader-protocol.ts'
import { endpoint, readerContext } from './context.ts'
import { DefinitionLayout } from './definition-layout.ts'
import { expansionLimitText, type ExpansionLimit } from '../shared/expansion-limit.ts'

export type DeclarationView = PreparedView

/**
 * Where the definition's last request for a level stands: none outstanding, or
 * outstanding, or ended without the level, either because it failed or because
 * the page's sources changed. The level shown is kept in every state.
 */
type Request = 'settled' | 'pending' | 'failed' | 'superseded'

const outcomes: Readonly<Record<Exclude<Request, 'settled' | 'pending'>, string>> = {
  failed: 'Type information unavailable. Try expanding again.',
  superseded: 'This definition has changed. Update the page to keep inspecting.',
}

const descriptions: ExpansionControlsState['descriptions'] = {
  first: { label: 'Reset to compact definition', title: 'Reset to compact definition' },
  '-1': { label: 'Collapse type', title: 'Show less type detail' },
  '1': { label: 'Expand type', title: 'Show more type detail' },
  last: { label: 'Expand to final level', title: 'Jump to the deepest available type detail' },
}

/** The deepest level `++` asks for; the server stops at the compiler's last distinct view. */
const deepest = 8

/**
 * An API definition with its reading level. The published markup is the compact
 * definition and works without JavaScript; this element adds the expansion
 * controls and Copy, and asks the server for further views only when the reader
 * requests them. Responses from another source state are never shown.
 */
export class HarnessDeclaration extends HTMLElement {
  #views = new Map<number, DeclarationView>()
  #level = 0
  #next = true
  /** Why the authored definition has no further view although a deeper one exists, once an expansion has said so. */
  #limit: ExpansionLimit | null = null
  #loading: AbortController | undefined
  #request: Request = 'settled'
  #copyReset: ReturnType<typeof setTimeout> | undefined
  #layout?: DefinitionLayout

  get name(): string {
    return this.dataset.declaration ?? ''
  }

  get state(): DeclarationState {
    return { name: this.name, level: this.#level }
  }

  /** A request is waiting for an answer; replacing the page now would interrupt it. */
  get busy(): boolean {
    return this.#loading !== undefined
  }

  connectedCallback(): void {
    // Definition cards float their controls over the code. Method rows place
    // them in normal flow and do not need text or resize measurements.
    if (this.classList.contains('definition')) {
      this.#layout ??= new DefinitionLayout(this)
      this.#layout.connect()
    }
    const signature = this.#signature
    if (!signature || this.#views.size) return
    this.#views.set(0, { level: 0, html: signature.innerHTML, text: signature.textContent ?? '', next: true })
    this.#next = this.dataset.expandable === 'true'
    this.#body?.addEventListener('command', this.#command as EventListener)
    const copy = this.querySelector<HTMLButtonElement>('.copy-definition')
    if (copy && navigator.clipboard) {
      copy.hidden = false
      copy.addEventListener('click', () => void this.#copy())
    }
    this.#render()
  }

  disconnectedCallback(): void {
    this.#loading?.abort()
    clearTimeout(this.#copyReset)
    this.#layout?.disconnect()
  }

  /**
   * Brings the definition to a level the reader had reached before this
   * document was built, asking the current sources for it. A level that no
   * longer exists stops at the deepest one that does. Resolves once it is shown.
   */
  async expandTo(level: number): Promise<void> {
    if (level <= this.#level || this.dataset.expandable !== 'true' || this.#loading) return
    if (this.#views.has(level)) return this.#show(level)
    await this.#load(level)
  }

  /** Shows a view prepared together with the page it belongs to. */
  restore(level: number, view: DeclarationView | null): void {
    if (level > 0 && view) {
      this.#views.set(level, view)
      this.#level = level
      this.#next = view.next
    }
    this.#render()
  }

  get #signature(): HTMLElement | null {
    return this.querySelector('.signature code')
  }

  get #body(): HTMLElement | null {
    return this.querySelector('.definition-body')
  }

  /**
   * The controls, upgraded before the definition hands them its state. When a
   * live update replaces the page, the parser's upgrade reactions run in tree
   * order, so this element is connected while the controls inside it are still
   * plain elements. A value assigned then would be an own property that Lit
   * saves at upgrade and replays at its first update, after `restore` has set
   * the reading level: the text would show level 1 and the controls level 0.
   * `customElements.upgrade` upgrades them now; their own queued upgrade then
   * does nothing, and every assignment goes through the reactive accessor.
   */
  get #controls(): ExpansionControls | undefined {
    const controls = this.querySelector('harness-expansion-controls')
    if (!controls) return undefined
    customElements.upgrade(controls)
    return controls instanceof ExpansionControls ? controls : undefined
  }

  get #availability(): ExpansionAvailability {
    const expandable = this.dataset.expandable === 'true'
    return { expandable, multiple: expandable, next: this.#next }
  }

  readonly #command = (event: Event & { command?: string }): void => {
    if (this.#loading || !event.command) return
    const action = expansionAction(event.command, this.#level, this.#availability)
    if (!action) return
    if (action === 'first') return this.#show(0)
    if (action === '-1') return this.#show(this.#level - 1)
    if (action === '1') return this.#show(this.#level + 1)
    return this.#show(deepest)
  }

  #show(level: number): void {
    const known = this.#views.get(level)
    if (known) {
      this.#level = level
      this.#next = level === 0 ? this.dataset.expandable === 'true' : known.next
      this.#request = 'settled'
      return this.#render()
    }
    void this.#load(level)
  }

  async #load(level: number): Promise<void> {
    const context = readerContext()
    if (!context) return
    if (document.querySelector('meta[name="reader-sources"]')?.getAttribute('content') === 'fixed')
      void import('./entry-restoration.ts').then((mod) => mod.ensureFixedEntryRecorder())
    const controller = new AbortController()
    this.#loading = controller
    this.#request = 'pending'
    this.#render()
    const url = endpoint('expansion')
    url.searchParams.set('declaration', this.name)
    url.searchParams.set('level', String(level))
    url.searchParams.set('inspection', context.inspection)
    try {
      const response = await fetch(url, { signal: controller.signal })
      if (response.status === 409) {
        this.#request = 'superseded'
        this.dispatchEvent(new CustomEvent('reader-superseded', { bubbles: true }))
        return
      }
      if (!response.ok) throw new Error(String(response.status))
      const answer = (await response.json()) as { inspection: string; views: DeclarationView[]; limit: ExpansionLimit | null }
      // The page may have been replaced while this request was outstanding.
      if (answer.inspection !== readerContext()?.inspection) {
        this.#request = 'settled'
        return
      }
      for (const view of answer.views) this.#views.set(view.level, view)
      // No further view: the last one known is the last, and says why when a deeper level exists.
      const last = answer.views.at(-1)
      if (answer.views.length < level && last) this.#views.set(last.level, { ...last, next: false, ...(answer.limit && { limit: answer.limit }) })
      if (!answer.views.length) this.#limit = answer.limit
      const reached = Math.min(level, answer.views.length)
      const view = this.#views.get(reached)
      if (view && reached > 0) {
        this.#level = reached
        this.#next = view.next
      } else this.#next = false
      this.#request = 'settled'
    } catch (error) {
      this.#request = controller.signal.aborted ? 'settled' : 'failed'
      if (!controller.signal.aborted) console.warn(error)
    } finally {
      if (this.#loading === controller) this.#loading = undefined
      if (this.isConnected) this.#render()
      this.dispatchEvent(new CustomEvent('reader-idle', { bubbles: true }))
    }
  }

  #render(): void {
    const view = this.#views.get(this.#level)
    const signature = this.#signature
    if (view && signature && signature.innerHTML !== view.html) signature.innerHTML = view.html
    this.querySelector('.signature')?.setAttribute('data-level', String(this.#level))
    this.dataset.request = this.#request
    this.#body?.setAttribute('aria-busy', String(this.#request === 'pending'))
    this.#layout?.schedule()
    this.#showNote(this.#request === 'failed' || this.#request === 'superseded' ? outcomes[this.#request] : this.#limitOf(view))
    const wrapper = this.querySelector<HTMLElement>('.expansion-controls')
    const controls = this.#controls
    if (!wrapper || !controls || this.dataset.expandable !== 'true') return
    wrapper.hidden = false
    controls.expansion = {
      level: this.#level,
      availability: this.#availability,
      descriptions,
      target: this.#body ?? undefined,
      pending: this.#request === 'pending',
    }
    // The level shown; the controls announce a level being loaded themselves.
    const status = this.querySelector('.expansion-status')
    if (status) status.textContent = this.#level === 0 ? 'Compact definition' : `Type detail level ${this.#level}`
  }

  #limitOf(view: DeclarationView | undefined): string | undefined {
    const limit = this.#level === 0 ? this.#limit : view?.limit
    return limit ? expansionLimitText(limit) : undefined
  }

  /**
   * Says under the definition why it is as shown: the last request ended
   * without its level, or no further level is offered although a deeper one exists.
   */
  #showNote(text: string | undefined): void {
    let note = this.querySelector<HTMLElement>(':scope > .expansion-limit')
    if (!text) {
      note?.remove()
      return
    }
    if (!note) {
      note = document.createElement('p')
      note.className = 'expansion-limit'
      this.append(note)
    }
    note.textContent = text
    const ended = this.#request === 'failed' || this.#request === 'superseded'
    note.toggleAttribute('data-ended', ended)
    if (ended) note.setAttribute('role', 'alert')
    else note.removeAttribute('role')
  }

  async #copy(): Promise<void> {
    clearTimeout(this.#copyReset)
    const status = this.querySelector('.copy-status')
    const button = this.querySelector<HTMLButtonElement>('.copy-definition')
    try {
      await navigator.clipboard.writeText(this.#views.get(this.#level)?.text ?? '')
      if (status) status.textContent = 'Definition copied'
      button?.setAttribute('data-copied', 'true')
      if (button) button.title = 'Copied'
      this.#copyReset = setTimeout(() => {
        if (status) status.textContent = ''
        button?.removeAttribute('data-copied')
        if (button) button.title = 'Copy definition'
      }, 2000)
    } catch {
      if (status) status.textContent = 'Could not copy. Select the definition to copy it.'
    }
  }
}

if (!customElements.get('harness-declaration'))
  customElements.define('harness-declaration', HarnessDeclaration)
