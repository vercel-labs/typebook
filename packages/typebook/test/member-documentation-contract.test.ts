// Independent behavioral contract tests for member documentation ownership, provenance,
// side separation, row addressing, and bounded compiler demand.
// Derived from valid strict TypeScript semantics, SHARED-MODEL.md, and DESIGN.md.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path/posix'
import { after, before, test } from 'node:test'
import { parseFragment } from 'parse5'
import type { DocumentationSite } from '../src/site.ts'
import {
  all,
  attribute,
  byId,
  hasClass,
  isElement,
  text,
  writeProject,
  type Element,
  type Node,
  type Project,
} from './support/rendered-pages.ts'

// ---------------------------------------------------------------------------
// Project A: single-entry semantics, heritage routes, side separation, collisions
// ---------------------------------------------------------------------------

const alphaTokenSource = `
export interface Token {
  readonly id: string
  readonly scope: 'narrow'
}

export class NarrowTokenService {
  /**
   * NARROW-TOKEN-VERIFY-SUMMARY
   * @param token - NARROW-TOKEN-VERIFY-PARAM
   * @returns NARROW-TOKEN-VERIFY-RETURN
   */
  verify(token: Token): boolean {
    return token.id.length > 0 && token.scope === 'narrow'
  }
}
`

const betaTokenSource = `
import { NarrowTokenService } from './alpha-token'

export interface Token {
  readonly id: string
}

export class BroadTokenService extends NarrowTokenService {
  override verify(token: Token): boolean {
    return token.id.length > 0 /* broad-token-line */
  }
}
`

const semanticsIndexSource = `
export { NarrowTokenService, type Token as NarrowToken } from './alpha-token'
export { BroadTokenService, type Token as BroadToken } from './beta-token'

export interface Entry {
  readonly key: string
  readonly value: string
}

// C1: Exact vs broadened / optional / rest / renamed / own-doc / many-to-one
export class StoreBase {
  /**
   * BASE-READ-SUMMARY
   * @param key - BASE-READ-PARAM
   * @returns BASE-READ-RETURN
   * @example
   * store.read('k') // BASE-READ-EXAMPLE
   */
  read(key: string): Entry { return { key, value: 'base' } }
}

export class ExactReadChild extends StoreBase {
  override read(key: string): Entry { return super.read(key) /* exact-line */ }
}

export class BroadReadChild extends StoreBase {
  override read(key: string | number): Entry { return super.read(String(key)) /* broad-line */ }
}

export class OptionalReadChild extends StoreBase {
  override read(key?: string): Entry { return super.read(key ?? 'default') /* optional-line */ }
}

export class RestReadChild extends StoreBase {
  override read(key: string, ...tags: string[]): Entry {
    void tags
    return super.read(key) /* rest-line */
  }
}

export class RenamedReadChild extends StoreBase {
  override read(id: string): Entry { return super.read(id) /* renamed-line */ }
}

export class SpokenReadChild extends StoreBase {
  /** OWN-SPOKEN-SUMMARY */
  override read(key: string): Entry { return super.read(key) /* spoken-line */ }
}

export interface PayloadBox<T> {
  readonly value: T
}

export class ConcretePayloadBase {
  /**
   * CONCRETE-PAYLOAD-SUMMARY
   * @param box - CONCRETE-PAYLOAD-PARAM
   * @returns CONCRETE-PAYLOAD-RETURN
   */
  accept(box: PayloadBox<string>): number { return box.value.length }
}

export class NestedAnyPayloadChild extends ConcretePayloadBase {
  override accept(box: PayloadBox<any>): number { return String(box.value).length }
}

export class LookupBase {
  /**
   * LOOKUP-ONE-SUMMARY
   * @param key - LOOKUP-ONE-PARAM
   */
  lookup(key: string): Entry
  /**
   * LOOKUP-TWO-SUMMARY
   * @param key - LOOKUP-TWO-PARAM
   * @param fallback - LOOKUP-TWO-FALLBACK
   */
  lookup(key: string, fallback: Entry): Entry
  lookup(key: string, fallback?: Entry): Entry { return fallback ?? { key, value: 'base' } }
}

export class CombinedLookup extends LookupBase {
  override lookup(ownKey: string, ownFallback?: Entry): Entry {
    return ownFallback ? super.lookup(ownKey, ownFallback) : super.lookup(ownKey)
  }
}

// C2: Two distinct interface origins in both orders (class implements + interface extends)
export interface ProgressReporter {
  /**
   * PROGRESS-REPORT-SUMMARY
   * @param step - PROGRESS-REPORT-PARAM
   * @returns PROGRESS-REPORT-RETURN
   */
  report(step: string): boolean
}

export interface AuditReporter {
  /**
   * AUDIT-REPORT-SUMMARY
   * @param step - AUDIT-REPORT-PARAM
   * @returns AUDIT-REPORT-RETURN
   */
  report(step: string): boolean
}

export class SingleProgressReporter implements ProgressReporter {
  report(step: string): boolean { return step.length > 0 }
}

export class ProgressAudit implements ProgressReporter, AuditReporter {
  report(step: string): boolean { return step.length > 0 }
}

export class AuditProgress implements AuditReporter, ProgressReporter {
  report(step: string): boolean { return step.length > 0 }
}

export class SpokenProgressAudit implements ProgressReporter, AuditReporter {
  /** OWN-MULTI-REPORT-SUMMARY */
  report(step: string): boolean { return step.length > 0 }
}

export interface CombinedReporterAB extends ProgressReporter, AuditReporter {}
export interface CombinedReporterBA extends AuditReporter, ProgressReporter {}

export interface RedeclaredReporterAB extends ProgressReporter, AuditReporter {
  report(step: string): boolean
}

export interface RedeclaredReporterBA extends AuditReporter, ProgressReporter {
  report(step: string): boolean
}

// C3: Presenting subclass supplies interface docs for inherited method without changing base
export class SilentParent {
  dispatch(code: string): string { return code /* silent-parent-line */ }
}

export interface DispatchContract {
  /**
   * SUBCLASS-CONTRACT-DISPATCH-SUMMARY
   * @param code - SUBCLASS-CONTRACT-DISPATCH-PARAM
   * @returns SUBCLASS-CONTRACT-DISPATCH-RETURN
   */
  dispatch(code: string): string
}

export class ContractedChild extends SilentParent implements DispatchContract {}
export class UncontractedSibling extends SilentParent {}

export class DocumentedParent {
  /** PARENT-DISPATCH-SUMMARY */
  dispatch(code: string): string { return code }
}

export class ContractedOverDocChild extends DocumentedParent implements DispatchContract {}

export class SilentAncestor {
  read(key: string): Entry { return { key, value: 'silent-ancestor' } }
}

/** TRANSITIVE-CONTRACT-OWNER */
export interface TransitiveReadContract {
  /**
   * TRANSITIVE-CONTRACT-READ-SUMMARY
   * @param key - TRANSITIVE-CONTRACT-READ-PARAM
   * @returns TRANSITIVE-CONTRACT-READ-RETURN
   */
  read(key: string): Entry
}

export class ContractedMiddle extends SilentAncestor implements TransitiveReadContract {}
export class ContractedGrandchild extends ContractedMiddle {}

// C4: Actual extends vs implements route distinction and merged interface declarations
export abstract class AbstractRunner {
  /** ABSTRACT-EXEC-SUMMARY */
  abstract execute(input: string): string
}

export interface RunnerContract {
  /** CONTRACT-EXEC-SUMMARY */
  execute(input: string): string
}

export class ConcreteRunner extends AbstractRunner {
  execute(input: string): string { return input }
}

export abstract class StillAbstractRunner extends AbstractRunner {
  abstract override execute(input: string): string
}

export class InheritedConcreteRunner extends ConcreteRunner {}

export class DualRouteRunner extends AbstractRunner implements RunnerContract {
  execute(input: string): string { return input }
}

export interface MergedContract {
  /** MERGED-AUX-SUMMARY */
  aux(): void
}
export interface MergedContract extends RunnerContract {
  readonly tag: string
}

export class MergedContractImpl implements MergedContract {
  aux(): void {}
  execute(input: string): string { return input }
  readonly tag = 'merged'
}

// C5: Diamond deduplication and distinct authors with identical prose
export interface RootContract {
  /** DIAMOND-ROOT-SUMMARY */
  ping(id: string): boolean
}

export interface LeftBranch extends RootContract {}
export interface RightBranch extends RootContract {}

export interface ExtraPingContract {
  /** EXTRA-PING-SUMMARY */
  ping(id: string): boolean
}

export class DiamondImpl implements LeftBranch, RightBranch {
  ping(id: string): boolean { return id.length > 0 }
}

export class DiamondPlusExtraImpl implements LeftBranch, RightBranch, ExtraPingContract {
  ping(id: string): boolean { return id.length > 0 }
}

/** ALPHA-CONTRACT-OWNER */
export interface AlphaContract {
  /** IDENTICAL-PROSE-TOKEN */
  sync(token: string): void
}

/** BETA-CONTRACT-OWNER */
export interface BetaContract {
  /** IDENTICAL-PROSE-TOKEN */
  sync(token: string): void
}

export class TwinProseImpl implements AlphaContract, BetaContract {
  sync(token: string): void { void token }
}

export class TwinProseReversed implements BetaContract, AlphaContract {
  sync(token: string): void { void token }
}

// C6: Static/instance separation, count/Count, constructor-named members, overload collisions
export interface InstanceParseContract {
  /** INSTANCE-CONTRACT-PARSE-SUMMARY */
  parse(raw: string): Entry
}

export class DualSideBase {
  /** STATIC-LABEL-BASE-SUMMARY */
  static readonly label: string = 'base'
  /** INSTANCE-LABEL-BASE-SUMMARY */
  readonly label: string = 'base'

  /** STATIC-PARSE-BASE-SUMMARY */
  static parse(raw: string): Entry { return { key: raw, value: 'static' } }
  /** INSTANCE-PARSE-BASE-SUMMARY */
  parse(raw: string): Entry { return { key: raw, value: 'instance' } }
}

export class DualSideChild extends DualSideBase {
  static override parse(raw: string | number): Entry { return DualSideBase.parse(String(raw)) }
  override parse(raw: string): Entry { return super.parse(raw) }
}

export class SideIsolatedContractClass implements InstanceParseContract {
  static parse(raw: string): Entry { return { key: raw, value: 'static-silent' } }
  parse(raw: string): Entry { return { key: raw, value: 'instance-contract' } }
}

export class AnchorCollisionBase {
  /** COLLISION-CTOR-ONE-DOC */
  constructor(seed: string)
  /** COLLISION-CTOR-TWO-DOC */
  constructor(seed: string, retries: number)
  constructor(seed: string, retries?: number) { void [seed, retries] }

  /** COLLISION-INSTANCE-CTOR-MEMBER-DOC */
  ['constructor'](): string { return 'instance-ctor-member' }

  /** COLLISION-STATIC-CTOR-DOC */
  static ['constructor'](): string { return 'static-ctor-member' }

  /** COLLISION-LOWER-COUNT-DOC */
  readonly count: number = 1
  /** COLLISION-UPPER-COUNT-DOC */
  readonly Count: number = 2

  /** COLLISION-STATIC-RUN-DOC */
  static run(): string { return 'static' }
  /** COLLISION-INSTANCE-RUN-DOC */
  run(): string { return 'instance' }
  /** COLLISION-LITERAL-STATIC-RUN-DOC */
  'static-run'(): string { return 'literal' }

  /** COLLISION-STATIC-FMT-ONE-DOC */
  static format(x: string): string
  /** COLLISION-STATIC-FMT-TWO-DOC */
  static format(x: number): string
  static format(x: string | number): string { return String(x) }

  /** COLLISION-INSTANCE-FMT-ONE-DOC */
  format(x: string): string
  /** COLLISION-INSTANCE-FMT-TWO-DOC */
  format(x: number): string
  format(x: string | number): string { return String(x) }

  /** COLLISION-LITERAL-FMT-TWO-DOC */
  'format-2'(): string { return 'literal-2' }
}

export class AnchorCollisionChild extends AnchorCollisionBase {}

// C8: Own overloads and private/protected controls
export interface ClientOptions {
  readonly endpoint: string
}

export class Ledger {
  /**
   * LEDGER-FETCH-ONE-SUMMARY
   * @param id - LEDGER-FETCH-ONE-PARAM
   */
  fetch(id: string): Entry
  /**
   * LEDGER-FETCH-TWO-SUMMARY
   * @param ids - LEDGER-FETCH-TWO-PARAM
   */
  fetch(ids: readonly string[]): readonly Entry[]
  fetch(idOrIds: string | readonly string[]): Entry | readonly Entry[] {
    return typeof idOrIds === 'string'
      ? { key: idOrIds, value: 'one' }
      : idOrIds.map((key) => ({ key, value: 'many' }))
  }
}

export class ProtectedClient {
  /**
   * PROTECTED-CTOR-SUMMARY
   * @param options - PROTECTED-CTOR-PARAM
   */
  protected constructor(readonly options: ClientOptions) {}
}

export class PrivateClient {
  /** PRIVATE-CTOR-SECRET-DOC */
  private constructor(private readonly secretKey: string) { void secretKey }
  /** PRIVATE-METHOD-SECRET-DOC */
  private secretOp(token: string): string { return token }
  /** PUBLIC-STATUS-SUMMARY */
  status(): string { return 'ok' }
}
`

// ---------------------------------------------------------------------------
// Project B: multi-directory relative URL provenance with real 200 decoys + demand
// ---------------------------------------------------------------------------

const provenanceFiles: Readonly<Record<string, string>> = {
  'src/origin/notes.md': '# Origin Notes\n\nORIGIN-NOTES-AUTHORED-901\n',
  'src/derived/notes.md': '# Derived Notes\n\nDECOY-NOTES-CHILD-902\n',
  'src/contracts/notes.md': '# Contract Notes\n\nCONTRACT-NOTES-903\n',
  'src/origin/base-store.ts': `
export interface OriginEntry {
  readonly key: string
}

export class OriginStore {
  /**
   * ORIGIN-READ-SUMMARY. Read [origin notes](./notes.md).
   * @param key - Key described in [origin param notes](./notes.md).
   * @returns Entry described in [origin return notes](./notes.md).
   */
  read(key: string): OriginEntry { return { key } }

  /** ORIGIN-FIND-ONE. See [origin find notes](./notes.md). */
  find(key: string): OriginEntry
  /** ORIGIN-FIND-TWO. See [origin find fallback notes](./notes.md). */
  find(key: string, fallback: OriginEntry): OriginEntry
  find(key: string, fallback?: OriginEntry): OriginEntry { return fallback ?? { key } }
}

export class SilentOriginParent {
  dispatch(code: string): string { return code }
}
`,
  'src/contracts/reader-contract.ts': `
export interface ReaderContract {
  /** CONTRACT-DISPATCH-SUMMARY. See [contract notes](./notes.md). */
  dispatch(code: string): string
}
`,
  'src/derived/child-store.ts': `
import { OriginStore, SilentOriginParent, type OriginEntry } from '../origin/base-store'
import type { ReaderContract } from '../contracts/reader-contract'

/** Child intro links [child own notes](./notes.md) to prove the decoy is published. */
export class SilentDerivedStore extends OriginStore {}

export class ExactOverrideDerivedStore extends OriginStore {
  override read(key: string): OriginEntry { return super.read(key) }
}

export class BroadOverrideDerivedStore extends OriginStore {
  override read(key: string | number): OriginEntry { return super.read(String(key)) }
}

export class CombinedOverrideDerivedStore extends OriginStore {
  override find(ownKey: string, ownFallback?: OriginEntry): OriginEntry {
    return ownFallback ? super.find(ownKey, ownFallback) : super.find(ownKey)
  }
}

export class ContractedDerivedStore extends SilentOriginParent implements ReaderContract {}

export class TransitiveContractedDerivedStore extends ContractedDerivedStore {}
`,
  'src/case-stability.ts': `
export class CaseStableBox {
  /** CASE-UPPER-COUNT-DOC */
  readonly Count: number = 2
  /** CASE-OTHER-DOC */
  readonly total: number = 10
}
`,
  'src/unrelated.ts': 'export const unrelatedMarker = 1\n',
  'src/index.ts': `
export { OriginStore, SilentOriginParent, type OriginEntry } from './origin/base-store'
export type { ReaderContract } from './contracts/reader-contract'
export {
  SilentDerivedStore,
  ExactOverrideDerivedStore,
  BroadOverrideDerivedStore,
  CombinedOverrideDerivedStore,
  ContractedDerivedStore,
  TransitiveContractedDerivedStore,
} from './derived/child-store'
export { CaseStableBox } from './case-stability'
export { unrelatedMarker } from './unrelated'
`,
}

// ---------------------------------------------------------------------------
// Focused local observer helpers (agreed public markup, no speculative fallbacks)
// ---------------------------------------------------------------------------

interface ObservedLink {
  readonly href: string
  readonly text: string
}

interface ObservedOrigin {
  readonly route: string | undefined
  readonly text: string
  readonly relationshipLinks: readonly ObservedLink[]
  readonly proseLinks: readonly ObservedLink[]
}

interface ObservedRow {
  readonly id: string | undefined
  readonly side: 'static' | 'instance'
  readonly kind: 'constructor' | 'property' | 'method'
  readonly signature: string
  readonly relationshipText: string
  readonly relationshipLinks: readonly ObservedLink[]
  readonly ownProseText: string
  readonly ownProseLinks: readonly ObservedLink[]
  readonly sourceLinks: readonly ObservedLink[]
  readonly attributed: readonly ObservedOrigin[]
  readonly allText: string
}

interface ObservedDeclaration {
  readonly url: string
  readonly fullMain: Node
  readonly outline: Node
  readonly summaryLinks: readonly ObservedLink[]
  readonly constructionNotice: string
  readonly constructors: readonly ObservedRow[]
  readonly properties: readonly ObservedRow[]
  readonly methods: readonly ObservedRow[]
  readonly scopeText: string
}

interface FollowedDestination {
  readonly url: string
  readonly fragment: string | undefined
  readonly pageHeading: string
  readonly pageText: string
  readonly ownerHeading: string
  readonly ownerText: string
  readonly targetText: string
}

const elementChildren = (node: Node): Element[] =>
  'childNodes' in node ? node.childNodes.filter(isElement) : []

const isSupportingScope = (el: Element): boolean =>
  hasClass(el, 'supporting-types') || hasClass(el, 'supporting-type')

function collectLinks(nodes: readonly Node[]): ObservedLink[] {
  const links: ObservedLink[] = []
  for (const node of nodes) {
    for (const anchor of all(node, (el) => el.tagName === 'a')) {
      const href = attribute(anchor, 'href')
      if (href !== undefined) links.push({ href, text: text(anchor) })
    }
  }
  return links
}

function ownDocumentation(row: Element): { readonly docNodes: Element[]; readonly proseNodes: Element[] } {
  const direct = elementChildren(row)
  const docNodes = direct.filter((child) => hasClass(child, 'prose'))
  const proseNodes = [...docNodes]
  const parts = direct.find((child) => hasClass(child, 'callable-parts'))
  if (parts) {
    for (const child of elementChildren(parts)) {
      if (hasClass(child, 'prose')) {
        docNodes.push(child)
        proseNodes.push(child)
      } else if (child.tagName === 'ul' && hasClass(child, 'parameters')) {
        docNodes.push(child)
        for (const paramItem of elementChildren(child).filter((el) => el.tagName === 'li')) {
          proseNodes.push(...elementChildren(paramItem).filter((el) => hasClass(el, 'prose')))
        }
      }
    }
  }
  return { docNodes, proseNodes }
}

function extractAttributedOrigins(partsEl: Element | undefined, label: string): ObservedOrigin[] {
  if (!partsEl) return []
  const lists = elementChildren(partsEl).filter(
    (child) => child.tagName === 'ul' && hasClass(child, 'inherited-documentation'),
  )
  const origins: ObservedOrigin[] = []
  for (const list of lists) {
    const route = attribute(list, 'data-route')
    const items = elementChildren(list).filter((child) => child.tagName === 'li')
    assert.ok(items.length > 0, `${label}: attributed ul.inherited-documentation must contain at least one direct <li> row`)
    for (const item of items) {
      const relNodes = elementChildren(item).filter((child) => hasClass(child, 'member-relationships'))
      origins.push({
        route,
        text: text(item),
        relationshipLinks: collectLinks(relNodes),
        proseLinks: collectLinks(ownDocumentation(item).proseNodes),
      })
    }
  }
  return origins
}

function sectionRole(
  section: Element,
  label: string,
): { readonly side: 'static' | 'instance'; readonly kind: 'constructor' | 'property' | 'method' } {
  const heading = elementChildren(section).find((child) => child.tagName === 'h2')
  const headingText = heading ? text(heading) : ''
  if (hasClass(section, 'constructors')) {
    assert.ok(!heading || headingText === 'Constructors', `${label}: unexpected constructors heading ${JSON.stringify(headingText)}`)
    return { side: 'instance', kind: 'constructor' }
  }
  assert.ok(heading, `${label}: member-section is missing its direct <h2> heading`)
  switch (headingText) {
    case 'Properties': return { side: 'instance', kind: 'property' }
    case 'Methods': return { side: 'instance', kind: 'method' }
    case 'Static properties': return { side: 'static', kind: 'property' }
    case 'Static methods': return { side: 'static', kind: 'method' }
    default: assert.fail(`${label}: unexpected member-section heading ${JSON.stringify(headingText)}`)
  }
}

async function assertZeroDiagnostics(site: DocumentationSite, label: string): Promise<void> {
  const compiler = await site.compiler()
  const diagnostics = await compiler.use(async (state) => {
    const [syntactic, bind, semantic] = await Promise.all([
      state.program.getSyntacticDiagnostics(),
      state.program.getBindDiagnostics(),
      state.program.getSemanticDiagnostics(),
    ])
    return [...syntactic, ...bind, ...semantic]
  })
  assert.equal(
    diagnostics.length,
    0,
    `${label}: expected 0 TypeScript diagnostics, got ${diagnostics.length}:\n${diagnostics.map((d) => `TS${d.code}: ${d.text}`).join('\n')}`,
  )
}

/**
 * Locates a declaration's page via `homes` (setup only, never as a link oracle) and reads its
 * direct public rows from each section's nearest `<ul class="members">`, strictly separate from
 * nested `<ul class="members inherited-documentation">` origin cards and supporting types.
 */
async function openDeclaration(site: DocumentationSite, declaration: string): Promise<ObservedDeclaration> {
  const home = (await site.caches.homes.get('')).value.homes[declaration]
  assert.ok(home, `${declaration}: declaration has a home`)
  assert.equal(home.anchor, undefined, `${declaration}: expected top-level declaration page`)
  const page = (await site.page(home.page)).value
  assert.ok(page?.kind === 'page' && page.found, `${declaration}: ${home.page} resolves to a found page`)
  const fullMain = parseFragment(page.main)
  const outline = parseFragment(page.outline)

  const directChildren = elementChildren(fullMain).filter((el) => !isSupportingScope(el))
  const summaryNodes = directChildren.filter((el) => hasClass(el, 'summary'))
  const sections = directChildren.filter((el) => el.tagName === 'section' && hasClass(el, 'member-section') && !hasClass(el, 'see-also'))

  let constructionNotice = ''
  const constructors: ObservedRow[] = []
  const properties: ObservedRow[] = []
  const methods: ObservedRow[] = []

  for (const section of sections) {
    const { side, kind } = sectionRole(section, declaration)
    const sectionKids = elementChildren(section)
    if (kind === 'constructor') {
      const notices = sectionKids.filter((el) => hasClass(el, 'construction-access'))
      if (notices.length > 0) constructionNotice = notices.map(text).join(' ').trim()
    }

    const memberLists = sectionKids.filter(
      (el) => el.tagName === 'ul' && hasClass(el, 'members') && !hasClass(el, 'inherited-documentation'),
    )
    if (kind === 'constructor') {
      assert.ok(memberLists.length <= 1, `${declaration}: expected at most 1 direct <ul class="members"> in constructors section`)
      if (memberLists.length === 0) {
        assert.ok(constructionNotice.length > 0, `${declaration}: constructors section without member list must render construction notice`)
        continue
      }
    } else {
      assert.equal(memberLists.length, 1, `${declaration}: ${side} ${kind} section must contain exactly 1 direct <ul class="members">`)
    }

    for (const item of elementChildren(memberLists[0]!).filter((el) => el.tagName === 'li')) {
      assert.ok(hasClass(item, 'member'), `${declaration}: direct <li> in <ul class="members"> must have class "member"`)
      if (hasClass(item, 'member-introduction')) continue

      const direct = elementChildren(item)
      const sigEl = all(item, (el) => el.tagName === 'code' && hasClass(el, 'member-signature'))[0]
      assert.ok(sigEl, `${declaration}: a member row has its signature before any attributed documentation`)
      const signature = text(sigEl)
      const relNodes = direct.filter((el) => hasClass(el, 'member-relationships'))
      const partsEl = direct.find((el) => hasClass(el, 'callable-parts'))
      const sourceNodes = partsEl ? elementChildren(partsEl).filter((el) => hasClass(el, 'member-source')) : []
      const { docNodes, proseNodes } = ownDocumentation(item)

      const row: ObservedRow = {
        id: attribute(item, 'id'),
        side,
        kind,
        signature,
        relationshipText: relNodes.map(text).join(' ').trim(),
        relationshipLinks: collectLinks(relNodes),
        ownProseText: docNodes.map(text).join(' ').trim(),
        ownProseLinks: collectLinks(proseNodes),
        sourceLinks: collectLinks(sourceNodes),
        attributed: extractAttributedOrigins(partsEl, `${declaration}.${signature}`),
        allText: text(item),
      }
      if (kind === 'constructor') constructors.push(row)
      else if (kind === 'property') properties.push(row)
      else methods.push(row)
    }
  }

  return {
    url: home.page,
    fullMain,
    outline,
    summaryLinks: collectLinks(summaryNodes),
    constructionNotice,
    constructors,
    properties,
    methods,
    scopeText: directChildren.map(text).join(' ').replace(/\s+/g, ' ').trim(),
  }
}

function requireCallableRows(
  rows: readonly ObservedRow[],
  expectedPrefixes: readonly string[],
  label: string,
): readonly ObservedRow[] {
  assert.equal(
    rows.length,
    expectedPrefixes.length,
    `${label}: expected ${expectedPrefixes.length} direct callable row(s) [${expectedPrefixes.join(', ')}], got ${rows.length} [${rows.map((r) => r.signature).join(', ')}]`,
  )
  for (const [index, expected] of expectedPrefixes.entries()) {
    const row = rows[index]!
    assert.ok(
      row.signature.startsWith(expected),
      `${label}: row ${index} expected invocation prefix ${JSON.stringify(expected)}, got ${JSON.stringify(row.signature)}`,
    )
  }
  return rows
}

function nearestOwningSection(target: Element): Element | undefined {
  let current: Node | null = target
  while (current && isElement(current)) {
    if (
      current.tagName === 'section' &&
      (hasClass(current, 'supporting-type') || hasClass(current, 'reference-section'))
    ) {
      return current
    }
    current = current.parentNode
  }
  return undefined
}

function ownScopeText(container: Node): string {
  if (!('childNodes' in container)) return text(container)
  return container.childNodes
    .filter((child) => !isElement(child) || !isSupportingScope(child))
    .map(text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Follows an actual local site route and verifies destination availability and decoded fragment target. */
async function followLink(site: DocumentationSite, fromUrl: string, href: string | undefined): Promise<FollowedDestination> {
  assert.ok(href !== undefined && href.length > 0, `${fromUrl}: expected non-empty local href`)
  assert.ok(!/^(?:https?:|mailto:|\/\/)/i.test(href), `${fromUrl}: expected local route, got external href ${JSON.stringify(href)}`)
  const hashAt = href.indexOf('#')
  const rawPath = hashAt >= 0 ? href.slice(0, hashAt) : href
  const rawFragment = hashAt >= 0 ? href.slice(hashAt + 1) : undefined
  const fragment = rawFragment !== undefined && rawFragment.length > 0 ? decodeURIComponent(rawFragment) : undefined
  const resolved = rawPath ? path.normalize(path.join(path.dirname(fromUrl), decodeURIComponent(rawPath))) : fromUrl
  assert.ok(!resolved.startsWith('..') && !resolved.startsWith('/'), `${fromUrl} -> ${href} escaped site root (${resolved})`)
  const answer = (await site.page(resolved)).value
  assert.ok(answer?.kind === 'page' && answer.found, `${fromUrl} -> ${href} (${resolved}) must resolve to a found page`)
  const doc = parseFragment(answer.main)
  const headingEl = all(doc, (el) => el.tagName === 'h1')[0]
  const pageHeading = headingEl ? text(headingEl) : ''
  const pageText = text(doc)
  if (fragment !== undefined) {
    const target = byId(doc, fragment)
    assert.ok(target, `${fromUrl} -> ${href} (${resolved}#${fragment}) must target an existing element`)
    const ownerSection = nearestOwningSection(target)
    const ownerHeadingEl = ownerSection
      ? elementChildren(ownerSection).find((child) => child.tagName === 'h2')
      : headingEl
    const ownerHeading = ownerHeadingEl ? text(ownerHeadingEl) : ''
    const ownerText = ownScopeText(ownerSection ?? doc)
    return { url: resolved, fragment, pageHeading, pageText, ownerHeading, ownerText, targetText: text(target) }
  }
  const ownerText = ownScopeText(doc)
  return { url: resolved, fragment: undefined, pageHeading, pageText, ownerHeading: pageHeading, ownerText, targetText: pageText }
}

function assertNoDuplicateIds(root: Node, label: string): void {
  const seen = new Set<string>()
  const duplicates: string[] = []
  for (const el of all(root, (candidate) => attribute(candidate, 'id') !== undefined)) {
    const id = attribute(el, 'id')!
    if (seen.has(id)) duplicates.push(id)
    seen.add(id)
  }
  assert.deepEqual(duplicates, [], `${label}: duplicate id attributes found`)
}

async function assertOutlineCovers(
  site: DocumentationSite,
  page: ObservedDeclaration,
  markers: readonly string[],
  label: string,
): Promise<void> {
  const targets = new Map<string, string>()
  for (const link of collectLinks([page.outline]).filter((candidate) => candidate.href.startsWith('#'))) {
    const dest = await followLink(site, page.url, link.href)
    for (const marker of markers) {
      if (dest.targetText.includes(marker)) {
        for (const other of markers) {
          if (other !== marker) assert.ok(!dest.targetText.includes(other), `${label}: outline link for ${marker} must not match ${other}`)
        }
        targets.set(marker, `${dest.url}#${dest.fragment ?? ''}`)
      }
    }
  }
  assert.equal(targets.size, markers.length, `${label}: outline reaches all ${markers.length} expected entries`)
  assert.equal(new Set(targets.values()).size, markers.length, `${label}: outline entries use distinct fragments`)
}

const countOccurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1

function requireOriginByMarker(origins: readonly ObservedOrigin[], marker: string, label: string): ObservedOrigin {
  const matches = origins.filter((origin) => origin.text.includes(marker))
  assert.equal(matches.length, 1, `${label}: expected exactly 1 attributed origin containing ${marker}, found ${matches.length}`)
  return matches[0]!
}

// ---------------------------------------------------------------------------
// Fixture lifecycle
// ---------------------------------------------------------------------------

let semanticsProject: Project
let provenanceProject: Project

before(async () => {
  semanticsProject = await writeProject('member-doc-semantics', ['src/index.ts'], {
    'src/alpha-token.ts': alphaTokenSource,
    'src/beta-token.ts': betaTokenSource,
    'src/index.ts': semanticsIndexSource,
  })
  provenanceProject = await writeProject('member-doc-provenance', ['src/index.ts'], provenanceFiles)
  await assertZeroDiagnostics(semanticsProject.site, 'member-doc-semantics')
  await assertZeroDiagnostics(provenanceProject.site, 'member-doc-provenance')
})

after(async () => {
  await Promise.all([semanticsProject?.close(), provenanceProject?.close()])
})

// ---------------------------------------------------------------------------
// C1: Exact override vs broadened / optional / rest / renamed / same-name symbol / many-to-one
// ---------------------------------------------------------------------------

test('C1: exact override adopts single-origin docs; broadened, optional, rest, renamed, distinct-symbol, nested-any, and many-to-one overrides attribute without promoting to child calls', async () => {
  const { site } = semanticsProject

  // Exact matching override adopts base summary, @param, @returns, @example as own prose.
  const exact = await openDeclaration(site, 'index.ExactReadChild')
  const [exactRead] = requireCallableRows(exact.methods, ['override read(key: string): Entry'], 'ExactReadChild')
  assert.equal(exactRead!.attributed.length, 0, 'ExactReadChild.read adopts unambiguously with 0 attributed origins')
  for (const marker of ['BASE-READ-SUMMARY', 'BASE-READ-PARAM', 'BASE-READ-RETURN', 'BASE-READ-EXAMPLE']) {
    assert.ok(exactRead!.ownProseText.includes(marker), `ExactReadChild.read own prose includes ${marker}`)
  }
  assert.match(exactRead!.relationshipText, /overrides\s+StoreBase/)
  assert.ok(exactRead!.relationshipLinks.length >= 1, 'ExactReadChild.read links to StoreBase')
  const baseTarget = await followLink(site, exact.url, exactRead!.relationshipLinks[0]!.href)
  assert.ok(baseTarget.targetText.includes('BASE-READ-SUMMARY'), 'StoreBase relationship link reaches base read row')
  assert.ok(exactRead!.sourceLinks.length >= 1, 'ExactReadChild.read links to its own source line')
  const exactSource = await followLink(site, exact.url, exactRead!.sourceLinks[0]!.href)
  assert.ok(exactSource.targetText.includes('exact-line'), 'ExactReadChild source link points to child override line')

  // Broadened-input, optional-param, rest-param, and renamed-param valid overrides must attribute, never adopt.
  const attributedControls: readonly (readonly [string, string])[] = [
    ['index.BroadReadChild', 'override read(key: string | number): Entry'],
    ['index.OptionalReadChild', 'override read(key?: string): Entry'],
    ['index.RestReadChild', 'override read(key: string, ...tags: string[]): Entry'],
    ['index.RenamedReadChild', 'override read(id: string): Entry'],
  ]
  for (const [declaration, expectedPrefix] of attributedControls) {
    const page = await openDeclaration(site, declaration)
    const [row] = requireCallableRows(page.methods, [expectedPrefix], declaration)
    assert.equal(row!.ownProseText, '', `${declaration}.read must not adopt base docs as own prose`)
    assert.equal(row!.attributed.length, 1, `${declaration}.read attributes exactly 1 origin`)
    const origin = row!.attributed[0]!
    for (const marker of ['BASE-READ-SUMMARY', 'BASE-READ-PARAM', 'BASE-READ-RETURN', 'BASE-READ-EXAMPLE']) {
      assert.ok(origin.text.includes(marker), `${declaration}.read attributed origin includes ${marker}`)
    }
    assert.ok(origin.relationshipLinks.length >= 1, `${declaration}.read attributed origin links to StoreBase`)
    const dest = await followLink(site, page.url, origin.relationshipLinks[0]!.href)
    assert.ok(dest.targetText.includes('BASE-READ-SUMMARY'), `${declaration}.read origin link reaches StoreBase.read`)
  }

  // Distinct Token symbols with identical printed name (`Token`) and broader child input must not adopt by spelling.
  const broadToken = await openDeclaration(site, 'index.BroadTokenService')
  const [broadVerify] = requireCallableRows(broadToken.methods, ['override verify(token: Token): boolean'], 'BroadTokenService')
  assert.equal(broadVerify!.ownProseText, '', 'BroadTokenService.verify must not silently adopt narrow Token docs by printed name')
  assert.equal(broadVerify!.attributed.length, 1, 'BroadTokenService.verify attributes NarrowTokenService.verify')
  for (const marker of ['NARROW-TOKEN-VERIFY-SUMMARY', 'NARROW-TOKEN-VERIFY-PARAM', 'NARROW-TOKEN-VERIFY-RETURN']) {
    assert.ok(broadVerify!.attributed[0]!.text.includes(marker), `BroadTokenService attributed origin includes ${marker}`)
  }
  assert.ok(broadVerify!.attributed[0]!.relationshipLinks.length >= 1, 'BroadTokenService attributed origin links to NarrowTokenService')
  const narrowDest = await followLink(site, broadToken.url, broadVerify!.attributed[0]!.relationshipLinks[0]!.href)
  assert.ok(narrowDest.targetText.includes('NARROW-TOKEN-VERIFY-SUMMARY'), 'origin link reaches NarrowTokenService.verify')
  assert.equal(narrowDest.pageHeading, 'NarrowTokenService')

  // Nested `any` vs concrete parameter type is mutually assignable in TS yet must conservatively attribute.
  const nestedAny = await openDeclaration(site, 'index.NestedAnyPayloadChild')
  const [nestedAccept] = requireCallableRows(
    nestedAny.methods,
    ['override accept(box: PayloadBox<any>): number'],
    'NestedAnyPayloadChild',
  )
  assert.equal(nestedAccept!.ownProseText, '', 'nested any parameter must not adopt concrete parameter docs via mutual assignability')
  assert.equal(nestedAccept!.attributed.length, 1, 'NestedAnyPayloadChild.accept conservatively attributes ConcretePayloadBase')
  for (const marker of ['CONCRETE-PAYLOAD-SUMMARY', 'CONCRETE-PAYLOAD-PARAM', 'CONCRETE-PAYLOAD-RETURN']) {
    assert.ok(nestedAccept!.attributed[0]!.text.includes(marker), `NestedAnyPayloadChild attributed origin includes ${marker}`)
  }
  assert.ok(nestedAccept!.attributed[0]!.relationshipLinks.length >= 1, 'NestedAnyPayloadChild origin links to ConcretePayloadBase')
  const payloadDest = await followLink(site, nestedAny.url, nestedAccept!.attributed[0]!.relationshipLinks[0]!.href)
  assert.equal(payloadDest.pageHeading, 'ConcretePayloadBase')
  assert.ok(payloadDest.targetText.includes('CONCRETE-PAYLOAD-SUMMARY'))

  // Own documentation wins and suppresses base prose.
  const spoken = await openDeclaration(site, 'index.SpokenReadChild')
  const [spokenRead] = requireCallableRows(spoken.methods, ['override read(key: string): Entry'], 'SpokenReadChild')
  assert.ok(spokenRead!.ownProseText.includes('OWN-SPOKEN-SUMMARY'))
  assert.ok(!spokenRead!.allText.includes('BASE-READ-SUMMARY'))
  assert.equal(spokenRead!.attributed.length, 0)

  // Many-to-one override keeps 1 child callable row and attributes both base overloads with exact target markers.
  const combined = await openDeclaration(site, 'index.CombinedLookup')
  const [combinedLookup] = requireCallableRows(
    combined.methods,
    ['override lookup(ownKey: string, ownFallback?: Entry): Entry'],
    'CombinedLookup',
  )
  assert.equal(combinedLookup!.ownProseText, '', 'CombinedLookup.lookup has no own prose')
  assert.equal(combinedLookup!.attributed.length, 2, 'CombinedLookup.lookup attributes both LookupBase overloads')
  const oneOrigin = requireOriginByMarker(combinedLookup!.attributed, 'LOOKUP-ONE-SUMMARY', 'CombinedLookup overload 1')
  const twoOrigin = requireOriginByMarker(combinedLookup!.attributed, 'LOOKUP-TWO-SUMMARY', 'CombinedLookup overload 2')
  assert.ok(oneOrigin.text.includes('LOOKUP-ONE-PARAM'))
  assert.ok(twoOrigin.text.includes('LOOKUP-TWO-PARAM') && twoOrigin.text.includes('LOOKUP-TWO-FALLBACK'))
  assert.ok(oneOrigin.relationshipLinks.length >= 1 && twoOrigin.relationshipLinks.length >= 1)
  const oneDest = await followLink(site, combined.url, oneOrigin.relationshipLinks[0]!.href)
  const twoDest = await followLink(site, combined.url, twoOrigin.relationshipLinks[0]!.href)
  assert.ok(oneDest.targetText.includes('LOOKUP-ONE-SUMMARY') && !oneDest.targetText.includes('LOOKUP-TWO-SUMMARY'))
  assert.ok(twoDest.targetText.includes('LOOKUP-TWO-SUMMARY') && !twoDest.targetText.includes('LOOKUP-ONE-SUMMARY'))
  assert.notEqual(`${oneDest.url}#${oneDest.fragment ?? ''}`, `${twoDest.url}#${twoDest.fragment ?? ''}`)
})

// ---------------------------------------------------------------------------
// C2: Two distinct interface origins reversed (class implements + interface extends)
// ---------------------------------------------------------------------------

test('C2: two distinct interface origins show both attributed explanations regardless of implements or extends order', async () => {
  const { site } = semanticsProject

  // Single-interface control adopts unambiguously.
  const single = await openDeclaration(site, 'index.SingleProgressReporter')
  const [singleReport] = requireCallableRows(single.methods, ['report(step: string): boolean'], 'SingleProgressReporter')
  assert.equal(singleReport!.attributed.length, 0)
  for (const marker of ['PROGRESS-REPORT-SUMMARY', 'PROGRESS-REPORT-PARAM', 'PROGRESS-REPORT-RETURN']) {
    assert.ok(singleReport!.ownProseText.includes(marker), `SingleProgressReporter.report includes ${marker}`)
  }

  // Own-doc multi-interface control keeps own prose without attribution overwrite.
  const spoken = await openDeclaration(site, 'index.SpokenProgressAudit')
  const [spokenReport] = requireCallableRows(spoken.methods, ['report(step: string): boolean'], 'SpokenProgressAudit')
  assert.ok(spokenReport!.ownProseText.includes('OWN-MULTI-REPORT-SUMMARY'))
  assert.ok(!spokenReport!.allText.includes('PROGRESS-REPORT-SUMMARY'))
  assert.ok(!spokenReport!.allText.includes('AUDIT-REPORT-SUMMARY'))
  assert.equal(spokenReport!.attributed.length, 0)

  // Both clause orders for class `implements`, interface `extends` (inherited), and interface `extends` (redeclared).
  const reversedPairs: readonly string[] = [
    'index.ProgressAudit',
    'index.AuditProgress',
    'index.CombinedReporterAB',
    'index.CombinedReporterBA',
    'index.RedeclaredReporterAB',
    'index.RedeclaredReporterBA',
  ]
  for (const declaration of reversedPairs) {
    const page = await openDeclaration(site, declaration)
    const [row] = requireCallableRows(page.methods, ['report(step: string): boolean'], declaration)
    assert.equal(row!.ownProseText, '', `${declaration}.report must not silently pick one interface`)
    assert.equal(row!.attributed.length, 2, `${declaration}.report must attribute both interfaces`)
    const progress = requireOriginByMarker(row!.attributed, 'PROGRESS-REPORT-SUMMARY', `${declaration} ProgressReporter`)
    const audit = requireOriginByMarker(row!.attributed, 'AUDIT-REPORT-SUMMARY', `${declaration} AuditReporter`)
    assert.ok(progress.text.includes('PROGRESS-REPORT-PARAM') && progress.text.includes('PROGRESS-REPORT-RETURN'))
    assert.ok(audit.text.includes('AUDIT-REPORT-PARAM') && audit.text.includes('AUDIT-REPORT-RETURN'))
    assert.ok(progress.relationshipLinks.length >= 1 && audit.relationshipLinks.length >= 1)
    const progressDest = await followLink(site, page.url, progress.relationshipLinks[0]!.href)
    const auditDest = await followLink(site, page.url, audit.relationshipLinks[0]!.href)
    assert.ok(progressDest.targetText.includes('PROGRESS-REPORT-SUMMARY'))
    assert.ok(auditDest.targetText.includes('AUDIT-REPORT-SUMMARY'))
    assert.notEqual(progressDest.url, auditDest.url, `${declaration}: two interface origins resolve to distinct pages`)
  }
})

// ---------------------------------------------------------------------------
// C3: Subclass supplies interface docs for inherited method without changing base page
// ---------------------------------------------------------------------------

test('C3: presenting subclass supplies interface docs for inherited member while base and sibling pages remain unchanged', async () => {
  const { site } = semanticsProject

  const assertSilentParentUnchanged = async (phase: string) => {
    const parent = await openDeclaration(site, 'index.SilentParent')
    const [dispatch] = requireCallableRows(parent.methods, ['dispatch(code: string): string'], `SilentParent (${phase})`)
    assert.equal(dispatch!.ownProseText, '', `SilentParent.dispatch has no own prose (${phase})`)
    assert.equal(dispatch!.attributed.length, 0, `SilentParent.dispatch has 0 attributed origins (${phase})`)
    assert.ok(!parent.scopeText.includes('SUBCLASS-CONTRACT-DISPATCH-SUMMARY'), `SilentParent has no subclass contract doc (${phase})`)
    assert.ok(!parent.scopeText.includes('DispatchContract'), `SilentParent does not name DispatchContract (${phase})`)
  }

  const assertDocumentedParentUnchanged = async (phase: string) => {
    const parent = await openDeclaration(site, 'index.DocumentedParent')
    const [dispatch] = requireCallableRows(parent.methods, ['dispatch(code: string): string'], `DocumentedParent (${phase})`)
    assert.ok(dispatch!.ownProseText.includes('PARENT-DISPATCH-SUMMARY'), `DocumentedParent keeps own summary (${phase})`)
    assert.equal(dispatch!.attributed.length, 0, `DocumentedParent has 0 attributed origins (${phase})`)
    assert.ok(!parent.scopeText.includes('SUBCLASS-CONTRACT-DISPATCH-SUMMARY'), `DocumentedParent never leaks subclass contract (${phase})`)
  }

  await assertSilentParentUnchanged('before subclass')
  await assertDocumentedParentUnchanged('before subclass')

  // Subclass supplies interface documentation for silent inherited method.
  const contracted = await openDeclaration(site, 'index.ContractedChild')
  const [contractedDispatch] = requireCallableRows(contracted.methods, ['dispatch(code: string): string'], 'ContractedChild')
  for (const marker of ['SUBCLASS-CONTRACT-DISPATCH-SUMMARY', 'SUBCLASS-CONTRACT-DISPATCH-PARAM', 'SUBCLASS-CONTRACT-DISPATCH-RETURN']) {
    assert.ok(contractedDispatch!.allText.includes(marker), `ContractedChild.dispatch displays ${marker}`)
  }
  assert.match(contractedDispatch!.relationshipText, /from\s+SilentParent/)
  assert.match(contractedDispatch!.relationshipText, /implements\s+DispatchContract/)
  const parentLink = contractedDispatch!.relationshipLinks.find((link) => link.text === 'SilentParent')
  const contractLink = contractedDispatch!.relationshipLinks.find((link) => link.text === 'DispatchContract')
  assert.ok(parentLink && contractLink, 'ContractedChild.dispatch links to both SilentParent and DispatchContract')
  const parentDest = await followLink(site, contracted.url, parentLink.href)
  const contractDest = await followLink(site, contracted.url, contractLink.href)
  assert.ok(parentDest.targetText.includes('dispatch(code: string): string'))
  assert.ok(contractDest.targetText.includes('SUBCLASS-CONTRACT-DISPATCH-SUMMARY'))

  // When both parent and subclass interface document the inherited method, both appear as distinct attributed origins.
  const overDoc = await openDeclaration(site, 'index.ContractedOverDocChild')
  const [overDocDispatch] = requireCallableRows(overDoc.methods, ['dispatch(code: string): string'], 'ContractedOverDocChild')
  assert.equal(overDocDispatch!.ownProseText, '', 'ContractedOverDocChild.dispatch must not pick one origin as own prose')
  assert.equal(overDocDispatch!.attributed.length, 2, 'ContractedOverDocChild.dispatch attributes both parent and subclass contract')
  const parentOrigin = requireOriginByMarker(overDocDispatch!.attributed, 'PARENT-DISPATCH-SUMMARY', 'ContractedOverDocChild parent')
  const contractOrigin = requireOriginByMarker(overDocDispatch!.attributed, 'SUBCLASS-CONTRACT-DISPATCH-SUMMARY', 'ContractedOverDocChild contract')
  assert.ok(parentOrigin.relationshipLinks.length >= 1 && contractOrigin.relationshipLinks.length >= 1)
  const docParentDest = await followLink(site, overDoc.url, parentOrigin.relationshipLinks[0]!.href)
  const docContractDest = await followLink(site, overDoc.url, contractOrigin.relationshipLinks[0]!.href)
  assert.ok(docParentDest.targetText.includes('PARENT-DISPATCH-SUMMARY'))
  assert.ok(docContractDest.targetText.includes('SUBCLASS-CONTRACT-DISPATCH-SUMMARY'))

  // Re-verify base pages and uncontracted sibling after subclass pages have rendered (no cache/model bleed).
  await assertSilentParentUnchanged('after subclass')
  await assertDocumentedParentUnchanged('after subclass')

  const sibling = await openDeclaration(site, 'index.UncontractedSibling')
  const [siblingDispatch] = requireCallableRows(sibling.methods, ['dispatch(code: string): string'], 'UncontractedSibling')
  assert.equal(siblingDispatch!.ownProseText, '')
  assert.equal(siblingDispatch!.attributed.length, 0)
  assert.ok(!sibling.scopeText.includes('SUBCLASS-CONTRACT-DISPATCH-SUMMARY'))

  // Transitive ancestor contract: silent A.read; B extends A implements documented I; C extends B
  // retains useful I documentation and preserves the original authored origin without mutating A.
  const assertSilentAncestorUnchanged = async (phase: string) => {
    const ancestor = await openDeclaration(site, 'index.SilentAncestor')
    const [readRow] = requireCallableRows(ancestor.methods, ['read(key: string): Entry'], `SilentAncestor (${phase})`)
    assert.equal(readRow!.ownProseText, '', `SilentAncestor.read has no own prose (${phase})`)
    assert.equal(readRow!.attributed.length, 0, `SilentAncestor.read has 0 attributed origins (${phase})`)
    assert.ok(!ancestor.scopeText.includes('TRANSITIVE-CONTRACT-READ-SUMMARY'), `SilentAncestor has no contract doc (${phase})`)
    assert.ok(!ancestor.scopeText.includes('TransitiveReadContract'), `SilentAncestor does not name TransitiveReadContract (${phase})`)
  }
  await assertSilentAncestorUnchanged('before middle/grandchild')

  for (const declaration of ['index.ContractedMiddle', 'index.ContractedGrandchild'] as const) {
    const page = await openDeclaration(site, declaration)
    const [readRow] = requireCallableRows(page.methods, ['read(key: string): Entry'], declaration)
    const adopted = readRow!.attributed.length === 0
    if (adopted) {
      for (const marker of ['TRANSITIVE-CONTRACT-READ-SUMMARY', 'TRANSITIVE-CONTRACT-READ-PARAM', 'TRANSITIVE-CONTRACT-READ-RETURN']) {
        assert.ok(readRow!.ownProseText.includes(marker), `${declaration}.read own prose retains ${marker}`)
      }
    } else {
      assert.equal(readRow!.ownProseText, '', `${declaration}.read attributed mode keeps own prose empty`)
      assert.equal(readRow!.attributed.length, 1, `${declaration}.read attributes TransitiveReadContract`)
      for (const marker of ['TRANSITIVE-CONTRACT-READ-SUMMARY', 'TRANSITIVE-CONTRACT-READ-PARAM', 'TRANSITIVE-CONTRACT-READ-RETURN']) {
        assert.ok(readRow!.attributed[0]!.text.includes(marker), `${declaration}.read attributed origin retains ${marker}`)
      }
    }
    const candidateLinks = [
      ...readRow!.relationshipLinks,
      ...readRow!.attributed.flatMap((origin) => origin.relationshipLinks),
    ]
    let reachedContract = false
    for (const link of candidateLinks) {
      const dest = await followLink(site, page.url, link.href)
      if (
        dest.ownerHeading === 'TransitiveReadContract' &&
        dest.ownerText.includes('TRANSITIVE-CONTRACT-OWNER') &&
        dest.targetText.includes('TRANSITIVE-CONTRACT-READ-SUMMARY')
      ) {
        reachedContract = true
      }
    }
    assert.ok(reachedContract, `${declaration}.read must preserve a navigable origin link to original authored TransitiveReadContract`)
  }

  await assertSilentAncestorUnchanged('after middle/grandchild')
})

// ---------------------------------------------------------------------------
// C4: Actual extends vs implements route distinction & merged declarations
// ---------------------------------------------------------------------------

test('C4: abstract base extends route and interface implements route remain distinct and merged declarations traverse as one type', async () => {
  const { site } = semanticsProject

  const concrete = await openDeclaration(site, 'index.ConcreteRunner')
  const [concreteExec] = requireCallableRows(concrete.methods, ['execute(input: string): string'], 'ConcreteRunner')
  assert.match(concreteExec!.relationshipText, /implements\s+AbstractRunner/)
  assert.ok(concreteExec!.ownProseText.includes('ABSTRACT-EXEC-SUMMARY'))
  assert.equal(concreteExec!.attributed.length, 0)

  const stillAbstract = await openDeclaration(site, 'index.StillAbstractRunner')
  const [stillExec] = requireCallableRows(stillAbstract.methods, ['abstract override execute(input: string): string'], 'StillAbstractRunner')
  assert.match(stillExec!.relationshipText, /overrides\s+AbstractRunner/)
  assert.ok(!/implements/.test(stillExec!.relationshipText))
  assert.ok(stillExec!.ownProseText.includes('ABSTRACT-EXEC-SUMMARY'))

  const inherited = await openDeclaration(site, 'index.InheritedConcreteRunner')
  const [inheritedExec] = requireCallableRows(inherited.methods, ['execute(input: string): string'], 'InheritedConcreteRunner')
  assert.match(inheritedExec!.relationshipText, /from\s+ConcreteRunner/)
  assert.ok(inheritedExec!.ownProseText.includes('ABSTRACT-EXEC-SUMMARY'))

  // DualRouteRunner combines extends AbstractRunner and implements RunnerContract: both origins retained.
  const dual = await openDeclaration(site, 'index.DualRouteRunner')
  const [dualExec] = requireCallableRows(dual.methods, ['execute(input: string): string'], 'DualRouteRunner')
  assert.equal(dualExec!.ownProseText, '')
  assert.equal(dualExec!.attributed.length, 2)
  const abstractOrigin = requireOriginByMarker(dualExec!.attributed, 'ABSTRACT-EXEC-SUMMARY', 'DualRouteRunner AbstractRunner')
  const contractOrigin = requireOriginByMarker(dualExec!.attributed, 'CONTRACT-EXEC-SUMMARY', 'DualRouteRunner RunnerContract')
  assert.ok(abstractOrigin.relationshipLinks.length >= 1 && contractOrigin.relationshipLinks.length >= 1)
  const absDest = await followLink(site, dual.url, abstractOrigin.relationshipLinks[0]!.href)
  const conDest = await followLink(site, dual.url, contractOrigin.relationshipLinks[0]!.href)
  assert.ok(absDest.targetText.includes('ABSTRACT-EXEC-SUMMARY'))
  assert.ok(conDest.targetText.includes('CONTRACT-EXEC-SUMMARY'))

  // Merged interface declarations contribute both own members and inherited interface docs.
  const merged = await openDeclaration(site, 'index.MergedContractImpl')
  const mergedExec = merged.methods.find((row) => row.signature.startsWith('execute(input: string): string'))
  const mergedAux = merged.methods.find((row) => row.signature.startsWith('aux(): void'))
  assert.ok(mergedExec && mergedAux, 'MergedContractImpl presents both execute and aux')
  assert.ok(mergedExec.ownProseText.includes('CONTRACT-EXEC-SUMMARY'))
  assert.ok(mergedAux.ownProseText.includes('MERGED-AUX-SUMMARY'))
})

// ---------------------------------------------------------------------------
// C5: Diamond deduplication vs distinct authored origins with identical prose
// ---------------------------------------------------------------------------

test('C5: diamond same-origin prose deduplicates once while distinct authors with identical prose remain separate origins', async () => {
  const { site } = semanticsProject

  const diamond = await openDeclaration(site, 'index.DiamondImpl')
  const [diamondPing] = requireCallableRows(diamond.methods, ['ping(id: string): boolean'], 'DiamondImpl')
  assert.equal(diamondPing!.attributed.length, 0, 'diamond collapses to one unambiguous origin')
  assert.equal(countOccurrences(diamondPing!.allText, 'DIAMOND-ROOT-SUMMARY'), 1, 'diamond summary appears once')

  const diamondExtra = await openDeclaration(site, 'index.DiamondPlusExtraImpl')
  const [extraPing] = requireCallableRows(diamondExtra.methods, ['ping(id: string): boolean'], 'DiamondPlusExtraImpl')
  assert.equal(extraPing!.ownProseText, '')
  assert.equal(extraPing!.attributed.length, 2, 'diamond root deduplicates so total origins is 2, not 3')
  requireOriginByMarker(extraPing!.attributed, 'DIAMOND-ROOT-SUMMARY', 'DiamondPlusExtraImpl RootContract')
  requireOriginByMarker(extraPing!.attributed, 'EXTRA-PING-SUMMARY', 'DiamondPlusExtraImpl ExtraPingContract')

  // Distinct authored origins with identical prose text remain 2 origins in both clause orders,
  // each resolving to the actual AlphaContract or BetaContract owning declaration identity.
  const ownerMarkers: Readonly<Record<string, string>> = {
    AlphaContract: 'ALPHA-CONTRACT-OWNER',
    BetaContract: 'BETA-CONTRACT-OWNER',
  }
  for (const declaration of ['index.TwinProseImpl', 'index.TwinProseReversed']) {
    const page = await openDeclaration(site, declaration)
    const [sync] = requireCallableRows(page.methods, ['sync(token: string): void'], declaration)
    assert.equal(sync!.ownProseText, '', `${declaration}.sync must not merge distinct authors by string equality`)
    assert.equal(sync!.attributed.length, 2, `${declaration}.sync keeps both origins even with identical prose`)
    const destinationUrls = new Set<string>()
    const resolvedOwners = new Set<string>()
    for (const origin of sync!.attributed) {
      assert.ok(origin.text.includes('IDENTICAL-PROSE-TOKEN'))
      assert.ok(origin.relationshipLinks.length >= 1)
      const originLink = origin.relationshipLinks[0]!
      const dest = await followLink(site, page.url, originLink.href)
      assert.ok(dest.targetText.includes('IDENTICAL-PROSE-TOKEN'))
      const expectedOwnerMarker = ownerMarkers[dest.pageHeading]
      assert.ok(
        expectedOwnerMarker !== undefined,
        `${declaration}: expected origin link to resolve to AlphaContract or BetaContract, got ${JSON.stringify(dest.pageHeading)}`,
      )
      assert.ok(
        dest.pageText.includes(expectedOwnerMarker),
        `${declaration}: destination page ${dest.pageHeading} must contain ${expectedOwnerMarker}`,
      )
      assert.equal(originLink.text, dest.pageHeading, `${declaration}: origin link label matches owning declaration`)
      resolvedOwners.add(dest.pageHeading)
      destinationUrls.add(`${dest.url}#${dest.fragment ?? ''}`)
    }
    assert.deepEqual(
      [...resolvedOwners].sort(),
      ['AlphaContract', 'BetaContract'],
      `${declaration}: attributed origins must resolve to both AlphaContract and BetaContract`,
    )
    assert.equal(destinationUrls.size, 2, `${declaration}: attributed origins resolve to two distinct declarations`)
  }
})

// ---------------------------------------------------------------------------
// C6: Static/instance separation, count/Count, constructor-named members, address collisions
// ---------------------------------------------------------------------------

test('C6: static and instance sides stay isolated and colliding member names/overloads/sides keep distinct navigable addresses', async () => {
  const { site } = semanticsProject

  // Static vs instance property & method inheritance/overrides stay strictly separated.
  const dual = await openDeclaration(site, 'index.DualSideChild')
  const staticLabels = dual.properties.filter((row) => row.side === 'static')
  const instanceLabels = dual.properties.filter((row) => row.side === 'instance')
  assert.equal(staticLabels.length, 1)
  assert.equal(instanceLabels.length, 1)
  assert.ok(staticLabels[0]!.ownProseText.includes('STATIC-LABEL-BASE-SUMMARY') && !staticLabels[0]!.allText.includes('INSTANCE-LABEL-BASE-SUMMARY'))
  assert.ok(instanceLabels[0]!.ownProseText.includes('INSTANCE-LABEL-BASE-SUMMARY') && !instanceLabels[0]!.allText.includes('STATIC-LABEL-BASE-SUMMARY'))
  assert.ok(staticLabels[0]!.relationshipLinks.length >= 1 && instanceLabels[0]!.relationshipLinks.length >= 1)
  const staticLabelDest = await followLink(site, dual.url, staticLabels[0]!.relationshipLinks[0]!.href)
  const instanceLabelDest = await followLink(site, dual.url, instanceLabels[0]!.relationshipLinks[0]!.href)
  assert.ok(staticLabelDest.targetText.includes('STATIC-LABEL-BASE-SUMMARY'))
  assert.ok(instanceLabelDest.targetText.includes('INSTANCE-LABEL-BASE-SUMMARY'))

  const [staticParse] = requireCallableRows(
    dual.methods.filter((row) => row.side === 'static'),
    ['static override parse(raw: string | number): Entry'],
    'DualSideChild static methods',
  )
  assert.equal(staticParse!.ownProseText, '')
  assert.equal(staticParse!.attributed.length, 1)
  assert.ok(staticParse!.attributed[0]!.text.includes('STATIC-PARSE-BASE-SUMMARY'))
  assert.ok(!staticParse!.allText.includes('INSTANCE-PARSE-BASE-SUMMARY'))

  const [instanceParse] = requireCallableRows(
    dual.methods.filter((row) => row.side === 'instance'),
    ['override parse(raw: string): Entry'],
    'DualSideChild instance methods',
  )
  assert.equal(instanceParse!.attributed.length, 0)
  assert.ok(instanceParse!.ownProseText.includes('INSTANCE-PARSE-BASE-SUMMARY'))
  assert.ok(!instanceParse!.allText.includes('STATIC-PARSE-BASE-SUMMARY'))

  // Interface contracts apply only to instance side, never static side.
  const isolated = await openDeclaration(site, 'index.SideIsolatedContractClass')
  const [isolatedStatic] = requireCallableRows(
    isolated.methods.filter((row) => row.side === 'static'),
    ['static parse(raw: string): Entry'],
    'SideIsolatedContractClass static',
  )
  const [isolatedInstance] = requireCallableRows(
    isolated.methods.filter((row) => row.side === 'instance'),
    ['parse(raw: string): Entry'],
    'SideIsolatedContractClass instance',
  )
  assert.equal(isolatedStatic!.ownProseText, '')
  assert.equal(isolatedStatic!.attributed.length, 0)
  assert.ok(!isolatedStatic!.allText.includes('INSTANCE-CONTRACT-PARSE-SUMMARY'))
  assert.ok(!/implements/.test(isolatedStatic!.relationshipText))
  assert.ok(isolatedInstance!.ownProseText.includes('INSTANCE-CONTRACT-PARSE-SUMMARY'))
  assert.match(isolatedInstance!.relationshipText, /implements\s+InstanceParseContract/)

  // Collision matrix: overloaded constructors, count/Count, static/instance/literal run,
  // static/instance overloads + literal format-2, and legal constructor-named members.
  const collisionMarkers = [
    'COLLISION-CTOR-ONE-DOC',
    'COLLISION-CTOR-TWO-DOC',
    'COLLISION-INSTANCE-CTOR-MEMBER-DOC',
    'COLLISION-STATIC-CTOR-DOC',
    'COLLISION-LOWER-COUNT-DOC',
    'COLLISION-UPPER-COUNT-DOC',
    'COLLISION-STATIC-RUN-DOC',
    'COLLISION-INSTANCE-RUN-DOC',
    'COLLISION-LITERAL-STATIC-RUN-DOC',
    'COLLISION-STATIC-FMT-ONE-DOC',
    'COLLISION-STATIC-FMT-TWO-DOC',
    'COLLISION-INSTANCE-FMT-ONE-DOC',
    'COLLISION-INSTANCE-FMT-TWO-DOC',
    'COLLISION-LITERAL-FMT-TWO-DOC',
  ] as const

  const base = await openDeclaration(site, 'index.AnchorCollisionBase')
  const child = await openDeclaration(site, 'index.AnchorCollisionChild')
  assertNoDuplicateIds(base.fullMain, 'AnchorCollisionBase')
  assertNoDuplicateIds(child.fullMain, 'AnchorCollisionChild')

  requireCallableRows(
    base.constructors,
    [
      'new AnchorCollisionBase(seed: string): AnchorCollisionBase',
      'new AnchorCollisionBase(seed: string, retries: number): AnchorCollisionBase',
    ],
    'AnchorCollisionBase constructors',
  )
  requireCallableRows(
    child.constructors,
    [
      'new AnchorCollisionChild(seed: string): AnchorCollisionChild',
      'new AnchorCollisionChild(seed: string, retries: number): AnchorCollisionChild',
    ],
    'AnchorCollisionChild constructors',
  )

  for (const [label, page] of [['AnchorCollisionBase', base], ['AnchorCollisionChild', child]] as const) {
    assert.equal(page.constructors.length, 2, `${label}: 2 constructor overload rows`)
    assert.equal(page.properties.length, 2, `${label}: 2 property rows (count and Count)`)
    assert.equal(page.methods.filter((row) => row.side === 'static').length, 4, `${label}: 4 static method rows`)
    assert.equal(page.methods.filter((row) => row.side === 'instance').length, 6, `${label}: 6 instance method rows`)
    assert.ok(!page.scopeText.includes('string | number'), `${label}: method implementation signature absent`)
    assert.ok(!page.scopeText.includes('retries?: number'), `${label}: constructor implementation signature absent`)
    const expectedStandardPrefixes = [
      'static run(): string',
      'static format(x: string): string',
      'static format(x: number): string',
      'run(): string',
      'format(x: string): string',
      'format(x: number): string',
    ] as const
    for (const prefix of expectedStandardPrefixes) {
      assert.ok(
        page.methods.some((row) => row.signature.startsWith(prefix)),
        `${label}: expected method row with prefix ${JSON.stringify(prefix)}`,
      )
    }

    const allRows = [...page.constructors, ...page.properties, ...page.methods]
    const rowIds = new Set<string>()
    for (const marker of collisionMarkers) {
      const matching = allRows.filter((row) => row.allText.includes(marker))
      assert.equal(matching.length, 1, `${label}: expected exactly 1 direct row for ${marker}`)
      const id = matching[0]!.id
      assert.ok(id !== undefined && id.length > 0, `${label}: row for ${marker} has an id`)
      rowIds.add(id)
    }
    assert.equal(rowIds.size, collisionMarkers.length, `${label}: all ${collisionMarkers.length} colliding rows have distinct ids`)
  }

  // Standalone outline entries exist for every constructor/method overload and every colliding member.
  await assertOutlineCovers(site, base, collisionMarkers, 'AnchorCollisionBase')

  // Every inherited row (including each constructor overload) links directly to the matching row on AnchorCollisionBase.
  const childRows = [...child.constructors, ...child.properties, ...child.methods]
  const resolvedBaseDestinations = new Set<string>()
  for (const marker of collisionMarkers) {
    const row = childRows.find((candidate) => candidate.allText.includes(marker))
    assert.ok(row, `AnchorCollisionChild has a direct row for ${marker}`)
    assert.ok(row.relationshipLinks.length >= 1, `AnchorCollisionChild row for ${marker} links to AnchorCollisionBase`)
    const dest = await followLink(site, child.url, row.relationshipLinks[0]!.href)
    assert.equal(dest.pageHeading, 'AnchorCollisionBase')
    assert.ok(dest.targetText.includes(marker), `AnchorCollisionChild ${marker} link reaches matching base row`)
    for (const other of collisionMarkers) {
      if (other !== marker) {
        assert.ok(!dest.targetText.includes(other), `AnchorCollisionChild ${marker} link must not land on colliding sibling ${other}`)
      }
    }
    resolvedBaseDestinations.add(`${dest.url}#${dest.fragment ?? ''}`)
  }
  assert.equal(resolvedBaseDestinations.size, collisionMarkers.length, 'all inherited origin links resolve to distinct base rows')
})

// ---------------------------------------------------------------------------
// C7: Inherited relative URL provenance with real 200-returning decoy destinations
// ---------------------------------------------------------------------------

test('C7: inherited, adopted, attributed, and subclass-contract relative links resolve in authoring context despite real decoy destinations', async () => {
  const { site } = provenanceProject

  // Decoy control: SilentDerivedStore's own class intro links to src/derived/notes.md and returns found: true.
  const silent = await openDeclaration(site, 'index.SilentDerivedStore')
  const decoyLink = silent.summaryLinks.find((link) => link.text.includes('child own notes'))
  assert.ok(decoyLink, 'SilentDerivedStore summary contains child own notes link')
  const decoyDest = await followLink(site, silent.url, decoyLink.href)
  assert.ok(decoyDest.pageText.includes('DECOY-NOTES-CHILD-902'), 'decoy destination exists and returns derived notes')
  assert.ok(!decoyDest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'))

  // Inherited method (SilentDerivedStore.read): summary, @param, and @returns links all resolve to origin notes.
  const [silentRead] = requireCallableRows(
    silent.methods.filter((row) => /\bread\(/.test(row.signature)),
    ['read(key: string): OriginEntry'],
    'SilentDerivedStore.read',
  )
  assert.equal(silentRead!.ownProseLinks.length, 3, 'SilentDerivedStore.read carries summary, param, and return links')
  for (const link of silentRead!.ownProseLinks) {
    const dest = await followLink(site, silent.url, link.href)
    assert.ok(dest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'), `SilentDerivedStore.read link ${link.href} resolves to origin notes`)
    assert.ok(!dest.pageText.includes('DECOY-NOTES-CHILD-902'), `SilentDerivedStore.read link ${link.href} must not resolve to decoy`)
  }

  // Exact adopted override (ExactOverrideDerivedStore.read): all 3 links resolve to origin notes.
  const exact = await openDeclaration(site, 'index.ExactOverrideDerivedStore')
  const [exactRead] = requireCallableRows(
    exact.methods.filter((row) => /\bread\(/.test(row.signature)),
    ['override read(key: string): OriginEntry'],
    'ExactOverrideDerivedStore.read',
  )
  assert.equal(exactRead!.attributed.length, 0)
  assert.equal(exactRead!.ownProseLinks.length, 3)
  for (const link of exactRead!.ownProseLinks) {
    const dest = await followLink(site, exact.url, link.href)
    assert.ok(dest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'))
    assert.ok(!dest.pageText.includes('DECOY-NOTES-CHILD-902'))
  }

  // Attributed broadened override (BroadOverrideDerivedStore.read): all 3 links inside attributed origin resolve to origin notes.
  const broad = await openDeclaration(site, 'index.BroadOverrideDerivedStore')
  const [broadRead] = requireCallableRows(
    broad.methods.filter((row) => /\bread\(/.test(row.signature)),
    ['override read(key: string | number): OriginEntry'],
    'BroadOverrideDerivedStore.read',
  )
  assert.equal(broadRead!.ownProseText, '')
  assert.equal(broadRead!.attributed.length, 1)
  assert.equal(broadRead!.attributed[0]!.proseLinks.length, 3)
  for (const link of broadRead!.attributed[0]!.proseLinks) {
    const dest = await followLink(site, broad.url, link.href)
    assert.ok(dest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'))
    assert.ok(!dest.pageText.includes('DECOY-NOTES-CHILD-902'))
  }

  // Attributed many-to-one override (CombinedOverrideDerivedStore.find): both overload links resolve to origin notes and exact base overloads.
  const combined = await openDeclaration(site, 'index.CombinedOverrideDerivedStore')
  const [combinedFind] = requireCallableRows(
    combined.methods.filter((row) => /\bfind\(/.test(row.signature)),
    ['override find(ownKey: string, ownFallback?: OriginEntry): OriginEntry'],
    'CombinedOverrideDerivedStore.find',
  )
  assert.equal(combinedFind!.ownProseText, '')
  assert.equal(combinedFind!.attributed.length, 2)
  const findOne = requireOriginByMarker(combinedFind!.attributed, 'ORIGIN-FIND-ONE', 'CombinedOverrideDerivedStore find 1')
  const findTwo = requireOriginByMarker(combinedFind!.attributed, 'ORIGIN-FIND-TWO', 'CombinedOverrideDerivedStore find 2')
  assert.ok(findOne.relationshipLinks.length >= 1 && findTwo.relationshipLinks.length >= 1)
  const findOneDest = await followLink(site, combined.url, findOne.relationshipLinks[0]!.href)
  const findTwoDest = await followLink(site, combined.url, findTwo.relationshipLinks[0]!.href)
  assert.ok(findOneDest.targetText.includes('ORIGIN-FIND-ONE') && !findOneDest.targetText.includes('ORIGIN-FIND-TWO'))
  assert.ok(findTwoDest.targetText.includes('ORIGIN-FIND-TWO') && !findTwoDest.targetText.includes('ORIGIN-FIND-ONE'))
  for (const origin of [findOne, findTwo]) {
    assert.ok(origin.proseLinks.length >= 1)
    for (const link of origin.proseLinks) {
      const dest = await followLink(site, combined.url, link.href)
      assert.ok(dest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'))
      assert.ok(!dest.pageText.includes('DECOY-NOTES-CHILD-902'))
    }
  }

  // Subclass-supplied and transitive subclass-supplied interface links resolve to src/contracts/notes.md
  // while SilentOriginParent remains silent.
  for (const declaration of ['index.ContractedDerivedStore', 'index.TransitiveContractedDerivedStore'] as const) {
    const contracted = await openDeclaration(site, declaration)
    const [contractedDispatch] = requireCallableRows(contracted.methods, ['dispatch(code: string): string'], `${declaration}.dispatch`)
    assert.ok(contractedDispatch!.allText.includes('CONTRACT-DISPATCH-SUMMARY'))
    const dispatchLinks = [
      ...contractedDispatch!.ownProseLinks,
      ...contractedDispatch!.attributed.flatMap((origin) => origin.proseLinks),
    ]
    assert.ok(dispatchLinks.length >= 1, `${declaration}.dispatch carries contract notes link`)
    for (const link of dispatchLinks) {
      const dest = await followLink(site, contracted.url, link.href)
      assert.ok(dest.pageText.includes('CONTRACT-NOTES-903'))
      assert.ok(!dest.pageText.includes('DECOY-NOTES-CHILD-902'))
      assert.ok(!dest.pageText.includes('ORIGIN-NOTES-AUTHORED-901'))
    }
  }

  const silentParent = await openDeclaration(site, 'index.SilentOriginParent')
  const [parentDispatch] = requireCallableRows(silentParent.methods, ['dispatch(code: string): string'], 'SilentOriginParent.dispatch')
  assert.equal(parentDispatch!.ownProseText, '')
  assert.equal(parentDispatch!.attributed.length, 0)
  assert.ok(!silentParent.scopeText.includes('CONTRACT-DISPATCH-SUMMARY'))
})

// ---------------------------------------------------------------------------
// C8: Existing overload & private/protected controls
// ---------------------------------------------------------------------------

test('C8: public overloads keep separate rows without implementation leakage; protected and private controls hold', async () => {
  const { site } = semanticsProject

  const ledger = await openDeclaration(site, 'index.Ledger')
  const [fetchOne, fetchTwo] = requireCallableRows(
    ledger.methods,
    ['fetch(id: string): Entry', 'fetch(ids: readonly string[]): readonly Entry[]'],
    'Ledger.fetch',
  )
  assert.ok(fetchOne!.ownProseText.includes('LEDGER-FETCH-ONE-SUMMARY') && fetchOne!.ownProseText.includes('LEDGER-FETCH-ONE-PARAM'))
  assert.ok(fetchTwo!.ownProseText.includes('LEDGER-FETCH-TWO-SUMMARY') && fetchTwo!.ownProseText.includes('LEDGER-FETCH-TWO-PARAM'))
  assert.ok(!ledger.scopeText.includes('idOrIds'), 'implementation parameter name is absent')

  // Standalone outline entries exist for each Ledger.fetch overload and reach distinct rows.
  await assertOutlineCovers(site, ledger, ['LEDGER-FETCH-ONE-SUMMARY', 'LEDGER-FETCH-TWO-SUMMARY'], 'Ledger.fetch')

  const protectedClient = await openDeclaration(site, 'index.ProtectedClient')
  assert.match(protectedClient.constructionNotice, /protected/i)
  const [protectedCtor] = requireCallableRows(
    protectedClient.constructors,
    ['protected constructor(options: ClientOptions)'],
    'ProtectedClient.constructor',
  )
  assert.ok(protectedCtor!.ownProseText.includes('PROTECTED-CTOR-SUMMARY'))
  assert.ok(protectedCtor!.ownProseText.includes('PROTECTED-CTOR-PARAM'))
  assert.ok(!protectedClient.scopeText.includes('new ProtectedClient('), 'protected class never advertises public new')

  const privateClient = await openDeclaration(site, 'index.PrivateClient')
  assert.match(privateClient.constructionNotice, /private/i)
  assert.equal(privateClient.constructors.length, 0, 'private constructor has 0 public callable constructor rows')
  assert.ok(!privateClient.scopeText.includes('new PrivateClient('))
  for (const leaked of ['secretKey', 'PRIVATE-CTOR-SECRET-DOC', 'secretOp', 'PRIVATE-METHOD-SECRET-DOC']) {
    assert.ok(!privateClient.scopeText.includes(leaked), `PrivateClient must not leak ${leaked}`)
  }
  const [statusRow] = requireCallableRows(privateClient.methods, ['status(): string'], 'PrivateClient.status')
  assert.ok(statusRow!.ownProseText.includes('PUBLIC-STATUS-SUMMARY'))
})

// ---------------------------------------------------------------------------
// C9: Demand & caching behavioral bounds (zero complete hovers on initial pages & edits)
// ---------------------------------------------------------------------------

test('C9: page builds ask zero complete hovers, repeat reads ask zero hovers or syncs, and unrelated edits ask zero complete hovers', async (t) => {
  const { site, tree } = provenanceProject
  const compiler = await site.compiler()

  // Initial page builds across provenance declarations already ran or run now; completeHovers must stay 0.
  await openDeclaration(site, 'index.SilentDerivedStore')
  await openDeclaration(site, 'index.ContractedDerivedStore')
  assert.equal(compiler.work.completeHovers, 0, 'page rendering must perform zero complete hovers')

  // Repeat reads reuse cached pages without asking the compiler for hovers or syncs.
  const beforeRepeat = { ...compiler.work }
  await openDeclaration(site, 'index.SilentDerivedStore')
  await openDeclaration(site, 'index.ContractedDerivedStore')
  assert.equal(compiler.work.hovers - beforeRepeat.hovers, 0, 'repeat read asks zero hovers')
  assert.equal(compiler.work.completeHovers - beforeRepeat.completeHovers, 0, 'repeat read asks zero complete hovers')
  assert.equal(compiler.work.syncs - beforeRepeat.syncs, 0, 'repeat read asks zero syncs')

  // Edit an unrelated file and refresh: require zero complete hovers and record other compiler deltas.
  const beforeEdit = { ...compiler.work }
  writeFileSync(path.join(tree.root, 'src/unrelated.ts'), 'export const unrelatedMarker = 2\n')
  tree.refresh(['src/unrelated.ts'])
  await openDeclaration(site, 'index.SilentDerivedStore')
  assert.equal(compiler.work.completeHovers - beforeEdit.completeHovers, 0, 'unrelated edit asks zero complete hovers')
  t.diagnostic(
    `post-unrelated-edit deltas: hovers=${compiler.work.hovers - beforeEdit.hovers}, syncs=${compiler.work.syncs - beforeEdit.syncs}, queries=${compiler.work.queries - beforeEdit.queries}`,
  )
})

// ---------------------------------------------------------------------------
// C10: Address stability when a case-colliding sibling (`count`) is inserted later
// ---------------------------------------------------------------------------

test('C10: Count member address remains unchanged when count sibling is later inserted and all sibling rows stay distinct', async () => {
  const { site, tree } = provenanceProject
  const caseFile = 'src/case-stability.ts'
  const originalSource = provenanceFiles[caseFile]!

  try {
    const beforePage = await openDeclaration(site, 'index.CaseStableBox')
    assertNoDuplicateIds(beforePage.fullMain, 'CaseStableBox (before inserting count)')
    assert.equal(beforePage.properties.length, 2, 'CaseStableBox initially has 2 properties (Count and total)')
    const upperBefore = beforePage.properties.find((row) => row.allText.includes('CASE-UPPER-COUNT-DOC'))
    const totalBefore = beforePage.properties.find((row) => row.allText.includes('CASE-OTHER-DOC'))
    assert.ok(upperBefore?.id && upperBefore.id.length > 0, 'Count initially has a non-empty row id')
    assert.ok(totalBefore?.id && totalBefore.id.length > 0, 'total initially has a non-empty row id')
    assert.notEqual(upperBefore.id, totalBefore.id, 'Count and total initially have distinct row ids')
    const stableUpperId = upperBefore.id
    const stableTotalId = totalBefore.id

    const beforeTarget = await followLink(site, beforePage.url, `#${encodeURIComponent(stableUpperId)}`)
    assert.ok(beforeTarget.targetText.includes('CASE-UPPER-COUNT-DOC'))

    writeFileSync(
      path.join(tree.root, caseFile),
      `
export class CaseStableBox {
  /** CASE-LOWER-COUNT-DOC */
  readonly count: number = 1
  /** CASE-UPPER-COUNT-DOC */
  readonly Count: number = 2
  /** CASE-OTHER-DOC */
  readonly total: number = 10
}
`,
    )
    tree.refresh([caseFile])
    await assertZeroDiagnostics(site, 'member-doc-provenance (after inserting count sibling)')

    const afterPage = await openDeclaration(site, 'index.CaseStableBox')
    assertNoDuplicateIds(afterPage.fullMain, 'CaseStableBox (after inserting count)')
    assert.equal(afterPage.properties.length, 3, 'CaseStableBox has 3 properties after inserting count')
    const lowerAfter = afterPage.properties.find((row) => row.allText.includes('CASE-LOWER-COUNT-DOC'))
    const upperAfter = afterPage.properties.find((row) => row.allText.includes('CASE-UPPER-COUNT-DOC'))
    const totalAfter = afterPage.properties.find((row) => row.allText.includes('CASE-OTHER-DOC'))
    assert.ok(lowerAfter?.id && lowerAfter.id.length > 0, 'inserted count row has a non-empty id')
    assert.ok(upperAfter?.id && upperAfter.id.length > 0, 'Count row retains a non-empty id')
    assert.ok(totalAfter?.id && totalAfter.id.length > 0, 'total row retains a non-empty id')

    assert.equal(upperAfter.id, stableUpperId, 'Count member address must remain the same when count sibling is later inserted')
    assert.equal(totalAfter.id, stableTotalId, 'other sibling total address remains unchanged')
    assert.equal(
      new Set([lowerAfter.id, upperAfter.id, totalAfter.id]).size,
      3,
      'count, Count, and total must all have distinct addresses',
    )

    // Existing bookmark to Count still lands on Count (never hijacked by inserted count).
    const afterTarget = await followLink(site, afterPage.url, `#${encodeURIComponent(stableUpperId)}`)
    assert.ok(afterTarget.targetText.includes('CASE-UPPER-COUNT-DOC'))
    assert.ok(!afterTarget.targetText.includes('CASE-LOWER-COUNT-DOC'))

    // Outline reaches all three rows distinctly.
    await assertOutlineCovers(
      site,
      afterPage,
      ['CASE-LOWER-COUNT-DOC', 'CASE-UPPER-COUNT-DOC', 'CASE-OTHER-DOC'],
      'CaseStableBox (after inserting count)',
    )
  } finally {
    writeFileSync(path.join(tree.root, caseFile), originalSource)
    tree.refresh([caseFile])
  }
})
