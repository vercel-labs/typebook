// Independent behavioral, metamorphic, and demand-boundary tests for constructor documentation.
// Derived from valid TypeScript semantics and reader goals before inspecting the implementation.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path/posix'
import { after, before, test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { CodeHighlighter } from '../src/highlight.ts'
import { hasElisions } from '../src/inspection.ts'
import { DocumentationSite, type PageOutput } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { assertReaderProperty, fc } from './support/property.ts'

type DomNode = DefaultTreeAdapterMap['node']
type DomElement = DefaultTreeAdapterMap['element']
type DomText = DefaultTreeAdapterMap['textNode']

const TEST_FILE = 'test/constructor-contract.property.test.ts'

const baseDir = mkdtempSync(path.join(tmpdir(), 'typebook-ctor-contract-'))
const openSites: DocumentationSite[] = []
let highlighter: CodeHighlighter
let specimenProject: ProjectHandle

interface ProjectHandle {
  readonly root: string
  readonly tree: SourceTree
  readonly site: DocumentationSite
  write(file: string, text: string): void
}

function createProject(name: string, files: Readonly<Record<string, string>>): ProjectHandle {
  const root = path.join(baseDir, name)
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2024',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ['src'],
    }),
  )
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write(
    'documentation/typedoc.json',
    JSON.stringify({
      tsconfig: '../tsconfig.json',
      entryPoints: ['../src/index.ts'],
      readme: '../README.md',
    }),
  )
  write('README.md', '# Fixture\n')
  for (const [file, text] of Object.entries(files)) write(file, text)
  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter)
  openSites.push(site)
  return { root, tree, site, write }
}

/** Verifies the project compiles cleanly with zero TypeScript syntactic, bind, or semantic diagnostics. */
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
    `${label}: expected valid TypeScript with 0 diagnostics, got ${diagnostics.length}:\n${diagnostics.map((d) => `TS${d.code}: ${d.text}`).join('\n')}`,
  )
}

// ---------------------------------------------------------------------------
// Minimal public HTML observation helpers (DOM + anchors + links)
// ---------------------------------------------------------------------------

function isElement(node: DomNode): node is DomElement {
  return 'tagName' in node
}

function attr(element: DomElement, name: string): string | undefined {
  return element.attrs.find((a) => a.name === name)?.value
}

function hasClass(element: DomElement, className: string): boolean {
  const value = attr(element, 'class')
  return value ? value.split(/\s+/).includes(className) : false
}

function walkElements(node: DomNode, visit: (element: DomElement) => void): void {
  if (isElement(node)) visit(node)
  if ('childNodes' in node) for (const child of node.childNodes) walkElements(child, visit)
}

function findElements(root: DomNode, predicate: (element: DomElement) => boolean): DomElement[] {
  const found: DomElement[] = []
  walkElements(root, (el) => {
    if (predicate(el)) found.push(el)
  })
  return found
}

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div',
  'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
])

function readVisibleText(node: DomNode, skip?: (el: DomElement) => boolean): string {
  if (node.nodeName === '#text') return (node as DomText).value
  if (isElement(node)) {
    if (node.tagName === 'svg') return ''
    if (skip?.(node)) return ''
    const inner = node.childNodes.map((child) => readVisibleText(child, skip)).join('')
    return BLOCK_TAGS.has(node.tagName) ? ` ${inner} ` : inner
  }
  if (!('childNodes' in node)) return ''
  return node.childNodes.map((child) => readVisibleText(child, skip)).join('')
}

function normalizedText(node: DomNode): string {
  return readVisibleText(node).replace(/\s+/g, ' ').trim()
}

/** Extracts the primary signature `<code>` text of a constructor row without descending into prose, params, examples, or relationships. */
function rowSignatureText(row: DomElement): string {
  const queue: DomElement[] = [...row.childNodes.filter(isElement)]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (
      hasClass(current, 'prose') ||
      hasClass(current, 'parameters') ||
      hasClass(current, 'example') ||
      hasClass(current, 'member-relationships') ||
      hasClass(current, 'member-source') ||
      hasClass(current, 'constructor-parts') ||
      current.tagName === 'ul' ||
      current.tagName === 'ol'
    ) {
      continue
    }
    if (current.tagName === 'code') return normalizedText(current)
    for (const child of current.childNodes) if (isElement(child)) queue.push(child)
  }
  return normalizedText(row)
}

/** Extracts section-level preamble text (e.g. access/abstractness explanation) outside headings and overload lists. */
function regionPreambleText(region: DomElement): string {
  return region.childNodes
    .filter(
      (child): child is DomElement =>
        isElement(child) && !/^h[1-6]$/.test(child.tagName) && child.tagName !== 'ul' && child.tagName !== 'ol',
    )
    .map(normalizedText)
    .filter(Boolean)
    .join(' ')
}

interface ParsedPage {
  readonly page: PageOutput
  readonly main: DomNode
  readonly outline: DomNode
  readonly ids: readonly string[]
  readonly duplicateIds: readonly string[]
  readonly outlineHrefs: readonly string[]
  readonly ownSections: readonly DomElement[]
  readonly ownText: string
  sectionByHeading(pattern: RegExp): DomElement | undefined
}

function parsePageHtml(page: PageOutput): ParsedPage {
  const main = parseFragment(page.main)
  const outline = parseFragment(page.outline)
  const ids: string[] = []
  const seen = new Set<string>()
  const duplicateIds: string[] = []
  walkElements(main, (el) => {
    const id = attr(el, 'id')
    if (!id) return
    if (seen.has(id)) duplicateIds.push(id)
    seen.add(id)
    ids.push(id)
  })
  const outlineHrefs = findElements(outline, (el) => el.tagName === 'a')
    .map((el) => attr(el, 'href'))
    .filter((href): href is string => href !== undefined)

  const ownSections: DomElement[] = []
  const collectOwn = (node: DomNode): void => {
    if (isElement(node)) {
      if (hasClass(node, 'supporting-types')) return
      if (node.tagName === 'section') ownSections.push(node)
    }
    if ('childNodes' in node) for (const child of node.childNodes) collectOwn(child)
  }
  collectOwn(main)

  const ownText = readVisibleText(main, (el) => hasClass(el, 'supporting-types')).replace(/\s+/g, ' ').trim()

  return {
    page,
    main,
    outline,
    ids,
    duplicateIds,
    outlineHrefs,
    ownSections,
    ownText,
    sectionByHeading(pattern: RegExp): DomElement | undefined {
      return ownSections.find((section) => {
        const heading = section.childNodes.find((child) => isElement(child) && /^h[2-4]$/.test(child.tagName))
        return heading !== undefined && pattern.test(normalizedText(heading))
      })
    },
  }
}

function constructorRegionOf(root: DomNode): DomElement | undefined {
  const found: DomElement[] = []
  const visit = (node: DomNode): void => {
    if (isElement(node)) {
      if (hasClass(node, 'supporting-types') || hasClass(node, 'supporting-type')) return
      if (node.tagName === 'section') {
        const heading = node.childNodes.find((child) => isElement(child) && /^h[2-4]$/.test(child.tagName))
        const hasCtorHeading = heading !== undefined && /^constructors?$/i.test(normalizedText(heading))
        const hasCtorMarker =
          hasClass(node, 'constructors') ||
          hasClass(node, 'constructor-section') ||
          attr(node, 'data-member-kind') === 'constructor' ||
          attr(node, 'data-section') === 'constructors'
        const directList = node.childNodes.find((child): child is DomElement => isElement(child) && (child.tagName === 'ul' || child.tagName === 'ol'))
        const hasEmbeddedCtorItem =
          directList !== undefined &&
          directList.childNodes
            .filter(isElement)
            .some((li) => /(^|-)constructors?(-\d+)?$/i.test(attr(li, 'id') ?? '') || hasClass(li, 'constructor'))
        if (hasCtorHeading || hasCtorMarker || hasEmbeddedCtorItem) {
          found.push(node)
          return
        }
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child)
  }
  visit(root)
  return found[0]
}

/**
 * Extracts the top-level observable constructor overload rows from a constructor section
 * without descending into nested parameter lists or Markdown prose lists.
 */
function constructorRowsOf(region: DomElement): DomElement[] {
  const queue: DomElement[] = [...region.childNodes.filter(isElement)]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (hasClass(current, 'prose') || hasClass(current, 'parameters')) continue
    if (current.tagName === 'ul' || current.tagName === 'ol') {
      return current.childNodes.filter((child): child is DomElement => isElement(child) && child.tagName === 'li')
    }
    if (current.tagName === 'article' || current.tagName === 'section') continue
    for (const child of current.childNodes) if (isElement(child)) queue.push(child)
  }

  const directBlocks = region.childNodes.filter(
    (child): child is DomElement => isElement(child) && (child.tagName === 'article' || child.tagName === 'section'),
  )
  if (directBlocks.length > 0) return directBlocks

  const hasSignature = findElements(region, (el) => el.tagName === 'code' || el.tagName === 'pre').length > 0
  return hasSignature ? [region] : []
}

function rowAnchorIds(row: DomElement): string[] {
  const ids: string[] = []
  walkElements(row, (el) => {
    const id = attr(el, 'id')
    if (id) ids.push(id)
  })
  return ids
}

function assertPageStructure(parsed: ParsedPage, label: string): void {
  assert.deepEqual(parsed.duplicateIds, [], `${label}: duplicate DOM ids found: ${parsed.duplicateIds.join(', ')}`)
  const idSet = new Set(parsed.ids)
  for (const href of parsed.outlineHrefs) {
    if (!href.startsWith('#')) continue
    const targetId = href.slice(1)
    assert.ok(idSet.has(targetId), `${label}: outline link ${href} does not match any element id in page.main`)
  }
}

async function assertLinksResolve(site: DocumentationSite, fromPageUrl: string, region: DomNode, label: string): Promise<number> {
  const anchors = findElements(region, (el) => el.tagName === 'a')
  let checked = 0
  for (const link of anchors) {
    const href = attr(link, 'href')
    if (!href || /^https?:\/\//.test(href)) continue
    const [targetPath, fragment] = href.split('#')
    const destination = targetPath ? path.join(path.dirname(fromPageUrl), targetPath) : fromPageUrl
    const targetAnswer = (await site.page(destination)).value
    assert.ok(targetAnswer?.kind === 'page' && targetAnswer.found, `${label}: link ${href} resolved to missing page ${destination}`)
    if (fragment) {
      const targetMain = parseFragment(targetAnswer.main)
      const hasId = findElements(targetMain, (el) => attr(el, 'id') === fragment).length > 0
      assert.ok(hasId, `${label}: link ${href} target ${destination} is missing id="${fragment}"`)
    }
    checked++
  }
  return checked
}

async function loadDeclarationPage(site: DocumentationSite, declaration: string): Promise<ParsedPage> {
  const home = (await site.caches.homes.get('')).value.homes[`index.${declaration}`]
  assert.ok(home, `${declaration} should have a home`)
  const page = (await site.page(home.page)).value
  assert.ok(page?.kind === 'page' && page.found, `${declaration} page ${home.page} should exist`)
  const parsed = parsePageHtml(page)
  assertPageStructure(parsed, `${declaration} (${home.page})`)
  return parsed
}

interface ExpectedOverloadRow {
  readonly signaturePatterns: readonly RegExp[]
  readonly summaryMarker?: string
  readonly paramMarkers?: readonly string[]
  readonly exampleMarkers?: readonly string[]
}

/**
 * Verifies exact public overload row count, per-row ownership of signature/summary/params/examples,
 * strict cross-row exclusion of other overloads' markers, implementation erasure, origin, and accessibility.
 */
function assertOverloadRows(
  root: DomNode,
  ownText: string,
  expected: {
    readonly overloads: readonly ExpectedOverloadRow[]
    /** Markers that must not appear anywhere on the declaration's own page or in its constructor section. */
    readonly forbiddenMarkers?: readonly string[]
    /** Markers that must not appear in the constructor section (e.g. inherited parameter-property docs that legitimately stay on Properties). */
    readonly forbiddenInConstructors?: readonly string[]
    readonly origin?: string
    readonly accessibility?: 'public' | 'protected'
    readonly requireRowAnchors?: boolean
  },
  label: string,
): readonly DomElement[] {
  const region = constructorRegionOf(root)
  assert.ok(region, `${label}: expected a constructor documentation section`)
  const rows = constructorRowsOf(region)
  assert.equal(
    rows.length,
    expected.overloads.length,
    `${label}: expected exactly ${expected.overloads.length} public constructor row(s), got ${rows.length}`,
  )

  const rowTexts = rows.map(normalizedText)
  const regionText = normalizedText(region)
  const preambleText = regionPreambleText(region)

  // Collect every overload's own exclusive markers to detect cross-row swaps or duplication.
  const ownMarkersByRow = expected.overloads.map((ov) => [
    ...(ov.summaryMarker ? [ov.summaryMarker] : []),
    ...(ov.paramMarkers ?? []),
    ...(ov.exampleMarkers ?? []),
  ])

  const rowAnchors = new Set<string>()
  for (const [index, overload] of expected.overloads.entries()) {
    const row = rows[index]!
    const text = rowTexts[index]!
    const sigText = rowSignatureText(row)

    if (expected.requireRowAnchors !== false) {
      const ids = rowAnchorIds(row)
      assert.ok(ids.length > 0, `${label}: row ${index} has no stable anchor id`)
      for (const id of ids) {
        assert.equal(rowAnchors.has(id), false, `${label}: row ${index} reuses anchor id "${id}"`)
        rowAnchors.add(id)
      }
    }

    for (const pattern of overload.signaturePatterns) {
      assert.match(sigText, pattern, `${label}: row ${index} signature did not match ${pattern} in "${sigText}"`)
    }
    if (overload.summaryMarker) {
      assert.ok(text.includes(overload.summaryMarker), `${label}: row ${index} missing summary "${overload.summaryMarker}" in "${text}"`)
    }
    for (const paramMarker of overload.paramMarkers ?? []) {
      assert.ok(text.includes(paramMarker), `${label}: row ${index} missing @param "${paramMarker}" in "${text}"`)
    }
    for (const exampleMarker of overload.exampleMarkers ?? []) {
      assert.ok(text.includes(exampleMarker), `${label}: row ${index} missing @example "${exampleMarker}" in "${text}"`)
    }

    // Cross-row isolation: markers belonging exclusively to another overload must not appear in this row.
    const ownSet = new Set(ownMarkersByRow[index]!)
    for (const [otherIndex, otherMarkers] of ownMarkersByRow.entries()) {
      if (otherIndex === index) continue
      for (const marker of otherMarkers) {
        if (ownSet.has(marker)) continue
        assert.equal(
          text.includes(marker),
          false,
          `${label}: row ${index} contains marker "${marker}" belonging to overload ${otherIndex} (possible doc swap or row merge)`,
        )
      }
    }

    if (expected.origin) {
      assert.match(
        text,
        new RegExp(`from\\s+${expected.origin}\\b`, 'i'),
        `${label}: inherited row ${index} must attribute origin from ${expected.origin}`,
      )
    }
    if (expected.accessibility === 'protected') {
      assert.ok(
        /\bprotected\b/i.test(sigText) || /\bprotected\b/i.test(preambleText),
        `${label}: protected row ${index} must state protected accessibility in signature ("${sigText}") or access note ("${preambleText}")`,
      )
      assert.equal(
        /\bnew\s+[A-Z]\w*\s*[<(]/.test(sigText),
        false,
        `${label}: protected row ${index} signature must not present a direct new call ("${sigText}")`,
      )
    } else if (expected.accessibility === 'public') {
      assert.equal(/\bprotected\b/i.test(sigText), false, `${label}: public row ${index} signature must not be marked protected ("${sigText}")`)
      assert.equal(/\bprotected\b/i.test(preambleText), false, `${label}: public constructor section must not state protected access ("${preambleText}")`)
    }
  }

  for (const forbidden of expected.forbiddenMarkers ?? []) {
    assert.equal(ownText.includes(forbidden), false, `${label}: forbidden marker "${forbidden}" leaked onto page`)
    assert.equal(regionText.includes(forbidden), false, `${label}: forbidden marker "${forbidden}" leaked into constructor section`)
  }
  for (const forbidden of expected.forbiddenInConstructors ?? []) {
    assert.equal(regionText.includes(forbidden), false, `${label}: forbidden marker "${forbidden}" leaked into constructor section`)
  }

  return rows
}

function assertPrivateConstructorContract(
  parsed: ParsedPage,
  expected: {
    readonly className: string
    readonly privateProseSentinel: string
    readonly privateParamSentinel: string
  },
  label: string,
): void {
  assertPageStructure(parsed, label)
  assert.equal(parsed.ownText.includes(expected.privateProseSentinel), false, `${label}: private constructor prose leaked`)
  assert.equal(parsed.ownText.includes(expected.privateParamSentinel), false, `${label}: private constructor parameter leaked`)

  const region = constructorRegionOf(parsed.main)
  if (!region) return
  const text = normalizedText(region)
  assert.equal(
    new RegExp(`\\bnew\\s+${expected.className}\\s*\\(`).test(text),
    false,
    `${label}: private constructor must not render a public callable "new ${expected.className}(...)"`,
  )
  assert.equal(
    /\bconstructor\s*\(\s*\)/.test(text) && !/\bprivate\b/i.test(text),
    false,
    `${label}: private constructor must not fall back to an implicit public default constructor()`,
  )
  assert.match(
    text,
    /\bprivate\b|\bnot directly\b|\bcannot be (?:instantiated|constructed)\b/i,
    `${label}: any constructor note for a private constructor must explicitly indicate non-public construction`,
  )
}

// ---------------------------------------------------------------------------
// 1. Authored valid TypeScript specimen (independently diagnosable named tests)
// ---------------------------------------------------------------------------

const authoredSpecimen = `
/** Connection settings referenced by constructor overloads. */
export interface ServiceOptions {
  /** Base HTTPS endpoint URL. */
  readonly endpoint: string
  /** Optional timeout in milliseconds. */
  timeoutMs?: number
  /** Nested retry policy. */
  retry?: RetryPolicy
}

/** Nested configuration type. */
export interface RetryPolicy {
  /** Maximum attempts. */
  maxAttempts: number
  /** Backoff multiplier. */
  backoffFactor: number
}

/** Explicit overloaded public constructor + implementation signature. */
export class OverloadedClient {
  /**
   * Connect directly with a service URL.
   * @param endpoint - Target HTTPS URL.
   * @param retries - Optional retry count. Defaults to 3.
   * @example
   * \`\`\`ts
   * const client = new OverloadedClient('https://api.example.test', 2)
   * \`\`\`
   */
  constructor(endpoint: string, retries?: number)
  /**
   * Connect with a structured options object.
   * @param options - Connection settings.
   * @example
   * \`\`\`ts
   * const client = new OverloadedClient({ endpoint: 'https://api.example.test' })
   * \`\`\`
   */
  constructor(options: ServiceOptions)
  /**
   * IMPLEMENTATION_SIGNATURE_PROSE_MUST_NOT_LEAK
   * @param rawInputImplOnly - IMPLEMENTATION_PARAM_MUST_NOT_LEAK
   */
  constructor(rawInputImplOnly: string | ServiceOptions, retries = 3) {
    this.endpoint = typeof rawInputImplOnly === 'string' ? rawInputImplOnly : rawInputImplOnly.endpoint
    this.retries = retries
  }

  /** Connected endpoint URL. */
  readonly endpoint: string
  /** Configured retry count. */
  readonly retries: number
  /** Static factory distinct from constructors. */
  static fromEndpoint(endpoint: string): OverloadedClient {
    return new OverloadedClient(endpoint)
  }
}

/** Ambient class with overloaded constructors and no implementation body. */
export declare class AmbientClient {
  /**
   * Ambient connect by URL.
   * @param endpoint - Ambient target URL.
   */
  constructor(endpoint: string)
  /**
   * Ambient connect by options.
   * @param options - Ambient options bag.
   */
  constructor(options: ServiceOptions)
  /** Disconnect from remote host. */
  close(): void
}

/** Constructor parameter properties across all visibilities plus rest/default params. */
export class ParameterPropertyRecord {
  /**
   * Create a record with mixed parameter properties.
   * @param id - Public readonly identifier.
   * @param port - Readonly port with default value.
   * @param region - Protected subclass-visible region.
   * @param secret - Private internal secret accepted at construction.
   * @param tags - Additional trailing tags.
   */
  constructor(
    public readonly id: string,
    readonly port: number = 443,
    protected region: string = 'us-east-1',
    private secret?: string,
    ...tags: string[]
  ) {
    void this.secret
    void tags
  }

  /** Read region for verification. */
  getRegion(): string {
    return this.region
  }
}

/** Concrete class with implicit default constructor. */
export class ImplicitDefaultClass {
  /** Instance counter. */
  count = 0
}

/** Abstract class with implicit default constructor. */
export abstract class AbstractImplicitClass {
  /** Abstract identifier. */
  abstract readonly id: string
}

/** Single-level inheritance preserving overloads, docs, and derived return type. */
export class DerivedOverloadedClient extends OverloadedClient {
  /** Additional method on derived class. */
  ping(): boolean {
    return true
  }
}

/** Multi-level generic inheritance with type parameter substitution and defaults. */
export class GenericGrandBase<T, U = number> {
  /**
   * Create a typed pair.
   * @param first - First element of type T.
   * @param second - Second element of type U.
   * @example
   * \`\`\`ts
   * const pair = new GenericGrandBase('a', 1)
   * \`\`\`
   */
  constructor(
    readonly first: T,
    readonly second: U,
  ) {}
}

/** Mid-level generic specialization fixing U to string. */
export class GenericMidBase<V> extends GenericGrandBase<V, string> {}

/** Concrete leaf fixing V to boolean. */
export class GenericLeaf extends GenericMidBase<boolean> {}

/** Reordered and composite generic substitution. */
export class SwappedGeneric<A, B> extends GenericGrandBase<B[], Map<string, A>> {}

/** Own constructor replacing inherited constructor (documented). */
export class ReplacedCtorDerived extends OverloadedClient {
  /**
   * Construct from a local port instead of base overloads.
   * @param port - Local TCP port.
   */
  constructor(port: number) {
    super(\`http://localhost:\${port}\`)
  }
}

/** Own constructor replacing inherited constructor (undocumented). */
export class UndocumentedReplacedCtorDerived extends OverloadedClient {
  constructor(port: number) {
    super(\`http://localhost:\${port}\`)
  }
}

/** Abstract class with public constructor. */
export abstract class AbstractPublicBase<T> {
  /**
   * Initialize base seed.
   * @param seed - Initial seed value.
   */
  constructor(readonly seed: T) {}
  /** Compute derived result. */
  abstract compute(): T
}

/** Concrete subclass inheriting AbstractPublicBase's public constructor. */
export class ConcreteFromAbstract extends AbstractPublicBase<number> {
  compute(): number {
    return this.seed * 2
  }
}

/** Abstract class with protected constructor. */
export abstract class ProtectedAbstractBase {
  /**
   * Initialize subclass base.
   * @param token - Subclass initialization token.
   */
  protected constructor(readonly token: string) {}
}

/** Concrete subclass without own constructor — remains protected (TS2674 prevents direct new). */
export class StillProtectedDerived extends ProtectedAbstractBase {}

/** Concrete subclass widening protected constructor to public. */
export class WidenedPublicDerived extends ProtectedAbstractBase {
  /**
   * Publicly construct with a prefix and token.
   * @param prefix - Prefix string.
   * @param token - Raw token.
   */
  constructor(prefix: string, token: string) {
    super(\`\${prefix}:\${token}\`)
  }
}

/** Concrete class with overloaded protected constructors. */
export class ProtectedOverloadedConcrete {
  /**
   * Subclass init from string key.
   * @param key - Key string.
   * @example
   * \`\`\`ts
   * super('alpha-key')
   * \`\`\`
   */
  protected constructor(key: string)
  /**
   * Subclass init from numeric id.
   * @param id - Numeric identifier.
   * @example
   * \`\`\`ts
   * super(42)
   * \`\`\`
   */
  protected constructor(id: number)
  /**
   * PROTECTED_IMPL_PROSE_MUST_NOT_LEAK
   * @param implArg - PROTECTED_IMPL_PARAM_MUST_NOT_LEAK
   */
  protected constructor(implArg: string | number) {
    this.label = String(implArg)
  }
  readonly label: string
}

/** Private constructor with static factory (must not be public callable). */
export class PrivateFactoryOnly {
  /** PRIVATE_PROSE_MUST_NOT_BE_PUBLIC_CALLABLE */
  private constructor(private readonly internalOnlySecretCtorParam: string) {
    void this.internalOnlySecretCtorParam
  }

  /** Create a configured instance via factory. */
  static create(apiKey: string): PrivateFactoryOnly {
    return new PrivateFactoryOnly(apiKey)
  }

  /** Static property named construct — must not be mistaken for a constructor. */
  static readonly construct = 'static-property'
}

/** Standard library base inheritance. */
export class DomainError extends Error {
  /** Machine-readable error code. */
  readonly code = 'E_DOMAIN'
}

class GroupedAlpha {
  /**
   * Create GroupedAlpha.
   * @param alphaName - Alpha name.
   */
  constructor(readonly alphaName: string) {}
}

class GroupedBeta {
  /**
   * Create GroupedBeta with string key.
   * @param betaKey - Beta key.
   */
  constructor(betaKey: string)
  /**
   * Create GroupedBeta with numeric value.
   * @param betaValue - Beta value.
   */
  constructor(betaValue: number)
  constructor(readonly value: string | number) {}
}

/** @page Grouped Constructors */
export { GroupedAlpha, GroupedBeta }
`

before(async () => {
  highlighter = await CodeHighlighter.create()
  specimenProject = createProject('authored-specimen', { 'src/index.ts': authoredSpecimen })
})

after(async () => {
  await Promise.all(openSites.map((site) => site.close()))
  rmSync(baseDir, { recursive: true, force: true })
})

test('authored specimen compiles with zero TypeScript diagnostics', async () => {
  await assertZeroDiagnostics(specimenProject.site, 'authoredSpecimen')
})

test('expanded classes show the effective protected calls at every level and omit private members', async () => {
  const source = `
export type Options = { endpoint: string; retry: { attempts: number } }
export class Base<T> {
  protected constructor(value: T)
  protected constructor(values: readonly T[], count?: number)
  protected constructor(implementation: T | readonly T[], count = 0) {}
  readonly options!: Options
  protected readonly subclassName!: string
  private readonly transport!: Options
  #cache = 1
  private static pending(): number { return 1 }
  private get token(): number { return 1 }
  readonly sample!: { private: number; text: '#cache' }
}
export class Client extends Base<Options> {}
export class Stamp {
  private constructor(private readonly internalKey: string) {}
  static issue(): Stamp { return new Stamp('test') }
}
export class Bookkeeping {
  private rows = 0
  #seen = true
}
`
  const project = createProject('expanded-class-surface', { 'src/index.ts': source })
  const { site } = project
  await assertZeroDiagnostics(site, 'expanded class surface')
  const compiler = await site.compiler()
  await loadDeclarationPage(site, 'Base')
  await loadDeclarationPage(site, 'Client')
  assert.equal(compiler.work.completeHovers, 0)
  for (const [name, type] of [['Base', 'T'], ['Client', 'Options']] as const) {
    const result = await site.expansion('index.' + name, 8)
    assert.ok(result?.views.length, name + ' has a class body to expand')
    for (const { text } of result.views) {
      assert.deepEqual(text.match(/protected constructor\([^)]*\)/g), [
        `protected constructor(value: ${type})`,
        `protected constructor(values: readonly ${type}[], count?: number)`,
      ], text)
      assert.doesNotMatch(text, /\b(?:transport|pending|token|implementation)\b|^\s*#(?:cache|private)/m)
    }
    if (name === 'Base') {
      const last = result.views.at(-1)!.text
      assert.match(last, /options: \{\s*endpoint: string/)
      assert.match(last, /protected readonly subclassName: string/)
      assert.match(last, /private: number/, 'a public type may have a field named private')
    }
  }
  const stamp = await site.expansion('index.Stamp', 8)
  assert.ok(stamp?.views.length)
  for (const { text } of stamp.views) {
    assert.match(text, /private constructor\(\)/)
    assert.doesNotMatch(text, /internalKey/)
    assert.match(text, /static issue\(/)
  }
  const bookkeeping = await loadDeclarationPage(site, 'Bookkeeping')
  assert.deepEqual((await site.expansion('index.Bookkeeping', 1))?.views, [])
  const [definition] = findElements(bookkeeping.main, (el) => attr(el, 'data-declaration') === 'index.Bookkeeping')
  assert.equal(attr(definition!, 'data-expandable'), 'false')

  const file = path.join(project.root, 'src/index.ts')
  project.write('src/index.ts', source.replace('value: T)', 'initial: T)'))
  project.tree.refresh([file])
  const updated = await site.expansion('index.Client', 1)
  assert.match(updated!.views[0]!.text, /protected constructor\(initial: Options\)/)
})

test('explicit public overloads: exact row count, per-row docs/params/examples, implementation erasure, links, outline, and static separation', async () => {
  const overloaded = await loadDeclarationPage(specimenProject.site, 'OverloadedClient')
  const rows = assertOverloadRows(
    overloaded.main,
    overloaded.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/endpoint\s*:\s*string/, /retries\?\s*:\s*number/, /OverloadedClient/],
          summaryMarker: 'Connect directly with a service URL.',
          paramMarkers: ['Target HTTPS URL.', 'Optional retry count. Defaults to 3.'],
          exampleMarkers: ["new OverloadedClient('https://api.example.test', 2)"],
        },
        {
          signaturePatterns: [/options\s*:\s*ServiceOptions/, /OverloadedClient/],
          summaryMarker: 'Connect with a structured options object.',
          paramMarkers: ['Connection settings.'],
          exampleMarkers: ["new OverloadedClient({ endpoint: 'https://api.example.test' })"],
        },
      ],
      forbiddenMarkers: ['IMPLEMENTATION_SIGNATURE_PROSE_MUST_NOT_LEAK', 'IMPLEMENTATION_PARAM_MUST_NOT_LEAK', 'rawInputImplOnly'],
      accessibility: 'public',
    },
    'OverloadedClient',
  )

  const region = constructorRegionOf(overloaded.main)!
  assert.equal(
    normalizedText(region).includes('fromEndpoint'),
    false,
    'static method fromEndpoint must not be classified as a constructor',
  )
  const checkedLinks = await assertLinksResolve(specimenProject.site, overloaded.page.url, region, 'OverloadedClient constructors')
  assert.ok(checkedLinks >= 1, 'OverloadedClient constructor links (ServiceOptions / source) should resolve')

  // Outline should reach the constructor region (its section or one of its rows).
  const regionIds = new Set<string>(rowAnchorIds(region))
  for (const row of rows) for (const id of rowAnchorIds(row)) regionIds.add(id)
  assert.ok(
    overloaded.outlineHrefs.some((href) => href.startsWith('#') && regionIds.has(href.slice(1))),
    `OverloadedClient outline should link to constructor section/rows; outline=${JSON.stringify(overloaded.outlineHrefs)}`,
  )
})

test('ambient declare class: preserves all declared constructor overloads without dropping the last signature', async () => {
  const ambient = await loadDeclarationPage(specimenProject.site, 'AmbientClient')
  assertOverloadRows(
    ambient.main,
    ambient.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/endpoint\s*:\s*string/, /AmbientClient/],
          summaryMarker: 'Ambient connect by URL.',
          paramMarkers: ['Ambient target URL.'],
        },
        {
          signaturePatterns: [/options\s*:\s*ServiceOptions/, /AmbientClient/],
          summaryMarker: 'Ambient connect by options.',
          paramMarkers: ['Ambient options bag.'],
        },
      ],
      accessibility: 'public',
    },
    'AmbientClient',
  )
})

test('parameter properties: keeps all visibilities in constructor parameters and only public/readonly in instance Properties', async () => {
  const record = await loadDeclarationPage(specimenProject.site, 'ParameterPropertyRecord')
  assertOverloadRows(
    record.main,
    record.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/\bid\s*:\s*string/, /\bport\?\s*:\s*number|\bport\s*:\s*number/, /\bregion\?\s*:\s*string|\bregion\s*:\s*string/, /\bsecret\?\s*:\s*string/, /\.\.\.tags\s*:\s*string\[\]/],
          summaryMarker: 'Create a record with mixed parameter properties.',
          paramMarkers: [
            'Public readonly identifier.',
            'Readonly port with default value.',
            'Protected subclass-visible region.',
            'Private internal secret accepted at construction.',
            'Additional trailing tags.',
          ],
        },
      ],
      accessibility: 'public',
    },
    'ParameterPropertyRecord',
  )

  const propertiesSection = record.sectionByHeading(/^Properties$/i)
  assert.ok(propertiesSection, 'ParameterPropertyRecord should list public parameter properties in Properties')
  const propsText = normalizedText(propertiesSection)
  assert.ok(/\bid\b/.test(propsText), 'public readonly parameter property id remains an instance property')
  assert.ok(/\bport\b/.test(propsText), 'readonly parameter property port remains an instance property')
  assert.equal(/\bsecret\b/.test(propsText), false, 'private parameter property secret must not leak into public Properties')
  assert.equal(/\bregion\b/.test(propsText), false, 'protected parameter property region must not leak into public Properties')
})

test('single-level inheritance: derived return type, per-overload inherited docs, recognizable base examples, and origin attribution', async () => {
  const derived = await loadDeclarationPage(specimenProject.site, 'DerivedOverloadedClient')
  assertOverloadRows(
    derived.main,
    derived.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/endpoint\s*:\s*string/, /retries\?\s*:\s*number/, /DerivedOverloadedClient/],
          summaryMarker: 'Connect directly with a service URL.',
          paramMarkers: ['Target HTTPS URL.', 'Optional retry count. Defaults to 3.'],
          exampleMarkers: ["new OverloadedClient('https://api.example.test', 2)"],
        },
        {
          signaturePatterns: [/options\s*:\s*ServiceOptions/, /DerivedOverloadedClient/],
          summaryMarker: 'Connect with a structured options object.',
          paramMarkers: ['Connection settings.'],
          exampleMarkers: ["new OverloadedClient({ endpoint: 'https://api.example.test' })"],
        },
      ],
      forbiddenMarkers: ['IMPLEMENTATION_SIGNATURE_PROSE_MUST_NOT_LEAK', 'IMPLEMENTATION_PARAM_MUST_NOT_LEAK', 'rawInputImplOnly'],
      origin: 'OverloadedClient',
      accessibility: 'public',
    },
    'DerivedOverloadedClient',
  )
  await assertLinksResolve(specimenProject.site, derived.page.url, constructorRegionOf(derived.main)!, 'DerivedOverloadedClient constructors')
})

test('multi-level and swapped generic inheritance: full type parameter substitution with original base provenance', async () => {
  const leaf = await loadDeclarationPage(specimenProject.site, 'GenericLeaf')
  assertOverloadRows(
    leaf.main,
    leaf.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/first\s*:\s*boolean/, /second\s*:\s*string/, /GenericLeaf/],
          summaryMarker: 'Create a typed pair.',
          paramMarkers: ['First element of type T.', 'Second element of type U.'],
          exampleMarkers: ["new GenericGrandBase('a', 1)"],
        },
      ],
      origin: 'GenericGrandBase',
      accessibility: 'public',
    },
    'GenericLeaf',
  )

  const swapped = await loadDeclarationPage(specimenProject.site, 'SwappedGeneric')
  assertOverloadRows(
    swapped.main,
    swapped.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/first\s*:\s*B\[\]/, /second\s*:\s*Map<string,\s*A>/, /SwappedGeneric/],
          summaryMarker: 'Create a typed pair.',
          paramMarkers: ['First element of type T.', 'Second element of type U.'],
        },
      ],
      origin: 'GenericGrandBase',
      accessibility: 'public',
    },
    'SwappedGeneric',
  )
})

test('own constructor replaces inherited contract: documented and undocumented overrides exclude base overloads and prose', async () => {
  const replaced = await loadDeclarationPage(specimenProject.site, 'ReplacedCtorDerived')
  assertOverloadRows(
    replaced.main,
    replaced.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/port\s*:\s*number/, /ReplacedCtorDerived/],
          summaryMarker: 'Construct from a local port instead of base overloads.',
          paramMarkers: ['Local TCP port.'],
        },
      ],
      forbiddenMarkers: [
        'Connect directly with a service URL.',
        'Target HTTPS URL.',
        'Connect with a structured options object.',
        'Connection settings.',
      ],
      accessibility: 'public',
    },
    'ReplacedCtorDerived',
  )

  const undocReplaced = await loadDeclarationPage(specimenProject.site, 'UndocumentedReplacedCtorDerived')
  assertOverloadRows(
    undocReplaced.main,
    undocReplaced.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/port\s*:\s*number/, /UndocumentedReplacedCtorDerived/],
        },
      ],
      forbiddenMarkers: [
        'Connect directly with a service URL.',
        'Target HTTPS URL.',
        'Connect with a structured options object.',
        'Connection settings.',
      ],
      accessibility: 'public',
    },
    'UndocumentedReplacedCtorDerived',
  )
})

test('abstract, protected, and widened constructors: truthful accessibility without implying direct instantiation', async () => {
  const abstractPublic = await loadDeclarationPage(specimenProject.site, 'AbstractPublicBase')
  const [abstractRow] = assertOverloadRows(
    abstractPublic.main,
    abstractPublic.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/seed\s*:\s*T/],
          summaryMarker: 'Initialize base seed.',
          paramMarkers: ['Initial seed value.'],
        },
      ],
    },
    'AbstractPublicBase',
  )
  const abstractRegionText = normalizedText(constructorRegionOf(abstractPublic.main)!)
  assert.match(
    abstractRegionText,
    /\babstract\b|\bsubclass|\bsuper\b/i,
    'AbstractPublicBase constructor section must explain in words that direct instantiation is unavailable',
  )
  const abstractRowText = normalizedText(abstractRow!)
  assert.ok(
    /\babstract\b|\bsubclass/i.test(abstractRowText) || !/\bnew\s+AbstractPublicBase\b/.test(abstractRowText),
    'AbstractPublicBase constructor row must not imply direct instantiation via new AbstractPublicBase()',
  )

  const concreteFromAbstract = await loadDeclarationPage(specimenProject.site, 'ConcreteFromAbstract')
  assertOverloadRows(
    concreteFromAbstract.main,
    concreteFromAbstract.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/seed\s*:\s*number/, /ConcreteFromAbstract/],
          summaryMarker: 'Initialize base seed.',
          paramMarkers: ['Initial seed value.'],
        },
      ],
      origin: 'AbstractPublicBase',
      accessibility: 'public',
    },
    'ConcreteFromAbstract',
  )

  const protectedBase = await loadDeclarationPage(specimenProject.site, 'ProtectedAbstractBase')
  assertOverloadRows(
    protectedBase.main,
    protectedBase.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/token\s*:\s*string/],
          summaryMarker: 'Initialize subclass base.',
          paramMarkers: ['Subclass initialization token.'],
        },
      ],
      accessibility: 'protected',
    },
    'ProtectedAbstractBase',
  )

  const stillProtected = await loadDeclarationPage(specimenProject.site, 'StillProtectedDerived')
  assertOverloadRows(
    stillProtected.main,
    stillProtected.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/token\s*:\s*string/],
          summaryMarker: 'Initialize subclass base.',
          paramMarkers: ['Subclass initialization token.'],
        },
      ],
      origin: 'ProtectedAbstractBase',
      accessibility: 'protected',
    },
    'StillProtectedDerived',
  )
  assert.equal(
    /\bnew\s+StillProtectedDerived\s*\(/.test(normalizedText(constructorRegionOf(stillProtected.main)!)),
    false,
    'StillProtectedDerived must not present a direct new StillProtectedDerived(...) call signature',
  )

  const widened = await loadDeclarationPage(specimenProject.site, 'WidenedPublicDerived')
  assertOverloadRows(
    widened.main,
    widened.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/prefix\s*:\s*string/, /token\s*:\s*string/, /WidenedPublicDerived/],
          summaryMarker: 'Publicly construct with a prefix and token.',
          paramMarkers: ['Prefix string.', 'Raw token.'],
        },
      ],
      forbiddenMarkers: ['Initialize subclass base.'],
      forbiddenInConstructors: ['Subclass initialization token.'],
      accessibility: 'public',
    },
    'WidenedPublicDerived',
  )

  const protectedOverloaded = await loadDeclarationPage(specimenProject.site, 'ProtectedOverloadedConcrete')
  assertOverloadRows(
    protectedOverloaded.main,
    protectedOverloaded.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/key\s*:\s*string/],
          summaryMarker: 'Subclass init from string key.',
          paramMarkers: ['Key string.'],
          exampleMarkers: ["super('alpha-key')"],
        },
        {
          signaturePatterns: [/id\s*:\s*number/],
          summaryMarker: 'Subclass init from numeric id.',
          paramMarkers: ['Numeric identifier.'],
          exampleMarkers: ['super(42)'],
        },
      ],
      forbiddenMarkers: ['PROTECTED_IMPL_PROSE_MUST_NOT_LEAK', 'PROTECTED_IMPL_PARAM_MUST_NOT_LEAK', 'implArg'],
      accessibility: 'protected',
    },
    'ProtectedOverloadedConcrete',
  )
})

test('private constructor: never rendered as public callable or implicit default, and leaks no private docs or parameters', async () => {
  const privateFactory = await loadDeclarationPage(specimenProject.site, 'PrivateFactoryOnly')
  assertPrivateConstructorContract(
    privateFactory,
    {
      className: 'PrivateFactoryOnly',
      privateProseSentinel: 'PRIVATE_PROSE_MUST_NOT_BE_PUBLIC_CALLABLE',
      privateParamSentinel: 'internalOnlySecretCtorParam',
    },
    'PrivateFactoryOnly',
  )
  // Static members remain distinct from constructors (static-member rendering itself is a separate increment).
  const region = constructorRegionOf(privateFactory.main)
  if (region) {
    const text = normalizedText(region)
    assert.equal(text.includes('create'), false, 'static factory create must not be misclassified as a constructor')
    assert.equal(text.includes('static-property'), false, 'static property construct must not be misclassified as a constructor')
  }
})

test('implicit default constructors and standard-library base inheritance: valid structure and truthful abstractness', async () => {
  const implicitConcrete = await loadDeclarationPage(specimenProject.site, 'ImplicitDefaultClass')
  assert.ok(implicitConcrete.page.found)

  const implicitAbstract = await loadDeclarationPage(specimenProject.site, 'AbstractImplicitClass')
  const implicitAbstractCtor = constructorRegionOf(implicitAbstract.main)
  if (implicitAbstractCtor) {
    const text = normalizedText(implicitAbstractCtor)
    assert.ok(
      /\babstract\b|\bsubclass/i.test(text) || !/\bnew\s+AbstractImplicitClass\b/.test(text),
      'AbstractImplicitClass must not claim direct instantiation',
    )
  }

  const domainError = await loadDeclarationPage(specimenProject.site, 'DomainError')
  const domainErrorCtor = constructorRegionOf(domainError.main)
  if (domainErrorCtor) {
    await assertLinksResolve(specimenProject.site, domainError.page.url, domainErrorCtor, 'DomainError constructors')
  }
})

test('grouped @page classes: non-colliding constructor anchors, valid outline links, and per-class constructor rows', async () => {
  const groupedHome = (await specimenProject.site.caches.homes.get('')).value.homes['index.GroupedAlpha']
  assert.ok(groupedHome, 'GroupedAlpha has a home')
  const groupedRaw = (await specimenProject.site.page(groupedHome.page)).value
  assert.ok(groupedRaw?.kind === 'page' && groupedRaw.found, 'Grouped Constructors @page exists')
  const grouped = parsePageHtml(groupedRaw)
  assertPageStructure(grouped, 'Grouped Constructors @page')

  const refSections = findElements(grouped.main, (el) => el.tagName === 'section' && hasClass(el, 'reference-section'))
  assert.equal(refSections.length, 2, 'Grouped page renders both GroupedAlpha and GroupedBeta sections')

  assertOverloadRows(
    refSections[0]!,
    normalizedText(refSections[0]!),
    {
      overloads: [
        {
          signaturePatterns: [/alphaName\s*:\s*string/, /GroupedAlpha/],
          summaryMarker: 'Create GroupedAlpha.',
          paramMarkers: ['Alpha name.'],
        },
      ],
      forbiddenMarkers: ['Create GroupedBeta with string key.', 'Create GroupedBeta with numeric value.'],
      accessibility: 'public',
    },
    'GroupedAlpha (@page)',
  )

  assertOverloadRows(
    refSections[1]!,
    normalizedText(refSections[1]!),
    {
      overloads: [
        {
          signaturePatterns: [/betaKey\s*:\s*string/, /GroupedBeta/],
          summaryMarker: 'Create GroupedBeta with string key.',
          paramMarkers: ['Beta key.'],
        },
        {
          signaturePatterns: [/betaValue\s*:\s*number/, /GroupedBeta/],
          summaryMarker: 'Create GroupedBeta with numeric value.',
          paramMarkers: ['Beta value.'],
        },
      ],
      forbiddenMarkers: ['Create GroupedAlpha.', 'Alpha name.'],
      accessibility: 'public',
    },
    'GroupedBeta (@page)',
  )
})

// ---------------------------------------------------------------------------
// 2. Bounded generative / metamorphic properties (fast-check + zero TS diagnostics)
// ---------------------------------------------------------------------------

const primitivePool = ['string', 'number', 'boolean', 'bigint', 'Date', 'readonly string[]'] as const

test('property: overloaded constructor row isolation, declaration order, implementation erasure, and body-edit invariance', async () => {
  const proj = createProject('prop-overloads', { 'src/index.ts': 'export class Placeholder {}\n' })

  const overloadArb = fc
    .array(
      fc.record({
        paramType: fc.constantFrom(...primitivePool),
        optionalSecond: fc.boolean(),
        token: fc.integer({ min: 100, max: 999 }),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((items) =>
      items.map((item, idx) => ({
        paramName: `arg${idx}`,
        paramType: item.paramType,
        optionalSecond: item.optionalSecond,
        summaryMarker: `OV_SUMMARY_${idx}_${item.token}`,
        paramMarker: `OV_PARAM_${idx}_${item.token}`,
        exampleMarker: `OV_EXAMPLE_${idx}_${item.token}`,
      })),
    )

  await assertReaderProperty(
    'property: overloaded constructor row isolation, declaration order, implementation erasure, and body-edit invariance',
    fc.asyncProperty(
      overloadArb,
      fc.constantFrom('public' as const, 'protected' as const),
      fc.boolean(),
      async (overloads, accessibility, checkBodyInvariance) => {
        const mod = accessibility === 'protected' ? 'protected ' : ''
        const implSentinel = 'IMPL_SENTINEL_DO_NOT_EMIT'
        const implParamSentinel = 'implHiddenArg'
        const buildSource = (bodyStmt: string) => {
          const decls = overloads
            .map((ov, idx) => {
              const second = ov.optionalSecond ? `, opt${idx}?: number` : ''
              const args =
                overloads.length > 1
                  ? `mode: 'm${idx}', ${ov.paramName}: ${ov.paramType}${second}`
                  : `${ov.paramName}: ${ov.paramType}${second}`
              const callee = accessibility === 'protected' ? 'super' : 'new Subject'
              const exampleCall =
                overloads.length > 1
                  ? `// ${ov.exampleMarker}\n   * ${callee}('m${idx}', value as any)`
                  : `// ${ov.exampleMarker}\n   * ${callee}(value as any)`
              return `  /**
   * ${ov.summaryMarker}
   * @param ${ov.paramName} - ${ov.paramMarker}
   * @example
   * \`\`\`ts
   * ${exampleCall}
   * \`\`\`
   */
  ${mod}constructor(${args})`
            })
            .join('\n')

          const implArgs =
            overloads.length > 1
              ? `${implParamSentinel}: string, _payload: unknown, _opt?: number`
              : `${implParamSentinel}: unknown, _opt?: number`
          return `/** Generated class under test. */
export class Subject {
${decls}
  /**
   * ${implSentinel}
   * @param ${implParamSentinel} - ${implSentinel}
   */
  ${mod}constructor(${implArgs}) {
    ${bodyStmt}
    void ${implParamSentinel}
  }
  /** Public marker property. */
  readonly ok = true
}
`
        }

        proj.write('src/index.ts', buildSource('const step = 1; void step;'))
        proj.tree.refresh(['src/index.ts'])
        await assertZeroDiagnostics(proj.site, 'prop-overloads')

        const firstPage = await loadDeclarationPage(proj.site, 'Subject')
        const expectedRows: ExpectedOverloadRow[] = overloads.map((ov, idx) => ({
          signaturePatterns: [
            new RegExp(`\\b${ov.paramName}\\s*:`),
            ...(overloads.length > 1 ? [new RegExp(`'m${idx}'`)] : []),
            ...(ov.optionalSecond ? [new RegExp(`\\bopt${idx}\\?\\s*:\\s*number`)] : []),
          ],
          summaryMarker: ov.summaryMarker,
          paramMarkers: [ov.paramMarker],
          exampleMarkers: [ov.exampleMarker],
        }))

        const firstRows = assertOverloadRows(
          firstPage.main,
          firstPage.ownText,
          {
            overloads: expectedRows,
            forbiddenMarkers: [implSentinel, implParamSentinel],
            accessibility,
          },
          'prop-overloads',
        )

        if (checkBodyInvariance) {
          proj.write('src/index.ts', buildSource('const step = 2; const other = step + 1; void other;'))
          proj.tree.refresh(['src/index.ts'])
          await assertZeroDiagnostics(proj.site, 'prop-overloads-mutated-body')
          const secondPage = await loadDeclarationPage(proj.site, 'Subject')
          const secondRows = assertOverloadRows(
            secondPage.main,
            secondPage.ownText,
            {
              overloads: expectedRows,
              forbiddenMarkers: [implSentinel, implParamSentinel],
              accessibility,
            },
            'prop-overloads-mutated-body',
          )
          assert.deepEqual(
            secondRows.map(normalizedText),
            firstRows.map(normalizedText),
            'implementation body edits must not alter rendered constructor rows',
          )
        }
      },
    ),
    { seed: 2026112101, runs: 10, testFile: TEST_FILE },
  )
})

test('property: generic inheritance substitution equivalence across depth and override isolation', async () => {
  const proj = createProject('prop-generic-inheritance', { 'src/index.ts': 'export class Placeholder {}\n' })

  const typeArb = fc.constantFrom('string', 'number', 'boolean', 'Date', 'readonly string[]', 'Payload')
  const modeArb = fc.constantFrom('inherit' as const, 'override-documented' as const, 'override-undocumented' as const)

  await assertReaderProperty(
    'property: generic inheritance substitution equivalence across depth and override isolation',
    fc.asyncProperty(typeArb, typeArb, modeArb, fc.integer({ min: 10, max: 99 }), async (typeA, typeB, mode, tag) => {
      const baseSummary = `BASE_SUM_${tag}`
      const baseParam0 = `BASE_P0_${tag}`
      const baseParam1 = `BASE_P1_${tag}`
      const ownSummary = `OWN_SUM_${tag}`
      const ownParam = `OWN_P_${tag}`

      const leafBody =
        mode === 'inherit'
          ? ''
          : mode === 'override-documented'
            ? `  /**
   * ${ownSummary}
   * @param ownCode - ${ownParam}
   */
  constructor(ownCode: number) {
    super(undefined as unknown as ${typeA}, undefined as unknown as ${typeB})
    void ownCode
  }`
            : `  constructor(ownCode: number) {
    super(undefined as unknown as ${typeA}, undefined as unknown as ${typeB})
    void ownCode
  }`

      const source = `/** Supporting payload interface. */
export interface Payload {
  readonly id: string
}

/** Generic root base. */
export class Base<T0, T1> {
  /**
   * ${baseSummary}
   * @param alpha - ${baseParam0}
   * @param beta - ${baseParam1}
   */
  constructor(readonly alpha: T0, readonly beta: T1) {}
}

/** Intermediate generic specialization. */
export class Mid<M> extends Base<M, ${typeB}> {}

/** Two-hop leaf class. */
export class DeepLeaf extends Mid<${typeA}> {
${leafBody}
}

/** Direct one-hop equivalent class (always inherits). */
export class DirectLeaf extends Base<${typeA}, ${typeB}> {}
`
      proj.write('src/index.ts', source)
      proj.tree.refresh(['src/index.ts'])
      await assertZeroDiagnostics(proj.site, 'prop-generic-inheritance')

      const deep = await loadDeclarationPage(proj.site, 'DeepLeaf')
      const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

      if (mode === 'inherit') {
        const deepRows = assertOverloadRows(
          deep.main,
          deep.ownText,
          {
            overloads: [
              {
                signaturePatterns: [new RegExp(`alpha\\s*:\\s*${escape(typeA)}`), new RegExp(`beta\\s*:\\s*${escape(typeB)}`), /DeepLeaf/],
                summaryMarker: baseSummary,
                paramMarkers: [baseParam0, baseParam1],
              },
            ],
            origin: 'Base',
            accessibility: 'public',
          },
          'DeepLeaf inherit',
        )

        const direct = await loadDeclarationPage(proj.site, 'DirectLeaf')
        const directRows = assertOverloadRows(
          direct.main,
          direct.ownText,
          {
            overloads: [
              {
                signaturePatterns: [new RegExp(`alpha\\s*:\\s*${escape(typeA)}`), new RegExp(`beta\\s*:\\s*${escape(typeB)}`), /DirectLeaf/],
                summaryMarker: baseSummary,
                paramMarkers: [baseParam0, baseParam1],
              },
            ],
            origin: 'Base',
            accessibility: 'public',
          },
          'DirectLeaf inherit',
        )

        const normalizeSigWrap = (s: string) => s.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
        assert.deepEqual(
          deepRows.map((row) => normalizeSigWrap(normalizedText(row).replaceAll('DeepLeaf', 'LEAF'))),
          directRows.map((row) => normalizeSigWrap(normalizedText(row).replaceAll('DirectLeaf', 'LEAF'))),
          'two-hop generic inheritance should match direct inheritance up to derived class name',
        )
      } else {
        assertOverloadRows(
          deep.main,
          deep.ownText,
          {
            overloads: [
              {
                signaturePatterns: [/ownCode\s*:\s*number/, /DeepLeaf/],
                ...(mode === 'override-documented' ? { summaryMarker: ownSummary, paramMarkers: [ownParam] } : {}),
              },
            ],
            forbiddenMarkers: [baseSummary],
            forbiddenInConstructors: [baseParam0, baseParam1],
            accessibility: 'public',
          },
          `DeepLeaf ${mode}`,
        )
      }
    }),
    { seed: 2026112102, runs: 10, testFile: TEST_FILE },
  )
})

test('property: accessibility and abstractness truthfulness across inheritance and overrides', async () => {
  const proj = createProject('prop-accessibility', { 'src/index.ts': 'export class Placeholder {}\n' })

  await assertReaderProperty(
    'property: accessibility and abstractness truthfulness across inheritance and overrides',
    fc.asyncProperty(
      fc.boolean(),
      fc.constantFrom('public' as const, 'protected' as const),
      fc.constantFrom('inherit' as const, 'public-override' as const, 'protected-override' as const, 'private-override' as const),
      async (baseAbstract, baseVis, childMode) => {
        const abstractKw = baseAbstract ? 'abstract ' : ''
        const baseMod = baseVis === 'protected' ? 'protected ' : ''
        const childCtor =
          childMode === 'inherit'
            ? ''
            : childMode === 'public-override'
              ? `  /** Child public ctor. @param childArg - Child public arg. */
  constructor(childArg: number) { super(String(childArg)) }`
              : childMode === 'protected-override'
                ? `  /** Child protected ctor. @param childArg - Child protected arg. */
  protected constructor(childArg: number) { super(String(childArg)) }`
                : `  /** PRIVATE_CHILD_PROSE */
  private constructor(private readonly hiddenChildParam: number) { super(String(hiddenChildParam)) }
  static make(n: number): Child { return new Child(n) }`

        const source = `/** Base class. */
export ${abstractKw}class Base {
  /** Base ctor. @param baseArg - Base arg doc. */
  ${baseMod}constructor(readonly baseArg: string) {}
}

/** Concrete child class. */
export class Child extends Base {
${childCtor}
}
`
        proj.write('src/index.ts', source)
        proj.tree.refresh(['src/index.ts'])
        await assertZeroDiagnostics(proj.site, 'prop-accessibility')

        const basePage = await loadDeclarationPage(proj.site, 'Base')
        const [baseRow] = assertOverloadRows(
          basePage.main,
          basePage.ownText,
          {
            overloads: [
              {
                signaturePatterns: [/baseArg\s*:\s*string/],
                summaryMarker: 'Base ctor.',
                paramMarkers: ['Base arg doc.'],
              },
            ],
            ...(baseVis === 'protected' ? { accessibility: 'protected' as const } : {}),
          },
          'Base',
        )
        if (baseAbstract) {
          const baseText = normalizedText(baseRow!)
          assert.ok(
            /\babstract\b|\bprotected\b|\bsubclass/i.test(baseText) || !/\bnew\s+Base\b/.test(baseText),
            'abstract Base constructor must not claim direct public instantiation',
          )
        }

        const childPage = await loadDeclarationPage(proj.site, 'Child')
        if (childMode === 'private-override') {
          assertPrivateConstructorContract(
            childPage,
            {
              className: 'Child',
              privateProseSentinel: 'PRIVATE_CHILD_PROSE',
              privateParamSentinel: 'hiddenChildParam',
            },
            'Child private override',
          )
          return
        }

        const effectivelyProtected = childMode === 'protected-override' || (childMode === 'inherit' && baseVis === 'protected')
        assertOverloadRows(
          childPage.main,
          childPage.ownText,
          {
            overloads: [
              childMode === 'inherit'
                ? {
                    signaturePatterns: [/baseArg\s*:\s*string/, ...(effectivelyProtected ? [] : [/Child/])],
                    summaryMarker: 'Base ctor.',
                    paramMarkers: ['Base arg doc.'],
                  }
                : {
                    signaturePatterns: [/childArg\s*:\s*number/, ...(effectivelyProtected ? [] : [/Child/])],
                    summaryMarker: childMode === 'public-override' ? 'Child public ctor.' : 'Child protected ctor.',
                    paramMarkers: [childMode === 'public-override' ? 'Child public arg.' : 'Child protected arg.'],
                  },
            ],
            ...(childMode === 'inherit'
              ? { origin: 'Base' }
              : { forbiddenMarkers: ['Base ctor.'], forbiddenInConstructors: ['Base arg doc.'] }),
            accessibility: effectivelyProtected ? 'protected' : 'public',
          },
          `Child (${childMode}, base=${baseVis})`,
        )
      },
    ),
    { seed: 2026112103, runs: 12, testFile: TEST_FILE },
  )
})

// ---------------------------------------------------------------------------
// 3. Demand boundary, cache reuse, isolation, and invalidation
// ---------------------------------------------------------------------------

function wideSharedOptions(count: number, extra = ''): string {
  const choices = Array.from(
    { length: 4 },
    (_, i) => `type Choice${i} = ${Array.from({ length: 12 }, (_, j) => `'opt-${i}-${j}-${'x'.repeat(8)}'`).join(' | ')}`,
  )
  const members = Array.from({ length: count }, (_, i) => `  readonly field${i}: Choice${i % 4}`)
  return `${choices.join('\n')}\n\n/** Shared wide options type that exceeds compact hover budget. */\nexport type SharedWideOptions = {\n${members.join('\n')}${extra}\n}\n`
}

test('demand boundary: compact page prep avoids complete hovers and unrelated classes, reuses unchanged answers, and expands only on demand', async () => {
  const makeIndex = (ctorDoc = 'Create client with shared options.') => `${wideSharedOptions(60)}
import { unrelatedValue } from './unrelated.ts'

/** Primary client class. */
export class DemandClient {
  /**
   * ${ctorDoc}
   * @param options - Wide options object (must not be eagerly expanded).
   */
  constructor(readonly options: SharedWideOptions) {}
}

/** Unrelated class also referencing SharedWideOptions so SharedWideOptions stays on its own page. */
export class UnrelatedHeavyClass {
  /**
   * Unrelated constructor.
   * @param options - Same wide options.
   */
  constructor(readonly options: SharedWideOptions) {
    void unrelatedValue
  }
}
`

  const proj = createProject('demand-boundary', {
    'src/unrelated.ts': 'export const unrelatedValue = 1\n',
    'src/index.ts': makeIndex(),
  })
  await assertZeroDiagnostics(proj.site, 'demand-boundary')

  const compiler = await proj.site.compiler()
  const initialDeclComputed = proj.site.caches.declaration.work.computed
  const initialCompleteHovers = compiler.work.completeHovers

  // 1. Page preparation asks compact displays (via hasExpansion), never complete hovers,
  //    and does not evaluate declaration models for UnrelatedHeavyClass or SharedWideOptions.
  const clientPage = await loadDeclarationPage(proj.site, 'DemandClient')
  assertOverloadRows(
    clientPage.main,
    clientPage.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/options\s*:\s*SharedWideOptions/],
          summaryMarker: 'Create client with shared options.',
          paramMarkers: ['Wide options object (must not be eagerly expanded).'],
        },
      ],
      accessibility: 'public',
    },
    'DemandClient initial load',
  )
  assert.equal(
    compiler.work.completeHovers,
    initialCompleteHovers,
    'building a class page with a wide constructor parameter type must not ask any complete hover',
  )
  assert.equal(
    proj.site.caches.declaration.work.computed - initialDeclComputed,
    1,
    'building DemandClient page must compute only DemandClient declaration model, not SharedWideOptions or UnrelatedHeavyClass',
  )

  // 2. Repeated request reuses cached page/declaration/display answers with zero new compiler hovers.
  const hoversBeforeRepeat = compiler.work.hovers
  const declComputedBeforeRepeat = proj.site.caches.declaration.work.computed
  const pageReusedBeforeRepeat = proj.site.caches.page.work.reused
  await loadDeclarationPage(proj.site, 'DemandClient')
  assert.equal(compiler.work.hovers, hoversBeforeRepeat, 're-reading the same class page asks the compiler zero hovers')
  assert.equal(proj.site.caches.declaration.work.computed, declComputedBeforeRepeat, 're-reading reuses declaration cache')
  assert.ok(proj.site.caches.page.work.reused > pageReusedBeforeRepeat, 're-reading increments page cache reuse')

  // 3. Unrelated file edit leaves DemandClient declaration fingerprint unchanged so page is reused.
  const declUnchangedBefore = proj.site.caches.declaration.work.unchanged
  const pageComputedBefore = proj.site.caches.page.work.computed
  proj.write('src/unrelated.ts', 'export const unrelatedValue = 2\n')
  assert.ok(proj.tree.refresh(['src/unrelated.ts']), 'unrelated file is an input')
  await loadDeclarationPage(proj.site, 'DemandClient')
  assert.ok(
    proj.site.caches.declaration.work.unchanged > declUnchangedBefore,
    'unrelated file edit leaves DemandClient declaration answer unchanged',
  )
  assert.equal(
    proj.site.caches.page.work.computed,
    pageComputedBefore,
    'unchanged declaration answer keeps DemandClient page reused without re-rendering',
  )

  // 4. Actual on-demand expansion of SharedWideOptions triggers complete hovers only now, and caches repeats.
  const completeBeforeExpand = compiler.work.completeHovers
  const expanded = await proj.site.expansion('index.SharedWideOptions', 8)
  assert.ok(expanded && expanded.views.length > 0, 'expanding SharedWideOptions on demand produces complete views')
  assert.ok(compiler.work.completeHovers > completeBeforeExpand, 'expanding SharedWideOptions asks complete hover on demand')
  for (const view of expanded.views) assert.equal(hasElisions(view.text), false, `expanded level ${view.level} has no elisions`)

  const hoversAfterExpand = compiler.work.hovers
  const expandedAgain = await proj.site.expansion('index.SharedWideOptions', 8)
  assert.deepEqual(expandedAgain, expanded, 'second identical expansion returns identical result')
  assert.equal(compiler.work.hovers, hoversAfterExpand, 'second identical expansion asks zero new hovers')

  // 5. Editing DemandClient's constructor invalidates DemandClient and updates its rendered page.
  proj.write('src/index.ts', makeIndex('Updated client constructor description.'))
  assert.ok(proj.tree.refresh(['src/index.ts']), 'src/index.ts edit refreshes')
  const updatedClient = await loadDeclarationPage(proj.site, 'DemandClient')
  assertOverloadRows(
    updatedClient.main,
    updatedClient.ownText,
    {
      overloads: [
        {
          signaturePatterns: [/options\s*:\s*SharedWideOptions/],
          summaryMarker: 'Updated client constructor description.',
          paramMarkers: ['Wide options object (must not be eagerly expanded).'],
        },
      ],
      accessibility: 'public',
    },
    'DemandClient after edit',
  )
})
