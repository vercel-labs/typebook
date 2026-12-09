import type { HoverBudget } from './hover-budget.ts'
import type { ExpansionLimit } from './shared/expansion-limit.ts'

/**
 * The deepest verbosity whose display the reader shows, the editor's
 * expandable-hover depth the original reader used. A bound on what the reader
 * shows, not on what a type holds.
 */
export const maximumVerbosity = 3

/** What the compiler's display at one verbosity says to a reader who has the views before it. */
export type Level<View> =
  /** More: a display that is not cut and differs from each of them, by its `key`. */
  | { readonly says: 'more'; readonly view: View; readonly key: string }
  /** No more than the reader has. */
  | { readonly says: 'the same' }
  /** Not known: the compiler cut the display for length, and only a display that is not cut can tell. */
  | { readonly says: 'part' }
  /** Nothing: the compiler has no display here. */
  | { readonly says: 'nothing' }

/**
 * What a reader is expanding, as its levels are read: the compiler's display
 * at one verbosity and length budget, as it compares with the views the
 * reader has (`seen`, their keys). An API definition is read against what its
 * author wrote (`expansionViews`); a name in a source file against the
 * compiler's own first display of it (`nameInspection`).
 */
export type Levels<View> = (verbosity: number, budget: HoverBudget, seen: ReadonlySet<string>) => Promise<Level<View>>

/** The views found past what a reader had, and what is known to follow the last of them. */
export interface Reading<View> {
  readonly views: readonly View[]
  /** Whether a further view may follow: a deeper level says more, or is cut where only its complete display can tell. */
  readonly next: boolean
  /** How many further views compact displays establish, counted as far as the caller asked (`ahead`). A level that is cut establishes none. */
  readonly established: number
  /**
   * Why no view follows the last although a deeper level says more: it is not
   * complete within the complete-view budget (`size`), or it is past
   * `maximumVerbosity` (`depth`).
   */
  readonly limit: ExpansionLimit | null
}

/**
 * The next `count` distinct views of `levels` from verbosity `from`, for a
 * reader who has the views whose keys are `has`, and what follows them.
 *
 * A view the reader asked to see is complete: verbosity 0 is the compact
 * display, asked again at the complete-view budget when the compact one is
 * cut; deeper levels are asked at the complete-view budget. A display still
 * cut there is never a view: the views end before it, with `limit: 'size'`.
 *
 * What follows the last view is read from compact displays, one for each
 * verbosity to `maximumVerbosity` until `ahead` further views are
 * established or a level is cut: the reader has not asked to see those
 * levels, so no complete display is asked on their account. With `count` 0
 * that is all that is asked, at most one compact display for each verbosity
 * the reader shows: whether there is anything to expand to.
 *
 * When a reader has expanded and no level to `maximumVerbosity` says more,
 * the level past it is the evidence for `limit: 'depth'`: it is asked, never
 * shown, and the limit is set only if it does say more. A type that repeats
 * itself to the reader's depth, as one inside itself does, has no limit to
 * report; nor has one whose next level is cut, of which nothing is known.
 *
 * No level is skipped on the compiler's word that nothing deeper differs
 * (`VerbosityDisplay.canIncrease`), nor because two levels in a row were
 * alike. In 226 recorded definitions a level that repeated the one before was
 * never followed by a different one; that is an observation, not a rule of
 * the compiler, and the search is short without it.
 */
export async function readLevels<View>(
  levels: Levels<View>,
  has: Iterable<string>,
  from: number,
  count: number,
  ahead = 1,
): Promise<Reading<View>> {
  const seen = new Set(has)
  const views: View[] = []
  let verbosity = from
  for (; verbosity <= maximumVerbosity && views.length < count; verbosity++) {
    let found = await levels(verbosity, verbosity === 0 ? 'compact' : 'complete', seen)
    if (found.says === 'part' && verbosity === 0) found = await levels(0, 'complete', seen)
    if (found.says === 'part') return { views, next: false, established: 0, limit: 'size' }
    if (found.says === 'nothing') return { views, next: false, established: 0, limit: null }
    if (found.says === 'more') {
      seen.add(found.key)
      views.push(found.view)
    }
  }
  // Count distinct successors using compact displays. A cut leaves the next expansion possible.
  let established = 0
  for (; verbosity <= maximumVerbosity && established < ahead; verbosity++) {
    const found = await levels(verbosity, 'compact', seen)
    if (found.says === 'nothing') break
    if (found.says === 'part') return { views, next: true, established, limit: null }
    if (found.says === 'more') {
      seen.add(found.key)
      established++
    }
  }
  if (established > 0) return { views, next: true, established, limit: null }
  if (count === 0) return { views, next: false, established: 0, limit: null }
  const deeper = await levels(maximumVerbosity + 1, 'compact', seen)
  return { views, next: false, established: 0, limit: deeper.says === 'more' ? 'depth' : null }
}
