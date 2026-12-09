// Independent fixtures for the availability and truthful expansion-limits contract.
// `receiptSpecimenSource` reproduces the original Receipt/trace specimen verbatim from
// `receipt-review/specimen/src/index.ts`. `availabilityAdditionsSource` adds focused,
// strict-valid TypeScript controls with zero collisions against `browser-tests/fixture/src/index.ts`.

/** Exact verbatim Receipt / trace specimen from receipt-review/specimen/src/index.ts. */
export const receiptSpecimenSource = `/**
 * Parcels and the couriers who deliver them.
 *
 * @packageDocumentation
 * @title Parcels
 * @category Library
 */

/** A part of the country a courier covers. */
export interface Region {
  readonly code: string
  readonly name: string
}

/** Where a city is. */
export interface City {
  readonly name: string
  readonly region: Region
}

/** Where a parcel goes. */
export interface Address {
  readonly street: string
  readonly city: City
}

/** Something to deliver. */
export interface Parcel {
  readonly id: string
  readonly destination: Address
}

/** What a courier hands back once a parcel is delivered. */
export type Receipt = Readonly<{ parcel: Parcel; signedBy: string }>

/**
 * Trace one parcel by its id.
 * @param id - The id printed on the parcel.
 * @returns The receipt its courier handed back.
 * @example
 * \`\`\`ts
 * trace('p-1')
 * \`\`\`
 */
export function trace(id: string): Receipt
/**
 * Trace several parcels at once.
 * @param ids - The ids to look for, as they were asked.
 * @returns One receipt for each id.
 * @example
 * \`\`\`ts
 * trace(['p-1', 'p-2'])
 * \`\`\`
 */
export function trace(ids: readonly string[]): readonly Receipt[]
/** Both calls read the same ledger. */
export function trace(ids: string | readonly string[]): Receipt | readonly Receipt[] {
  const receipt = (id: string): Receipt => ({ parcel: { id, destination: { street: '', city: { name: '', region: { code: '', name: '' } } } }, signedBy: '' })
  return typeof ids === 'string' ? receipt(ids) : ids.map(receipt)
}

`

const wideFieldLines = Array.from(
  { length: 600 },
  (_, index) => `  readonly field${String(index).padStart(3, '0')}: string`,
).join('\n')

const oversizedSlots = Array.from(
  { length: 80 },
  (_, index) => `'slot${String(index).padStart(2, '0')}'`,
).join(' | ')

const oversizedChoices = Array.from(
  { length: 25 },
  (_, index) => `'choice${String(index).padStart(2, '0')}-${'x'.repeat(100)}'`,
).join(' | ')

/**
 * Focused behavioral controls shared by Node and Browser suites.
 * Designed to append cleanly to `receiptSpecimenSource` OR `browser-tests/fixture/src/index.ts`
 * without symbol collisions and with zero strict TypeScript diagnostics.
 */
export const availabilityAdditionsSource = `

/** DECOY-PARCEL-MARKER: Distinct wrong-destination control for retained Parcel link checks. */
export interface ParcelDecoy {
  readonly decoyCode: string
}

/**
 * Dispatch a receipt by id alone.
 * @param id - Parcel identifier.
 */
export function dispatchReceipt(id: string): Receipt
/**
 * Dispatch a receipt for a parcel, keeping a linked Parcel parameter across return expansion.
 * @param parcel - The parcel being dispatched.
 * @param note - Courier note.
 */
export function dispatchReceipt(parcel: Parcel, note: string): Receipt
/** Both dispatch calls return a Receipt. */
export function dispatchReceipt(input: string | Parcel, note = ''): Receipt {
  void note
  if (typeof input === 'string') throw new Error(input)
  return { parcel: input, signedBy: note }
}

/** Template literal evaluation produces useful detail even with no identifier change. */
export function slug(): \`\${'a' | 'b'}-x\` {
  throw new Error('fixture')
}

/** keyof evaluation produces literal key union detail. */
export function keysOf(): keyof { a: 1; b: 2 } {
  throw new Error('fixture')
}

/** Indexed access on a tuple evaluates to a literal union. */
export function oneOf(): [1, 2][number] {
  throw new Error('fixture')
}

/** Conditional type evaluates to its selected branch. */
export function chosen(): 1 extends number ? 'yes' : 'no' {
  throw new Error('fixture')
}

/** The evaluated branch also starts the authored conditional; it is useful detail, not a bare header. */
export function choose(): 'yes' extends string ? 'yes' : 'no' {
  throw new Error('fixture')
}

/** Computed string literal containing a space. */
export function spacedLiteral(): \`\${'a'} \${'b'}\` {
  throw new Error('fixture')
}

/** Computed string literal containing a semicolon. */
export function semicolonLiteral(): \`\${'a'};\${'b'}\` {
  throw new Error('fixture')
}

/** Computed string literal containing a comma. */
export function commaLiteral(): \`\${'a'},\${'b'}\` {
  throw new Error('fixture')
}

/** Computed type preserving grouped optional callback union. */
export function computedGroupedCallback(): 1 extends number
  ? { readonly onDeliver?: (() => void) | undefined }
  : { readonly onDeliver?: () => void | undefined } {
  throw new Error('fixture')
}

/** Computed type preserving required-with-undefined distinct from optional property. */
export function computedRequiredUndefined(): 1 extends number
  ? { readonly note: string | undefined }
  : { readonly note?: string } {
  throw new Error('fixture')
}

/** Formatting-only negative control: quote style and literal-union reordering only. */
export function statusOf(id: string): 'open' | 'closed' {
  void id
  throw new Error('fixture')
}

/** Formatting-only negative control with spaces, semicolons, and commas inside literals. */
export function punctUnion(): 'a b' | 'a;b' | 'a,b' {
  throw new Error('fixture')
}

/** Formatting-only negative control: inline object type with only separator/layout differences. */
export function plainInlineRegion(): { readonly code: string; readonly name: string } {
  throw new Error('fixture')
}

/** Plain primitive negative control. */
export function plainText(id: string): string {
  return id
}

/** Interface wrapping Receipt; returning it triggers a false-negative flag at verbosity 1. */
export interface Envelope {
  readonly receipt: Receipt
  readonly sealed: boolean
}

/** Later false-negative control: verbosity 1 reports canIncrease=false before Receipt unfolds. */
export function openEnvelope(id: string): Envelope {
  throw new Error(id)
}

/** Type alias wrapping Envelope; also hits a false-negative flag at verbosity 1. */
export type Crate = { readonly envelope: Envelope }

/** Short recursive type whose hover uses cycle ellipsis (\`Readonly<...>\`, ~89 chars). */
export type Tree = Readonly<{ label: string; children: readonly Tree[] }>

/** Short recursive return: must never be reported as too large for the budget. */
export function tree(): Tree {
  throw new Error('fixture')
}

/** Wide alias (> 12k compact budget, < 192k complete budget): compact-truncated, complete-fittable. */
export type WideRecord = Readonly<{
${wideFieldLines}
}>

/** Returns WideRecord: compact discovery is truncated; complete expansion succeeds on demand. */
export function wideRecord(): WideRecord {
  throw new Error('fixture')
}

type OversizedSlot = ${oversizedSlots}
type OversizedChoice = ${oversizedChoices}

/** Exceeds the 192k complete-view budget when expanded; must end with a truthful size limit. */
export type OversizedMapped = { readonly [K in OversizedSlot]: OversizedChoice }

/** Nested chain deeper than the reader verbosity cap to verify truthful depth limit wording. */
export interface Deep5 { readonly leaf: string }
export interface Deep4 { readonly next: Deep5 }
export interface Deep3 { readonly next: Deep4 }
export interface Deep2 { readonly next: Deep3 }
export interface Deep1 { readonly next: Deep2 }
export interface Deep0 { readonly next: Deep1 }

/** Function returning a chain deeper than the reader depth bound. */
export function deepChain(): Deep0 {
  throw new Error('fixture')
}
`

/** Complete standalone source for Node contract tests. */
export const availabilityFixtureSource = `${receiptSpecimenSource}${availabilityAdditionsSource}`

/** A wide recursive alias: compact level 1 has numeric omissions and a recursive children ellipsis. */
export const recursiveWideSource = `export type Rec600 = Readonly<{
${Array.from({ length: 600 }, (_, index) => `  r${String(index).padStart(4, '0')}: string`).join('\n')}
  children: readonly Rec600[]
}>
`
