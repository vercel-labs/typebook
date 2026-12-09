// Whose words a method's documentation is where its own declaration says nothing, or where more than
// one declaration documents it, read from the pages the site renders against the native compiler.
//
// `SimpleOverride` and `CombinedOverride` are the source of the comparison that set the policy: one
// documented signature replaced by the same call, and two documented overloads replaced by one
// signature with other parameter names. The rest decide which documented declarations explain a
// method on a page (its origins), when one of them reads as the method's own, and in which file
// their links are read: how far up, through which clauses, for which calls, in either order.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { DocumentationSite } from '../src/site.ts'
import { declarationRecords } from '../src/search-catalog.ts'
import { all, attribute, byId, declarationPage, hasClass, hrefs, isElement, line, signatures, text, writeProject, type Element, type Node, type Project } from './support/rendered-pages.ts'

const store = `
/** A saved entry. */
export interface Entry {
  readonly key: string
  readonly value: string
}

/** A store written in another directory, whose prose links to a file beside it. */
export class NotedStore {
  /**
   * Read a noted entry. See [the notes](./notes.md).
   * @param key - The noted key; see [the notes](./notes.md).
   * @returns The noted entry; see [the notes](./notes.md).
   * @example
   * noted.read('theme')
   */
  read(key: string): Entry {
    return { key, value: 'noted' }
  }

  /**
   * Find one noted entry. See [the notes](./notes.md).
   * @param key - The key that must exist.
   */
  find(key: string): Entry
  /**
   * Find a noted entry, or a fallback. See [the notes](./notes.md).
   * @param key - The key to look for.
   * @param fallback - Returned when nothing matches.
   */
  find(key: string, fallback: Entry): Entry
  /** Every find reads [the notes](./notes.md) once. */
  find(key: string, fallback?: Entry): Entry {
    return fallback ?? { key, value: 'noted' }
  }
}
`

const index = `
import { NotedStore, type Entry } from './base/store'
export { NotedStore, type Entry } from './base/store'

/** A store with one documented method signature. */
export class SimpleStore {
  /** Read a saved entry. Throws when the key is absent.
   * @param key The saved entry's key.
   * @returns The saved entry.
   * @example
   * store.read('theme')
   */
  read(key: string): Entry { return { key, value: 'saved' } }
}

/** Reimplements read without adding a comment. */
export class SimpleOverride extends SimpleStore {
  override read(key: string): Entry { return super.read(key) /* simple */ }
}

/** Overrides the override, again without a comment. */
export class DeeperOverride extends SimpleOverride {
  override read(key: string): Entry { return super.read(key) /* deeper */ }
}

/** Inherits the undocumented override without writing it. */
export class SimpleBranch extends SimpleOverride {}

/** Renames the parameter of the one signature it replaces. */
export class RenamedOverride extends SimpleStore {
  override read(name: string): Entry { return super.read(name) }
}

/** Documents its override in its own words. */
export class SpokenOverride extends SimpleStore {
  /** Read from the spoken store, which never throws. */
  override read(key: string): Entry { return super.read(key) /* spoken */ }
}

/** Says only what its parameter is. */
export class PartlySpokenOverride extends SimpleStore {
  /** @param key The spoken key. */
  override read(key: string): Entry { return super.read(key) /* partly */ }
}

/** Only marks its override. */
export class MarkedOverride extends SimpleStore {
  /** @override */
  override read(key: string): Entry { return super.read(key) /* marked */ }
}

/** A store with separately documented lookup calls. */
export class LookupStore {
  /** Read an existing entry. Throws when the key is absent.
   * @param key The key that must exist.
   * @returns The existing entry.
   * @example
   * store.lookup('theme')
   */
  lookup(key: string): Entry
  /** Read an entry, using the fallback when the key is absent.
   * @param key The key to look for.
   * @param fallback The entry to return when no key matches.
   * @returns The saved entry or the supplied fallback.
   * @example
   * store.lookup('theme', defaultEntry)
   */
  lookup(key: string, fallback: Entry): Entry
  lookup(key: string, fallback?: Entry): Entry { return fallback ?? { key, value: 'saved' } }
}

/** Replaces both lookup overloads with one optional-argument signature. */
export class CombinedOverride extends LookupStore {
  override lookup(ownKey: string, ownFallback?: Entry): Entry {
    return ownFallback ? super.lookup(ownKey, ownFallback) : super.lookup(ownKey)
  }
}

/** Inherits the combined override without writing it. */
export class CombinedBranch extends CombinedOverride {}

/** Writes both lookup overloads again, without a comment on either. */
export class RedeclaredLookup extends LookupStore {
  override lookup(key: string): Entry /* again */
  override lookup(key: string, fallback: Entry): Entry /* again */
  override lookup(key: string, fallback?: Entry): Entry {
    return fallback ? super.lookup(key, fallback) : super.lookup(key)
  }
}

/** Keeps values of one kind under text keys. */
export class Shelf<Value> {
  /**
   * Put a value under a key.
   * @param key - The key to fill.
   * @param value - What to keep there.
   * @returns The shelf, for chaining.
   */
  put(key: string, value: Value): this {
    void [key, value]
    return this
  }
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
  /** Taking removes the value from the shelf. */
  take(key: string, fallback?: Value): Value {
    void key
    return fallback as Value
  }
}

/** A shelf of counts that replaces both methods without a comment. */
export class CountShelf extends Shelf<number> {
  override put(key: string, value: number): this { return super.put(key, value) }
  override take(key: string, fallback = 0): number { return super.take(key, fallback) }
}

/** What a reporter does. */
export interface Reporter {
  /**
   * Report a line.
   * @param line - The text to report.
   * @returns Whether it was written.
   */
  report(line: string): boolean
}

/** Implements the contract without a comment. */
export class QuietReporter implements Reporter {
  report(line: string): boolean { return line.length > 0 }
}

/** Writes a method of the interface it extends again, without a comment. */
export interface LoudReporter extends Reporter {
  report(line: string): boolean /* loud */
}

/** Something to run. */
export abstract class Task {
  /**
   * Run the task.
   * @param input - What to run it on.
   * @returns What it produced.
   */
  abstract run(input: string): string
}

/** Implements the abstract method without a comment. */
export class EchoTask extends Task {
  run(input: string): string { return input }
}

/** Checks keys. */
export class Checker {
  /**
   * Verify one key.
   * @param key - The key to verify.
   */
  verify(key: string): boolean
  /** Every verification is made without reading. */
  verify(key: unknown): boolean { return typeof key === 'string' }
}

/** Replaces the verification without a comment. */
export class StrictChecker extends Checker {
  override verify(key: string): boolean { return super.verify(key) && key.length > 0 }
}

/** Replaces methods documented in another directory; here, \`./notes.md\` is [another document](./notes.md). */
export class LocalStore extends NotedStore {
  override read(key: string): Entry { return super.read(key) /* local */ }
  override find(ownKey: string, ownFallback?: Entry): Entry {
    return ownFallback ? super.find(ownKey, ownFallback) : super.find(ownKey)
  }
}

/** A list of counts with its own text form. */
export class Tally extends Array<number> {
  override toString(): string { return String(this.length) }
}

function Stamped<Base extends new (...values: any[]) => object>(base: Base) {
  return class extends base {
    /**
     * Stamp a value.
     * @param value - What to stamp.
     */
    stamp(value: string): string { return value }
  }
}

/** Replaces a method of a class that has no name. */
export class StampedStore extends Stamped(SimpleStore) {
  override stamp(value: string): string { return super.stamp(value) /* stamped */ }
}

/** Accepts more than the signature it replaces, under the same parameter name, without a comment. */
export class BroadOverride extends SimpleStore {
  override read(key: string | number): Entry { return super.read(String(key)) /* broad */ }
}

/** Makes the parameter optional, under the same name, without a comment. */
export class OptionalOverride extends SimpleStore {
  override read(key?: string): Entry { return super.read(key ?? '') /* optional */ }
}

/** Counts what passes. */
export interface Counter {
  /**
   * Count some more.
   * @param amount - How many to count.
   */
  tick(amount: number): void
}

/** Keeps the time. */
export interface Clock {
  /**
   * Move the clock on.
   * @param amount - How many seconds to add.
   */
  tick(amount: number): void
}

/** Extends both, the counter first, and writes the method again without a comment. */
export interface CounterClock extends Counter, Clock {
  tick(amount: number): void /* counter first */
}

/** Extends both, the clock first, and writes the method again without a comment. */
export interface ClockCounter extends Clock, Counter {
  tick(amount: number): void /* clock first */
}

/** Extends both, the counter first, and writes nothing. */
export interface PlainCounterClock extends Counter, Clock {}

/** Extends both, the clock first, and writes nothing. */
export interface PlainClockCounter extends Clock, Counter {}

/** Where a diamond begins. */
export interface Signal {
  /**
   * Send the signal.
   * @param code - What to send.
   */
  send(code: number): void
}

/** One way to the signal. */
export interface LeftSignal extends Signal {}

/** Another way to the signal. */
export interface RightSignal extends Signal {}

/** Reaches the signal both ways and writes the method again without a comment. */
export interface DiamondSignal extends LeftSignal, RightSignal {
  send(code: number): void /* diamond */
}

/** Promises both ways to the signal, without a comment. */
export class DiamondSender implements LeftSignal, RightSignal {
  send(code: number): void { void code /* sender */ }
}

/** Opens what is shut. */
export interface Opener {
  /** Let it go. */
  release(): void
}

/** Shuts what is open. */
export interface Closer {
  /** Let it go. */
  release(): void
}

/** Promises both, whose words for the method happen to be the same. */
export class Latch implements Opener, Closer {
  release(): void { /* latch */ }
}

/** A worker whose method has no comment. */
export class SilentWorker {
  work(job: string): boolean { return job.length > 0 /* silent */ }
}

/** A worker whose method has one. */
export class NotedWorker {
  /**
   * Work through a job by hand.
   * @param job - The job in hand.
   */
  work(job: string): boolean { return job.length > 0 /* noted */ }
}

/** What a worker promises. */
export interface WorkContract {
  /**
   * Do one job.
   * @param job - The job to do.
   * @returns Whether it was done.
   */
  work(job: string): boolean
}

/** Names the contract and inherits the method that fulfils it. */
export class ContractedWorker extends SilentWorker implements WorkContract {}

/** Names the contract and inherits a method that its author documented. */
export class ContractedNotedWorker extends NotedWorker implements WorkContract {}

/** Inherits from the class that names the contract. */
export class ApprenticeWorker extends ContractedWorker {}

/** Fulfils the contract with its own words. */
export class OutspokenWorker implements WorkContract {
  /** Refuse every job. */
  work(job: string): boolean { return job.length < 0 /* outspoken */ }
}

/** A registry with documented members of its own. */
export class Registry {
  /**
   * Open the shared registry.
   * @param name - What to call it.
   */
  static open(name: string): Registry { void name; return new Registry() }
  /** Close the shared registry. */
  static close(): void { /* registry */ }
  /** How many registries are open. */
  static count(): number { return 0 }
}

/** Replaces two of them without a comment, one with another return, and inherits the third. */
export class LocalRegistry extends Registry {
  static override open(name: string): LocalRegistry { void name; return new LocalRegistry() }
  static override close(): void { /* local registry */ }
}

/** Holds things of one kind. */
export interface Holder<Thing> {
  /**
   * Hold a thing.
   * @param thing - What to hold.
   */
  hold(thing: Thing): void
}

/** Holds text. */
export interface TextHolder extends Holder<string> {}

/** Holds text or counts. */
export interface MixedHolder extends Holder<string | number> {}

/** Promises both, the text holder first, and holds only text. */
export class TextFirstHolder implements TextHolder, MixedHolder {
  hold(thing: string): void { void thing /* text first */ }
}

/** Promises both, the mixed holder first, and holds only text. */
export class MixedFirstHolder implements MixedHolder, TextHolder {
  hold(thing: string): void { void thing /* mixed first */ }
}

/** Promises the text holder alone. */
export class OnlyTextHolder implements TextHolder {
  hold(thing: string): void { void thing /* only text */ }
}

/** Collects anything. */
export class LooseCollector {
  /**
   * Collect some values.
   * @param values - Whatever is to be collected.
   */
  collect(values: any[]): void { void values }
}

/** Collects text, which the compiler lets stand for anything. */
export class TextCollector extends LooseCollector {
  override collect(values: string[]): void { void values /* text collector */ }
}
`

const files = {
  'src/index.ts': index,
  'src/base/store.ts': store,
  'src/base/notes.md': '# Parent notes\n\nWritten beside the parent store.\n',
  'src/notes.md': '# Child notes\n\nA different document, written beside the child.\n',
}
const entryPoints = ['src/index.ts', 'src/base/store.ts']

let project: Project
let site: DocumentationSite

before(async () => {
  project = await writeProject('inherited-documentation', entryPoints, files)
  site = project.site
})

after(() => project?.close())

const main = (declaration: string) => declarationPage(site, declaration)
const children = (element: Element, matches: (child: Element) => boolean) => element.childNodes.filter((child): child is Element => isElement(child) && matches(child))
/** The summary a row says as its own: the prose directly under its signature. */
const ownProse = (row: Element) => children(row, (child) => hasClass(child, 'prose')).map(text)
/** The origins' rows a row shows under "Documentation from …". */
const attributedRows = (row: Node) => all(row, (element) => element.tagName === 'ul' && hasClass(element, 'inherited-documentation')).flatMap((list) => children(list, (child) => child.tagName === 'li'))
const notes = (node: Node) => hrefs(node).filter((href) => href?.includes('notes'))

const simpleDocumentation = "Read a saved entry. Throws when the key is absent. Parameters key: string The saved entry's key. Returns The saved entry. Example TypeScript store.read('theme')"
const lookupOne = (source: number) =>
  `lookup(key: string): Entry from LookupStore Read an existing entry. Throws when the key is absent. Parameters key: string The key that must exist. Returns The existing entry. Example TypeScript store.lookup('theme') src/index.ts:${source}`
const lookupTwo = (source: number) =>
  `lookup(key: string, fallback: Entry): Entry from LookupStore Read an entry, using the fallback when the key is absent. Parameters key: string The key to look for. fallback: Entry The entry to return when no key matches. Returns The saved entry or the supplied fallback. Example TypeScript store.lookup('theme', defaultEntry) src/index.ts:${source}`
const lookupLines = [line(index, '  lookup(key: string): Entry\n  /** Read an entry'), line(index, '  lookup(key: string, fallback: Entry): Entry\n  lookup(key: string, fallback?')] as const

test('an override of the same call that says nothing is documented by the one signature it replaces: summary, parameter, return and example', async () => {
  const page = await main('index.SimpleOverride')
  const row = byId(page.main, 'read')!
  assert.equal(text(row), `override read(key: string): Entry overrides SimpleStore ${simpleDocumentation} src/index.ts:${line(index, '/* simple */')}`)
  assert.equal(attributedRows(row).length, 0, 'it reads as its own: nothing is attributed')
  // The base's own page says the same of the signature it wrote.
  const base = await main('index.SimpleStore')
  assert.equal(text(byId(base.main, 'read')!), `read(key: string): Entry ${simpleDocumentation} src/index.ts:${line(index, "  read(key: string): Entry { return { key, value: 'saved' } }")}`)
})

test('the documentation is found however many silent declarations up, and is the same on a class that inherits the silent override', async () => {
  const deeper = await main('index.DeeperOverride')
  // The row names what it replaces, and where the documentation it reads as its own was written.
  assert.equal(text(byId(deeper.main, 'read')!), `override read(key: string): Entry overrides SimpleOverride · documentation from SimpleStore ${simpleDocumentation} src/index.ts:${line(index, '/* deeper */')}`)
  assert.ok(hrefs(byId(deeper.main, 'read')!).includes('index.SimpleOverride.html#read'), 'the relationship still names what it replaces')
  assert.ok(hrefs(byId(deeper.main, 'read')!).includes('index.SimpleStore.html#read'), 'and the documentation leads to its author')

  const branch = await main('index.SimpleBranch')
  assert.equal(text(byId(branch.main, 'read')!), `override read(key: string): Entry from SimpleOverride · documentation from SimpleStore ${simpleDocumentation} src/index.ts:${line(index, '/* simple */')}`)
})

test('one signature that replaces several keeps its own signature, and each parent overload explains itself under its own', async () => {
  const page = await main('index.CombinedOverride')
  const row = byId(page.main, 'lookup')!
  assert.equal(text(children(row, (child) => hasClass(child, 'member-signature'))[0]!), 'override lookup(ownKey: string, ownFallback?: Entry): Entry')
  assert.deepEqual(ownProse(row), [], 'nothing a parent wrote is said as this signature\'s own')
  assert.deepEqual(all(row, (element) => hasClass(element, 'member-part')).map(text)[0], 'Documentation from LookupStore')
  const [one, two, ...others] = attributedRows(row)
  assert.equal(others.length, 0)
  assert.equal(text(one!), lookupOne(lookupLines[0]))
  assert.equal(text(two!), lookupTwo(lookupLines[1]))
  // Each leads to its own overload on the parent's page, and is no row of this page.
  assert.ok(hrefs(one!).includes('index.LookupStore.html#lookup') && !hrefs(one!).includes('index.LookupStore.html#lookup-2'))
  assert.ok(hrefs(two!).includes('index.LookupStore.html#lookup-2'))
  assert.deepEqual(attributedRows(row).map((nested) => attribute(nested, 'id')), [undefined, undefined])
  assert.equal(byId(page.main, 'lookup-2'), undefined)
  assert.equal(text(page.outline), 'constructor lookup')
  // The row ends with where the override itself is written.
  assert.match(text(row), new RegExp(`src/index\\.ts:${lookupLines[1]} src/index\\.ts:${line(index, '  override lookup(ownKey')}$`))

  // A class that inherits the override shows the same, from the class that wrote it.
  const branch = byId((await main('index.CombinedBranch')).main, 'lookup')!
  assert.equal(text(children(branch, (child) => hasClass(child, 'member-relationships'))[0]!), 'from CombinedOverride')
  assert.deepEqual(attributedRows(branch).map(text), [lookupOne(lookupLines[0]), lookupTwo(lookupLines[1])])
})

test('where no signature is certainly the same call, the parent\'s documentation is told as the parent\'s', async () => {
  // A renamed parameter: `@param key` is not said of `name`.
  const renamed = byId((await main('index.RenamedOverride')).main, 'read')!
  assert.deepEqual(ownProse(renamed), [])
  assert.deepEqual(attributedRows(renamed).map(text), [`read(key: string): Entry from SimpleStore ${simpleDocumentation} src/index.ts:${line(index, "  read(key: string): Entry { return { key, value: 'saved' } }")}`])

  // Several signatures written again: what the parent says of its overloads introduces them; none is paired by position.
  const page = await main('index.RedeclaredLookup')
  assert.deepEqual(signatures(page.main), [
    'new RedeclaredLookup(): RedeclaredLookup',
    'lookup',
    'lookup(key: string): Entry',
    'lookup(key: string, fallback: Entry): Entry',
    'override lookup(key: string): Entry',
    'override lookup(key: string, fallback: Entry): Entry',
  ])
  const introduction = all(page.main, (element) => hasClass(element, 'member-introduction'))[0]!
  assert.deepEqual(attributedRows(introduction).map(text), [lookupOne(lookupLines[0]), lookupTwo(lookupLines[1])])
  assert.equal(text(byId(page.main, 'lookup')!), `override lookup(key: string): Entry overrides LookupStore src/index.ts:${line(index, '  override lookup(key: string): Entry /* again */')}`)
  assert.equal(text(byId(page.main, 'lookup-2')!), `override lookup(key: string, fallback: Entry): Entry overrides LookupStore src/index.ts:${line(index, '  override lookup(key: string, fallback: Entry): Entry /* again */')}`)
})

test('an override that says something is documented by that alone; one that only marks itself says nothing', async () => {
  const spoken = byId((await main('index.SpokenOverride')).main, 'read')!
  assert.equal(text(spoken), `override read(key: string): Entry overrides SimpleStore Read from the spoken store, which never throws. src/index.ts:${line(index, '/* spoken */')}`)
  const partly = byId((await main('index.PartlySpokenOverride')).main, 'read')!
  assert.equal(text(partly), `override read(key: string): Entry overrides SimpleStore Parameters key: string The spoken key. src/index.ts:${line(index, '/* partly */')}`)
  const marked = byId((await main('index.MarkedOverride')).main, 'read')!
  assert.equal(text(marked), `override read(key: string): Entry overrides SimpleStore ${simpleDocumentation} src/index.ts:${line(index, '/* marked */')}`)
})

test('a generic base documents the same call in the override\'s own types, and its overloads as it wrote them', async () => {
  const page = await main('index.CountShelf')
  assert.equal(
    text(byId(page.main, 'put')!),
    `override put(key: string, value: number): this overrides Shelf Put a value under a key. Parameters key: string The key to fill. value: number What to keep there. Returns The shelf, for chaining. src/index.ts:${line(index, '  override put(')}`,
  )
  const take = byId(page.main, 'take')!
  assert.equal(text(children(take, (child) => hasClass(child, 'member-signature'))[0]!), 'override take(key: string, fallback = 0): number')
  assert.deepEqual(ownProse(take), [])
  // What the base's implementation says of both is told first, apart from either overload.
  assert.deepEqual(attributedRows(take).map(text), [
    'take from Shelf Taking removes the value from the shelf.',
    `take(key: string): Value from Shelf Take the value under a key. Parameters key: string The key to take. src/index.ts:${line(index, '  take(key: string): Value')}`,
    `take(key: string, fallback: Value): Value from Shelf Take the value under a key, or a fallback. Parameters key: string The key to take. fallback: Value What to return when the key is empty. src/index.ts:${line(index, '  take(key: string, fallback: Value): Value')}`,
  ])
  assert.deepEqual(hrefs(take).filter((href) => href?.startsWith('index.Shelf.html')), ['index.Shelf.html#take', 'index.Shelf.html#take', 'index.Shelf.html#take', 'index.Shelf.html#take-2'])
})

test('one public signature and what its implementation says stay apart on the override too', async () => {
  const page = await main('index.StrictChecker')
  assert.deepEqual(all(page.main, (element) => hasClass(element, 'member-introduction')).map(text), ['verify Every verification is made without reading.'])
  assert.equal(text(byId(page.main, 'verify')!), `override verify(key: string): boolean overrides Checker Verify one key. Parameters key: string The key to verify. src/index.ts:${line(index, '  override verify(')}`)
})

test('one documented origin of the same call is adopted through any clause: an abstract method, an interface\'s base, a contract', async () => {
  const task = byId((await main('index.EchoTask')).main, 'run')!
  assert.equal(text(task), `run(input: string): string implements Task Run the task. Parameters input: string What to run it on. Returns What it produced. src/index.ts:${line(index, '  run(input: string): string { return input }')}`)
  const loud = byId((await main('index.LoudReporter')).main, 'report')!
  assert.equal(text(loud), `report(line: string): boolean redeclares Reporter Report a line. Parameters line: string The text to report. Returns Whether it was written. src/index.ts:${line(index, '/* loud */')}`)
  // A contract the class names in `implements` explains the method that fulfils it.
  const quiet = byId((await main('index.QuietReporter')).main, 'report')!
  assert.equal(text(quiet), `report(line: string): boolean implements Reporter Report a line. Parameters line: string The text to report. Returns Whether it was written. src/index.ts:${line(index, '  report(line: string): boolean { return line.length > 0 }')}`)
  assert.equal(attributedRows(quiet).length, 0)
})

test('inherited prose is read in the file its author wrote it in, where the same relative address is another document beside the override', async () => {
  const page = await main('index.LocalStore')
  // The class's own summary links beside itself; what it inherits links beside the parent.
  assert.deepEqual(notes(all(page.main, (element) => hasClass(element, 'summary'))[0]!), ['../files/src/notes.md.html'])
  const read = byId(page.main, 'read')!
  assert.equal(text(read), `override read(key: string): Entry overrides NotedStore Read a noted entry. See the notes. Parameters key: string The noted key; see the notes. Returns The noted entry; see the notes. Example TypeScript noted.read('theme') src/index.ts:${line(index, '/* local */')}`)
  assert.deepEqual(notes(read), ['../files/src/base/notes.md.html', '../files/src/base/notes.md.html', '../files/src/base/notes.md.html'], 'summary, parameter and return')
  const find = byId(page.main, 'find')!
  assert.deepEqual(attributedRows(find).map((row) => text(row).replace(/ Parameters .*$/, '')), [
    'find from NotedStore Every find reads the notes once.',
    'find(key: string): Entry from NotedStore Find one noted entry. See the notes.',
    'find(key: string, fallback: Entry): Entry from NotedStore Find a noted entry, or a fallback. See the notes.',
  ])
  assert.deepEqual(notes(find), ['../files/src/base/notes.md.html', '../files/src/base/notes.md.html', '../files/src/base/notes.md.html'], 'the introduction and each overload')
  // An attributed signature's source line is the parent's.
  assert.ok(hrefs(find).includes(`../files/src/base/store.ts.html#L${line(store, '  find(key: string): Entry\n')}`))

  // Both addresses are real pages, with different documents: a link read beside the override would have succeeded, wrongly.
  const document = async (url: string) => {
    const answer = (await site.page(url)).value
    assert.ok(answer?.kind === 'page' && answer.found, `${url} is a page`)
    return answer.main
  }
  assert.match(await document('files/src/base/notes.md.html'), /Written beside the parent store\./)
  assert.match(await document('files/src/notes.md.html'), /A different document, written beside the child\./)
  assert.doesNotMatch(await document('files/src/notes.md.html'), /Written beside the parent store\./)
})

test('a method the standard library documents still speaks for an override of the same call', async () => {
  const row = byId((await main('index.Tally')).main, 'toString')!
  assert.equal(text(row), `override toString(): string overrides Array Returns a string representation of an array. src/index.ts:${line(index, '  override toString(')}`)
})

test('an ancestor without a name a reader could follow still speaks for the same call', async () => {
  const row = byId((await main('index.StampedStore')).main, 'stamp')!
  assert.equal(text(row), `override stamp(value: string): string Stamp a value. Parameters value: string What to stamp. src/index.ts:${line(index, '/* stamped */')}`)
})

/** Each block of attributed documentation a row shows: its heading, how the method relates to the origin, and the origin's rows. */
const attributedBlocks = (row: Node) =>
  all(row, (element) => element.tagName === 'ul' && hasClass(element, 'inherited-documentation')).map((list) => ({
    route: attribute(list, 'data-route'),
    rows: children(list, (child) => child.tagName === 'li').map(text),
    links: hrefs(list),
  }))
const partLabels = (row: Node) => all(row, (element) => hasClass(element, 'member-part')).map(text)

test('the same parameter name is not the same call: a broadened or an optional parameter keeps the parent\'s documentation the parent\'s', async () => {
  const written = `read(key: string): Entry from SimpleStore ${simpleDocumentation} src/index.ts:${line(index, "  read(key: string): Entry { return { key, value: 'saved' } }")}`
  for (const [declaration, signature] of [
    ['index.BroadOverride', 'override read(key: string | number): Entry'],
    ['index.OptionalOverride', 'override read(key?: string): Entry'],
  ] as const) {
    const row = byId((await main(declaration)).main, 'read')!
    assert.equal(text(children(row, (child) => hasClass(child, 'member-signature'))[0]!), signature, 'the call is the override\'s own')
    assert.deepEqual(ownProse(row), [], `${declaration}: nothing the parent wrote is said of another call`)
    assert.deepEqual(attributedBlocks(row).map(({ route, rows }) => ({ route, rows })), [{ route: 'extends', rows: [written] }])
    assert.deepEqual(partLabels(row), ['Documentation from SimpleStore', 'Parameters', 'Returns', 'Example'], 'the parts are the parent\'s, under its heading')
  }
  // The exact override beside them still adopts.
  assert.deepEqual(attributedBlocks(byId((await main('index.SimpleOverride')).main, 'read')!), [])
})

test('two documented bases are both shown, each as its own, whichever the clause names first', async () => {
  const counter = `tick(amount: number): void from Counter Count some more. Parameters amount: number How many to count. src/index.ts:${line(index, '  tick(amount: number): void\n}\n\n/** Keeps the time. */')}`
  const clock = `tick(amount: number): void from Clock Move the clock on. Parameters amount: number How many seconds to add. src/index.ts:${line(index, '  tick(amount: number): void\n}\n\n/** Extends both, the counter first, and writes the method again')}`
  for (const [declaration, order] of [
    ['index.CounterClock', [counter, clock]],
    ['index.ClockCounter', [clock, counter]],
    // The compiler gives an interface that writes nothing the first base's member: neither is the method's own here either.
    ['index.PlainCounterClock', [counter, clock]],
    ['index.PlainClockCounter', [clock, counter]],
  ] as const) {
    const row = byId((await main(declaration)).main, 'tick')!
    assert.deepEqual(ownProse(row), [], `${declaration}: neither base's words are the method's own`)
    const blocks = attributedBlocks(row)
    assert.deepEqual(blocks.map(({ route }) => route), ['extends', 'extends'], declaration)
    assert.deepEqual(blocks.map(({ rows }) => rows), order.map((origin) => [origin]), `${declaration}: both, in the order its clause names them`)
    assert.ok(blocks.every(({ links }, position) => links.includes(order[position] === counter ? 'index.Counter.html#tick' : 'index.Clock.html#tick')), 'each leads to its own interface')
  }
  // Each base's own page says only its own.
  assert.equal(text(byId((await main('index.Counter')).main, 'tick')!), counter.replace(' from Counter', ''))
})

test('one declaration reached twice is one origin, and is adopted; two declarations with the same words are two', async () => {
  const documentation = 'Send the signal. Parameters code: number What to send.'
  const diamond = byId((await main('index.DiamondSignal')).main, 'send')!
  assert.equal(text(diamond), `send(code: number): void redeclares Signal ${documentation} src/index.ts:${line(index, '/* diamond */')}`)
  const sender = byId((await main('index.DiamondSender')).main, 'send')!
  assert.equal(text(sender), `send(code: number): void implements LeftSignal, RightSignal · documentation from Signal ${documentation} src/index.ts:${line(index, '/* sender */')}`)
  assert.deepEqual([attributedBlocks(diamond), attributedBlocks(sender)], [[], []])

  const latch = byId((await main('index.Latch')).main, 'release')!
  assert.deepEqual(ownProse(latch), [])
  assert.deepEqual(attributedBlocks(latch).map(({ route, rows }) => ({ route, rows: rows.map((row) => row.replace(/ src\/index\.ts:\d+$/, '')) })), [
    { route: 'implements', rows: ['release(): void from Opener Let it go.'] },
    { route: 'implements', rows: ['release(): void from Closer Let it go.'] },
  ])
  assert.deepEqual(partLabels(latch), ['Documentation from Opener', 'Documentation from Closer'])
  // Two declarations, not one text shown twice: each block is written on its own interface's line and leads to that interface's method.
  const written = [line(index, '  release(): void\n}\n\n/** Shuts what is open. */'), line(index, '  release(): void\n}\n\n/** Promises both, whose words')]
  assert.deepEqual(attributedBlocks(latch).map(({ rows }) => rows.map((row) => /src\/index\.ts:(\d+)$/.exec(row)?.[1])), written.map((at) => [String(at)]))
  const leads = attributedBlocks(latch).map(({ links }) => links.filter((href) => href?.endsWith('release')))
  assert.match(leads[0]!.join(' '), /^\S*Opener\S*release$/)
  assert.match(leads[1]!.join(' '), /^\S*Closer\S*release$/)
})

test('a contract the presenting class names explains a method the class inherits, on its own page and not on the page of the class that wrote it', async () => {
  const contract = 'Do one job. Parameters job: string The job to do. Returns Whether it was done.'
  const silent = line(index, '/* silent */')
  // The class that wrote the method names no contract: nothing documents it there.
  assert.equal(text(byId((await main('index.SilentWorker')).main, 'work')!), `work(job: string): boolean src/index.ts:${silent}`)
  // The subclass names one: its page reads the contract's words as the method's.
  const contracted = byId((await main('index.ContractedWorker')).main, 'work')!
  assert.equal(text(contracted), `work(job: string): boolean from SilentWorker · implements WorkContract ${contract} src/index.ts:${silent}`)
  // A class that inherits from the one that names the contract inherits its explanation with the method, and a way to its author.
  const apprentice = byId((await main('index.ApprenticeWorker')).main, 'work')!
  assert.equal(text(apprentice), `work(job: string): boolean from SilentWorker · documentation from WorkContract ${contract} src/index.ts:${silent}`)
  assert.ok(hrefs(apprentice).some((href) => href?.endsWith('index.WorkContract.html#work')), 'the contract is reached from the row')

  // A method its author documented and a contract are two origins: neither is chosen.
  const noted = line(index, '/* noted */')
  const both = byId((await main('index.ContractedNotedWorker')).main, 'work')!
  assert.equal(text(children(both, (child) => hasClass(child, 'member-relationships'))[0]!), 'from NotedWorker · implements WorkContract')
  assert.deepEqual(ownProse(both), [])
  assert.deepEqual(attributedBlocks(both).map(({ route, rows }) => ({ route, rows })), [
    { route: 'extends', rows: [`work(job: string): boolean from NotedWorker Work through a job by hand. Parameters job: string The job in hand. src/index.ts:${noted}`] },
    { route: 'implements', rows: [`work(job: string): boolean from WorkContract ${contract} src/index.ts:${line(index, '  work(job: string): boolean\n}')}`] },
  ])
  // What the inherited declaration says is shown as its author's only: the row has no summary and no parts of its own.
  assert.deepEqual(all(both, (element) => element.tagName === 'h3' && hasClass(element, 'member-part')).map(text), ['Documentation from NotedWorker', 'Documentation from WorkContract'])
  // Its author's page is as it was.
  assert.equal(text(byId((await main('index.NotedWorker')).main, 'work')!), `work(job: string): boolean Work through a job by hand. Parameters job: string The job in hand. src/index.ts:${noted}`)
  // A method that fulfils the contract in its own words keeps them, alone.
  assert.equal(text(byId((await main('index.OutspokenWorker')).main, 'work')!), `work(job: string): boolean implements WorkContract Refuse every job. src/index.ts:${line(index, '/* outspoken */')}`)
})

test('a class\'s own methods are documented through the class it extends: adopted, attributed and inherited on the static side', async () => {
  const page = await main('index.LocalRegistry')
  const close = byId(page.main, 'static-close')!
  assert.equal(text(close), `static override close(): void overrides Registry Close the shared registry. src/index.ts:${line(index, '/* local registry */')}`)
  // Another return is another call.
  const open = byId(page.main, 'static-open')!
  assert.deepEqual(ownProse(open), [])
  assert.deepEqual(attributedBlocks(open).map(({ route, rows }) => ({ route, rows })), [
    { route: 'extends', rows: [`static open(name: string): Registry from Registry Open the shared registry. Parameters name: string What to call it. src/index.ts:${line(index, '  static open(name: string): Registry')}`] },
  ])
  assert.ok(attributedBlocks(open)[0]!.links.includes('index.Registry.html#static-open'), 'the origin is a row of the static side')
  assert.equal(text(byId(page.main, 'static-count')!), `static count(): number from Registry How many registries are open. src/index.ts:${line(index, '  static count(): number')}`)
})

test('one origin reached with different type arguments is adopted only if every way shows the same call, whichever clause is first', async () => {
  const origin = `hold(thing: Thing): void from Holder Hold a thing. Parameters thing: Thing What to hold. src/index.ts:${line(index, '  hold(thing: Thing): void')}`
  // `hold(thing: string)` is the text holder's call and not the mixed holder's: one explanation, shown once, as its author's.
  for (const declaration of ['index.TextFirstHolder', 'index.MixedFirstHolder']) {
    const row = byId((await main(declaration)).main, 'hold')!
    assert.deepEqual(ownProse(row), [], declaration)
    assert.deepEqual(attributedBlocks(row).map(({ route, rows }) => ({ route, rows })), [{ route: 'implements', rows: [origin] }], `${declaration}: the same in either order`)
  }
  // Promised alone, the text holder's call is the method's, and its documentation reads as the method's.
  assert.equal(
    text(byId((await main('index.OnlyTextHolder')).main, 'hold')!),
    `hold(thing: string): void implements TextHolder · documentation from Holder Hold a thing. Parameters thing: string What to hold. src/index.ts:${line(index, '/* only text */')}`,
  )
})

test('types that are only assignable to each other are not the same call: `any` inside a type keeps the documentation its author\'s', async () => {
  const row = byId((await main('index.TextCollector')).main, 'collect')!
  assert.deepEqual(ownProse(row), [])
  assert.deepEqual(attributedBlocks(row).map(({ rows }) => rows), [
    [`collect(values: any[]): void from LooseCollector Collect some values. Parameters values: any[] Whatever is to be collected. src/index.ts:${line(index, '  collect(values: any[]): void')}`],
  ])
})

test('search renders each piece of a method\'s prose where it was written, as its page does', async () => {
  const model = (await site.caches.declaration.get('index.LocalStore')).value
  const home = (await site.caches.homes.get('')).value.homes['index.LocalStore']!
  const rendered: { readonly markdown: string; readonly file: string | undefined }[] = []
  const records = await declarationRecords(model, home, async (markdown, context) => {
    rendered.push({ markdown, file: context?.file })
    return `<p>${markdown}</p>`
  }, true)
  // The class's own summary is read in its own file; the method's adopted summary in the file of the class that wrote it.
  assert.deepEqual(rendered.filter(({ markdown }) => markdown.includes('notes')).map(({ markdown, file }) => [markdown.split('.')[0], file]), [
    ['Replaces methods documented in another directory; here, `', 'src/index.ts'],
    ['Read a noted entry', 'src/base/store.ts'],
  ])
  assert.equal(records.find((record) => record.id === 'symbol:index.LocalStore.read')?.summary, 'Read a noted entry. See [the notes](./notes.md).')
  // What `find` only attributes is not rendered as LocalStore's at all.
  assert.ok(!rendered.some(({ markdown }) => markdown.includes('Find one noted entry')))
})

test('search finds an undocumented override by the documentation it adopts, and never by documentation it only attributes', async () => {
  const records = (await site.caches.search.get('')).value.records
  const record = (id: string) => records.find((candidate) => candidate.id === id)
  assert.equal(record('symbol:index.SimpleOverride.read')?.summary, 'Read a saved entry. Throws when the key is absent.')
  assert.equal(record('symbol:index.CombinedOverride.lookup')?.text, '')
  assert.equal(record('symbol:index.ContractedWorker.work')?.summary, 'Do one job.')
  assert.equal(record('symbol:index.ApprenticeWorker.work')?.summary, 'Do one job.')
  assert.equal(record('symbol:index.ContractedNotedWorker.work')?.text, '')
  assert.equal(record('symbol:index.LocalRegistry.static-close')?.summary, 'Close the shared registry.')
})

test('reading what an ancestor says asks for no further display and models no other declaration', async () => {
  const fresh = await writeProject('inherited-documentation-demand', entryPoints, files)
  try {
    const compiler = await fresh.site.compiler()
    const page = await declarationPage(fresh.site, 'index.CombinedOverride')
    assert.equal(attributedRows(page.main).length, 2)
    assert.equal(fresh.site.caches.declaration.work.computed, 1, 'only the declaration the page presents is modelled; its parent is read, not modelled')
    assert.equal(compiler.work.completeHovers, 0, 'no complete display is asked until a reader expands')
    const hovers = compiler.work.hovers
    await declarationPage(fresh.site, 'index.CombinedOverride')
    assert.equal(compiler.work.hovers, hovers, 'asking again asks the compiler nothing')
    await declarationPage(fresh.site, 'index.LookupStore')
    assert.equal(fresh.site.caches.declaration.work.computed, 2, "the parent's page is what models the parent")
    // The class's own definition still unfolds where a reader asks.
    assert.ok(await fresh.site.expansion('index.CombinedOverride', 1))
    assert.ok(compiler.work.completeHovers > 0)
  } finally {
    await fresh.close()
  }
})

test('merged and inherited comments keep the imports from each declaration that supplied prose', async () => {
  const fixture = await writeProject('symbol-link-authors', ['src/store.ts', 'src/ledger.ts', 'src/directory.ts', 'src/mail.ts'], {
    'src/ledger.ts': 'export interface Entry { readonly id: number }',
    'src/mail.ts': 'export interface Entry { readonly address: string }',
    'src/directory.ts': 'export interface Entry { readonly path: string }\nexport interface Missing { readonly published: true }',
    'src/store.ts': `import type { Entry as Local } from './ledger'
      import type { Left } from './left'
      import type { Right } from './right'
      import type * as directory from './hidden'
      /** Keeps a {@link Local | ledger entry}. */
      export interface Store { first: string }
      export class Base {
        /** A {@link Local | saved entry}. */
        value = 1
      }
      export class Child extends Base { override value = 2 }
      export interface Redeclared extends Left, Right { value: string }
      export interface Inherited extends Left, Right {}
      /** The published name {@link ledger.Entry | by module name} is also valid. */
      export class ByModule {}
      /** The private {@link directory.Entry | internal entry} and the missing
       * {@link directory.Missing | missing entry} cannot be published links. */
      export class Internal {}`,
    'src/extend.ts': `import type { Entry as Local } from './directory'
      import './store'
      declare module './store' {
        /** Also keeps a {@link Local | directory entry}. */
        interface Store { second: number }
      }`,
    'src/hidden.ts': 'export interface Entry { readonly secret: string }',
    ...Object.fromEntries([['left', 'Left', 'directory'], ['right', 'Right', 'mail']].map(([file, name, target]) => [
      `src/${file}.ts`, `import type { Entry as Local } from './${target}'
        export interface ${name} {
          /** See {@link Local | the contract entry}. */
          value: string
        }`,
    ])),
  })
  try {
    const links = (node: Node) => all(node, (element) => element.tagName === 'a').map((link) => [text(link), attribute(link, 'href')])
    const merged = await declarationPage(fixture.site, 'store.Store')
    assert.deepEqual(links(merged.main).filter(([label]) => label === 'ledger entry' || label === 'directory entry'), [
      ['ledger entry', 'ledger.Entry.html'],
      ['directory entry', 'directory.Entry.html'],
    ])
    const inherited = byId((await declarationPage(fixture.site, 'store.Child')).main, 'value')!
    assert.deepEqual(links(inherited).filter(([label]) => label === 'saved entry'), [['saved entry', '../interfaces/ledger.Entry.html']])
    const redeclared = byId((await declarationPage(fixture.site, 'store.Redeclared')).main, 'value')!
    assert.match(text(redeclared), /See the contract entry/)
    assert.deepEqual(links(redeclared).filter(([label]) => label === 'the contract entry'), [], 'the same words from different authors do not identify a destination')
    const inheritedFromLeft = byId((await declarationPage(fixture.site, 'store.Inherited')).main, 'value')!
    assert.match(text(inheritedFromLeft), /from Left/)
    assert.deepEqual(links(inheritedFromLeft).filter(([label]) => label === 'the contract entry'), [['the contract entry', 'directory.Entry.html']])
    const qualified = (await declarationPage(fixture.site, 'store.ByModule')).main
    assert.deepEqual(links(qualified).filter(([label]) => label === 'by module name'), [['by module name', '../interfaces/ledger.Entry.html']])
    const internal = (await declarationPage(fixture.site, 'store.Internal')).main
    assert.deepEqual(all(internal, (element) => attribute(element, 'data-destination') === 'unresolved').map(text), ['internal entry', 'missing entry'])
  } finally {
    await fixture.close()
  }
})
