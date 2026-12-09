// What a page says about a function or a method with several signatures, read from the pages the
// site renders and the answers a reader's expansion asks for, against the native compiler.
//
// `read` and `Store` are the source of the comparison that found the loss (two overloads with their
// own summary, parameter, return and example, and an implementation that says so of itself). The
// rest are the cases that decide what a signature's documentation is: written once, inherited,
// substituted, replaced, grouped, and written in another file.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { addressedDefinition, definitionAddress } from '../src/declarations.ts'
import { answerQuery } from '../src/reader-answers.ts'
import type { DocumentationSite } from '../src/site.ts'
import type { SourceTree } from '../src/sources.ts'
import { all, attribute, byId, declarationPage, hasClass, hrefs, line, signatures, text, writeProject, type Node, type Project } from './support/rendered-pages.ts'

const index = `
import { Journal } from './base/journal'
export { Journal, type Stamp } from './base/journal'

/** A stored entry. */
export interface Entry {
  /** The lookup key. */
  readonly key: string
  /** The stored text. */
  readonly value: string
}

/**
 * Read one entry by its key.
 * @param key - The exact key to look up.
 * @returns The entry stored under that key.
 * @example
 * \`\`\`ts
 * read('theme')
 * \`\`\`
 */
export function read(key: string): Entry
/**
 * Read several entries, preserving the requested order.
 * @param keys - Keys in the order you want the results.
 * @returns One entry for each requested key, in the same order.
 * @example
 * \`\`\`ts
 * read(['theme', 'locale'])
 * \`\`\`
 */
export function read(keys: readonly string[]): readonly Entry[]
/** Implementation detail: dispatch between the two public calls. */
export function read(request: string | readonly string[]): Entry | readonly Entry[] {
  if (typeof request === 'string') return { key: request, value: '' }
  return request.map(key => ({ key, value: '' }))
}

/**
 * Find an entry, or nothing.
 * @param key - The key to find.
 * @returns The entry, if there is one.
 * @example
 * find('theme')
 */
export function find(key: string): Entry | undefined {
  return key ? { key, value: '' } : undefined
}

/** Read entries from a particular store. */
export class Store {
  /**
   * Read one entry from this store.
   * @param key - The exact key within this store.
   * @returns The matching entry in this store.
   * @example
   * \`\`\`ts
   * new Store().read('theme')
   * \`\`\`
   */
  read(key: string): Entry
  /**
   * Read several entries from this store, in order.
   * @param keys - Store keys in the desired result order.
   * @returns Entries from this store in the requested order.
   * @example
   * \`\`\`ts
   * new Store().read(['theme', 'locale'])
   * \`\`\`
   */
  read(keys: readonly string[]): readonly Entry[]
  /** Implementation detail: forward to the shared reader. */
  read(request: string | readonly string[]): Entry | readonly Entry[] {
    return typeof request === 'string' ? read(request) : read(request)
  }
  /**
   * Forget an entry.
   * @param key - The key to forget.
   */
  forget(key: string): boolean {
    return key.length > 0
  }
}

/** Its override says nothing of its own. */
export class QuietStore extends Store {
  override forget(key: string): boolean {
    return key.length > 1
  }
}

/** Keeps values of one kind under text keys. */
export class Shelf<Value> {
  /**
   * Take the value under a key.
   * @param key - The key to take.
   */
  take(key: string): Value
  /**
   * Take the value under a key, or a fallback.
   * @param key - The key to take.
   * @param fallback - What to return when the key is empty.
   */
  take(key: string, fallback: Value): Value
  take(key: string, fallback?: Value): Value {
    void key
    return fallback as Value
  }
  /** Put a value under a key. */
  put(key: string, value: Value): this {
    void [key, value]
    return this
  }
  /** Change every value. */
  map<Result extends Value>(change: (value: Value) => Result): Shelf<Result> {
    void change
    return new Shelf<Result>()
  }
  /** Whether a value is on this shelf. */
  holds(value: unknown): value is Value {
    return value !== undefined
  }
  /** Close the shelf, when it can be. */
  close?(): void
}

/** A shelf of entries; it writes no method of its own. */
export class EntryShelf extends Shelf<Entry> {}

/** Replaces \`take\` with a contract of its own. */
export class CountingShelf extends Shelf<number> {
  /**
   * Take a count.
   * @param key - What was counted.
   */
  override take(key: string): number {
    void key
    return 0
  }
}

/** Keeps a journal of entries, which is written in another file. */
export class EntryJournal extends Journal<Entry> {}

/**
 * Check a key.
 * @param key - The key to check.
 */
export function check(key: string): boolean
/** Checking never reads a store. */
export function check(key: unknown): boolean {
  return typeof key === 'string'
}

/** Checks keys. */
export class Checker {
  /** Verify one key. */
  verify(key: string): boolean
  /** Every verification is made without reading. */
  verify(key: unknown): boolean {
    return typeof key === 'string'
  }
  /** Reset the checker. */
  reset(): void
  reset(): void {}
}
`

const journal = `
/** When something was recorded. */
export interface Stamp {
  readonly at: number
}

/** Records what happens, in order. */
export class Journal<Item> {
  /** Start a journal. See [the notes](./notes.md). */
  constructor(readonly first?: Item) {}
  /**
   * Record an item. See [the notes](./notes.md).
   * @param item - What happened; see [the notes](./notes.md).
   */
  record(item: Item): Stamp {
    void item
    return { at: 0 }
  }
}
`

const grouped = `
/** Where something was found. */
interface Place {
  readonly line: number
}

/** Finds words in one text. */
class Finder {
  /** Find a word. */
  find(word: string): Place
  /** Find the first of several words. */
  find(words: readonly string[]): Place
  find(words: string | readonly string[]): Place {
    return { line: words.length }
  }
}

/** Locate a word. */
function locate(word: string): Place
/** Locate a word after a line. */
function locate(word: string, after: number): Place
function locate(word: string, after = 0): Place {
  return { line: word.length + after }
}

/** @page Finding */
export { locate, Finder, type Place }
`

let project: Project
let tree: SourceTree
let site: DocumentationSite

before(async () => {
  project = await writeProject('callables', ['src/index.ts', 'src/base/journal.ts', 'src/grouped.ts'], {
    'src/index.ts': index,
    'src/base/journal.ts': journal,
    'src/base/notes.md': '# Notes\n',
    'src/grouped.ts': grouped,
  })
  ;({ tree, site } = project)
})

after(() => project?.close())

const main = (declaration: string) => declarationPage(site, declaration)

test("a function's overloads are each a definition with their own documentation, after what their implementation says of them all", async () => {
  const page = await main('index.read')
  assert.equal(text(all(page.main, (element) => hasClass(element, 'summary'))[0]!), 'Implementation detail: dispatch between the two public calls.')
  const overloads = all(page.main, (element) => hasClass(element, 'overload'))
  assert.deepEqual(
    overloads.map((overload) => all(overload, (element) => element.tagName === 'harness-declaration').map((definition) => [attribute(definition, 'id'), attribute(definition, 'data-declaration')])),
    [[['index-read', 'index.read']], [['index-read-2', 'index.read:2']]],
    'two definitions, each addressed by itself; the implementation is not a third',
  )
  assert.deepEqual(page.declarations, ['index.read', 'index.read:2'], 'each is a definition whose level a reader changes')
  const [one, several] = overloads.map(text)
  assert.equal(
    one,
    `src/index.ts:${line(index, 'export function read(key: string): Entry')} read(key: string): Entry Read one entry by its key. Parameters key: string The exact key to look up. Returns Entry The entry stored under that key. Example TypeScript read('theme')`,
  )
  assert.equal(
    several,
    `src/index.ts:${line(index, 'export function read(keys: readonly string[]): readonly Entry[]')} read(keys: readonly string[]): readonly Entry[] Read several entries, preserving the requested order. Parameters keys: readonly string[] Keys in the order you want the results. Returns readonly Entry[] One entry for each requested key, in the same order. Example TypeScript read(['theme', 'locale'])`,
  )
  assert.doesNotMatch(text(page.main), /string \| readonly string\[\]/, "the implementation's signature is nowhere")
  assert.deepEqual(hrefs(page.outline), ['#index-read', '#index-read-2'])
  assert.equal(text(page.outline), 'read(key) read(keys)')
})

test('a function written once keeps its page: its documentation, its definition, then its parts as sections, now with its example', async () => {
  const page = await main('index.find')
  assert.equal(all(page.main, (element) => hasClass(element, 'overload')).length, 0)
  assert.deepEqual(all(page.main, (element) => element.tagName === 'h2').map(text), ['Parameters', 'Returns', 'Example'])
  assert.equal(
    text(page.main),
    `index find Find an entry, or nothing. src/index.ts:${line(index, 'export function find(')} find(key: string): Entry | undefined Parameters key: string The key to find. Returns Entry | undefined The entry, if there is one. Example TypeScript find('theme')`,
  )
  assert.deepEqual(page.declarations, ['index.find'])
})

test("a method's overloads are each a row with their own documentation; one written once is one row, with the compiler's documentation for it", async () => {
  const page = await main('index.Store')
  const introduction = all(page.main, (element) => hasClass(element, 'member-introduction'))
  assert.deepEqual(introduction.map(text), ['read Implementation detail: forward to the shared reader.'])
  assert.equal(
    text(byId(page.main, 'read')!),
    `read(key: string): Entry Read one entry from this store. Parameters key: string The exact key within this store. Returns The matching entry in this store. Example TypeScript new Store().read('theme') src/index.ts:${line(index, '  read(key: string): Entry')}`,
  )
  assert.equal(
    text(byId(page.main, 'read-2')!),
    `read(keys: readonly string[]): readonly Entry[] Read several entries from this store, in order. Parameters keys: readonly string[] Store keys in the desired result order. Returns Entries from this store in the requested order. Example TypeScript new Store().read(['theme', 'locale']) src/index.ts:${line(index, '  read(keys: readonly string[]): readonly Entry[]')}`,
  )
  assert.equal(text(byId(page.main, 'forget')!), `forget(key: string): boolean Forget an entry. Parameters key: string The key to forget. src/index.ts:${line(index, '  forget(key: string): boolean {')}`)
  assert.deepEqual(signatures(page.main), ['new Store(): Store', 'read', 'read(key: string): Entry', 'read(keys: readonly string[]): readonly Entry[]', 'forget(key: string): boolean'])
  assert.equal(text(page.outline), 'constructor read(key) read(keys) forget')

  // An override that says nothing, of the same call as its base's one signature, is documented by it (test/inherited-documentation.test.ts).
  const quiet = await main('index.QuietStore')
  assert.equal(text(byId(quiet.main, 'forget')!), `override forget(key: string): boolean overrides Store Forget an entry. Parameters key: string The key to forget. src/index.ts:${line(index, '  override forget(')}`)
})

test('one signature with a separate implementation keeps its own summary, apart from what the implementation says', async () => {
  const page = await main('index.check')
  assert.equal(text(all(page.main, (element) => hasClass(element, 'summary'))[0]!), 'Checking never reads a store.')
  assert.deepEqual(all(page.main, (element) => hasClass(element, 'overload')).map(text), [
    `src/index.ts:${line(index, 'export function check(key: string): boolean')} check(key: string): boolean Check a key. Parameters key: string The key to check. Returns boolean`,
  ])
  assert.doesNotMatch(text(page.main), /key: unknown/, "the implementation's signature is nowhere")
  assert.deepEqual(page.declarations, ['index.check'])
  assert.equal(text(page.outline), '', 'one signature is the page itself')

  const checker = await main('index.Checker')
  assert.deepEqual(all(checker.main, (element) => hasClass(element, 'member-introduction')).map(text), ['verify Every verification is made without reading.'])
  assert.equal(text(byId(checker.main, 'verify')!), `verify(key: string): boolean Verify one key. src/index.ts:${line(index, '  verify(key: string): boolean')}`)
  // An implementation that says nothing leaves one signature to read as a method written once.
  assert.equal(text(byId(checker.main, 'reset')!), `reset(): void Reset the checker. src/index.ts:${line(index, '  reset(): void\n  reset')}`)
  assert.deepEqual(signatures(checker.main), ['new Checker(): Checker', 'verify', 'verify(key: string): boolean', 'reset(): void'])
})

test('an inherited method reads as the class that inherits it where a base type parameter was written, and as its author wrote it everywhere else', async () => {
  const own = await main('index.Shelf')
  assert.deepEqual(signatures(own.main).slice(1), [
    'take(key: string): Value',
    'take(key: string, fallback: Value): Value',
    'put(key: string, value: Value): this',
    'map<Result extends Value>(change: (value: Value) => Result): Shelf<Result>',
    'holds(value: unknown): value is Value',
    'close?(): void',
  ])
  const inherited = await main('index.EntryShelf')
  assert.deepEqual(signatures(inherited.main).slice(1), [
    'take(key: string): Entry',
    'take(key: string, fallback: Entry): Entry',
    'put(key: string, value: Entry): this',
    'map<Result extends Entry>(change: (value: Entry) => Result): Shelf<Result>',
    'holds(value: unknown): value is Entry',
    'close?(): void',
  ])
  // Each inherited overload keeps its origin's own words and leads to its own row there.
  assert.equal(
    text(byId(inherited.main, 'take-2')!),
    `take(key: string, fallback: Entry): Entry from Shelf Take the value under a key, or a fallback. Parameters key: string The key to take. fallback: Entry What to return when the key is empty. src/index.ts:${line(index, '  take(key: string, fallback: Value): Value')}`,
  )
  assert.ok(hrefs(byId(inherited.main, 'take')!).includes('index.Shelf.html#take'))
  assert.ok(hrefs(byId(inherited.main, 'take-2')!).includes('index.Shelf.html#take-2'))

  // A class that writes the method is documented by its own contract alone.
  const replaced = await main('index.CountingShelf')
  assert.equal(text(byId(replaced.main, 'take')!), `override take(key: string): number overrides Shelf Take a count. Parameters key: string What was counted. src/index.ts:${line(index, '  override take(')}`)
  assert.equal(byId(replaced.main, 'take-2'), undefined)
  assert.doesNotMatch(text(replaced.main), /fallback/)
})

test('an inherited explicit receiver uses the presenting type while preserving authored and polymorphic receivers', async () => {
  const source = `
export class Box<Value> {
  /** Visit a value.
   * @param value - The value to visit.
   * @returns The visited value.
   */
  visit(this: Box<Value>, value: Value): Value { return value }
  /** Keep the receiver's own type. */
  fluent(this: this): this { return this }
  /** Keep the method's own type parameter. */
  choose<Result>(this: Box<Value>, value: Result): Result { return value }
}
export class StringBox extends Box<string> {}
`
  const project = await writeProject('receiver-substitution', ['src/index.ts'], { 'src/index.ts': source })
  try {
    const compiler = await project.site.compiler()
    const diagnostics = await compiler.use(async (state) => [
      ...await state.program.getSyntacticDiagnostics(),
      ...await state.program.getBindDiagnostics(),
      ...await state.program.getSemanticDiagnostics(),
    ])
    assert.deepEqual(diagnostics, [], 'receiver specimens are valid TypeScript')
    const before = compiler.work.completeHovers
    const base = await declarationPage(project.site, 'index.Box')
    const child = await declarationPage(project.site, 'index.StringBox')
    const signature = (page: typeof base, id: string) => {
      const row = byId(page.main, id)
      assert.ok(row, `${id} row exists`)
      const [shown] = signatures(row)
      assert.ok(shown, `${id} signature exists`)
      return shown
    }
    assert.equal(signature(base, 'visit'), 'visit(this: Box<Value>, value: Value): Value')
    assert.equal(signature(child, 'visit'), 'visit(this: Box<string>, value: string): string')
    assert.equal(signature(base, 'choose'), 'choose<Result>(this: Box<Value>, value: Result): Result')
    assert.equal(signature(child, 'choose'), 'choose<Result>(this: Box<string>, value: Result): Result')
    assert.equal(signature(child, 'fluent'), 'fluent(this: this): this')
    const inherited = byId(child.main, 'visit')!
    assert.match(text(inherited), /Visit a value\./)
    assert.match(text(inherited), /The value to visit\./)
    assert.match(text(inherited), /The visited value\./)
    assert.ok(hrefs(inherited).includes('index.Box.html#visit'), 'inherited documentation links to its author')
    assert.equal(compiler.work.completeHovers, before, 'rendering asks for no complete hovers')
  } finally {
    await project.close()
  }
})

test('expanding one overload asks for its own complete display alone, and it keeps its own invocation', async () => {
  const compiler = await site.compiler()
  for (const [owner, first, second] of [
    ['index.read', 'index.read', 'index.read:2'],
    ['index.Store', 'index.Store#read', 'index.Store#read-2'],
  ] as const) {
    const before = compiler.work.completeHovers
    await main(owner)
    assert.equal(compiler.work.completeHovers, before, 'the compact page asks for no complete displays')

    const several = await site.expansion(second, 1)
    assert.equal(several?.views[0]?.text, 'read(keys: readonly string[]): readonly {\n  readonly key: string\n  readonly value: string\n}[]')
    assert.equal(compiler.work.completeHovers, before + 1, 'one complete display: the overload the reader chose')
    const hovers = compiler.work.hovers
    assert.deepEqual(await site.expansion(second, 1), several)
    assert.equal(compiler.work.hovers, hovers, 'asking again asks the compiler nothing')

    const one = await site.expansion(first, 1)
    assert.equal(one?.views[0]?.text, 'read(key: string): {\n  readonly key: string\n  readonly value: string\n}')
    assert.equal(compiler.work.completeHovers, before + 2)
  }

  // An address names a definition the declaration has, or nothing.
  assert.equal(await site.expansion('index.read:3', 1), undefined)
  assert.equal(await site.expansion('index.Store:2', 1), undefined)
  assert.equal(await site.expansion('index.Store#read-3', 1), undefined)
  assert.equal(definitionAddress('index.read', 0), 'index.read')
  assert.deepEqual(addressedDefinition(definitionAddress('index.read', 1)), { declaration: 'index.read', position: 1 })
})

test('a page prepared again restores an expanded overload by its address', async () => {
  const answer = (await answerQuery(site, tree, 'update', new URL('http://reader/_reader/update'), 'POST', async () =>
    JSON.stringify({ page: 'functions/index.read.html', visible: 'earlier', inspection: 'earlier', declarations: [{ name: 'index.read', level: 0 }, { name: 'index.read:2', level: 1 }] }),
  )).value as { status: string; declarations: { name: string; level: number; restored: boolean; view: { text: string } | null }[] }
  assert.equal(answer.status, 'prepared')
  assert.deepEqual(answer.declarations.map(({ name, level, restored }) => ({ name, level, restored })), [{ name: 'index.read:2', level: 1, restored: true }])
  assert.match(answer.declarations[0]!.view!.text, /^read\(keys: readonly string\[\]\): readonly \{/)
})

test("an inherited signature's prose is read in the file it was written in", async () => {
  const origin = await main('journal.Journal')
  const inherited = await main('index.EntryJournal')
  const notes = (page: { readonly main: Node }, id: string) => hrefs(byId(page.main, id)!).filter((href) => href?.includes('notes'))
  // `./notes.md` is beside the journal, not beside the class that inherits it.
  for (const page of [origin, inherited]) {
    assert.deepEqual(notes(page, 'constructor'), ['../files/src/base/notes.md.html'], `${page.url}: the constructor's summary`)
    assert.deepEqual(notes(page, 'record'), ['../files/src/base/notes.md.html', '../files/src/base/notes.md.html'], `${page.url}: the method's summary and its parameter`)
  }
  assert.equal(signatures(inherited.main).find((signature) => signature.startsWith('record')), 'record(item: Entry): Stamp')
})

test('grouped declarations keep each overload addressable, and an old address carries its rows over', async () => {
  const page = await main('grouped.Finder')
  assert.equal(page.url, 'modules/grouped.Finding.html')
  for (const id of ['grouped-locate', 'grouped-locate-2', 'finder-find', 'finder-find-2', 'finder-constructor']) assert.ok(byId(page.main, id), id)
  assert.deepEqual(page.declarations, ['grouped.locate', 'grouped.locate:2', 'grouped.Finder', 'grouped.Finder#find', 'grouped.Finder#find-2', 'grouped.Place'])
  const moved = (await site.page('classes/grouped.Finder.html')).value
  assert.ok(moved?.kind === 'redirect')
  assert.deepEqual(moved.hashes, { constructor: 'finder-constructor', find: 'finder-find', 'find-2': 'finder-find-2' })
})

test('search finds an overloaded callable by each overload, and says first what its first signature says', async () => {
  const records = (await site.caches.search.get('')).value.records
  const record = (id: string) => records.find((candidate) => candidate.id === id)
  assert.equal(record('symbol:index.read')?.summary, 'Read one entry by its key.')
  assert.equal(record('symbol:index.read')?.text, 'Read one entry by its key. Read several entries, preserving the requested order. Implementation detail: dispatch between the two public calls.')
  assert.equal(record('symbol:index.Store.read')?.text, 'Read one entry from this store. Read several entries from this store, in order. Implementation detail: forward to the shared reader.')
  assert.equal(record('symbol:index.Store.forget')?.text, 'Forget an entry.')
})
