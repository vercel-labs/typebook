import type { InspectionContinuationAddress } from './model.ts'
import {
  expansionControls,
  type ExpansionAction,
  type ExpansionAvailability,
} from '../expansion-controls/expansion-state.ts'

export interface ReadingView<T> {
  readonly view: T
  readonly next: string | null
  /** A later answer may establish multiple expansions after a partial preview. */
  readonly multiple?: boolean
  /**
   * No further level came of the address asked: `view` is the level it was
   * asked from, again, as it reads now that nothing follows it.
   */
  readonly ended?: boolean
}

/** Visible selection commits only after the requested view and its controls are ready. */
export class InspectionReading<T> {
  readonly #views: ReadingView<T>[]
  readonly #requests = new Map<string, Promise<ReadingView<T>>>()
  readonly #expandable: boolean
  #multiple: boolean
  #selection = 0
  #level = 0
  #loading = false
  /** The selection is waiting for the reader's answer for a level, not only preparing one already loaded. */
  #requesting = false
  #failed = false
  #retry: ExpansionAction = '1'

  readonly load: (address: string) => Promise<ReadingView<T>>
  readonly prepare: (view: T) => Promise<void>
  readonly changed: () => void

  constructor(
    views: readonly [T, ...T[]],
    expansion: InspectionContinuationAddress | undefined,
    load: (address: string) => Promise<ReadingView<T>>,
    prepare: (view: T) => Promise<void>,
    changed: () => void,
  ) {
    this.load = load
    this.prepare = prepare
    this.changed = changed
    if (expansion && views.length !== 1)
      throw new Error('Demand inspection must begin with one view')
    if (expansion?.multiple && !expansion.next)
      throw new Error('Multiple expansions require a verified next view')
    this.#views = views.map((view) => ({ view, next: null }))
    if (expansion) this.#views[0] = { view: views[0], next: expansion.next }
    this.#expandable = views.length > 1 || Boolean(expansion?.next)
    this.#multiple = views.length > 2 || Boolean(expansion?.multiple)
  }

  get view(): T {
    return this.#views[this.#level]!.view
  }
  get level(): number {
    return this.#level
  }
  /** A pending expansion can be collapsed or reset before its content arrives. */
  get controlsLevel(): number {
    if (this.#loading && (this.#retry === '1' || this.#retry === 'last'))
      return this.#level + 1
    return this.#level
  }
  get loading(): boolean {
    return this.#loading
  }
  /** A level's answer is outstanding: what the reader is told while types load (types-pending.ts). */
  get requesting(): boolean {
    return this.#requesting
  }
  get failed(): boolean {
    return this.#failed
  }
  get availability(): ExpansionAvailability {
    return {
      expandable: this.#expandable,
      multiple: this.#multiple,
      next:
        this.#level < this.#views.length - 1 ||
        this.#views.at(-1)!.next !== null,
    }
  }

  cancel(): void {
    this.#selection++
    this.#loading = false
    this.#requesting = false
  }

  retry(): Promise<void> {
    return this.select(this.#retry)
  }

  async select(action: ExpansionAction): Promise<void> {
    const control = expansionControls(
      this.controlsLevel,
      this.availability,
    ).find((control) => control.action === action)!
    if (control.hidden || control.disabled) return
    const expanding =
      this.#loading && (this.#retry === '1' || this.#retry === 'last')
    const selection = ++this.#selection
    this.#retry = action
    this.#failed = false
    this.#loading = true
    this.#requesting = false
    this.changed()
    let level = this.#level
    try {
      if (action === 'first') level = 0
      else if (action === '-1' && !expanding) level = Math.max(0, level - 1)
      else if (action === '-1') level = this.#level
      else {
        do {
          const current = this.#views[level]!
          if (level === this.#views.length - 1 && current.next) {
            if (!this.#requesting) {
              this.#requesting = true
              this.changed()
            }
            const next = await this.#load(current.next)
            if (selection !== this.#selection) return
            if (next.ended) this.#views[level] = { view: next.view, next: null }
            else this.#views.push(next)
            this.#multiple ||= next.multiple === true || this.#views.length > 2
          }
          if (level === this.#views.length - 1) break
          level++
        } while (action === 'last')
      }
      await this.prepare(this.#views[level]!.view)
      if (selection === this.#selection) this.#level = level
    } catch {
      if (selection === this.#selection) this.#failed = true
    } finally {
      if (selection === this.#selection) {
        this.#loading = false
        this.#requesting = false
        this.changed()
      }
    }
  }

  #load(address: string): Promise<ReadingView<T>> {
    let request = this.#requests.get(address)
    if (!request) {
      request = this.load(address)
        .then((next) => {
          if (next.next === address || this.#requests.has(next.next ?? ''))
            throw new Error('Cyclic inspection continuation')
          return next
        })
        .catch((error: unknown) => {
          this.#requests.delete(address)
          throw error
        })
      this.#requests.set(address, request)
    }
    return request
  }
}
