/**
 * Why a reading level is the last one offered although the compiler has a deeper
 * one: the next is not complete within the reader's complete-view budget, or it
 * is past the deepest verbosity the reader asks for.
 */
export type ExpansionLimit = 'size' | 'depth'

/** What the reader says under the last level about the one it does not offer. */
export function expansionLimitText(limit: ExpansionLimit): string {
  return limit === 'size' ? 'The next level is too large to show completely.' : 'Expanded as far as the reader shows.'
}
