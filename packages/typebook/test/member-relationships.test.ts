// What a member's row says about the types its declaration extends and implements, read from
// the pages the site renders: the compiler states the relationships and the page links them.
//
// The first project is the source the earlier engine's relationship test used
// (typedoc/layout.test.ts at f6e961c, ContractA to Overridden), unchanged. The second holds that
// test's other cases, the ones that decide what a relationship is not, and the class side: the
// static members a class has and inherits, which relate only to the static side of its base.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path/posix'
import { after, before, test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

const base = mkdtempSync(path.join(tmpdir(), 'typebook-relationships-'))
const sites: DocumentationSite[] = []
let highlighter: CodeHighlighter
/** The accepted specimen. */
let specimen: DocumentationSite
/** The second project, which the tests after the specimen's read. */
let site: DocumentationSite

before(async () => {
  highlighter = await CodeHighlighter.create()
  specimen = project('specimen', { 'src/index.ts': accepted })
  site = project('cases', { 'src/index.ts': cases + classSides, 'src/remote.ts': 'export interface Remote { ping(): void }\n' })
})

after(async () => {
  await Promise.all(sites.map((site) => site.close()))
  rmSync(base, { recursive: true, force: true })
})

/** A reader over a project of these source files, with `src/index.ts` its one entry point. */
function project(name: string, files: Readonly<Record<string, string>>): DocumentationSite {
  const root = path.join(base, name)
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n')
  for (const [file, text] of Object.entries(files)) write(file, text)
  const site = new DocumentationSite(new SourceTree(root), highlighter)
  sites.push(site)
  return site
}

interface Row {
  /** The relationship line as a reader reads it; empty when the row has none. */
  readonly text: string
  /** Each linked type, with the page and anchor its link leads to. */
  readonly links: readonly { readonly type: string; readonly page: string; readonly anchor: string | undefined }[]
}

async function main(site: DocumentationSite, url: string): Promise<string> {
  const page = (await site.page(url)).value
  assert.ok(page?.kind === 'page' && page.found, `${url} is a page`)
  return page.main
}

/**
 * The member's row where the site presents its declaration: its own page, or its definition on another's.
 * `member` is the row's address there: `run`, or `static-run` for the class's own `run`.
 */
async function memberItem(site: DocumentationSite, declaration: string, member: string): Promise<{ readonly page: string; readonly item: string } | undefined> {
  const home = (await site.caches.homes.get('')).value.homes[`index.${declaration}`]
  assert.ok(home, `${declaration} has a home`)
  const id = home.anchor ? `${home.anchor}-${member}` : member
  const item = new RegExp(`<li id="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" class="member">(.*?)</li>`, 's').exec(await main(site, home.page))?.[1]
  return item === undefined ? undefined : { page: home.page, item }
}

/** Markup as a reader reads it. */
function shown(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

/** The member as its row writes it; undefined when the declaration has no such row. */
async function signature(site: DocumentationSite, declaration: string, member: string): Promise<string | undefined> {
  const found = await memberItem(site, declaration, member)
  const code = found && /<code class="member-signature highlighted">(.*?)<\/code>/s.exec(found.item)?.[1]
  return code === undefined ? undefined : shown(code)
}

async function row(site: DocumentationSite, declaration: string, member: string): Promise<Row | undefined> {
  const found = await memberItem(site, declaration, member)
  if (found === undefined) return undefined
  const line = /<p class="member-relationships">(.*?)<\/p>/s.exec(found.item)?.[1] ?? ''
  const links = [...line.matchAll(/<a href="([^"]+)"><code>([^<]+)<\/code><\/a>/g)].map(([, href, type]) => {
    const [target, anchor] = href!.split('#')
    return { type: type!, page: target ? path.join(path.dirname(found.page), target) : found.page, anchor }
  })
  return { text: line.replace(/<[^>]+>/g, ''), links }
}

const told = async (site: DocumentationSite, declaration: string, member: string) => (await row(site, declaration, member))?.text

const accepted = `export interface ContractA { run(): string }
export interface ContractB { run(): string }
export class Parent {
  constructor(value: string) {}
  run(): string { return '' }
  static count = 1
  get value(): string { return '' }
}
export class Inherited extends Parent implements ContractA {}
export class Overridden extends Parent implements ContractA, ContractB {
  constructor() { super('') }
  override run(): string { return '' }
  static override count = 2
  override get value(): string { return '' }
}
`

/** Where a site presents a declaration's member decides where a link to it leads. */
async function places(site: DocumentationSite) {
  const homes = (await site.caches.homes.get('')).value.homes
  return (declaration: string, member: string, type = declaration) => {
    const home = homes[`index.${declaration}`]!
    return { type, page: home.page, anchor: home.anchor ? `${home.anchor}-${member}` : member }
  }
}

test('the accepted specimen: an inherited member names its origin and contract, an overriding one what it overrides and both contracts, each linked to that member', async () => {
  const at = await places(specimen)

  const inherited = await row(specimen, 'Inherited', 'run')
  assert.equal(inherited?.text, 'from Parent · implements ContractA')
  assert.deepEqual(inherited?.links, [at('Parent', 'run'), at('ContractA', 'run')])
  assert.deepEqual(await row(specimen, 'Inherited', 'value'), { text: 'from Parent', links: [at('Parent', 'value')] })

  const overridden = await row(specimen, 'Overridden', 'run')
  assert.equal(overridden?.text, 'overrides Parent · implements ContractA, ContractB')
  assert.deepEqual(overridden?.links, [at('Parent', 'run'), at('ContractA', 'run'), at('ContractB', 'run')])
  assert.deepEqual(await row(specimen, 'Overridden', 'value'), { text: 'overrides Parent', links: [at('Parent', 'value')] })

  // The homes themselves, as this project has them: Parent and ContractA on pages of their own, and
  // ContractB, which only Overridden uses, as a supporting definition on Overridden's page.
  assert.deepEqual(at('Parent', 'run'), { type: 'Parent', page: 'classes/index.Parent.html', anchor: 'run' })
  assert.deepEqual(at('ContractA', 'run'), { type: 'ContractA', page: 'interfaces/index.ContractA.html', anchor: 'run' })
  assert.deepEqual(at('ContractB', 'run'), { type: 'ContractB', page: 'classes/index.Overridden.html', anchor: 'supporting-ContractB-run' })
  const page = await main(specimen, 'classes/index.Overridden.html')
  assert.match(page, /overrides <a href="index\.Parent\.html#run"><code>Parent<\/code><\/a>/)
  assert.match(page, /implements <a href="\.\.\/interfaces\/index\.ContractA\.html#run"><code>ContractA<\/code><\/a>, <a href="#supporting-ContractB-run"><code>ContractB<\/code><\/a>/)

  // The members those rows relate to say nothing: they are where the member is first written.
  assert.equal(await told(specimen, 'Parent', 'run'), '')
  // Constructors have no rows, so nothing is said of them.
  assert.equal(await row(specimen, 'Overridden', 'constructor'), undefined)
})

test("the accepted specimen's class side: a static member is written as TypeScript writes it, at an address of its own, and relates to its base's static member", async () => {
  const at = await places(specimen)

  // Where it is first written, it says nothing more than what it is.
  assert.equal(await signature(specimen, 'Parent', 'static-count'), 'static count: number')
  assert.equal(await told(specimen, 'Parent', 'static-count'), '')

  assert.equal(await signature(specimen, 'Overridden', 'static-count'), 'static count: number')
  assert.deepEqual(await row(specimen, 'Overridden', 'static-count'), { text: 'overrides Parent', links: [at('Parent', 'static-count')] })
  assert.equal(await signature(specimen, 'Inherited', 'static-count'), 'static count: number')
  assert.deepEqual(await row(specimen, 'Inherited', 'static-count'), { text: 'from Parent', links: [at('Parent', 'static-count')] })
  assert.deepEqual(at('Parent', 'static-count'), { type: 'Parent', page: 'classes/index.Parent.html', anchor: 'static-count' })

  // The class's own members are apart from its instances': no instance row answers to `count`, and the
  // static rows follow the instance ones under their own heading.
  const page = await main(specimen, 'classes/index.Overridden.html')
  assert.equal(await row(specimen, 'Overridden', 'count'), undefined)
  const headings = [...page.matchAll(/<section class="member-section"><h2>([^<]+)<\/h2>/g)].map(([, heading]) => heading)
  assert.deepEqual(headings, ['Properties', 'Methods', 'Static properties'])
  assert.match(page, /overrides <a href="index\.Parent\.html#static-count"><code>Parent<\/code><\/a>/)
  // The row says static once, in its signature: beside the kind icon it holds that and the relationship line.
  const item = (await memberItem(specimen, 'Overridden', 'static-count'))!.item
  assert.equal(shown(item.replace(/<svg.*?<\/svg>/gs, '')), 'static count: numberoverrides Parent')

  // The outline names members by name alone, so the class's own follow under a label.
  const answer = (await specimen.page('classes/index.Overridden.html')).value
  assert.ok(answer?.kind === 'page' && answer.found)
  assert.deepEqual(
    [...answer.outline.matchAll(/<li(?: class="outline-label")? data-level="1">(?:<a href="([^"]+)">)?.*?<(?:code|span)>([^<]+)</gs)].map(([, href, label]) => [href, label]),
    [['#constructor', 'constructor'], ['#run', 'run'], ['#value', 'value'], [undefined, 'Static members'], ['#static-count', 'count'], [undefined, 'Supporting types'], ['#supporting-ContractB', 'ContractB']],
  )
})

const cases = `export interface Base<T> { value: T }
export type AliasContract = { run(): string }
export class ImplementsAlias implements AliasContract { run(): string { return '' } }
export class ClassContract { run(): string { return '' } }
export class ImplementsClass implements ClassContract { run(): string { return '' } }
export interface ContractA { run(): string }
export interface ContractB { run(): string }
export class Parent {
  constructor(value: string) {}
  run(): string { return '' }
  static count = 1
  get value(): string { return '' }
}
export class Inherited extends Parent implements ContractA {}
export class Overridden extends Parent implements ContractA, ContractB {
  constructor() { super('') }
  override run(): string { return '' }
  static override count = 2
  override get value(): string { return '' }
}
export interface Redeclared extends Base<string> { value: 'fixed' }
export abstract class AbstractBase { abstract run(): string }
export class Concrete extends AbstractBase { run(): string { return '' } }
export class Conversation { async refresh(): Promise<string> { return '' } }

// What a relationship is not.
export class Structural { run(): string { return '' } }
export class Grandchild extends Inherited {}
export class Regrown extends Inherited { override run(): string { return '' } }
export class StaticRun { static run(): string { return '' } }
export class BesideStatic implements StaticRun { run(): string { return '' } }
export class OwnStatic implements ContractA {
  static run(): number { return 0 }
  run(): string { return '' }
}
export abstract class StillAbstract extends AbstractBase { abstract override run(): string }

// Several types, and types with no page.
export interface Left { shared: string }
export interface Right { shared: string }
export interface Both extends Left, Right { shared: 'both' }
export interface Either extends Left, Right {}
export type Mixed = Base<number> & { extra: string }
export interface Merged { first: string }
export interface Merged { second: string }
export interface Late { value: 'late' }
export interface Late extends Base<string> { other: number }
export type Mapped = { [Key in 'run' | 'stop']: () => string }
export class OnMapped implements Mapped {
  run(): string { return '' }
  stop(): string { return '' }
}
interface Unlisted { run(): string }
export class Quiet implements Unlisted { run(): string { return '' } }
export class Failure extends Error { override message = 'failed' }
export interface ErrorContract extends Error {}
export class ContractFailure implements ErrorContract {
  name = 'ContractFailure'
  message = 'failed'
}
import type { Remote as Far } from './remote'
export type { Remote } from './remote'
export class Near implements Far { ping(): void {} }
export class Holder {
  /** @param held - What is held. */
  constructor(readonly held: string) {}
}
export class Keeper extends Holder {
  constructor(override readonly held: string) { super(held) }
}
`

// The class side. A class's static members are its own and those of the class it extends.
const classSides = `
export class Registry {
  /** How many are registered. */
  static count = 0
  static readonly VERSION = '1.0'
  public static readonly limit: number = 10
  static create(): Registry { return new Registry() }
  static get current(): Registry { return new Registry() }
  static get level(): number { return 1 }
  static set level(next: number) {}
  private static secret = 1
  protected static guarded = 1
  static #hidden = 1
  static { Registry.count = 1 }
  register(): void {}
}
export class Scoped extends Registry {
  static override count = 1
  static override create(): Scoped { return new Scoped() }
  static override get current(): Scoped { return new Scoped() }
  static override get level(): number { return 2 }
  static override set level(next: number) {}
}
export class Leaf extends Scoped {}

// One name on both sides.
export interface Runner { run(): string }
export class Both implements Runner {
  /** Runs the class. */
  static run(): number { return 0 }
  /** Runs an instance. */
  run(): string { return '' }
}
export class BothAgain extends Both {
  static override run(): number { return 1 }
  override run(): string { return 'again' }
}
// A name on one side is nothing to the other.
export class Tally { static total = 0; size = 0 }
export class Swapped extends Tally { total = 1; static size = 1 }

// Bases with no page, and bases that are not classes.
class Hidden { static mark = 1; static make(): Hidden { return new Hidden() } }
export class Revealed extends Hidden { static override mark = 2 }
export class Items extends Array<string> { static empty(): Items { return new Items() } }
export interface Widget { id: string }
export interface WidgetConstructor { new (): Widget; readonly kind: string; make(): Widget }
export declare const WidgetBase: WidgetConstructor
export class Gadget extends WidgetBase { static extra = 1 }
type Constructor = new (...args: any[]) => object
export function Tagged<Base extends Constructor>(base: Base) {
  return class extends base { static tag = 'tagged' }
}
export class Plain { static plain = 1 }
export class Tag extends Tagged(Plain) { static own = 1 }

// Names an author may write that are no plain identifier.
export class Quoted {
  static count = 1
  'static-count' = 2
  'instance-count' = 3
  static 'kebab-op'(): string { return '' }
}
export class QuotedAgain extends Quoted {
  static override count = 4
  override 'static-count' = 5
}
export const key: unique symbol = Symbol('key')
export class Keyed {
  static readonly [key] = 'class'
  readonly [key] = 'instance'
  static get [Symbol.toStringTag](): string { return 'Keyed' }
}
export class KeyedAgain extends Keyed { static override readonly [key] = 'again' }

// Accessors whose author wrote a type.
export interface Settings { depth: number }
export class Service {
  static stored: Settings = { depth: 1 }
  static get settings(): Settings { return Service.stored }
  static set settings(next: Settings) {}
  static set late(next: Settings) {}
  static get late(): Settings { return Service.stored }
  static get guessed() { return Service.stored }
}

// What merges with a class.
export class Paired { static a = 1 }
export interface Paired { b: string }
export class Spaced { static inner = 1 }
export namespace Spaced { export const outer = 2 }
`

test('a class lists its public static fields, methods and accessors with their static syntax, and no private or protected ones', async () => {
  const expected: readonly (readonly [string, string])[] = [
    // A type left to inference is the compiler's, with the modifiers the declaration writes.
    ['static-count', 'static count: number'],
    ['static-VERSION', 'static readonly VERSION: "1.0"'],
    // A written type is the author's text, in the author's order.
    ['static-limit', 'public static readonly limit: number'],
    ['static-create', 'static create(): Registry'],
    // An accessor is a property, as an instance's is.
    ['static-current', 'static current: Registry'],
    ['static-level', 'static level: number'],
  ]
  for (const [member, written] of expected) assert.equal(await signature(site, 'Registry', member), written, member)
  for (const hidden of ['static-secret', 'static-guarded', 'static-#hidden', 'static-prototype', 'secret', 'guarded'])
    assert.equal(await row(site, 'Registry', hidden), undefined, hidden)

  const page = await main(site, (await places(site))('Registry', '').page)
  assert.deepEqual(
    [...page.matchAll(/<section class="member-section"><h2>([^<]+)<\/h2><ul class="members">(.*?)<\/ul>/gs)].map(([, heading, rows]) => [heading, [...rows!.matchAll(/<li id="([^"]+)"/g)].map(([, id]) => id)]),
    [
      ['Methods', ['register']],
      ['Static properties', ['static-count', 'static-VERSION', 'static-limit', 'static-current', 'static-level']],
      ['Static methods', ['static-create']],
    ],
  )
  // A static member's documentation is its row's, as an instance member's is.
  assert.match((await memberItem(site, 'Registry', 'static-count'))!.item, /<div class="prose"><p>How many are registered\.<\/p>/)

  // `static` is the keyword it is in an author's text, whoever wrote the member's: the author, the compiler
  // for an inferred type, or the reader for a member of a constructor's interface.
  const keyword = async (declaration: string, member: string) => /<span style="([^"]+)">static\b/.exec((await memberItem(site, declaration, member))!.item)?.[1]
  const authored = await keyword('Registry', 'static-create')
  assert.ok(authored, 'an authored static member colors its keyword')
  assert.equal(await keyword('Registry', 'static-count'), authored)
  assert.equal(await keyword('Gadget', 'static-kind'), authored)
})

test('static members relate along the class side only: inherited ones name the class that declares them, rewritten ones what they override', async () => {
  const at = await places(site)
  for (const member of ['static-count', 'static-create', 'static-current', 'static-level'])
    assert.deepEqual(await row(site, 'Scoped', member), { text: 'overrides Registry', links: [at('Registry', member)] }, member)
  assert.equal(await signature(site, 'Scoped', 'static-create'), 'static override create(): Scoped')
  // What Scoped does not write again is still Registry's.
  assert.deepEqual(await row(site, 'Scoped', 'static-VERSION'), { text: 'from Registry', links: [at('Registry', 'static-VERSION')] })
  assert.equal(await signature(site, 'Scoped', 'static-VERSION'), 'static readonly VERSION: "1.0"')
  assert.equal(await row(site, 'Scoped', 'static-secret'), undefined)
  // A member is from the class that declares it, whichever class it was reached through.
  assert.deepEqual(await row(site, 'Leaf', 'static-count'), { text: 'from Scoped', links: [at('Scoped', 'static-count')] })
  assert.deepEqual(await row(site, 'Leaf', 'static-limit'), { text: 'from Registry', links: [at('Registry', 'static-limit')] })
  assert.deepEqual(await row(site, 'Leaf', 'register'), { text: 'from Registry', links: [at('Registry', 'register')] })
})

test('a static and an instance member of one name are two members: two rows, two addresses, two search results, and only the instance one implements a contract', async () => {
  const at = await places(site)
  assert.equal(await signature(site, 'Both', 'run'), 'run(): string')
  assert.equal(await signature(site, 'Both', 'static-run'), 'static run(): number')
  assert.deepEqual(await row(site, 'Both', 'run'), { text: 'implements Runner', links: [at('Runner', 'run')] })
  assert.deepEqual(await row(site, 'Both', 'static-run'), { text: '', links: [] })
  // Each side's documentation stays with its own member.
  assert.match((await memberItem(site, 'Both', 'run'))!.item, /Runs an instance\./)
  assert.match((await memberItem(site, 'Both', 'static-run'))!.item, /Runs the class\./)

  // Overriding both leads each to its own side of the base.
  assert.deepEqual(await row(site, 'BothAgain', 'run'), { text: 'overrides Both', links: [at('Both', 'run')] })
  assert.deepEqual(await row(site, 'BothAgain', 'static-run'), { text: 'overrides Both', links: [at('Both', 'static-run')] })

  // An instance member with the name of the base's static member, and the reverse, relate to nothing;
  // the base's own members of those names are still inherited, each on its side.
  assert.equal(await told(site, 'Swapped', 'total'), '')
  assert.equal(await told(site, 'Swapped', 'static-size'), '')
  assert.deepEqual(await row(site, 'Swapped', 'static-total'), { text: 'from Tally', links: [at('Tally', 'static-total')] })
  assert.deepEqual(await row(site, 'Swapped', 'size'), { text: 'from Tally', links: [at('Tally', 'size')] })

  // Search has one record for each, under one name; the static one says so, which its result shows.
  const records = (await site.caches.search.get('')).value.records.flatMap((record) => (record.kind === 'symbol' && record.qualifiedName === 'index.Both.run' ? [record] : []))
  assert.deepEqual(
    records.map((record) => [record.name, record.static ?? false, record.destination.url, record.summary]),
    [
      ['run', false, `${at('Both', 'run').page}#run`, 'Runs an instance.'],
      ['run', true, `${at('Both', 'static-run').page}#static-run`, 'Runs the class.'],
    ],
  )
  assert.equal(new Set(records.map((record) => record.id)).size, 2)
})

test('no name an author can write gives two members one address: a quoted instance name that reads like a static address has its own', async () => {
  const at = await places(site)
  // The class's own `count`, and an instance member whose name is the address that would have.
  assert.equal(await signature(site, 'Quoted', 'static-count'), 'static count: number')
  assert.equal(await signature(site, 'Quoted', '~static-count'), "'static-count': number")
  // `instance-` begins no other row's address, so a name that begins with it is addressed as it is written.
  assert.equal(await signature(site, 'Quoted', 'instance-count'), "'instance-count': number")
  assert.equal(await signature(site, 'Quoted', 'static-kebab-op'), "static 'kebab-op'(): string")

  // Each side's member leads to its own in the base.
  assert.deepEqual(await row(site, 'QuotedAgain', 'static-count'), { text: 'overrides Quoted', links: [at('Quoted', 'static-count')] })
  assert.deepEqual(await row(site, 'QuotedAgain', '~static-count'), { text: 'overrides Quoted', links: [at('Quoted', '~static-count')] })

  // Each is found under its own name, at its own row.
  const records = (await site.caches.search.get('')).value.records.flatMap((record) => (record.kind === 'symbol' && record.owner === 'index.Quoted' ? [record] : []))
  assert.deepEqual(
    records.map((record) => [record.name, record.static ?? false, record.destination.url.split('#')[1]]),
    [
      ['static-count', false, '~static-count'],
      ['instance-count', false, 'instance-count'],
      ['count', true, 'static-count'],
      ['kebab-op', true, 'static-kebab-op'],
    ],
  )
  assert.equal(new Set(records.map((record) => record.id)).size, records.length)

  // On every page of these cases, an address is one element's.
  const pages = new Set(Object.values((await site.caches.homes.get('')).value.homes).map((home) => home.page))
  for (const page of pages) {
    const ids = [...(await main(site, page)).matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)
    const repeated = ids.filter((id, position) => ids.indexOf(id) !== position)
    assert.deepEqual(repeated, [], `${page} repeats an address`)
  }
})

test('a symbol-keyed member is written with its key, as its author wrote it, on both sides', async () => {
  const at = await places(site)
  assert.equal(await signature(site, 'Keyed', '[key]'), '[key]: "instance"')
  assert.equal(await signature(site, 'Keyed', 'static-[key]'), 'static readonly [key]: "class"')
  assert.equal(await signature(site, 'Keyed', 'static-[Symbol.toStringTag]'), 'static [Symbol.toStringTag]: string')
  assert.deepEqual(await row(site, 'KeyedAgain', 'static-[key]'), { text: 'overrides Keyed', links: [at('Keyed', 'static-[key]')] })
  assert.deepEqual(await row(site, 'KeyedAgain', '[key]'), { text: 'from Keyed', links: [at('Keyed', '[key]')] })
})

test("a static accessor's type leads where a static property's does, whichever of its getter and setter is written first", async () => {
  const link = async (member: string) => /<a href="([^"]+)">(?:<span[^>]*>)?Settings</.exec((await memberItem(site, 'Service', member))!.item)?.[1]
  const stored = await link('static-stored')
  assert.ok(stored, 'a written static property links its type')
  for (const accessor of ['static-settings', 'static-late']) {
    assert.equal(await signature(site, 'Service', accessor), `static ${accessor.slice('static-'.length)}: Settings`)
    assert.equal(await link(accessor), stored, accessor)
  }
  // With nothing written to read, the type is the compiler's, and names nothing to follow.
  assert.equal(await signature(site, 'Service', 'static-guessed'), 'static guessed: Settings')
  assert.equal(await link('static-guessed'), undefined)
})

test("a base with no page is named without a link, TypeScript's own statics are left to its library, and a constructor's interface gives its members as static ones", async () => {
  // Not exported: named, with nowhere to lead.
  assert.deepEqual(await row(site, 'Revealed', 'static-mark'), { text: 'overrides Hidden', links: [] })
  assert.deepEqual(await row(site, 'Revealed', 'static-make'), { text: 'from Hidden', links: [] })
  assert.equal(await signature(site, 'Revealed', 'static-make'), 'static make(): Hidden')

  // `Array.from`, `Array.of` and `Array.isArray` are the library's to document.
  assert.equal(await signature(site, 'Items', 'static-empty'), 'static empty(): Items')
  for (const library of ['static-from', 'static-of', 'static-isarray']) assert.equal(await row(site, 'Items', library), undefined, library)

  // The base is a value whose type an interface describes. Its members are written there without `static`,
  // and are static members of the class; the link leads to where they are written, an ordinary member.
  const at = await places(site)
  assert.equal(await signature(site, 'Gadget', 'static-kind'), 'static readonly kind: string')
  assert.equal(await signature(site, 'Gadget', 'static-make'), 'static make(): Widget')
  assert.deepEqual(await row(site, 'Gadget', 'static-kind'), { text: 'from WidgetConstructor', links: [at('WidgetConstructor', 'kind')] })
  assert.equal(await told(site, 'Gadget', 'static-extra'), '')

  // A class expression has no name to give: its static member is listed, and says nothing of where it is from.
  assert.equal(await signature(site, 'Tag', 'static-tag'), 'static tag: string')
  assert.equal(await told(site, 'Tag', 'static-tag'), '')
  assert.deepEqual(await row(site, 'Tag', 'static-plain'), { text: 'from Plain', links: [at('Plain', 'static-plain')] })
  assert.equal(await told(site, 'Tag', 'static-own'), '')
})

test('what merges with a class leaves its static side its own: an interface adds instance members, a namespace adds declarations', async () => {
  assert.equal(await signature(site, 'Paired', 'static-a'), 'static a: number')
  assert.equal(await signature(site, 'Paired', 'b'), 'b: string')
  assert.equal(await row(site, 'Paired', 'static-b'), undefined)
  assert.equal(await signature(site, 'Spaced', 'static-inner'), 'static inner: number')
  assert.equal(await row(site, 'Spaced', 'static-outer'), undefined)
})

test('a declaration with one side is as it was: an interface, an alias and a class without static members have no static rows or headings', async () => {
  const at = await places(site)
  for (const declaration of ['Base', 'Mixed', 'Conversation', 'ContractA']) {
    const page = await main(site, at(declaration, '').page)
    assert.doesNotMatch(page, /Static (?:properties|methods)|id="static-/, declaration)
  }
})

test("the earlier engine's table: abstract members are implemented, interfaces redeclare, and contracts may be aliases or classes", async () => {
  const expected: readonly (readonly [string, string, string])[] = [
    ['Inherited', 'run', 'from Parent · implements ContractA'],
    ['Overridden', 'run', 'overrides Parent · implements ContractA, ContractB'],
    ['Overridden', 'value', 'overrides Parent'],
    ['Redeclared', 'value', 'redeclares Base'],
    ['Concrete', 'run', 'implements AbstractBase'],
    ['ImplementsAlias', 'run', 'implements AliasContract'],
    ['ImplementsClass', 'run', 'implements ClassContract'],
    ['Conversation', 'refresh', ''],
  ]
  for (const [declaration, member, relationships] of expected) assert.equal(await told(site, declaration, member), relationships, `${declaration}.${member}`)
  assert.equal(await row(site, 'Overridden', 'constructor'), undefined)
  // The earlier engine's static row: Overridden's own `count` overrides Parent's.
  assert.equal(await told(site, 'Overridden', 'static-count'), 'overrides Parent')
})

test('only what a declaration says counts: nothing structural, nothing static, and a contract is told where it is named', async () => {
  const expected: readonly (readonly [string, string, string])[] = [
    // The same shape as ContractA, which it never names.
    ['Structural', 'run', ''],
    // The member is Parent's, whichever class it was reached through; Inherited's contract is told on Inherited.
    ['Grandchild', 'run', 'from Parent'],
    ['Regrown', 'run', 'overrides Parent'],
    // A contract's static member is no part of what an instance implements, and a static member implements nothing.
    ['BesideStatic', 'run', ''],
    ['OwnStatic', 'run', 'implements ContractA'],
    ['OwnStatic', 'static-run', ''],
    // An abstract member written again is still abstract: it overrides, and implements nothing yet.
    ['StillAbstract', 'run', 'overrides AbstractBase'],
  ]
  for (const [declaration, member, relationships] of expected) assert.equal(await told(site, declaration, member), relationships, `${declaration}.${member}`)
})

test('several bases are each named, a merged declaration is one type, and a type without a page is named without a link', async () => {
  assert.equal(await told(site, 'Both', 'shared'), 'redeclares Left, Right')
  assert.equal(await told(site, 'Either', 'shared'), 'from Left')
  // A member of a type alias that a named type declares says so; one the alias writes does not.
  assert.equal(await told(site, 'Mixed', 'value'), 'from Base')
  assert.equal(await told(site, 'Mixed', 'extra'), '')
  assert.equal(await told(site, 'Merged', 'first'), '')
  assert.equal(await told(site, 'Merged', 'second'), '')
  // Whichever of its declarations names the base.
  assert.equal(await told(site, 'Late', 'value'), 'redeclares Base')
  assert.equal(await told(site, 'Late', 'other'), '')
  // A constructor's parameter property is its class's member.
  assert.equal(await told(site, 'Keeper', 'held'), 'overrides Holder')

  // Not exported, and from TypeScript's own library: named, with nowhere to lead.
  assert.deepEqual(await row(site, 'Quiet', 'run'), { text: 'implements Unlisted', links: [] })
  assert.deepEqual(await row(site, 'Failure', 'message'), { text: 'overrides Error', links: [] })

  // A contract that has the member without writing it, as a mapped type does, is implemented all the same;
  // it lists no such member, so the link is to the type.
  const mapped = (await site.caches.homes.get('')).value.homes['index.Mapped']!
  assert.deepEqual(await row(site, 'OnMapped', 'stop'), { text: 'implements Mapped', links: [{ type: 'Mapped', page: mapped.page, anchor: mapped.anchor }] })

  // A contract is named as its clause names it, and leads to the declaration that name means.
  const near = await row(site, 'Near', 'ping')
  assert.equal(near?.text, 'implements Far')
  const remote = (await site.caches.homes.get('')).value.homes['index.Remote']!
  assert.deepEqual(near?.links, [{ type: 'Far', page: remote.page, anchor: remote.anchor ? `${remote.anchor}-ping` : 'ping' }])
})

test('a contract with omitted standard-library members links to the contract itself', async () => {
  const home = (await site.caches.homes.get('')).value.homes['index.ErrorContract']!
  assert.equal(await row(site, 'ErrorContract', 'message'), undefined)
  for (const member of ['name', 'message']) {
    const relationship = await row(site, 'ContractFailure', member)
    assert.equal(relationship?.text, 'implements ErrorContract')
    assert.deepEqual(relationship?.links, [{ type: 'ErrorContract', page: home.page, anchor: home.anchor || undefined }])
  }
})

test('every relationship link leads to an element on the page it names', async () => {
  const pages = new Set(Object.values((await site.caches.homes.get('')).value.homes).map((home) => home.page))
  let followed = 0
  for (const page of pages) {
    for (const [, line] of (await main(site, page)).matchAll(/<p class="member-relationships">(.*?)<\/p>/gs)) {
      for (const [, href] of line!.matchAll(/<a href="([^"]+)">/g)) {
        const [target, anchor] = href!.split('#')
        const destination = target ? path.join(path.dirname(page), target) : page
        // `main` requires the page; an anchor must be an element of it.
        const markup = await main(site, destination)
        if (anchor) assert.ok(markup.includes(` id="${anchor}"`), `${page}: ${destination}#${anchor} exists`)
        followed++
      }
    }
  }
  assert.ok(followed >= 15, `followed ${followed} links`)
})

test("a parameter property's row says what its constructor's @param says about it, without the hyphen after its name", async () => {
  const home = (await site.caches.homes.get('')).value.homes['index.Holder']!
  const id = home.anchor ? `${home.anchor}-held` : 'held'
  const item = new RegExp(`<li id="${id}" class="member">(.*?)</li>`, 's').exec(await main(site, home.page))?.[1]
  // With the hyphen, Markdown reads the description as a one-item list.
  assert.match(item ?? '', /<div class="prose"><p>What is held\.<\/p>\s*<\/div>/)
})

test('resolveHandles and resolveHandle coalesce concurrent getSourceFileByPath fetches per project snapshot', async () => {
  const { isDefaultLibraryPath, resolveHandle, resolveHandles } = await import('../src/resolve-handles.ts')
  const fetched = new Map<string, number>()
  const metadataLookups = new Map<string, number>()
  const project = {
    program: {
      async getSourceFileByPath(filePath: string) {
        fetched.set(filePath, (fetched.get(filePath) ?? 0) + 1)
        await new Promise((resolve) => setTimeout(resolve, 10))
        return { fileName: filePath }
      },
      async getSourceFileMetadataByPath(filePath: string) {
        metadataLookups.set(filePath, (metadataLookups.get(filePath) ?? 0) + 1)
        return { isDefaultLibrary: filePath.includes('lib.dom.d.ts') }
      },
    },
  } as unknown as Parameters<typeof resolveHandles>[0]
  const handle = (filePath: string, index: number) =>
    ({
      path: filePath,
      async resolve() {
        return { filePath, index }
      },
    }) as unknown as NonNullable<Parameters<typeof resolveHandle>[1]>

  // 50 concurrent handles sharing lib.dom.d.ts + 10 sharing app.ts must trigger at most 1 IPC fetch per unique path.
  const handles = [
    ...Array.from({ length: 50 }, (_, index) => handle('/lib/lib.dom.d.ts', index)),
    ...Array.from({ length: 10 }, (_, index) => handle('/src/app.ts', index)),
  ]
  const resolved = await resolveHandles(project, handles)
  assert.equal(resolved.length, 60)
  assert.equal(fetched.get('/lib/lib.dom.d.ts'), 1)
  assert.equal(fetched.get('/src/app.ts'), 1)

  // Independent concurrent resolveHandle calls against the same project snapshot also coalesce.
  fetched.clear()
  await Promise.all(handles.map((entry) => resolveHandle(project, entry)))
  assert.equal(fetched.get('/lib/lib.dom.d.ts'), 1)
  assert.equal(fetched.get('/src/app.ts'), 1)

  // Default-library checks read program metadata without fetching source ASTs.
  fetched.clear()
  assert.equal(await isDefaultLibraryPath(project, '/lib/lib.dom.d.ts' as never), true)
  assert.equal(await isDefaultLibraryPath(project, '/src/app.ts' as never), false)
  assert.equal(fetched.size, 0)
  assert.equal(metadataLookups.get('/lib/lib.dom.d.ts'), 1)
})

test('classes extending DOM built-ins omit lib.dom.d.ts members while keeping own members and override relationships', async () => {
  const root = path.join(base, 'dom-elements')
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        types: [],
        noEmit: true,
      },
      include: ['src'],
    }),
  )
  write('documentation/typebook.json', JSON.stringify({ name: 'DOM Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# DOM Fixture\n')
  write(
    'src/index.ts',
    [
      'export class CustomSurface extends HTMLElement {',
      "  static observedAttributes = ['mode']",
      "  mode: 'compact' | 'expanded' = 'compact'",
      '  connectedCallback(): void {}',
      '  override focus(options?: FocusOptions): void { super.focus(options) }',
      '}',
      'export class DrawerSurface extends CustomSurface {',
      '  open = false',
      '}',
      'export class IconGlyph extends SVGElement {',
      "  iconName = ''",
      '}',
    ].join('\n'),
  )
  const domSite = new DocumentationSite(new SourceTree(root), highlighter)
  sites.push(domSite)

  const homes = (await domSite.caches.homes.get('')).value.homes
  const listed = async (declaration: string) => {
    const home = homes[`index.${declaration}`]!
    return [...(await main(domSite, home.page)).matchAll(/<li id="([^"]+)" class="member"/g)].map((match) => match[1])
  }
  assert.deepEqual(await listed('CustomSurface'), ['mode', 'connectedCallback', 'focus', 'static-observedAttributes'])
  assert.deepEqual(await listed('DrawerSurface'), ['open', 'mode', 'connectedCallback', 'focus', 'static-observedAttributes'])
  assert.deepEqual(await listed('IconGlyph'), ['iconName'])
  assert.deepEqual(await row(domSite, 'CustomSurface', 'focus'), { text: 'overrides HTMLOrSVGOrMathMLElement', links: [] })
  assert.equal(await row(domSite, 'CustomSurface', 'innerHTML'), undefined)
})
