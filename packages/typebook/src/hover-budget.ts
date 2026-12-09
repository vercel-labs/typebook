/**
 * The hover length budgets the original reader used (`code/quick-info.ts`): a
 * compact display, as editors show a hover, and the larger budget a complete
 * view of one verbosity level is asked with before it is called incomplete.
 */
export const hoverLengths = { compact: 12_000, complete: 192_000 } as const

export type HoverBudget = keyof typeof hoverLengths

interface Waiter {
  /** The budget the work needs in effect, or null for work that only needs it unchanging. */
  readonly budget: HoverBudget | null
  readonly start: () => void
  readonly fail: (error: unknown) => void
}

/**
 * The language server has one hover length setting for every request, so this
 * owns it. Hovers needing the budget in effect run together, as they always
 * have; one needing the other budget waits for those to finish, the setting is
 * changed once, and the hovers waiting for it run. Work that must not see the
 * setting change underneath it (reading the API snapshot, which discards a
 * pending configuration change) waits the same way, under whichever budget is
 * in effect. Waiting work starts in the order it asked.
 */
export class HoverBudgetGate {
  readonly #apply: (budget: HoverBudget) => Promise<void>
  /** Undefined when changing it failed and the server's setting is not known. */
  #current: HoverBudget | undefined = 'compact'
  #active = 0
  #changing = false
  readonly #waiting: Waiter[] = []

  constructor(apply: (budget: HoverBudget) => Promise<void>) {
    this.#apply = apply
  }

  /** The budget the server's setting holds, which answers its configuration requests. */
  get current(): HoverBudget {
    return this.#current ?? 'compact'
  }

  /** Runs `request` with `budget` in effect throughout. */
  hover<T>(budget: HoverBudget, request: () => Promise<T>): Promise<T> {
    return this.#run(budget, request)
  }

  /** Runs `work` while the setting does not change. */
  steady<T>(work: () => Promise<T>): Promise<T> {
    return this.#run(null, work)
  }

  async #run<T>(budget: HoverBudget | null, work: () => Promise<T>): Promise<T> {
    await this.#enter(budget)
    try {
      return await work()
    } finally {
      this.#active--
      this.#pump()
    }
  }

  #enter(budget: HoverBudget | null): Promise<void> {
    if (!this.#waiting.length && !this.#changing && this.#admits(budget)) {
      this.#active++
      return Promise.resolve()
    }
    return new Promise((start, fail) => {
      this.#waiting.push({ budget, start, fail })
      this.#pump()
    })
  }

  #admits(budget: HoverBudget | null): boolean {
    return this.#current !== undefined && (budget === null || budget === this.#current)
  }

  #pump(): void {
    while (!this.#changing && this.#waiting.length) {
      const head = this.#waiting[0]!
      if (this.#admits(head.budget)) {
        this.#waiting.shift()
        this.#active++
        head.start()
        continue
      }
      if (this.#active > 0) return
      // Work that only needs the setting unchanging restores a known one after a failed change.
      const budget = head.budget ?? 'compact'
      this.#changing = true
      this.#apply(budget).then(
        () => {
          this.#current = budget
        },
        (error: unknown) => {
          this.#current = undefined
          this.#waiting.shift()?.fail(error)
        },
      ).finally(() => {
        this.#changing = false
        this.#pump()
      })
      return
    }
  }
}
