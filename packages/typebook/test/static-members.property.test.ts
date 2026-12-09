/**
 * Independent semantic & metamorphic tests for class static members.
 *
 * Organized into two distinct layers using only externally observable reader
 * outputs (rendered HTML via parse5, `homes`, redirects, search catalog, and
 * `inspectName`), never mirroring production anchor-generation formulas:
 *
 * 1. Deterministic behavioral specimens (S0–S25 + S15b): one immutable project
 *    covering TypeScript static-side contracts and adversarial edge cases.
 * 2. Shrinkable metamorphic properties (P1–P5): one reusable project refreshed
 *    in place via `SourceTree.refresh`, giving real randomized exploration and
 *    native fast-check shrinking at bounded cost (2 compiler projects total).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path/posix'
import { after, before, describe, test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { assertReaderProperty, fc } from './support/property.ts'

const TEST_FILE = 'test/static-members.property.test.ts'
const SEED_INVARIANCE = 2026112101
const SEED_COLLISION = 2026112102
const PROPERTY_RUNS = 12

interface ProjectHandle {
  readonly root: string
  readonly tree: SourceTree
  readonly site: DocumentationSite
  readonly update: (indexSource: string) => void
}

const tempRoot = mkdtempSync(path.join(tmpdir(), 'typebook-static-members-neon-'))
const sites: DocumentationSite[] = []
let highlighter: CodeHighlighter
let specimen: ProjectHandle
let live: ProjectHandle
let specimenPages: Map<string, ObservedPage>

before(async () => {
  highlighter = await CodeHighlighter.create()
  specimen = createProject('specimen', { 'src/index.ts': SPECIMEN_SOURCE, 'src/grouped.ts': GROUPED_SOURCE })
  live = createProject('metamorphic', { 'src/index.ts': 'export class __Init {}\n' })
  // Prime `src/index.ts` as a tracked input so subsequent `live.update(...)` calls refresh in place.
  await live.site.caches.homes.get('')
  specimenPages = new Map()
})

after(async () => {
  await Promise.all(sites.map((site) => site.close()))
  rmSync(tempRoot, { recursive: true, force: true })
})

function createProject(name: string, files: Readonly<Record<string, string>>): ProjectHandle {
  const root = path.join(tempRoot, name)
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true },
      include: ['src'],
    }),
  )
  write('documentation/typebook.json', JSON.stringify({ name: 'StaticMembersFixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Static Members Fixture\n')
  for (const [file, text] of Object.entries(files)) write(file, text)

  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter)
  sites.push(site)
  return {
    root,
    tree,
    site,
    update(indexSource: string) {
      write('src/index.ts', indexSource)
      tree.refresh(['src/index.ts'])
    },
  }
}

// ---------------------------------------------------------------------------
// Representation-agnostic HTML observation helpers (parse5)
// ---------------------------------------------------------------------------

type HtmlNode = DefaultTreeAdapterTypes.Node
type HtmlElement = DefaultTreeAdapterTypes.Element

const isElement = (node: HtmlNode): node is HtmlElement => 'tagName' in node
const attr = (el: HtmlElement, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value
const hasClass = (el: HtmlElement, name: string): boolean => (attr(el, 'class') ?? '').split(/\s+/).includes(name)

function textOf(node: HtmlNode): string {
  if ('value' in node && typeof node.value === 'string') return node.value
  if ('childNodes' in node && Array.isArray(node.childNodes)) return node.childNodes.map(textOf).join('')
  return ''
}

function walk(node: HtmlNode, visit: (el: HtmlElement) => boolean | void): void {
  if (isElement(node) && visit(node) === false) return
  if ('childNodes' in node && Array.isArray(node.childNodes)) {
    for (const child of node.childNodes) walk(child, visit)
  }
}

interface ObservedRelationship {
  readonly kind: string
  readonly type: string
  readonly href: string | undefined
  readonly targetPage: string | undefined
  readonly targetAnchor: string | undefined
}

interface ObservedMember {
  readonly id: string
  readonly signature: string
  readonly isStatic: boolean
  readonly name: string
  readonly relationships: readonly ObservedRelationship[]
  readonly relationshipText: string
  readonly hasStaticBadge: boolean
  readonly signatureLinks: readonly { readonly text: string; readonly href: string }[]
}

interface ObservedPage {
  readonly url: string
  readonly fragment: DefaultTreeAdapterTypes.DocumentFragment
  readonly allIds: readonly string[]
  readonly duplicateIds: readonly string[]
  readonly rows: readonly ObservedMember[]
  readonly rowsById: ReadonlyMap<string, ObservedMember>
  readonly ownerKindById: ReadonlyMap<string, string>
  readonly sourceHrefs: readonly string[]
}

interface ObservedDeclaration {
  readonly name: string
  readonly page: ObservedPage
  readonly homePage: string
  readonly homeAnchor: string | undefined
  readonly members: readonly ObservedMember[]
  readonly findAll: (name: string, side: 'static' | 'instance') => readonly ObservedMember[]
  readonly find: (name: string, side: 'static' | 'instance') => ObservedMember | undefined
  readonly require: (name: string, side: 'static' | 'instance') => ObservedMember
  readonly staticNames: () => readonly string[]
}

/**
 * Parses rendered TypeScript signature text into `{ isStatic, name }`.
 * Requires whitespace after keyword modifiers so hyphenated member names such
 * as `static-count` are never misread as `static` + `-count`.
 */
function parseSignatureHeader(raw: string): { readonly isStatic: boolean; readonly name: string } {
  let rest = raw.replace(/\s+/g, ' ').trim()
  let isStatic = false
  const leadingModifiers = /^(?:public|protected|private|static|override|declare|readonly|abstract|async|accessor)\s+/
  while (true) {
    const match = leadingModifiers.exec(rest)
    if (!match) break
    if (match[0].trim() === 'static') isStatic = true
    rest = rest.slice(match[0].length)
  }
  const accMatch = /^(?:(?:get|set)\s+(?=[A-Za-z_$['"`*])|\*\s*)/.exec(rest)
  if (accMatch) rest = rest.slice(accMatch[0].length)

  if (rest.startsWith('[')) {
    const close = rest.indexOf(']')
    if (close > 0) return { isStatic, name: rest.slice(0, close + 1) }
  }
  if (rest.startsWith("'") || rest.startsWith('"')) {
    const close = rest.indexOf(rest[0]!, 1)
    if (close > 0) return { isStatic, name: rest.slice(1, close) }
  }
  const ident = /^([#A-Za-z_$][A-Za-z0-9_$-]*)/.exec(rest)
  return { isStatic, name: ident?.[1] ?? rest }
}

function resolveHref(fromPage: string, href: string): { readonly page: string; readonly anchor: string | undefined } {
  const hash = href.indexOf('#')
  const rawTarget = hash < 0 ? href : href.slice(0, hash)
  return {
    page: rawTarget ? path.join(path.dirname(fromPage), rawTarget) : fromPage,
    anchor: hash < 0 ? undefined : href.slice(hash + 1),
  }
}

function parseMemberLi(li: HtmlElement, pageUrl: string): ObservedMember {
  const id = attr(li, 'id') ?? ''
  let signatureEl: HtmlElement | undefined
  let relEl: HtmlElement | undefined
  let hasStaticBadge = false

  for (const child of li.childNodes) {
    if (!isElement(child)) continue
    if (child.tagName === 'code' && hasClass(child, 'member-signature')) signatureEl = child
    else if (child.tagName === 'harness-declaration') {
      walk(child, (el) => {
        if (el.tagName === 'code' && hasClass(el, 'member-signature')) signatureEl = el
      })
    } else if (child.tagName === 'p' && hasClass(child, 'member-relationships')) relEl = child
    else if (!hasClass(child, 'row-icon') && !hasClass(child, 'prose') && textOf(child).trim().toLowerCase() === 'static') {
      hasStaticBadge = true
    }
  }

  const signature = signatureEl ? textOf(signatureEl).replace(/\s+/g, ' ').trim() : ''
  const { isStatic, name } = parseSignatureHeader(signature)
  const signatureLinks: { readonly text: string; readonly href: string }[] = []
  if (signatureEl) {
    walk(signatureEl, (el) => {
      if (el.tagName === 'a') {
        const href = attr(el, 'href')
        if (href) signatureLinks.push({ text: textOf(el).trim(), href })
      }
    })
  }

  const relationships: ObservedRelationship[] = []
  const relationshipText = relEl ? textOf(relEl).replace(/\s+/g, ' ').trim() : ''
  if (relEl) {
    walk(relEl, (el) => {
      if (el.tagName !== 'span' || !hasClass(el, 'member-relationship')) return undefined
      const kind = attr(el, 'data-relationship') ?? ''
      for (const child of el.childNodes) {
        if (!isElement(child)) continue
        if (child.tagName === 'a') {
          const href = attr(child, 'href')
          const resolved = href ? resolveHref(pageUrl, href) : undefined
          relationships.push({ kind, type: textOf(child).trim(), href, targetPage: resolved?.page, targetAnchor: resolved?.anchor })
        } else if (child.tagName === 'code') {
          relationships.push({ kind, type: textOf(child).trim(), href: undefined, targetPage: undefined, targetAnchor: undefined })
        }
      }
      return false
    })
  }

  return { id, signature, isStatic, name, relationships, relationshipText, hasStaticBadge, signatureLinks }
}

async function loadPage(site: DocumentationSite, url: string, cache?: Map<string, ObservedPage>): Promise<ObservedPage> {
  const cached = cache?.get(url)
  if (cached) return cached
  const answer = (await site.page(url)).value
  assert.ok(answer?.kind === 'page' && answer.found, `Expected rendered page at ${url}`)

  const allIds: string[] = []
  const seenIds = new Set<string>()
  const duplicateIds: string[] = []
  const rows: ObservedMember[] = []
  const rowsById = new Map<string, ObservedMember>()
  const ownerKindById = new Map<string, string>()
  const sourceHrefs: string[] = []

  const scan = (node: HtmlNode, ownerKind: string): void => {
    let kind = ownerKind
    if (isElement(node)) {
      const id = attr(node, 'id')
      if (id !== undefined) {
        allIds.push(id)
        if (seenIds.has(id)) duplicateIds.push(id)
        seenIds.add(id)
      }
      if (node.tagName === 'section' && hasClass(node, 'declaration')) {
        kind = attr(node, 'data-member-kind') ?? kind
      }
      if (node.tagName === 'li' && hasClass(node, 'member')) {
        const row = parseMemberLi(node, url)
        rows.push(row)
        if (row.id) {
          rowsById.set(row.id, row)
          ownerKindById.set(row.id, kind)
        }
      }
      if (node.tagName === 'div' && hasClass(node, 'source-popover')) {
        walk(node, (inner) => {
          if (inner.tagName === 'a') {
            const href = attr(inner, 'href')
            if (href) sourceHrefs.push(href)
          }
        })
      }
    }
    if ('childNodes' in node && Array.isArray(node.childNodes)) {
      let siblingKind = kind
      for (const child of node.childNodes) {
        if (isElement(child) && child.tagName === 'section' && hasClass(child, 'declaration')) {
          siblingKind = attr(child, 'data-member-kind') ?? siblingKind
        }
        scan(child, siblingKind)
      }
    }
  }
  const fragment = parseFragment(answer.main)
  scan(fragment, '')

  const observed: ObservedPage = { url, fragment, allIds, duplicateIds, rows, rowsById, ownerKindById, sourceHrefs }
  cache?.set(url, observed)
  return observed
}

async function observeDeclaration(
  site: DocumentationSite,
  declarationName: string,
  cache?: Map<string, ObservedPage>,
): Promise<ObservedDeclaration> {
  const home = (await site.caches.homes.get('')).value.homes[`index.${declarationName}`]
  assert.ok(home, `Declaration index.${declarationName} must have a home`)
  const page = await loadPage(site, home.page, cache)
  const members: ObservedMember[] = []

  if (!home.anchor) {
    walk(page.fragment, (el) => {
      if (el.tagName === 'section' && hasClass(el, 'supporting-types')) return false
      if (el.tagName === 'li' && hasClass(el, 'member')) members.push(parseMemberLi(el, home.page))
      return undefined
    })
  } else {
    let container: HtmlElement | undefined
    walk(page.fragment, (el) => {
      if (el.tagName !== 'section' || (!hasClass(el, 'reference-section') && !hasClass(el, 'supporting-type'))) return undefined
      if (
        attr(el, 'aria-labelledby') === home.anchor ||
        el.childNodes.some((c) => isElement(c) && c.tagName === 'h2' && attr(c, 'id') === home.anchor)
      ) {
        container = el
        return false
      }
      return undefined
    })
    assert.ok(container, `Expected section container for ${declarationName} (#${home.anchor}) on ${home.page}`)
    walk(container, (el) => {
      if (el !== container && el.tagName === 'section' && hasClass(el, 'supporting-types')) return false
      if (el.tagName === 'li' && hasClass(el, 'member')) members.push(parseMemberLi(el, home.page))
      return undefined
    })
  }

  const findAll = (name: string, side: 'static' | 'instance'): readonly ObservedMember[] =>
    members.filter((m) => m.name === name && m.isStatic === (side === 'static'))
  const find = (name: string, side: 'static' | 'instance'): ObservedMember | undefined => {
    const matches = findAll(name, side)
    assert.ok(
      matches.length <= 1,
      `${declarationName}: expected at most 1 ${side} member named ${name}, found ${matches.length}: ${matches.map((m) => `${m.id}:${m.signature}`).join(', ')}`,
    )
    return matches[0]
  }
  const require = (name: string, side: 'static' | 'instance'): ObservedMember => {
    const found = find(name, side)
    assert.ok(found, `${declarationName}: expected ${side} member ${name}; saw [${members.map((m) => `${m.id}:${m.signature}`).join(', ')}]`)
    return found
  }
  return {
    name: declarationName,
    page,
    homePage: home.page,
    homeAnchor: home.anchor,
    members,
    findAll,
    find,
    require,
    staticNames: () => members.filter((m) => m.isStatic).map((m) => m.name).sort(),
  }
}

async function resolveTarget(
  site: DocumentationSite,
  rel: ObservedRelationship,
  cache: Map<string, ObservedPage>,
): Promise<{ readonly page: ObservedPage; readonly row: ObservedMember | undefined; readonly anchorExists: boolean }> {
  assert.ok(rel.targetPage, `Expected link targetPage on relationship ${rel.kind} ${rel.type}`)
  const page = await loadPage(site, rel.targetPage, cache)
  return {
    page,
    row: rel.targetAnchor ? page.rowsById.get(rel.targetAnchor) : undefined,
    anchorExists: rel.targetAnchor === undefined || page.allIds.includes(rel.targetAnchor),
  }
}

async function assertLinksToRow(
  site: DocumentationSite,
  from: ObservedMember,
  expectedRow: ObservedMember,
  cache: Map<string, ObservedPage>,
  label: string,
): Promise<void> {
  assert.ok(from.relationships[0], `${label}: expected a relationship link`)
  const target = await resolveTarget(site, from.relationships[0], cache)
  assert.ok(target.anchorExists, `${label}: relationship anchor must exist`)
  assert.equal(target.row?.id, expectedRow.id, `${label}: link landed on #${target.row?.id ?? '<none>'}, expected #${expectedRow.id}`)
  assert.equal(target.row?.isStatic, expectedRow.isStatic, `${label}: link landed on wrong member side`)
  assert.equal(target.row?.name, expectedRow.name, `${label}: link landed on wrong member name`)
}

/**
 * Verifies universal invariants across every published declaration page:
 * unique DOM ids, non-empty member ids, zero duplicate Static badges, valid
 * relationship destinations, and matching-side class relationship targets.
 */
async function assertSiteInvariants(site: DocumentationSite, label: string, cache = new Map<string, ObservedPage>()): Promise<Map<string, ObservedPage>> {
  const homes = (await site.caches.homes.get('')).value.homes
  for (const url of new Set(Object.values(homes).map((h) => h.page))) {
    await loadPage(site, url, cache)
  }
  for (const [url, page] of cache) {
    assert.deepEqual(page.duplicateIds, [], `[${label}] Duplicate DOM ids on ${url}: ${page.duplicateIds.join(', ')}`)
    for (const row of page.rows) {
      assert.ok(row.id, `[${label}] Member row on ${url} (${row.signature}) is missing an id attribute`)
      assert.equal(row.hasStaticBadge, false, `[${label}] ${url}#${row.id} rendered a duplicate standalone Static badge`)
      for (const rel of row.relationships) {
        if (!rel.href) continue
        const target = await resolveTarget(site, rel, cache)
        assert.ok(target.anchorExists, `[${label}] Broken relationship anchor on ${url}#${row.id} (${row.signature}): ${rel.href}`)
        if (target.row && target.page.ownerKindById.get(target.row.id) === 'class') {
          assert.equal(
            target.row.isStatic,
            row.isStatic,
            `[${label}] Cross-side relationship link on ${url}#${row.id} (${row.signature}) -> ${rel.targetPage}#${rel.targetAnchor} (${target.row.signature})`,
          )
        }
      }
    }
  }
  return cache
}

// ---------------------------------------------------------------------------
// Authored Adversarial Specimen (S1–S25 + S15b)
// ---------------------------------------------------------------------------

const GROUPED_SOURCE = `export class GroupedBase {
  count = 10
  static count = 1
  static ping(): string { return 'grouped' }
}
export class GroupedSub extends GroupedBase { static override count = 2 }
`

const SPECIMEN_SOURCE = `import { GroupedBase, GroupedSub } from './grouped'
/** @page Grouped Statics */
export { GroupedBase, GroupedSub }

// S1: Canonical Parent.count -> Inherited / Overridden
export interface ContractA { run(): string; count?: number }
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

// S2–S4 & S19: Static kinds, modifiers, accessors, overloads, demand-driven types
export interface DeepConfig { endpoint: { host: string; port: number }; retries: number }
export class RichStatics {
  public static readonly VERSION = '1.0.0'
  static optionalLimit?: number
  static declare ambientConfig: DeepConfig
  static defaultConfig: DeepConfig = { endpoint: { host: 'localhost', port: 8080 }, retries: 3 }
  static create(cfg: DeepConfig): RichStatics { void cfg; return new RichStatics() }
  static wrap<T>(item: T): { item: T } { return { item } }
  static async fetchCount(): Promise<number> { return 0 }
  static *sequence(): IterableIterator<number> { yield 1 }
  static get readOnlyTag(): string { return 'rich' }
  static set writeOnlyLevel(level: number) { void level }
  static get paired(): number { return 1 }
  static set paired(v: number) { void v }
  static accessor autoTheme = 'light'
  static parse(input: string): RichStatics
  static parse(input: number): RichStatics
  static parse(input: string | number): RichStatics { void input; return new RichStatics() }
}

// S5–S6: Implicit & cross-kind (field -> getter) overrides
export class ImplicitBase {
  static label = 'base'
  static build(): ImplicitBase { return new ImplicitBase() }
  static get paired(): number { return 1 }
  static set paired(v: number) { void v }
}
export class ImplicitSub extends ImplicitBase {
  static get label(): string { return 'sub' }
  static build(): ImplicitSub { return new ImplicitSub() }
  static get paired(): number { return 2 }
  static set paired(v: number) { void v }
}

// S7: Multi-level static inheritance chain
export class GrandParent { static rootField = 'g'; static midField = 'gm'; static rootMethod(): string { return 'g' } }
export class MidParent extends GrandParent { static override midField = 'm'; static midAdded = 42 }
export class LeafInherited extends MidParent {}
export class LeafOverridden extends MidParent {
  static override rootField = 'l'
  static override midField = 'lm'
  static override rootMethod(): string { return 'l' }
}

// S8–S9: Abstract base with concrete statics & generic class statics
export abstract class AbstractBase { static tag = 'a'; static describe(): string { return AbstractBase.tag }; abstract execute(): void }
export class ConcreteFromAbstract extends AbstractBase { static override tag = 'c'; execute(): void {} }
export class GenericBase<T> { static kind = 'g'; value!: T }
export class ConcreteGeneric extends GenericBase<number> { static override kind = 'n' }
export class InheritedGeneric extends GenericBase<string> {}

// S10 & S20: Same-name static/instance separation & distinct source lines
export class DualBase {
  count = 10
  static count = 1
  ping(): number { return this.count }
  static ping(): string { return 'pong' }
  get label(): string { return 'inst-label' }
  static get label(): string { return 'static-label' }
}
export class DualSub extends DualBase {
  static override count = 2
  override ping(): number { return 20 }
  override get label(): string { return 'sub-inst-label' }
  static override get label(): string { return 'sub-static-label' }
}

// S11–S12: Cross-side non-collision & instance contracts never binding statics
export class InstanceOnlyBase { onlyInst = 1 }
export class StaticShadowSub extends InstanceOnlyBase { static onlyInst = 2 }
export class StaticOnlyBase { static onlyStat = 1 }
export class InstanceShadowSub extends StaticOnlyBase { onlyStat = 2 }
export interface RunContract { count: number; run(): string }
export class ClassContract { static count = 100; count = 1; run(): string { return 'c' } }
export class ContractImpl implements RunContract { static count = 99; count = 1; static run() { return 's' }; run() { return 'i' } }
export class ClassContractImpl implements ClassContract { static count = 200; count = 2; run() { return 'i' } }

// S13–S14: Visibility filtering, protected->public promotion, Function noise exclusion
export class VisBase {
  public static pub = 1
  protected static prot = 2
  protected static unoverriddenProt = 3
  private static priv = 4
  static #ecPriv = 5
  static #ecMethod(): number { return VisBase.#ecPriv }
  static exposeCheck(): number { return VisBase.#ecMethod() + VisBase.priv + VisBase.unoverriddenProt }
}
export class VisSub extends VisBase { public static override prot = 20 }
export class BareClass { static { void 0 } constructor(readonly id: string) {} }
export class CustomToString { static value = 1; static toString(): string { return 'CustomToString' } }

// S15 & S15b: Computed unique symbol, quoted static names, and static count vs instance 'static-count'
export const symKey: unique symbol = Symbol('symKey')
export class SymBase {
  static readonly [symKey] = 'static-sym'
  readonly [symKey] = 'instance-sym'
  static 'kebab-op'(): string { return 'base' }
}
export class SymSub extends SymBase {
  static override readonly [symKey] = 'sub-static-sym'
  static override 'kebab-op'(): string { return 'sub' }
}
export class QuotedStaticCollisionBase {
  static count = 1
  'static-count' = 2
  static method(): string { return 'static' }
  'static-method'(): number { return 2 }
}
export class QuotedStaticCollisionSub extends QuotedStaticCollisionBase {
  static override count = 3
  override 'static-count' = 4
}

// S16–S17: Static-only, unexported local base, external stdlib base
export class StaticOnly { static version = '1.0'; static reset(): void {} }
export class StaticOnlyChild extends StaticOnly {}
class InternalBase { static hidden = 1; static changed = 2 }
export class FromInternal extends InternalBase { static override changed = 3 }
export class CustomError extends Error { static errorCode = 'E_CUSTOM' }

// S21, S22, S25: Anonymous mixin, class+namespace/interface merges, constructor-interface base
function withStaticMixin<T extends new (...args: any[]) => object>(Base: T) {
  return class extends Base { static mixinFlag = true }
}
export class MixedClass extends withStaticMixin(Parent) {}
export class MergedClass { static ownStatic = 1; instanceVal = 2 }
export namespace MergedClass { export const nsConst = 3 }
export class MergedWithInterface { static tag = 'iface-merge' }
export interface MergedWithInterface { extraProp: string }
export interface CtorBaseInstance { id: string }
export interface CtorBaseConstructor { new (): CtorBaseInstance; create(): CtorBaseInstance; readonly version: number }
export declare const CtorBase: CtorBaseConstructor
export class SubFromCtorBase extends CtorBase { static override create(): CtorBaseInstance { return { id: 'sub' } } }
`

// ---------------------------------------------------------------------------
// 1. Deterministic Behavioral Specimens (S0–S25 + S15b)
// ---------------------------------------------------------------------------

describe('static members: deterministic behavioral specimens', () => {
  const decl = (name: string) => observeDeclaration(specimen.site, name, specimenPages)

  test('S0: global site invariants across all authored specimen pages', async () => {
    await assertSiteInvariants(specimen.site, 'specimen', specimenPages)
  })

  test('S1: canonical Parent.count -> Inherited / Overridden with static syntax and no duplicate badge', async () => {
    const [parent, inherited, overridden] = await Promise.all([decl('Parent'), decl('Inherited'), decl('Overridden')])
    const parentCount = parent.require('count', 'static')
    assert.match(parentCount.signature, /\bstatic\b/)
    assert.equal(parentCount.hasStaticBadge, false)
    assert.deepEqual(parentCount.relationships, [])

    const inheritedCount = inherited.require('count', 'static')
    assert.equal(inheritedCount.relationshipText, 'from Parent')
    await assertLinksToRow(specimen.site, inheritedCount, parentCount, specimenPages, 'Inherited.count')

    const overriddenCount = overridden.require('count', 'static')
    assert.equal(overriddenCount.relationshipText, 'overrides Parent')
    assert.equal(overriddenCount.relationships.some((r) => r.kind === 'implements'), false)
    await assertLinksToRow(specimen.site, overriddenCount, parentCount, specimenPages, 'Overridden.count')

    assert.equal(overridden.find('run', 'instance')?.relationshipText, 'overrides Parent · implements ContractA, ContractB')
  })

  test('S2–S4 & S19: static kinds, modifiers, accessors, overloads, and demand-driven named type references', async () => {
    const rich = await decl('RichStatics')
    for (const name of [
      'VERSION', 'optionalLimit', 'ambientConfig', 'defaultConfig', 'create', 'wrap',
      'fetchCount', 'sequence', 'readOnlyTag', 'writeOnlyLevel', 'paired', 'autoTheme',
    ]) {
      const row = rich.require(name, 'static')
      assert.match(row.signature, /\bstatic\b/)
      assert.equal(row.hasStaticBadge, false)
    }

    const parseRows = rich.findAll('parse', 'static')
    assert.equal(
      parseRows.length,
      2,
      `RichStatics: expected 2 static parse overload rows, found ${parseRows.length}: ${parseRows.map((r) => `${r.id}:${r.signature}`).join(', ')}`,
    )
    assert.equal(rich.find('parse', 'instance'), undefined, 'RichStatics.parse must remain on the static side')
    assert.deepEqual(rich.page.duplicateIds, [], `RichStatics duplicate DOM ids: ${rich.page.duplicateIds.join(', ')}`)
    for (const row of parseRows) {
      assert.equal(row.isStatic, true)
      assert.match(row.signature, /\bstatic\b/)
      assert.equal(row.hasStaticBadge, false)
      assert.ok(row.id.length > 0 && !/\s/.test(row.id), `RichStatics.parse row must have a valid non-empty id: ${row.signature}`)
      assert.ok(rich.page.allIds.includes(row.id), `RichStatics.parse id #${row.id} must exist on page`)
      assert.equal(rich.page.rowsById.get(row.id)?.signature, row.signature, `RichStatics.parse id #${row.id} must address its own row`)
    }
    const stringParseRows = parseRows.filter((r) => /\bstatic\s+parse\(\s*input:\s*string\s*\):\s*RichStatics\b/.test(r.signature))
    const numberParseRows = parseRows.filter((r) => /\bstatic\s+parse\(\s*input:\s*number\s*\):\s*RichStatics\b/.test(r.signature))
    assert.equal(
      stringParseRows.length,
      1,
      `RichStatics.parse: expected 1 string overload signature, saw [${parseRows.map((r) => r.signature).join(', ')}]`,
    )
    assert.equal(
      numberParseRows.length,
      1,
      `RichStatics.parse: expected 1 number overload signature, saw [${parseRows.map((r) => r.signature).join(', ')}]`,
    )
    const [stringParse] = stringParseRows
    const [numberParse] = numberParseRows
    assert.ok(stringParse)
    assert.ok(numberParse)
    assert.notEqual(stringParse.id, numberParse.id, 'RichStatics.parse overloads must render distinct DOM ids')

    assert.match(rich.require('VERSION', 'static').signature, /\breadonly\b/)
    const defaultCfg = rich.require('defaultConfig', 'static')
    assert.ok(defaultCfg.signatureLinks.some((l) => l.text === 'DeepConfig'), `expected DeepConfig link in: ${defaultCfg.signature}`)
    assert.doesNotMatch(defaultCfg.signature, /\bendpoint\b.*\bretries\b/, `must not eagerly expand DeepConfig: ${defaultCfg.signature}`)
  })

  test('S5–S6: implicit static overrides and cross-kind field->getter override', async () => {
    const [base, sub] = await Promise.all([decl('ImplicitBase'), decl('ImplicitSub')])
    for (const name of ['label', 'build', 'paired'] as const) {
      const subRow = sub.require(name, 'static')
      assert.equal(subRow.relationshipText, 'overrides ImplicitBase')
      await assertLinksToRow(specimen.site, subRow, base.require(name, 'static'), specimenPages, `ImplicitSub.${name}`)
    }
  })

  test('S7–S9: multi-level static chains, abstract base concrete statics, and generic class statics', async () => {
    const [grand, mid, leafInh, leafOv, abs, concrete, genBase, genConcrete, genInherited] = await Promise.all([
      decl('GrandParent'), decl('MidParent'), decl('LeafInherited'), decl('LeafOverridden'),
      decl('AbstractBase'), decl('ConcreteFromAbstract'), decl('GenericBase'), decl('ConcreteGeneric'), decl('InheritedGeneric'),
    ])

    assert.equal(leafInh.find('rootField', 'static')?.relationshipText, 'from GrandParent')
    assert.equal(leafInh.find('midField', 'static')?.relationshipText, 'from MidParent')
    assert.equal(leafInh.find('midAdded', 'static')?.relationshipText, 'from MidParent')
    assert.equal(leafInh.find('rootMethod', 'static')?.relationshipText, 'from GrandParent')

    const ovRoot = leafOv.require('rootField', 'static')
    const ovMid = leafOv.require('midField', 'static')
    assert.equal(ovRoot.relationshipText, 'overrides GrandParent')
    assert.equal(ovMid.relationshipText, 'overrides MidParent')
    assert.equal(leafOv.find('rootMethod', 'static')?.relationshipText, 'overrides GrandParent')
    await assertLinksToRow(specimen.site, ovRoot, grand.require('rootField', 'static'), specimenPages, 'LeafOverridden.rootField')
    await assertLinksToRow(specimen.site, ovMid, mid.require('midField', 'static'), specimenPages, 'LeafOverridden.midField')

    const concreteTag = concrete.require('tag', 'static')
    assert.equal(concreteTag.relationshipText, 'overrides AbstractBase')
    assert.equal(concrete.find('describe', 'static')?.relationshipText, 'from AbstractBase')
    assert.equal(concrete.find('execute', 'instance')?.relationshipText, 'implements AbstractBase')
    await assertLinksToRow(specimen.site, concreteTag, abs.require('tag', 'static'), specimenPages, 'ConcreteFromAbstract.tag')

    const concreteKind = genConcrete.require('kind', 'static')
    assert.equal(concreteKind.relationshipText, 'overrides GenericBase')
    assert.equal(genInherited.find('kind', 'static')?.relationshipText, 'from GenericBase')
    await assertLinksToRow(specimen.site, concreteKind, genBase.require('kind', 'static'), specimenPages, 'ConcreteGeneric.kind')
  })

  test('S10–S12: same-name static/instance separation, cross-side non-collision, and zero instance-contract binding', async () => {
    const [dualBase, dualSub, staticShadow, instanceShadow, contractImpl, classContractImpl] = await Promise.all([
      decl('DualBase'), decl('DualSub'), decl('StaticShadowSub'), decl('InstanceShadowSub'), decl('ContractImpl'), decl('ClassContractImpl'),
    ])
    for (const name of ['count', 'ping', 'label'] as const) {
      const baseStat = dualBase.require(name, 'static')
      const baseInst = dualBase.require(name, 'instance')
      const subStat = dualSub.require(name, 'static')
      const subInst = dualSub.require(name, 'instance')
      assert.notEqual(baseStat.id, baseInst.id)
      assert.notEqual(subStat.id, subInst.id)
      await assertLinksToRow(specimen.site, subStat, baseStat, specimenPages, `DualSub static ${name}`)
      await assertLinksToRow(specimen.site, subInst, baseInst, specimenPages, `DualSub instance ${name}`)
    }
    assert.equal(dualSub.find('count', 'static')?.relationshipText, 'overrides DualBase')
    assert.equal(dualSub.find('count', 'instance')?.relationshipText, 'from DualBase')
    assert.equal(dualSub.find('ping', 'static')?.relationshipText, 'from DualBase')
    assert.equal(dualSub.find('ping', 'instance')?.relationshipText, 'overrides DualBase')
    assert.equal(dualSub.find('label', 'static')?.relationshipText, 'overrides DualBase')
    assert.equal(dualSub.find('label', 'instance')?.relationshipText, 'overrides DualBase')

    assert.equal(staticShadow.find('onlyInst', 'static')?.relationshipText, '')
    assert.equal(staticShadow.find('onlyInst', 'instance')?.relationshipText, 'from InstanceOnlyBase')
    assert.equal(instanceShadow.find('onlyStat', 'instance')?.relationshipText, '')
    assert.equal(instanceShadow.find('onlyStat', 'static')?.relationshipText, 'from StaticOnlyBase')

    assert.equal(contractImpl.find('count', 'static')?.relationshipText, '')
    assert.equal(contractImpl.find('run', 'static')?.relationshipText, '')
    assert.equal(contractImpl.find('count', 'instance')?.relationshipText, 'implements RunContract')
    assert.equal(contractImpl.find('run', 'instance')?.relationshipText, 'implements RunContract')
    assert.equal(classContractImpl.find('count', 'static')?.relationshipText, '')
    assert.equal(classContractImpl.find('count', 'instance')?.relationshipText, 'implements ClassContract')
    assert.equal(classContractImpl.find('run', 'instance')?.relationshipText, 'implements ClassContract')
  })

  test('S13–S14 & S16–S17: visibility filtering, protected->public anchor safety, Function noise exclusion, static-only, and unexported/stdlib bases', async () => {
    const [visBase, visSub, bare, customToStr, staticOnly, staticOnlyChild, fromInternal, customErr] = await Promise.all([
      decl('VisBase'), decl('VisSub'), decl('BareClass'), decl('CustomToString'),
      decl('StaticOnly'), decl('StaticOnlyChild'), decl('FromInternal'), decl('CustomError'),
    ])
    assert.deepEqual(visBase.staticNames(), ['exposeCheck', 'pub'])
    assert.deepEqual(visSub.staticNames(), ['exposeCheck', 'prot', 'pub'])
    const promoted = visSub.require('prot', 'static')
    assert.equal(promoted.relationshipText, 'overrides VisBase')
    assert.equal(promoted.relationships[0]?.targetPage, visBase.homePage)
    assert.equal(promoted.relationships[0]?.targetAnchor, undefined, 'protected->public override must not emit a broken member anchor')

    const forbidden = new Set(['prototype', 'name', 'length', 'call', 'apply', 'bind', 'arguments', 'caller', 'constructor'])
    for (const m of bare.members) assert.equal(forbidden.has(m.name), false, `BareClass leaked built-in ${m.name}`)
    assert.deepEqual(bare.staticNames(), [])
    assert.ok(customToStr.find('value', 'static') && customToStr.find('toString', 'static'))
    assert.equal(customToStr.find('prototype', 'static'), undefined)

    assert.ok(staticOnly.find('version', 'static') && staticOnly.find('reset', 'static'))
    assert.equal(staticOnlyChild.find('version', 'static')?.relationshipText, 'from StaticOnly')
    assert.equal(staticOnlyChild.find('reset', 'static')?.relationshipText, 'from StaticOnly')

    assert.equal(fromInternal.find('hidden', 'static')?.relationshipText, 'from InternalBase')
    assert.equal(fromInternal.find('hidden', 'static')?.relationships[0]?.href, undefined)
    assert.equal(fromInternal.find('changed', 'static')?.relationshipText, 'overrides InternalBase')
    assert.equal(fromInternal.find('changed', 'static')?.relationships[0]?.href, undefined)

    assert.ok(customErr.find('errorCode', 'static'))
    assert.equal(customErr.find('prototype', 'static'), undefined)
  })

  test('S15: computed unique symbol [symKey] signature fidelity and quoted static overrides', async () => {
    const [symBase, symSub] = await Promise.all([decl('SymBase'), decl('SymSub')])
    const baseStat = symBase.require('[symKey]', 'static')
    const baseInst = symBase.require('[symKey]', 'instance')
    assert.doesNotMatch(baseStat.signature, /__@/, 'static unique-symbol signature must not leak internal compiler symbol id')
    assert.doesNotMatch(baseInst.signature, /__@/, 'instance unique-symbol signature must not leak internal compiler symbol id')
    assert.notEqual(baseStat.id, baseInst.id)

    const subStat = symSub.require('[symKey]', 'static')
    assert.equal(subStat.relationshipText, 'overrides SymBase')
    await assertLinksToRow(specimen.site, subStat, baseStat, specimenPages, 'SymSub[symKey]')

    const subKebab = symSub.require('kebab-op', 'static')
    assert.equal(subKebab.relationshipText, 'overrides SymBase')
    await assertLinksToRow(specimen.site, subKebab, symBase.require('kebab-op', 'static'), specimenPages, 'SymSub.kebab-op')
  })

  test("S15b: static count vs quoted instance 'static-count' unique rendered anchors, relationship targets, and search separation", async () => {
    const [base, sub] = await Promise.all([decl('QuotedStaticCollisionBase'), decl('QuotedStaticCollisionSub')])
    assert.deepEqual(base.page.duplicateIds, [], `QuotedStaticCollisionBase duplicate DOM ids: ${base.page.duplicateIds.join(', ')}`)
    assert.deepEqual(sub.page.duplicateIds, [], `QuotedStaticCollisionSub duplicate DOM ids: ${sub.page.duplicateIds.join(', ')}`)

    const baseStatCount = base.require('count', 'static')
    const baseQuotedCount = base.require('static-count', 'instance')
    const baseStatMethod = base.require('method', 'static')
    const baseQuotedMethod = base.require('static-method', 'instance')
    assert.ok(baseStatCount.id && baseQuotedCount.id)
    assert.notEqual(baseStatCount.id, baseQuotedCount.id, "static count and instance 'static-count' must render distinct DOM ids on Base")
    assert.notEqual(baseStatMethod.id, baseQuotedMethod.id, "static method and instance 'static-method' must render distinct DOM ids on Base")

    const subStatCount = sub.require('count', 'static')
    const subQuotedCount = sub.require('static-count', 'instance')
    const subStatMethod = sub.require('method', 'static')
    const subQuotedMethod = sub.require('static-method', 'instance')
    assert.notEqual(subStatCount.id, subQuotedCount.id, "static count and instance 'static-count' must render distinct DOM ids on Sub")
    assert.notEqual(subStatMethod.id, subQuotedMethod.id, "static method and instance 'static-method' must render distinct DOM ids on Sub")

    assert.equal(subStatCount.relationshipText, 'overrides QuotedStaticCollisionBase')
    assert.equal(subQuotedCount.relationshipText, 'overrides QuotedStaticCollisionBase')
    assert.equal(subStatMethod.relationshipText, 'from QuotedStaticCollisionBase')
    assert.equal(subQuotedMethod.relationshipText, 'from QuotedStaticCollisionBase')

    await assertLinksToRow(specimen.site, subStatCount, baseStatCount, specimenPages, 'QuotedStaticCollisionSub static count')
    await assertLinksToRow(specimen.site, subQuotedCount, baseQuotedCount, specimenPages, "QuotedStaticCollisionSub instance 'static-count'")
    await assertLinksToRow(specimen.site, subStatMethod, baseStatMethod, specimenPages, 'QuotedStaticCollisionSub static method')
    await assertLinksToRow(specimen.site, subQuotedMethod, baseQuotedMethod, specimenPages, "QuotedStaticCollisionSub instance 'static-method'")

    const catalog = (await specimen.site.caches.search.get('')).value
    const baseSearchUrls = new Set(
      catalog.records
        .filter((r) => r.kind === 'symbol' && r.owner === 'index.QuotedStaticCollisionBase')
        .map((r) => r.destination.url),
    )
    assert.ok(baseSearchUrls.has(`${base.homePage}#${baseStatCount.id}`), 'search catalog must preserve static count anchor')
    assert.ok(baseSearchUrls.has(`${base.homePage}#${baseQuotedCount.id}`), "search catalog must preserve instance 'static-count' anchor")
  })

  test('S18 & S20–S25: @page grouping & redirects, source fidelity, mixin/merged/ctor-interface bases, search separation, and constructor boundary', async () => {
    const [gBase, gSub, mixed, merged, mergedIface, subCtor, dualBase] = await Promise.all([
      decl('GroupedBase'), decl('GroupedSub'), decl('MixedClass'), decl('MergedClass'),
      decl('MergedWithInterface'), decl('SubFromCtorBase'), decl('DualBase'),
    ])
    assert.equal(gBase.homePage, gSub.homePage)
    assert.ok(gBase.homeAnchor && gSub.homeAnchor)
    const gBaseStat = gBase.require('count', 'static')
    const gBaseInst = gBase.require('count', 'instance')
    const gSubStat = gSub.require('count', 'static')
    assert.notEqual(gBaseStat.id, gBaseInst.id)
    assert.equal(gSubStat.relationshipText, 'overrides GroupedBase')
    await assertLinksToRow(specimen.site, gSubStat, gBaseStat, specimenPages, 'GroupedSub.count')

    const homes = (await specimen.site.caches.homes.get('')).value
    const groupedRedirectUrl = Object.entries(homes.redirects).find(([, r]) => r.declaration === 'index.GroupedBase')?.[0]
    if (groupedRedirectUrl) {
      const redirect = (await specimen.site.page(groupedRedirectUrl)).value
      assert.equal(redirect?.kind, 'redirect')
      if (redirect?.kind === 'redirect') {
        const mapped = new Set(Object.values(redirect.hashes))
        assert.ok(mapped.has(gBaseStat.id) && mapped.has(gBaseInst.id), 'GroupedBase redirect must preserve static and instance count hashes')
      }
    }

    assert.ok(dualBase.page.sourceHrefs.some((href) => /files\/src\/index\.ts\.html#L\d+/.test(href)))
    const instOffset = SPECIMEN_SOURCE.indexOf('  count = 10') + 2
    const statOffset = SPECIMEN_SOURCE.indexOf('  static count = 1') + 9
    const lineAt = (offset: number) => SPECIMEN_SOURCE.slice(0, offset).split('\n').length
    assert.equal((await specimen.site.inspectName('src/index.ts', instOffset, 0))?.definition, `files/src/index.ts.html#L${lineAt(instOffset)}`)
    assert.equal((await specimen.site.inspectName('src/index.ts', statOffset, 0))?.definition, `files/src/index.ts.html#L${lineAt(statOffset)}`)

    assert.deepEqual(mixed.require('mixinFlag', 'static').relationships, [])
    assert.ok(merged.find('ownStatic', 'static') && merged.find('instanceVal', 'instance'))
    assert.ok(mergedIface.find('tag', 'static') && mergedIface.find('extraProp', 'instance'))
    assert.equal(subCtor.require('version', 'static').relationshipText, 'from CtorBaseConstructor')
    assert.equal(subCtor.require('create', 'static').relationshipText, 'overrides CtorBaseConstructor')

    const catalog = (await specimen.site.caches.search.get('')).value
    const dualCountRecords = catalog.records.filter((r) => r.kind === 'symbol' && r.owner === 'index.DualBase' && r.name === 'count')
    const dbStat = dualBase.require('count', 'static')
    const dbInst = dualBase.require('count', 'instance')
    assert.equal(dualCountRecords.length, 2, `Expected 2 search records for DualBase.count, got ${dualCountRecords.length}`)
    const dualUrls = new Set(dualCountRecords.map((r) => r.destination.url))
    assert.ok(dualUrls.has(`${dualBase.homePage}#${dbStat.id}`) && dualUrls.has(`${dualBase.homePage}#${dbInst.id}`))

    for (const cls of ['Parent', 'Overridden', 'BareClass']) {
      const d = await decl(cls)
      assert.equal(d.find('constructor', 'static'), undefined)
      assert.equal(d.find('constructor', 'instance'), undefined)
    }
  })
})

// ---------------------------------------------------------------------------
// 2. Shrinkable Metamorphic Properties (P1–P5) — 1 reused compiler project
// ---------------------------------------------------------------------------

type MemberShape = 'field' | 'readonly-field' | 'method' | 'getter' | 'paired-accessor'
type Visibility = 'public' | 'protected' | 'private' | 'ec-private'

interface MemberSpec {
  readonly name: string
  readonly shape: MemberShape
}

const memberShapeArb = fc.constantFrom<MemberShape>('field', 'readonly-field', 'method', 'getter', 'paired-accessor')
const NAME_POOL: readonly string[] = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
const RENAME_MAP = new Map<string, string>(
  NAME_POOL.map((name, i) => [name, ['kilo', 'lima', 'mike', 'november', 'oscar', 'papa', 'quebec', 'romeo'][i]!]),
)

function renderDecl(
  spec: MemberSpec,
  opts: { readonly isStatic: boolean; readonly override?: boolean; readonly visibility?: Visibility; readonly flipPaired?: boolean },
): string {
  const vis = opts.visibility && opts.visibility !== 'ec-private' ? `${opts.visibility} ` : ''
  const stat = opts.isStatic ? 'static ' : ''
  const ov = opts.override ? 'override ' : ''
  const name = opts.visibility === 'ec-private' ? `#${spec.name}` : spec.name
  switch (spec.shape) {
    case 'field':
      return `  ${vis}${stat}${ov}${name}: number = 1`
    case 'readonly-field':
      return `  ${vis}${stat}${ov}readonly ${name}: string = 'v'`
    case 'method':
      return `  ${vis}${stat}${ov}${name}(): string { return 'ok' }`
    case 'getter':
      return `  ${vis}${stat}${ov}get ${name}(): number { return 1 }`
    case 'paired-accessor': {
      const getter = `  ${vis}${stat}${ov}get ${name}(): number { return 1 }`
      const setter = `  ${vis}${stat}${ov}set ${name}(v: number) { void v }`
      return opts.flipPaired ? `${setter}\n${getter}` : `${getter}\n${setter}`
    }
  }
}

function renderInterfaceMember(spec: MemberSpec): string {
  switch (spec.shape) {
    case 'field':
    case 'paired-accessor':
      return `  ${spec.name}: number`
    case 'readonly-field':
      return `  readonly ${spec.name}: string`
    case 'method':
      return `  ${spec.name}(): string`
    case 'getter':
      return `  readonly ${spec.name}: number`
  }
}

interface StaticContract {
  readonly name: string
  readonly relationships: readonly {
    readonly kind: string
    readonly targetRole: 'Base' | 'Other'
    readonly targetSide: 'static' | 'instance' | 'page-only' | 'unlinked'
  }[]
}

async function staticSnapshot(
  site: DocumentationSite,
  className: string,
  baseName: string,
  cache: Map<string, ObservedPage>,
): Promise<readonly StaticContract[]> {
  const { members } = await observeDeclaration(site, className, cache)
  const statics = members.filter((m) => m.isStatic).sort((a, b) => a.name.localeCompare(b.name))
  return Promise.all(
    statics.map(async (m) => ({
      name: m.name,
      relationships: await Promise.all(
        m.relationships.map(async (rel) => {
          const targetRole: 'Base' | 'Other' = rel.type === baseName ? 'Base' : 'Other'
          if (!rel.href) return { kind: rel.kind, targetRole, targetSide: 'unlinked' as const }
          const target = await resolveTarget(site, rel, cache)
          const targetSide = !target.row ? 'page-only' : target.row.isStatic ? 'static' : 'instance'
          return { kind: rel.kind, targetRole, targetSide }
        }),
      ),
    })),
  )
}

const renderClass = (header: string, lines: readonly string[]) => `export ${header} {\n${lines.join('\n')}\n}`

const invarianceCaseArb = fc
  .record({
    base: fc.array(fc.record({ shape: memberShapeArb, override: fc.boolean() }), { minLength: 1, maxLength: 4 }),
    subExtra: fc.array(memberShapeArb, { minLength: 0, maxLength: 2 }),
    origInst: fc.array(memberShapeArb, { minLength: 0, maxLength: 2 }),
    mutExtraInst: fc.array(memberShapeArb, { minLength: 0, maxLength: 2 }),
    implicitOverride: fc.boolean(),
    swapPairedOrder: fc.boolean(),
  })
  .map((d) => ({
    baseStatics: d.base.map((m, i) => ({ name: NAME_POOL[i]!, ...m })),
    subExtraStatics: d.subExtra.map((shape, i) => ({ name: NAME_POOL[4 + i]!, shape })),
    origInstances: d.origInst.map((shape, i) => ({ name: NAME_POOL[6 + i]!, shape })),
    mutExtraInstances: d.mutExtraInst.map((shape, i) => ({ name: NAME_POOL[6 + i]!, shape })),
    implicitOverride: d.implicitOverride,
    swapPairedOrder: d.swapPairedOrder,
  }))

const collisionCaseArb = fc
  .record({
    both: fc.array(
      fc.record({ shape: memberShapeArb, overrideStatic: fc.boolean(), overrideInstance: fc.boolean() }),
      { minLength: 1, maxLength: 3 },
    ),
    staticOnly: fc.array(memberShapeArb, { minLength: 0, maxLength: 1 }),
    instanceOnly: fc.array(memberShapeArb, { minLength: 0, maxLength: 1 }),
    crossIS: memberShapeArb,
    crossSI: memberShapeArb,
    promoted: memberShapeArb,
    hidden: fc.array(
      fc.record({ shape: memberShapeArb, visibility: fc.constantFrom<Visibility>('protected', 'private', 'ec-private') }),
      { minLength: 1, maxLength: 3 },
    ),
  })
  .map((d) => ({
    both: d.both.map((m, i) => ({ name: `shared${i}`, ...m })),
    staticOnly: d.staticOnly.map((shape) => ({ name: 'onlyStat', shape })),
    instanceOnly: d.instanceOnly.map((shape) => ({ name: 'onlyInst', shape })),
    crossIS: { name: 'crossIS', shape: d.crossIS },
    crossSI: { name: 'crossSI', shape: d.crossSI },
    promoted: { name: 'protPromoted', shape: d.promoted },
    hidden: d.hidden.map((m, i) => ({ name: `hidden${i}`, ...m })),
  }))

describe('static members: shrinkable metamorphic properties (P1–P5)', () => {
  test('P1 (instance independence), P2 (alpha-renaming), and P3 (declaration-order invariance)', async () => {
    await assertReaderProperty(
      'P1 (instance independence), P2 (alpha-renaming), and P3 (declaration-order invariance)',
      fc.asyncProperty(invarianceCaseArb, async (s) => {
        const rename = (spec: MemberSpec): MemberSpec => ({ name: RENAME_MAP.get(spec.name) ?? `${spec.name}_r`, shape: spec.shape })
        const overrides = s.baseStatics.filter((m) => m.override)
        const ovFlag = !s.implicitOverride

        const source = [
          renderClass('class OrigBase', [
            ...s.baseStatics.map((m) => renderDecl(m, { isStatic: true })),
            ...s.origInstances.map((m) => renderDecl(m, { isStatic: false })),
          ]),
          renderClass('class OrigSub extends OrigBase', [
            ...overrides.map((m) => renderDecl(m, { isStatic: true, override: ovFlag })),
            ...s.subExtraStatics.map((m) => renderDecl(m, { isStatic: true })),
          ]),
          renderClass('interface CollidingContract', s.baseStatics.map(renderInterfaceMember)),
          renderClass('class P1Base', [
            ...s.baseStatics.map((m) => renderDecl(m, { isStatic: true })),
            ...s.baseStatics.map((m) => renderDecl(m, { isStatic: false })),
            ...s.mutExtraInstances.map((m) => renderDecl(m, { isStatic: false })),
          ]),
          renderClass('class P1Sub extends P1Base implements CollidingContract', [
            ...overrides.map((m) => renderDecl(m, { isStatic: true, override: ovFlag })),
            ...s.subExtraStatics.map((m) => renderDecl(m, { isStatic: true })),
            ...s.baseStatics.map((m) => renderDecl(m, { isStatic: false, override: true })),
          ]),
          renderClass('class P2Base', [
            ...s.baseStatics.map((m) => renderDecl(rename(m), { isStatic: true })),
            ...s.origInstances.map((m) => renderDecl(rename(m), { isStatic: false })),
          ]),
          renderClass('class P2Sub extends P2Base', [
            ...overrides.map((m) => renderDecl(rename(m), { isStatic: true, override: ovFlag })),
            ...s.subExtraStatics.map((m) => renderDecl(rename(m), { isStatic: true })),
          ]),
          renderClass('class P3Base', [
            ...[...s.origInstances].reverse().map((m) => renderDecl(m, { isStatic: false, flipPaired: s.swapPairedOrder })),
            ...[...s.baseStatics].reverse().map((m) => renderDecl(m, { isStatic: true, flipPaired: s.swapPairedOrder })),
          ]),
          renderClass('class P3Sub extends P3Base', [
            ...[...s.subExtraStatics].reverse().map((m) => renderDecl(m, { isStatic: true, flipPaired: s.swapPairedOrder })),
            ...[...overrides].reverse().map((m) => renderDecl(m, { isStatic: true, override: ovFlag, flipPaired: s.swapPairedOrder })),
          ]),
        ].join('\n')

        live.update(source)
        const cache = await assertSiteInvariants(live.site, 'P1-P3')

        // Ground truth on OrigBase & OrigSub prevents vacuous empty-set equality
        const origBase = await staticSnapshot(live.site, 'OrigBase', 'OrigBase', cache)
        const origSub = await staticSnapshot(live.site, 'OrigSub', 'OrigBase', cache)
        const baseNames = s.baseStatics.map((m) => m.name).sort()
        const overrideSet = new Set(overrides.map((m) => m.name))

        assert.deepEqual(origBase.map((m) => m.name), baseNames, `OrigBase mismatch.\n${source}`)
        assert.deepEqual(origSub.map((m) => m.name), [...s.baseStatics, ...s.subExtraStatics].map((m) => m.name).sort(), `OrigSub mismatch.\n${source}`)
        for (const m of origSub) {
          const expected = overrideSet.has(m.name)
            ? [{ kind: 'overrides', targetRole: 'Base', targetSide: 'static' }]
            : baseNames.includes(m.name)
              ? [{ kind: 'from', targetRole: 'Base', targetSide: 'static' }]
              : []
          assert.deepEqual(m.relationships, expected, `OrigSub.${m.name} relationship mismatch.\n${source}`)
        }

        // P1: Instance mutations + colliding `implements` never perturb static contracts
        assert.deepEqual(await staticSnapshot(live.site, 'P1Base', 'P1Base', cache), origBase, `P1Base diverged.\n${source}`)
        assert.deepEqual(await staticSnapshot(live.site, 'P1Sub', 'P1Base', cache), origSub, `P1Sub diverged.\n${source}`)

        // P2: Alpha-renaming commutes with static contracts
        const renamed = (snap: readonly StaticContract[]) =>
          snap.map((e) => ({ name: RENAME_MAP.get(e.name) ?? `${e.name}_r`, relationships: e.relationships })).sort((a, b) => a.name.localeCompare(b.name))
        assert.deepEqual(await staticSnapshot(live.site, 'P2Base', 'P2Base', cache), renamed(origBase), `P2Base diverged.\n${source}`)
        assert.deepEqual(await staticSnapshot(live.site, 'P2Sub', 'P2Base', cache), renamed(origSub), `P2Sub diverged.\n${source}`)

        // P3: Member declaration reorder preserves static contracts
        assert.deepEqual(await staticSnapshot(live.site, 'P3Base', 'P3Base', cache), origBase, `P3Base diverged.\n${source}`)
        assert.deepEqual(await staticSnapshot(live.site, 'P3Sub', 'P3Base', cache), origSub, `P3Sub diverged.\n${source}`)
      }),
      { seed: SEED_INVARIANCE, runs: PROPERTY_RUNS, testFile: TEST_FILE },
    )
  })

  test('P4 (same-name collision & cross-side isolation) and P5 (visibility monotonicity)', async () => {
    await assertReaderProperty(
      'P4 (same-name collision & cross-side isolation) and P5 (visibility monotonicity)',
      fc.asyncProperty(collisionCaseArb, async (s) => {
        const sharedBaseLines = [
          ...s.staticOnly.map((m) => renderDecl(m, { isStatic: true })),
          ...s.instanceOnly.map((m) => renderDecl(m, { isStatic: false })),
          ...s.both.map((m) => renderDecl(m, { isStatic: true })),
          ...s.both.map((m) => renderDecl(m, { isStatic: false })),
          renderDecl(s.crossIS, { isStatic: false }),
          renderDecl(s.crossSI, { isStatic: true }),
        ]
        const sharedSubLines = [
          ...s.both.filter((m) => m.overrideStatic).map((m) => renderDecl(m, { isStatic: true, override: true })),
          ...s.both.filter((m) => m.overrideInstance).map((m) => renderDecl(m, { isStatic: false, override: true })),
          renderDecl(s.crossIS, { isStatic: true }),
          renderDecl(s.crossSI, { isStatic: false }),
        ]

        const source = [
          renderClass('class CleanBase', sharedBaseLines),
          renderClass('class CleanSub extends CleanBase', sharedSubLines),
          renderClass('class NoisyBase', [
            ...sharedBaseLines,
            renderDecl(s.promoted, { isStatic: true, visibility: 'protected' }),
            ...s.hidden.map((m) => renderDecl(m, { isStatic: true, visibility: m.visibility })),
          ]),
          renderClass('class NoisySub extends NoisyBase', [
            ...sharedSubLines,
            renderDecl(s.promoted, { isStatic: true, override: true, visibility: 'public' }),
          ]),
        ].join('\n')

        live.update(source)
        const cache = await assertSiteInvariants(live.site, 'P4-P5')

        const [cleanBase, cleanSub, noisyBase, noisySub] = await Promise.all([
          observeDeclaration(live.site, 'CleanBase', cache),
          observeDeclaration(live.site, 'CleanSub', cache),
          observeDeclaration(live.site, 'NoisyBase', cache),
          observeDeclaration(live.site, 'NoisySub', cache),
        ])

        for (const shared of s.both) {
          const cbStat = cleanBase.require(shared.name, 'static')
          const cbInst = cleanBase.require(shared.name, 'instance')
          const csStat = cleanSub.require(shared.name, 'static')
          const csInst = cleanSub.require(shared.name, 'instance')
          assert.notEqual(cbStat.id, cbInst.id, `CleanBase anchor collision on ${shared.name}.\n${source}`)
          assert.notEqual(csStat.id, csInst.id, `CleanSub anchor collision on ${shared.name}.\n${source}`)
          assert.equal(csStat.relationships[0]?.kind, shared.overrideStatic ? 'overrides' : 'from')
          assert.equal(csInst.relationships[0]?.kind, shared.overrideInstance ? 'overrides' : 'from')
          await assertLinksToRow(live.site, csStat, cbStat, cache, `CleanSub static ${shared.name}`)
          await assertLinksToRow(live.site, csInst, cbInst, cache, `CleanSub instance ${shared.name}`)
        }

        assert.deepEqual(cleanSub.require(s.crossIS.name, 'static').relationships, [])
        assert.equal(cleanSub.require(s.crossIS.name, 'instance').relationships[0]?.kind, 'from')
        assert.deepEqual(cleanSub.require(s.crossSI.name, 'instance').relationships, [])
        assert.equal(cleanSub.require(s.crossSI.name, 'static').relationships[0]?.kind, 'from')

        const cleanBaseSnap = await staticSnapshot(live.site, 'CleanBase', 'CleanBase', cache)
        assert.deepEqual(await staticSnapshot(live.site, 'NoisyBase', 'NoisyBase', cache), cleanBaseSnap, `NoisyBase leaked hidden statics.\n${source}`)

        const promoted = noisySub.require(s.promoted.name, 'static')
        assert.equal(promoted.relationshipText, 'overrides NoisyBase')
        assert.equal(promoted.relationships[0]?.targetPage, noisyBase.homePage)
        assert.equal(promoted.relationships[0]?.targetAnchor, undefined, `Promoted protected static emitted member anchor.\n${source}`)

        const cleanSubSnap = await staticSnapshot(live.site, 'CleanSub', 'CleanBase', cache)
        const noisySubOther = (await staticSnapshot(live.site, 'NoisySub', 'NoisyBase', cache)).filter((m) => m.name !== s.promoted.name)
        assert.deepEqual(noisySubOther, cleanSubSnap, `Hidden statics perturbed unrelated NoisySub members.\n${source}`)
      }),
      { seed: SEED_COLLISION, runs: PROPERTY_RUNS, testFile: TEST_FILE },
    )
  })
})
