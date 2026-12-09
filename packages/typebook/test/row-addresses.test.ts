// How a row of a declaration is addressed, and that every place a row is named agrees: the row's id,
// the outline, a search result, and the links relationships follow from another declaration's page.
// The grammar is read from `src/row-addresses.ts`; the pages are the site's, against the native compiler.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { constructorAddress, legacyAddresses, legacyMemberAddress, memberAddress, overloadAddress, type AddressedRow } from '../src/row-addresses.ts'
import type { DocumentationSite } from '../src/site.ts'
import { all, attribute, byId, declarationPage, hasClass, hrefs, isElement, text, writeProject, type Element, type Node, type Project } from './support/rendered-pages.ts'

const named = (side: 'instance' | 'static', name: string, position = 0) => memberAddress({ side, name, symbol: false }, position)
const keyed = (side: 'instance' | 'static', name: string, position = 0) => memberAddress({ side, name, symbol: true }, position)

test('a row is addressed by its member alone: its name as written, its signature by its place, a class\'s own member by its side', () => {
  assert.equal(named('instance', 'read'), 'read')
  assert.equal(named('instance', 'read', 1), 'read-2')
  assert.equal(named('static', 'read'), 'static-read')
  assert.equal(named('static', 'read', 2), 'static-read-3')
  assert.equal(keyed('instance', '[Symbol.iterator]'), '[Symbol.iterator]')
  assert.deepEqual([constructorAddress(0), constructorAddress(1)], ['constructor', 'constructor-2'])
  assert.deepEqual([overloadAddress('index-read', 0), overloadAddress('index-read', 1)], ['index-read', 'index-read-2'])
  // A name keeps its case, whatever is listed beside it: names that differ only in case are different addresses.
  assert.deepEqual(['count', 'Count', 'COUNT', 'startsAt'].map((name) => named('instance', name)), ['count', 'Count', 'COUNT', 'startsAt'])
})

test('what would read as another row, or would not survive in a link, is escaped; no two rows share an address', () => {
  assert.equal(named('instance', 'constructor'), '~constructor', 'not the constructor\'s row')
  assert.equal(named('instance', 'Constructor'), 'Constructor', 'another name')
  assert.equal(named('instance', 'read-2'), 'read~-2', 'not the second signature of read')
  assert.equal(named('instance', 'static-run'), '~static-run', 'not the class\'s own run')
  assert.equal(named('instance', '[key]'), '~[key]', 'not the member keyed by the symbol `key`')
  assert.equal(keyed('instance', '[key]'), '[key]')
  assert.equal(named('instance', 'a~b'), 'a~~b', 'not an escape')
  assert.equal(named('static', 'constructor'), 'static-constructor', 'a class\'s own member of that name needs none')
  assert.equal(named('static', 'static-run'), 'static-static-run')
  assert.deepEqual(['two words', '100%', 'a#b', 'say "hi"', 'a<b>', 'a\tb'].map((name) => named('instance', name)), ['two~(20)words', '100~(25)', 'a~(23)b', 'say~(20)~(22)hi~(22)', 'a~(3c)b~(3e)', 'a~(9)b'])

  // Every row these members could have in one declaration, each with two signatures.
  const names = ['', '~()', 'read', 'Read', 'read-2', 'read-', 'read~', 'read~-2', 'read~~-2', 'static-read', '~static-read', 'static-read-2', 'constructor', 'Constructor', 'constructor-2', '~constructor', 'static-', '~', '~~', 'a~b', 'a~~b', '-2', '2', '[key]', '~[key]', '[key]-2', 'a b', 'a~(20)b', 'a%20b', '~(20)', ' ', '%', '#']
  const sides = ['instance', 'static'] as const
  const rows = [
    constructorAddress(0),
    constructorAddress(1),
    ...names.flatMap((name) => sides.flatMap((side) => [0, 1].map((position) => named(side, name, position)))),
    ...['[key]', '[Symbol.iterator]', '[keys.first]'].flatMap((name) => sides.flatMap((side) => [0, 1].map((position) => keyed(side, name, position)))),
  ]
  assert.equal(new Set(rows).size, rows.length, `no two rows share an address: ${rows.filter((row, position) => rows.indexOf(row) !== position).join(', ')}`)
  // An address is a fragment as it stands: a link carries it unchanged, and a browser reads it back as the id.
  for (const row of rows) {
    assert.ok(row.length > 0, 'every row has a nonempty address')
    assert.doesNotMatch(row, /[\s%#"<>`]/, row)
    assert.equal(new URL(`https://reader.test/page.html#${row}`).hash, `#${row}`, row)
  }
})

test('a legacy address is the name in lower case, kept where it names one row and is no row\'s address now', () => {
  /** A member's rows as a page has them: one for a property, one for each signature of a method, the first where the member's one row was. */
  const member = (name: string, { side = 'instance', symbol = false, signatures = 1 }: { side?: 'instance' | 'static'; symbol?: boolean; signatures?: number } = {}): AddressedRow[] =>
    Array.from({ length: signatures }, (_, position) => ({ address: memberAddress({ side, name, symbol }, position), legacy: position === 0 ? legacyMemberAddress({ side, name }) : undefined }))
  const kept = (...rows: readonly AddressedRow[][]) => Object.fromEntries(legacyAddresses(rows.flat()))
  const construction: AddressedRow[] = [{ address: constructorAddress(0), legacy: undefined }]

  assert.deepEqual(kept(member('discoverSkills'), member('run')), { discoverSkills: 'discoverskills' })
  assert.deepEqual(kept(member('parseInput', { signatures: 2 })), { parseInput: 'parseinput' }, 'a method had one row, where its first signature is')
  assert.deepEqual(kept(member('caféValue'), member('[Symbol.iterator]', { symbol: true })), { caféValue: 'cafévalue', '[Symbol.iterator]': '[symbol.iterator]' })
  // The address a row has wins, in either order; two rows that had one address are not told apart.
  assert.deepEqual(kept(member('count'), member('Count')), {})
  assert.deepEqual(kept(member('Title'), member('title')), {})
  assert.deepEqual(kept(member('Count'), member('COUNT'), member('Total')), { Total: 'total' })
  // What an address escapes now was the plain name then, unless that is another row now.
  assert.deepEqual(kept(member('read-2'), member('static-run'), member('two words'), member('100%')), { 'read~-2': 'read-2', '~static-run': 'static-run', 'two~(20)words': 'two words', '100~(25)': '100%' })
  assert.deepEqual(kept(member('read', { signatures: 2 }), member('read-2')), {}, 'the second signature of read')
  assert.deepEqual(kept(member('static-run'), member('run', { side: 'static' })), {}, 'the class\'s own run')
  assert.deepEqual(kept(construction, member('constructor')), {}, 'the constructor')
  // A class's own member had no row, and an empty name's address would be no fragment at all.
  assert.deepEqual(kept(member('Version', { side: 'static' }), member('')), {})
  // On a page with a supporting definition, whose rows are written under its anchor, an address two definitions' rows had names neither.
  const under = (anchor: string, rows: readonly AddressedRow[][]): AddressedRow[] => rows.flat().map(({ address, legacy }) => ({ address: `${anchor}-${address}`, legacy: legacy === undefined ? undefined : `${anchor}-${legacy}` }))
  assert.deepEqual(kept(member('supporting-options-Bar'), member('retryLimit'), under('supporting-options', [member('bAr'), member('retryLimit')])), {
    retryLimit: 'retrylimit',
    'supporting-options-retryLimit': 'supporting-options-retrylimit',
  })
})

const source = `
/** A key of its own. */
export const tag: unique symbol = Symbol('tag')

/** Counts in two cases, with names that read as other rows. */
export class Ledger {
  /** The running count. */
  count: number = 0
  /** The grand total. */
  Count: number = 0
  /** A total nothing else is named like. */
  Total: number = 0
  /**
   * Read one line.
   * @param key - The line's key.
   */
  read(key: string): string
  /** Read several lines. */
  read(keys: readonly string[]): readonly string[]
  read(key: string | readonly string[]): string | readonly string[] { return key }
  /** Not a second signature of read. */
  'read-2': number = 2
  /** The class's own read. */
  static read(): string { return '' }
  /** Not the class's own run. */
  'static-run': number = 1
  /** The class's own run. */
  static run(): void {}
  /** Keyed by the symbol. */
  [tag]: number = 1
  /** A name with the escape in it. */
  'a~b': number = 1
  /** Named as the symbol's key is written. */
  '[tag]': number = 2
  /** A name in two words. */
  'two words': number = 2
  /** A name a link would read as an encoded character. */
  '100%': number = 100
}

/** A property an interface that merges with the class declares. */
export interface Ledger {
  /** What made the ledger. */
  constructor: Function
}

/** Replaces each of them. */
export class SubLedger extends Ledger {
  override count: number = 1
  override Count: number = 2
  override Total: number = 3
  override 'read-2': number = 4
  override 'static-run': number = 5
  override [tag]: number = 6
  override '[tag]': number = 7
  override 'two words': number = 8
  override '100%': number = 9
  static override read(): string { return 'sub' }
  static override run(): void {}
}

/** Inherits each of them. */
export class LeafLedger extends SubLedger {}
`

let project: Project
let site: DocumentationSite

before(async () => {
  project = await writeProject('row-addresses', ['src/index.ts'], { 'src/index.ts': source })
  site = project.site
  const diagnostics = await (await site.compiler()).use(async (state) => {
    const results = await Promise.all([state.program.getSyntacticDiagnostics(), state.program.getBindDiagnostics(), state.program.getSemanticDiagnostics()])
    return results.flat().map(({ code, text }) => ({ code, text }))
  })
  assert.deepEqual(diagnostics, [], 'row-address specimens must be valid TypeScript')
})

after(() => project?.close())

const rowIds = (main: Parameters<typeof all>[0]) => all(main, (element) => element.tagName === 'li' && hasClass(element, 'member') && attribute(element, 'id') !== undefined).map((row) => attribute(row, 'id')!)
const signature = (row: Element) => text(row.childNodes.find((child): child is Element => isElement(child) && hasClass(child, 'member-signature'))!)

test('constructor-only classes give each documented constructor one fragment target', async () => {
  const project = await writeProject('constructor-targets', ['src/index.ts'], { 'src/index.ts': `
    export class Empty {}
    export class Overloaded {
      /** Open by name. */ constructor(value: string)
      /** Open by number. */ constructor(value: number)
      constructor(value: string | number) {}
    }
    export class Protected { protected constructor() {} }
    export class Derived extends Overloaded {}
    export class Private { private constructor() {} }
  ` })
  try {
    for (const [name, anchors] of [
      ['Empty', ['constructor']], ['Overloaded', ['constructor', 'constructor-2']],
      ['Protected', ['constructor']], ['Derived', ['constructor', 'constructor-2']], ['Private', []],
    ] as const) {
      const page = await declarationPage(project.site, `index.${name}`)
      const ids = all(page.main, (element) => attribute(element, 'id') !== undefined).map((element) => attribute(element, 'id'))
      assert.equal(new Set(ids).size, ids.length, `${name} has no duplicate fragment targets`)
      for (const anchor of anchors) {
        const target = byId(page.main, anchor)
        assert.ok(target && hasClass(target, 'member'), `${name}#${anchor} reaches its constructor row`)
        assert.ok(hrefs(page.outline).includes(`#${anchor}`))
      }
      if (!anchors.length) assert.equal(byId(page.main, 'constructor'), undefined)
    }
  } finally { await project.close() }
})

test('each row of a class has its own address, and the outline and search lead to the same rows', async () => {
  const page = await declarationPage(site, 'index.Ledger')
  const ids = rowIds(page.main)
  assert.equal(new Set(ids).size, ids.length, 'no id is given twice')
  const rows = Object.fromEntries(ids.map((id) => [id, signature(byId(page.main, id)!)]))
  assert.deepEqual(rows, {
    constructor: 'new Ledger(): Ledger',
    count: 'count: number',
    Count: 'Count: number',
    Total: 'Total: number',
    '~constructor': 'constructor: Function',
    'read~-2': "'read-2': number",
    '~static-run': "'static-run': number",
    'a~~b': "'a~b': number",
    '[tag]': '[tag]: number',
    '~[tag]': "'[tag]': number",
    'two~(20)words': "'two words': number",
    '100~(25)': "'100%': number",
    read: 'read(key: string): string',
    'read-2': 'read(keys: readonly string[]): readonly string[]',
    'static-read': 'static read(): string',
    'static-run': 'static run(): void',
  })

  // Links carry an address as it stands.
  const outline = hrefs(page.outline).map((href) => href!.slice(1))
  assert.deepEqual([...outline].sort(), [...ids].sort(), 'the outline names each row once, by its address')

  const records = (await site.caches.search.get('')).value.records.filter((record) => 'owner' in record && record.owner === 'index.Ledger')
  const destinations = records.map((record) => record.destination.url.split('#')[1]!)
  assert.ok(destinations.every((anchor) => ids.includes(anchor)), `every result leads to a row: ${destinations.join(', ')}`)
  assert.equal(new Set(records.map((record) => record.id)).size, records.length, 'no two results are one record')
  // A method is one result, at its first signature; a constructor nobody documented has none.
  assert.deepEqual([...destinations].sort(), ids.filter((id) => id !== 'constructor' && id !== 'read-2').sort())
})

/** The legacy addresses a page answers to: each named anchor in a row, by the row's id. */
function legacyNames(main: Node): Record<string, string> {
  const names: Record<string, string> = {}
  for (const row of all(main, (element) => element.tagName === 'li' && hasClass(element, 'member') && attribute(element, 'id') !== undefined))
    for (const anchor of row.childNodes) if (isElement(anchor) && anchor.tagName === 'a' && attribute(anchor, 'name') !== undefined) names[attribute(anchor, 'name')!] = attribute(row, 'id')!
  return names
}

test('a page answers to a legacy address as a name in its row, and never where the address is a row\'s id', async () => {
  for (const declaration of ['index.Ledger', 'index.SubLedger']) {
    const page = await declarationPage(site, declaration)
    // `count`, `read-2`, `static-run`, `[tag]` and `constructor` are rows of their own now; the class's own `read` and `run` never had another address.
    assert.deepEqual(legacyNames(page.main), { total: 'Total', 'a~b': 'a~~b', 'two words': 'two~(20)words', '100%': '100~(25)' }, declaration)
    const named = all(page.main, (element) => element.tagName === 'a' && attribute(element, 'name') !== undefined).map((anchor) => attribute(anchor, 'name')!)
    assert.equal(named.length, 4, `${declaration}: every name is in a row, once`)
    for (const name of named) assert.equal(byId(page.main, name), undefined, `${declaration}: ${name} is no element's id`)
  }
})

test('a relationship leads to the row the related member has where it is listed, computed from that member alone', async () => {
  const page = await declarationPage(site, 'index.SubLedger')
  const leads = (view: { readonly main: Parameters<typeof all>[0] }, id: string) => hrefs(all(byId(view.main, id)!, (element) => attribute(element, 'data-relationship') !== undefined && attribute(element, 'data-relationship') !== 'documentation')[0]!)
  for (const id of ['count', 'Count', 'Total', 'read~-2', '~static-run', '[tag]', '~[tag]', 'two~(20)words', '100~(25)', 'static-read', 'static-run'])
    assert.deepEqual(leads(page, id), [`index.Ledger.html#${id}`], `SubLedger's ${id} overrides Ledger's`)
  // An inherited signature leads to its own place among its origin's.
  assert.deepEqual(leads(page, 'read-2'), ['index.Ledger.html#read-2'])

  // A class that inherits them leads to the class that wrote each, by the address it has there.
  const leaf = await declarationPage(site, 'index.LeafLedger')
  for (const id of ['count', 'Count', 'read~-2', '[tag]', '~[tag]', '100~(25)', 'static-run']) assert.deepEqual(leads(leaf, id), [`index.SubLedger.html#${id}`])
  assert.deepEqual(leads(leaf, '~constructor'), ['index.Ledger.html#~constructor'])
  const documentation = all(byId(leaf.main, 'static-run')!, (element) => attribute(element, 'data-relationship') === 'documentation')
  assert.equal(documentation.length, 1, 'method origin and documentation origin remain distinct')
  assert.deepEqual(hrefs(documentation[0]!), ['index.Ledger.html#static-run'])

  // Every link to a row names an id of the page it leads to.
  for (const [declaration, view] of [['index.SubLedger', page], ['index.LeafLedger', leaf]] as const) {
    for (const href of hrefs(view.main).filter((link) => link?.includes('#'))) {
      const [target, anchor] = href!.split('#') as [string, string]
      const destination = target === 'index.SubLedger.html' ? 'index.SubLedger' : target === 'index.Ledger.html' ? 'index.Ledger' : undefined
      if (!destination) continue
      assert.ok(byId((await declarationPage(site, destination)).main, anchor), `${declaration}: ${href} names a row of ${destination}`)
    }
  }
})
