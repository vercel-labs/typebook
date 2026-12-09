import type { MemberSide } from './heritage.ts'

/**
 * A member as its row is addressed: the side of its declaration it is on,
 * and its key. A member keyed by a name (`read`, `'kebab-op'`, `0`) has that
 * name. One keyed by a symbol has the key as its author wrote it,
 * `[Symbol.iterator]` or `[key]`: the compiler's own name for a symbol is an
 * id that changes with the order things are checked in.
 */
export interface RowMember {
  readonly side: MemberSide
  readonly name: string
  /** The member is keyed by a symbol, and `name` is that key as written. */
  readonly symbol: boolean
}

/**
 * How a row of a declaration is addressed within it: a constructor, a
 * property, or one signature of a method. A page's ids, its outline, search
 * results, redirects and the links relationships follow all take a row's
 * address from here, so a row has one address wherever it is named.
 *
 * ```text
 * constructor      a class's first constructor
 * constructor-2    its second, in overload order
 * read             the instance member `read`, or its first signature
 * read-2           its second signature
 * static-read      the class's own `read`
 * static-read-2    that method's second signature
 * startsAt         a name is addressed as its author wrote it
 * ```
 *
 * An address is the member's own: nothing about the members listed beside
 * it enters, so adding a member renames no row, and a link to a row of
 * another declaration needs only the member it leads to. Names that differ
 * only in case (`count`, `Count`) are different addresses, because a name
 * keeps its case.
 *
 * Whatever could be read as another row, or as something else than a
 * fragment of a URL, is escaped with `~`:
 *
 * | A member                              | Its address    | Otherwise read as                 |
 * | ------------------------------------- | -------------- | --------------------------------- |
 * | `constructor`, of the instances       | `~constructor` | the constructor's row             |
 * | `read-2`                              | `read~-2`      | the second signature of `read`    |
 * | `static-run`, of the instances        | `~static-run`  | the class's own `run`             |
 * | `'[key]'`, a name                     | `~[key]`       | the member keyed by `key`         |
 * | `''`, an empty name                  | `~()`          | an absent fragment                |
 * | `a~b`                                 | `a~~b`         | an escape                         |
 * | `'two words'`, `'100%'`               | `two~(20)words`, `100~(25)` | a fragment that ends early, or an encoded character |
 *
 * Each escape begins with `~` and another character that no other escape
 * follows it with, so an address is read back in one way only.
 *
 * Not covered: two members keyed by different symbols that their authors
 * wrote with the same text (`[key]` in two modules) have one address; and an
 * address is one row's among its declaration's rows, not among every id a
 * page has.
 */
export function memberAddress(member: RowMember, position = 0): string {
  let written = member.name.replace(unsafe, (character) => (character === '~' ? '~~' : `~(${character.codePointAt(0)!.toString(16)})`)).replace(/-(\d+)$/, '~-$1')
  if (written === '') written = '~()'
  const reserved = member.side === 'instance' && (written === 'constructor' || written.startsWith('static-'))
  if (reserved || (!member.symbol && written.startsWith('['))) written = `~${written}`
  return overloadAddress(member.side === 'static' ? `static-${written}` : written, position)
}

/**
 * What an address escapes character by character: its own escape; what ends
 * or splits a fragment where it is written in a link (white space, `#`);
 * what a URL reads as an encoded character (`%`); and what the URL standard
 * has a browser encode in a fragment, which would then no longer be the id.
 */
const unsafe = /[~%#"<>`\s\u0000-\u001f\u007f]/gu

/** A constructor's address within its class: `constructor`, then `constructor-2`, … in overload order. */
export function constructorAddress(position: number): string {
  return overloadAddress('constructor', position)
}

/**
 * The address of the signature at `position` among its callable's: the
 * callable's own for the first, then `-2`, `-3`, … in overload order. A
 * function's signatures, which are definitions with ids of their own
 * (`index-read`, `index-read-2`), count the same way.
 */
export function overloadAddress(address: string, position: number): string {
  return position === 0 ? address : `${address}-${position + 1}`
}

/**
 * A row, as far as addresses go: the address it has, and its legacy address
 * (`legacyMemberAddress`); undefined for a row that never had one.
 */
export interface AddressedRow {
  readonly address: string
  readonly legacy: string | undefined
}

/**
 * A member's legacy address: the address its row had on the pages published
 * before an address kept the case of its member's name. It is the name in
 * lower case, and nothing more. Links that say it are still followed
 * (`legacyAddresses`).
 *
 * That grammar had no escapes, one row for a method, and rows for instance
 * members only. A class's own member had no row then, and so has no legacy
 * address; neither has a constructor, or a method's signature after its first.
 */
export function legacyMemberAddress(member: { readonly side: MemberSide; readonly name: string }): string | undefined {
  return member.side === 'instance' ? member.name.toLowerCase() : undefined
}

/**
 * The legacy addresses that still say which row is meant, each by the
 * address that row has now. `rows` are all the rows of one page: a
 * declaration's alone, or those of every definition a page presents, as the
 * page writes their addresses.
 *
 * A legacy address is kept when it names one row and nothing else:
 *
 * - it is no row's address now, its own row's included. `count` is the
 *   member `count`, whatever `Count` was once called, and `read-2` is the
 *   second signature of `read`. A name already in lower case has the address
 *   it always had.
 * - no other row had it too. `Count` and `COUNT` were both `count`, and a
 *   link that says `count` does not say which.
 *
 * No compatibility alias is emitted for an ambiguous or already-current address.
 */
export function legacyAddresses(rows: readonly AddressedRow[]): ReadonlyMap<string, string> {
  const now = new Set(rows.map((row) => row.address))
  const had = new Map<string, string[]>()
  for (const { address, legacy } of rows) if (legacy !== undefined) had.set(legacy, [...(had.get(legacy) ?? []), address])
  const kept = new Map<string, string>()
  // An empty fragment is the top of a page, never a row.
  for (const [legacy, [address, ...others]] of had) if (address !== undefined && !others.length && legacy !== '' && !now.has(legacy)) kept.set(address, legacy)
  return kept
}
