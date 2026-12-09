// Independent behavioral, metamorphic, and demand-boundary tests for callable documentation
// (functions and methods). Derived from valid TypeScript semantics and reader goals before
// inspecting the callable implementation.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path/posix'
import { after, before, test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite, type PageOutput } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { assertReaderProperty, fc } from './support/property.ts'

type DomNode = DefaultTreeAdapterMap['node']
type DomElement = DefaultTreeAdapterMap['element']
type DomText = DefaultTreeAdapterMap['textNode']

const TEST_FILE = 'test/callable-contract.property.test.ts'
const baseDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-callable-contract-')))
const openSites: DocumentationSite[] = []
let highlighter: CodeHighlighter
let specimenProject: ProjectHandle
let overrideSpecimenProject: ProjectHandle

interface ProjectHandle {
  readonly root: string
  readonly tree: SourceTree
  readonly site: DocumentationSite
  write(file: string, text: string): void
}

function createProject(name: string, files: Readonly<Record<string, string>>, projectDocuments: readonly string[] = []): ProjectHandle {
  const root = path.join(baseDir, name)
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write('tsconfig.json', JSON.stringify({
    compilerOptions: { strict: true, target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', allowImportingTsExtensions: true, noEmit: true },
    include: ['src'],
  }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    entryPoints: ['../src/index.ts'],
    readme: '../README.md',
    ...(projectDocuments.length > 0 ? { projectDocuments } : {}),
  }))
  write('README.md', '# Fixture\n')
  for (const [file, text] of Object.entries(files)) write(file, text)
  // Files publishes what Git lists (`--cached --others --exclude-standard`), so relative source links need a Git inventory.
  execFileSync('git', ['init', '-q'], { cwd: root })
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
    `${label}: expected valid TS (0 diagnostics), got ${diagnostics.length}:\n${diagnostics.map((d) => `TS${d.code}: ${d.text}`).join('\n')}`,
  )
}

// ---------------------------------------------------------------------------
// Public HTML observation helpers (DOM + anchors + links + expansion targets)
// ---------------------------------------------------------------------------

const isElement = (node: DomNode): node is DomElement => 'tagName' in node
const attr = (el: DomElement, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value
const hasClass = (el: DomElement, cls: string): boolean => (attr(el, 'class')?.split(/\s+/) ?? []).includes(cls)
const isSupporting = (el: DomElement): boolean => hasClass(el, 'supporting-types') || hasClass(el, 'supporting-type')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function walkElements(node: DomNode, visit: (el: DomElement) => void): void {
  if (isElement(node)) visit(node)
  if ('childNodes' in node) for (const child of node.childNodes) walkElements(child, visit)
}

function findElements(root: DomNode, predicate: (el: DomElement) => boolean): DomElement[] {
  const found: DomElement[] = []
  walkElements(root, (el) => { if (predicate(el)) found.push(el) })
  return found
}

const BLOCK_TAGS = new Set([
  'article', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav',
  'ol', 'p', 'pre', 'section', 'summary', 'table', 'td', 'th', 'tr', 'ul',
])

function readVisibleText(node: DomNode, skip?: (el: DomElement) => boolean): string {
  if (node.nodeName === '#text') return (node as DomText).value
  if (isElement(node)) {
    if (node.tagName === 'svg' || skip?.(node)) return ''
    const inner = node.childNodes.map((child) => readVisibleText(child, skip)).join('')
    return BLOCK_TAGS.has(node.tagName) ? ` ${inner} ` : inner
  }
  return 'childNodes' in node ? node.childNodes.map((child) => readVisibleText(child, skip)).join('') : ''
}

const normalizedText = (node: DomNode): string => readVisibleText(node).replace(/\s+/g, ' ').trim()

const NON_SIG_CLASSES = ['prose', 'parameters', 'example', 'member-relationships', 'member-source', 'source-popover', 'constructor-parts', 'callable-parts', 'member-parts']

function rowPrimarySignatureElement(row: DomElement): DomElement | undefined {
  // A single function's definition and its parameter sections are siblings.
  // Pick the definition itself before looking for a generic <code>, since a
  // return type can otherwise be closer to the page root than the signature.
  const signature = findElements(row, (el) =>
    (el.tagName === 'pre' && hasClass(el, 'signature')) ||
    (el.tagName === 'code' && hasClass(el, 'member-signature')),
  )[0]
  if (signature) return signature
  let fallbackCode: DomElement | undefined
  const queue: DomElement[] = [...row.childNodes.filter(isElement)]
  while (queue.length > 0) {
    const cur = queue.shift()!
    if (
      NON_SIG_CLASSES.some((c) => hasClass(cur, c)) ||
      hasClass(cur, 'parameter-signature') ||
      cur.tagName === 'ul' ||
      cur.tagName === 'ol'
    ) continue
    if (cur.tagName === 'code') {
      if (normalizedText(cur).includes('(')) return cur
      fallbackCode ??= cur
      continue
    }
    for (const child of cur.childNodes) if (isElement(child)) queue.push(child)
  }
  return fallbackCode
}

/** Extracts the primary signature `<code>` of a row without descending into prose, params, examples, or relationships. */
function rowSignatureText(row: DomElement): string {
  const signature = rowPrimarySignatureElement(row)
  return signature ? normalizedText(signature) : normalizedText(row)
}

function containsElement(ancestor: DomElement, target: DomElement): boolean {
  if (ancestor === target) return true
  for (const child of ancestor.childNodes) {
    if (isElement(child) && containsElement(child, target)) return true
  }
  return false
}

function rowAnchorIds(row: DomElement): string[] {
  const ids: string[] = []
  walkElements(row, (el) => { const id = attr(el, 'id'); if (id) ids.push(id) })
  return ids
}

interface ParsedPage {
  readonly page: PageOutput
  readonly main: DomNode
  readonly ids: readonly string[]
  readonly duplicateIds: readonly string[]
  readonly outlineHrefs: readonly string[]
  readonly ownText: string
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
  const ownText = readVisibleText(main, isSupporting).replace(/\s+/g, ' ').trim()
  return { page, main, ids, duplicateIds, outlineHrefs, ownText }
}

function assertPageStructure(parsed: ParsedPage, label: string): void {
  assert.deepEqual(parsed.duplicateIds, [], `${label}: duplicate DOM ids: ${parsed.duplicateIds.join(', ')}`)
  const idSet = new Set(parsed.ids)
  for (const href of parsed.outlineHrefs) {
    if (href.startsWith('#')) assert.ok(idSet.has(href.slice(1)), `${label}: outline link ${href} missing in page.main`)
  }
}

async function resolvePageLinks(site: DocumentationSite, fromPageUrl: string, region: DomNode, label: string) {
  const resolved: { readonly href: string; readonly destination: string; readonly text: string }[] = []
  for (const link of findElements(region, (el) => el.tagName === 'a')) {
    const href = attr(link, 'href')
    if (!href || /^https?:\/\//.test(href)) continue
    assert.notEqual(attr(link, 'data-destination'), 'unresolved', `${label}: link "${normalizedText(link)}" (${href}) is unresolved`)
    const [targetPath, fragment] = href.split('#')
    const destination = targetPath ? path.join(path.dirname(fromPageUrl), targetPath) : fromPageUrl
    const targetAnswer = (await site.page(destination)).value
    assert.ok(targetAnswer?.kind === 'page' && targetAnswer.found, `${label}: link ${href} -> missing page ${destination}`)
    if (fragment) {
      const hasId = findElements(parseFragment(targetAnswer.main), (el) => attr(el, 'id') === fragment).length > 0
      assert.ok(hasId, `${label}: link ${href} target ${destination} missing id="${fragment}"`)
    }
    resolved.push({ href, destination, text: normalizedText(link) })
  }
  return resolved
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

/** Extracts public overload rows for a method named `methodName` without descending into supporting types, params, or prose. */
function methodRowsOf(root: DomNode, methodName: string): DomElement[] {
  const sigRe = new RegExp(`^(?:(?:public|protected|abstract|async|readonly|override)\\s+)*${escapeRe(methodName)}\\s*(?:<|\\()`)
  const idRe = new RegExp(`(^|-)${escapeRe(methodName)}(-\\d+)?$`)
  const matched: DomElement[] = []
  const visit = (node: DomNode): void => {
    if (isElement(node)) {
      if (isSupporting(node) || hasClass(node, 'constructors') || hasClass(node, 'prose') || hasClass(node, 'parameters')) return
      if (node.tagName === 'ul' || node.tagName === 'ol') {
        for (const li of node.childNodes.filter((c): c is DomElement => isElement(c) && c.tagName === 'li')) {
          const nested = li.childNodes.find((c): c is DomElement => isElement(c) && (c.tagName === 'ul' || c.tagName === 'ol') && !hasClass(c, 'parameters') && !hasClass(c, 'prose'))
          if (sigRe.test(rowSignatureText(li))) matched.push(li)
          else if (idRe.test(attr(li, 'id') ?? '') && nested) {
            for (const sub of nested.childNodes.filter((c): c is DomElement => isElement(c) && c.tagName === 'li')) {
              if (sigRe.test(rowSignatureText(sub))) matched.push(sub)
            }
          }
        }
        return
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child)
  }
  visit(root)
  return matched
}

/** Extracts public overload blocks for a top-level function inside a standalone page `main` or grouped `<section class="reference-section">`. */
function functionOverloadBlocksOf(root: DomNode, functionName: string): DomElement[] {
  const sigRe = new RegExp(`^(?:(?:export|declare|async|function)\\s+)*${escapeRe(functionName)}\\s*(?:<|\\()`)
  const marked: DomElement[] = []
  const visitMarked = (node: DomNode): void => {
    if (isElement(node)) {
      if (isSupporting(node) || hasClass(node, 'prose') || hasClass(node, 'parameters') || hasClass(node, 'see-also')) return
      if (
        (node.tagName === 'article' || node.tagName === 'section' || node.tagName === 'li') &&
        (['overload', 'signature', 'callable-overload', 'function-overload', 'signature-item'].some((c) => hasClass(node, c)) ||
          attr(node, 'data-overload') !== undefined ||
          attr(node, 'data-signature-index') !== undefined)
      ) {
        marked.push(node)
        return
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visitMarked(child)
  }
  visitMarked(root)
  if (marked.length > 0) return marked

  const declBlocks: DomElement[] = []
  const visitDecls = (node: DomNode): void => {
    if (isElement(node)) {
      if (isSupporting(node)) return
      if ((node.tagName === 'section' && hasClass(node, 'declaration')) || node.tagName === 'harness-declaration') {
        declBlocks.push(node)
        return
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visitDecls(child)
  }
  visitDecls(root)
  if (declBlocks.length > 1) return declBlocks

  const listRows = methodRowsOf(root, functionName)
  if (listRows.length > 0) return listRows

  if (declBlocks.length === 1) {
    if (isElement(root)) return [root]
    if ('childNodes' in root && sigRe.test(rowSignatureText(declBlocks[0]!))) {
      return [{
        nodeName: 'div', tagName: 'div', attrs: [], namespaceURI: declBlocks[0]!.namespaceURI,
        childNodes: root.childNodes.filter((c) => !isElement(c) || !isSupporting(c)), parentNode: null,
      }]
    }
  }
  return []
}

function expansionTargetsOf(block: DomNode): readonly { readonly declaration: string; readonly expandable: boolean }[] {
  return findElements(block, (el) => el.tagName === 'harness-declaration')
    .map((el) => ({ declaration: attr(el, 'data-declaration') ?? '', expandable: attr(el, 'data-expandable') === 'true' }))
    .filter((item) => item.declaration.length > 0)
}

interface ExpectedOverload {
  readonly signaturePatterns: readonly RegExp[]
  readonly summaryMarker?: string
  readonly paramMarkers?: readonly string[]
  readonly returnsMarker?: string
  readonly exampleMarkers?: readonly string[]
}

const ov = (
  signaturePatterns: readonly RegExp[],
  summaryMarker?: string,
  paramMarkers?: readonly string[],
  returnsMarker?: string,
  exampleMarkers?: readonly string[],
): ExpectedOverload => ({
  signaturePatterns,
  ...(summaryMarker !== undefined ? { summaryMarker } : {}),
  ...(paramMarkers !== undefined ? { paramMarkers } : {}),
  ...(returnsMarker !== undefined ? { returnsMarker } : {}),
  ...(exampleMarkers !== undefined ? { exampleMarkers } : {}),
})

function assertCallableRows(
  rows: readonly DomElement[],
  ownText: string,
  expected: {
    readonly overloads: readonly ExpectedOverload[]
    readonly sharedIntro?: string
    readonly forbiddenEverywhere?: readonly string[]
    readonly forbiddenInRows?: readonly string[]
    readonly origin?: string
    readonly overrides?: string
    readonly requireRowAnchors?: boolean
  },
  label: string,
): void {
  assert.equal(rows.length, expected.overloads.length, `${label}: expected ${expected.overloads.length} overload row(s), got ${rows.length}`)
  const rowTexts = rows.map(normalizedText)
  const ownMarkersByRow = expected.overloads.map((item) => [
    ...(item.summaryMarker ? [item.summaryMarker] : []),
    ...(item.paramMarkers ?? []),
    ...(item.returnsMarker ? [item.returnsMarker] : []),
    ...(item.exampleMarkers ?? []),
  ])
  const rowAnchors = new Set<string>()

  for (const [index, item] of expected.overloads.entries()) {
    const row = rows[index]!
    const text = rowTexts[index]!
    const sigText = rowSignatureText(row)
    if (expected.requireRowAnchors !== false) {
      const ids = rowAnchorIds(row)
      assert.ok(ids.length > 0, `${label}: row ${index} has no anchor id`)
      for (const id of ids) {
        assert.equal(rowAnchors.has(id), false, `${label}: row ${index} reuses anchor id "${id}"`)
        rowAnchors.add(id)
      }
    }
    for (const pattern of item.signaturePatterns) assert.match(sigText, pattern, `${label}: row ${index} signature mismatch in "${sigText}"`)
    if (item.summaryMarker) assert.ok(text.includes(item.summaryMarker), `${label}: row ${index} missing summary "${item.summaryMarker}"`)
    for (const p of item.paramMarkers ?? []) assert.ok(text.includes(p), `${label}: row ${index} missing @param "${p}"`)
    if (item.returnsMarker) assert.ok(text.includes(item.returnsMarker), `${label}: row ${index} missing @returns "${item.returnsMarker}"`)
    for (const ex of item.exampleMarkers ?? []) assert.ok(text.includes(ex), `${label}: row ${index} missing @example "${ex}"`)

    const ownSet = new Set(ownMarkersByRow[index]!)
    for (const [otherIndex, otherMarkers] of ownMarkersByRow.entries()) {
      if (otherIndex === index) continue
      for (const marker of otherMarkers) {
        if (!ownSet.has(marker)) assert.equal(text.includes(marker), false, `${label}: row ${index} leaked row ${otherIndex} marker "${marker}"`)
      }
    }
    if (expected.origin) assert.match(text, new RegExp(`from\\s+${escapeRe(expected.origin)}\\b`), `${label}: row ${index} missing "from ${expected.origin}"`)
    if (expected.overrides) assert.match(text, new RegExp(`overrides\\s+${escapeRe(expected.overrides)}\\b`), `${label}: row ${index} missing "overrides ${expected.overrides}"`)
    for (const f of expected.forbiddenInRows ?? []) assert.equal(text.includes(f), false, `${label}: row ${index} leaked "${f}"`)
  }

  if (expected.sharedIntro) {
    assert.ok(ownText.includes(expected.sharedIntro), `${label}: missing shared intro "${expected.sharedIntro}"`)
    if (rows.length > 1) {
      for (const [index, text] of rowTexts.entries()) {
        assert.equal(text.includes(expected.sharedIntro), false, `${label}: shared intro merged into row ${index}`)
      }
    }
  }
  for (const f of expected.forbiddenEverywhere ?? []) {
    assert.equal(ownText.includes(f), false, `${label}: page leaked "${f}"`)
    for (const [index, text] of rowTexts.entries()) assert.equal(text.includes(f), false, `${label}: row ${index} leaked "${f}"`)
  }
}

interface AttributedParentBlock {
  readonly roots: readonly DomElement[]
  readonly text: string
  readonly sigText: string
  readonly order: number
  readonly size: number
}

async function resolveBlockLinks(
  site: DocumentationSite,
  fromPageUrl: string,
  roots: readonly DomElement[],
  label: string,
) {
  const resolved: { readonly href: string; readonly destination: string; readonly text: string }[] = []
  for (const root of roots) {
    resolved.push(...(await resolvePageLinks(site, fromPageUrl, root, label)))
  }
  return resolved
}

const INSTANCE_METHOD_MODIFIERS_RE = '(?:(?:public|protected|abstract|async|readonly|override|declare)\\s+)*'
const MEMBER_DECL_SIG_RE =
  /^(?:(?:public|protected|private|static|abstract|async|readonly|override|declare|get|set)\s+)*(?:(?:[A-Za-z_$][\w$]*(?:<[^>]*>)?\.)?[A-Za-z_$][\w$]*\??\s*(?:<[^>]*>)?\s*\(|(?:[A-Za-z_$][\w$]*\??|\[[^\]]+\])\s*:)/
const SHALLOW_BARRIER_TAGS = new Set(['ul', 'ol', 'dl', 'details', 'section', 'article', 'aside', 'table'])

/** Finds a member's own direct signature without descending into nested lists, prose, or sub-sections. */
function directSignatureElement(el: DomElement): DomElement | undefined {
  let fallbackCode: DomElement | undefined
  const queue: { readonly node: DomElement; readonly inParagraph: boolean }[] = el.childNodes
    .filter(isElement)
    .map((node) => ({ node, inParagraph: node.tagName === 'p' }))
  while (queue.length > 0) {
    const { node: cur, inParagraph } = queue.shift()!
    if (
      NON_SIG_CLASSES.some((c) => hasClass(cur, c)) ||
      hasClass(cur, 'parameter-signature') ||
      SHALLOW_BARRIER_TAGS.has(cur.tagName)
    ) continue
    if (
      (cur.tagName === 'pre' && hasClass(cur, 'signature')) ||
      (cur.tagName === 'code' && hasClass(cur, 'member-signature'))
    ) {
      return cur
    }
    if (!fallbackCode && !inParagraph && cur.tagName === 'code' && MEMBER_DECL_SIG_RE.test(normalizedText(cur))) {
      fallbackCode = cur
    }
    const nextInParagraph = inParagraph || cur.tagName === 'p'
    for (const child of cur.childNodes) {
      if (isElement(child)) queue.push({ node: child, inParagraph: nextInParagraph })
    }
  }
  return fallbackCode
}

function matchesMethodSignature(sigText: string, methodName: string, parentName: string): boolean {
  const escMethod = escapeRe(methodName)
  const escParent = escapeRe(parentName)
  const re = new RegExp(
    `^${INSTANCE_METHOD_MODIFIERS_RE}(?:${escParent}(?:<[^>]*>)?\\.)?${escMethod}\\??(?:\\s*(?:<|\\()|$)`,
  )
  return re.test(sigText)
}

function declaresUnrelatedMember(el: DomElement, methodName: string, parentName: string): boolean {
  const directSig = directSignatureElement(el)
  if (directSig) return !matchesMethodSignature(normalizedText(directSig), methodName, parentName)

  const explicitSigs = findElements(
    el,
    (node) =>
      (node.tagName === 'pre' && hasClass(node, 'signature')) ||
      (node.tagName === 'code' && hasClass(node, 'member-signature')),
  )
  if (explicitSigs.some((sig) => !matchesMethodSignature(normalizedText(sig), methodName, parentName))) {
    return true
  }

  let unrelatedNested = false
  const visitNested = (node: DomElement): void => {
    if (unrelatedNested) return
    if (isSupporting(node) || hasClass(node, 'prose') || hasClass(node, 'parameters') || hasClass(node, 'example')) return
    if (node !== el && node.tagName === 'li') {
      const nestedSig = directSignatureElement(node)
      if (nestedSig && !matchesMethodSignature(normalizedText(nestedSig), methodName, parentName)) {
        unrelatedNested = true
        return
      }
    }
    for (const child of node.childNodes) {
      if (isElement(child)) visitNested(child)
    }
  }
  visitNested(el)
  return unrelatedNested
}

function isContextBarrier(el: DomElement, methodName: string, parentName: string): boolean {
  return (
    isSupporting(el) ||
    hasClass(el, 'constructors') ||
    hasClass(el, 'see-also') ||
    declaresUnrelatedMember(el, methodName, parentName)
  )
}

function contiguousSiblingsInParent(
  anchor: DomElement,
  methodName: string,
  parentName: string,
): { readonly elements: DomElement[]; readonly hitBarrier: boolean } {
  const parent = anchor.parentNode
  if (!parent || !isElement(parent)) return { elements: [anchor], hitBarrier: false }
  const siblings = parent.childNodes.filter(isElement)
  const index = siblings.indexOf(anchor)
  if (index === -1) return { elements: [anchor], hitBarrier: false }

  let start = index
  let hitBarrier = false
  while (start > 0) {
    const prev = siblings[start - 1]!
    if (isContextBarrier(prev, methodName, parentName)) {
      hitBarrier = true
      break
    }
    start -= 1
  }

  let end = index
  while (end + 1 < siblings.length) {
    const next = siblings[end + 1]!
    if (isContextBarrier(next, methodName, parentName)) {
      hitBarrier = true
      break
    }
    end += 1
  }

  return { elements: siblings.slice(start, end + 1), hitBarrier }
}

function isDedicatedMethodWrapper(el: DomElement, methodName: string, parentName: string): boolean {
  if (
    el.tagName === 'main' ||
    el.tagName === 'body' ||
    hasClass(el, 'member-section') ||
    hasClass(el, 'reference-section') ||
    isSupporting(el) ||
    hasClass(el, 'constructors')
  ) {
    return false
  }
  if (findElements(el, (n) => n.tagName === 'h1' || n.tagName === 'h2').length > 0) return false
  return !declaresUnrelatedMember(el, methodName, parentName)
}

/**
 * Identifies the bounded DOM context for an overridden method: the child row together with any
 * contiguous sibling elements belonging to the same method in its parent list (stopping strictly
 * before any unrelated member, constructor block, or supporting type), or siblings of a single-method
 * list inside a dedicated per-method wrapper.
 */
function boundedMethodContext(
  childRow: DomElement,
  methodName: string,
  parentName: string,
): { readonly elements: DomElement[]; readonly outerWrapper: DomElement | undefined } {
  const { elements, hitBarrier } = contiguousSiblingsInParent(childRow, methodName, parentName)
  const listParent = childRow.parentNode
  if (
    !hitBarrier &&
    listParent &&
    isElement(listParent) &&
    (listParent.tagName === 'ul' || listParent.tagName === 'ol')
  ) {
    const outer = listParent.parentNode
    if (outer && isElement(outer) && isDedicatedMethodWrapper(outer, methodName, parentName)) {
      return {
        elements: contiguousSiblingsInParent(listParent, methodName, parentName).elements,
        outerWrapper: outer,
      }
    }
  }
  return { elements, outerWrapper: undefined }
}

/**
 * Verifies an ambiguous many-to-one undocumented override under the approved override policy:
 * preserves the child's actual signature, attributes the parent class, isolates each parent
 * overload's signature with its own summary/params/returns/examples in declaration order (whether
 * presented as descendants of the child row or as semantically associated siblings within the
 * bounded method context), and rejects first-match or merged parent prose presented as the child's own.
 */
function assertAmbiguousOverrideRow(
  rows: readonly DomElement[],
  ownText: string,
  expected: {
    readonly methodName: string
    readonly childSignaturePatterns: readonly RegExp[]
    readonly parentName: string
    readonly parentOverloads: readonly ExpectedOverload[]
    readonly forbiddenEverywhere?: readonly string[]
  },
  label: string,
): readonly AttributedParentBlock[] {
  assert.ok(rows.length >= 1, `${label}: ambiguous override should render the child method row, got 0 rows`)
  assert.ok(expected.parentOverloads.length >= 2, `${label}: ambiguous override expects >= 2 parent overloads`)

  const matchingChildRows = rows.filter((candidate) => {
    const sigEl = rowPrimarySignatureElement(candidate)
    if (!sigEl) return false
    const sigText = normalizedText(sigEl)
    return expected.childSignaturePatterns.every((pattern) => pattern.test(sigText))
  })
  assert.equal(
    matchingChildRows.length,
    1,
    `${label}: ambiguous override should render exactly 1 child row matching the child's actual signature, got ${matchingChildRows.length} across ${rows.length} row(s): ${rows.map(rowSignatureText).join(' | ')}`,
  )

  const row = matchingChildRows[0]!
  const rowText = normalizedText(row)
  const { elements: contextElements, outerWrapper } = boundedMethodContext(row, expected.methodName, expected.parentName)
  const outerId = outerWrapper ? attr(outerWrapper, 'id') : undefined
  const ids = [...rowAnchorIds(row), ...(outerId ? [outerId] : [])]
  assert.ok(ids.length > 0, `${label}: child override row has no anchor id`)

  const childSigEl = rowPrimarySignatureElement(row)
  assert.ok(childSigEl, `${label}: child override row has no primary signature element`)
  const childSigText = normalizedText(childSigEl)
  for (const pattern of expected.childSignaturePatterns) {
    assert.match(childSigText, pattern, `${label}: child actual signature mismatch in "${childSigText}"`)
  }
  assert.match(rowText, new RegExp(`overrides\\s+${escapeRe(expected.parentName)}\\b`), `${label}: missing parent attribution "overrides ${expected.parentName}" in "${rowText}"`)

  const inContext = (target: DomElement): boolean => contextElements.some((ctx) => containsElement(ctx, target))
  for (const extraRow of rows) {
    assert.ok(
      inContext(extraRow),
      `${label}: method row "${rowSignatureText(extraRow)}" falls outside the bounded method context of "${childSigText}"`,
    )
  }
  const contextText = contextElements.map(normalizedText).join(' ').replace(/\s+/g, ' ').trim()

  const preOrder = new Map<DomElement, number>()
  const subtreeSize = new Map<DomElement, number>()
  let seq = 0
  const indexTree = (el: DomElement): number => {
    preOrder.set(el, seq++)
    let count = 1
    for (const child of el.childNodes) {
      if (isElement(child)) count += indexTree(child)
    }
    subtreeSize.set(el, count)
    return count
  }
  for (const ctx of contextElements) indexTree(ctx)

  const candidates: AttributedParentBlock[] = []
  const collectCandidates = (el: DomElement): void => {
    if (el !== row && el.tagName !== 'svg' && !containsElement(el, childSigEl) && !containsElement(childSigEl, el)) {
      candidates.push({
        roots: [el],
        text: normalizedText(el),
        sigText: rowSignatureText(el),
        order: preOrder.get(el)!,
        size: subtreeSize.get(el)!,
      })
    }
    if (el.tagName === 'dl' && !containsElement(el, childSigEl)) {
      const directElements = el.childNodes.filter(isElement)
      let idx = 0
      while (idx < directElements.length) {
        if (directElements[idx]!.tagName === 'dt') {
          const group: DomElement[] = [directElements[idx]!]
          idx += 1
          while (idx < directElements.length && directElements[idx]!.tagName === 'dd') {
            group.push(directElements[idx]!)
            idx += 1
          }
          if (group.length >= 2 && group.every((node) => !containsElement(node, childSigEl))) {
            candidates.push({
              roots: group,
              text: group.map(normalizedText).join(' '),
              sigText: rowSignatureText(group[0]!),
              order: preOrder.get(group[0]!)!,
              size: group.reduce((sum, node) => sum + subtreeSize.get(node)!, 0),
            })
          }
        } else {
          idx += 1
        }
      }
    }
    for (const child of el.childNodes) {
      if (isElement(child)) collectCandidates(child)
    }
  }
  for (const ctx of contextElements) collectCandidates(ctx)

  const markersByOverload = expected.parentOverloads.map((item) => [
    ...(item.summaryMarker ? [item.summaryMarker] : []),
    ...(item.paramMarkers ?? []),
    ...(item.returnsMarker ? [item.returnsMarker] : []),
    ...(item.exampleMarkers ?? []),
  ])

  const matchedBlocks: AttributedParentBlock[] = []
  for (const [index, item] of expected.parentOverloads.entries()) {
    const ownSet = new Set(markersByOverload[index]!)
    const otherMarkers = markersByOverload.flatMap((markers, otherIndex) =>
      otherIndex === index ? [] : markers.filter((m) => !ownSet.has(m)),
    )
    const matching = candidates
      .filter(
        (candidate) =>
          item.signaturePatterns.every((p) => p.test(candidate.sigText)) &&
          (item.summaryMarker === undefined || candidate.text.includes(item.summaryMarker)) &&
          (item.paramMarkers ?? []).every((p) => candidate.text.includes(p)) &&
          (item.returnsMarker === undefined || candidate.text.includes(item.returnsMarker)) &&
          (item.exampleMarkers ?? []).every((ex) => candidate.text.includes(ex)) &&
          otherMarkers.every((m) => !candidate.text.includes(m)),
      )
      .sort((a, b) => a.size - b.size || a.order - b.order)

    assert.ok(
      matching.length > 0,
      `${label}: missing isolated attributed block for parent overload ${index} (expected parent signature + exact docs without sibling bleed) in "${contextText}"`,
    )
    matchedBlocks.push(matching[0]!)
  }

  for (let i = 0; i < matchedBlocks.length; i++) {
    for (let j = i + 1; j < matchedBlocks.length; j++) {
      const a = matchedBlocks[i]!
      const b = matchedBlocks[j]!
      assert.ok(a.order < b.order, `${label}: attributed parent overloads out of declaration order (${i} at ${a.order}, ${j} at ${b.order})`)
      for (const rootA of a.roots) {
        for (const rootB of b.roots) {
          assert.equal(containsElement(rootA, rootB), false, `${label}: parent overload ${i} block encloses parent overload ${j}`)
          assert.equal(containsElement(rootB, rootA), false, `${label}: parent overload ${j} block encloses parent overload ${i}`)
        }
      }
    }
  }

  const allInsideChild = matchedBlocks.every((block) => block.roots.every((root) => containsElement(row, root)))
  const allOutsideChild = matchedBlocks.every((block) => block.roots.every((root) => !containsElement(row, root)))
  assert.ok(
    allInsideChild || allOutsideChild,
    `${label}: attributed parent overload blocks should be presented consistently (all nested inside the child row or all as associated siblings)`,
  )

  for (const extraRow of rows) {
    if (extraRow === row) continue
    const accountedFor = matchedBlocks.some((block) =>
      block.roots.some((root) => containsElement(extraRow, root) || containsElement(root, extraRow)),
    )
    assert.ok(
      accountedFor,
      `${label}: unexpected extra method row "${rowSignatureText(extraRow)}" is neither the child override nor an attributed parent overload block`,
    )
  }

  const blockRootSet = new Set<DomElement>(matchedBlocks.flatMap((b) => b.roots))
  const childOwnAreaText = readVisibleText(row, (el) => blockRootSet.has(el)).replace(/\s+/g, ' ').trim()
  const outsideBlocksText = contextElements
    .map((ctx) => readVisibleText(ctx, (el) => blockRootSet.has(el)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  for (const [index, markers] of markersByOverload.entries()) {
    for (const marker of markers) {
      assert.equal(
        childOwnAreaText.includes(marker),
        false,
        `${label}: parent overload ${index} marker "${marker}" presented as child's own outside attributed parent blocks in "${childOwnAreaText}"`,
      )
      assert.equal(
        outsideBlocksText.includes(marker),
        false,
        `${label}: parent overload ${index} marker "${marker}" leaked outside attributed parent blocks in method context "${outsideBlocksText}"`,
      )
    }
  }

  for (const f of expected.forbiddenEverywhere ?? []) {
    assert.equal(ownText.includes(f), false, `${label}: page leaked "${f}"`)
    assert.equal(contextText.includes(f), false, `${label}: method context leaked "${f}"`)
  }

  return matchedBlocks
}

// ---------------------------------------------------------------------------
// 1. Authored TypeScript specimens (original callable-review + full matrix)
// ---------------------------------------------------------------------------

const nestedBaseSource = `import type { Entry } from '../index.ts'

/** Nested single lookup; see [nested helper](./helper.ts) and [core guide](../../docs/core-guide.md).
 * @param key - Single nested key.
 * @returns Entry fetched from nested module. */
export function nestedRead(key: string): Entry
/** Batch nested lookup referencing [core guide](../../docs/core-guide.md).
 * @param keys - Ordered nested keys.
 * @returns Entries fetched from nested module. */
export function nestedRead(keys: readonly string[]): readonly Entry[]
export function nestedRead(implNestedReq: string | readonly string[]): Entry | readonly Entry[] {
  return typeof implNestedReq === 'string' ? { key: implNestedReq, value: '' } : implNestedReq.map((key) => ({ key, value: '' }))
}

/** Generic repository base declared inside a nested directory. */
export class BaseRepo<T, K = string> {
  /**
   * Fetch one item from BaseRepo; see [nested helper](./helper.ts) and [core guide](../../docs/core-guide.md).
   * @param key - Primary lookup key in BaseRepo.
   * @returns Single item stored in BaseRepo.
   * @example
   * \`\`\`ts
   * // BASE_FETCH_ONE_EX
   * repo.fetch(key)
   * \`\`\`
   */
  fetch(key: K): T
  /**
   * Fetch many items from BaseRepo in order.
   * @param keys - Ordered lookup keys in BaseRepo.
   * @returns Array of items stored in BaseRepo.
   * @example
   * \`\`\`ts
   * // BASE_FETCH_MANY_EX
   * repo.fetch(keys)
   * \`\`\`
   */
  fetch(keys: readonly K[]): readonly T[]
  /** BASE_FETCH_IMPL_SENTINEL */
  fetch(implBaseFetchArg: K | readonly K[]): T | readonly T[] {
    void implBaseFetchArg
    return undefined as unknown as T
  }

  /** Check whether a key exists in BaseRepo.
   * @param key - Key to check for presence.
   * @returns True when the key is present. */
  has(key: K): boolean { void key; return true }

  /** Lookup one item by key in BaseRepo.
   * @param key - Lookup key in BaseRepo.
   * @returns Found item from BaseRepo. */
  lookup(key: K): T
  /** Lookup one item by key with a fallback in BaseRepo.
   * @param key - Lookup key in BaseRepo.
   * @param fallback - Fallback value when missing.
   * @returns Found item or fallback from BaseRepo. */
  lookup(key: K, fallback: T): T
  lookup(implKey: K, implFallback?: T): T { void implKey; return implFallback as T }
}
`

const indexSpecimenSource = `import { BaseRepo, nestedRead } from './nested/base.ts'
import { MidRepo } from './mid.ts'
export { BaseRepo, MidRepo, nestedRead }

/** A stored entry. */
export interface Entry { readonly key: string; readonly value: string }
/** Detailed view for a single lookup. */
export interface SingleDetail { readonly singleTag: 'one'; readonly item: Entry }
/** Detailed view for a batch lookup. */
export interface BatchDetail { readonly batchCount: number; readonly items: readonly Entry[] }

/**
 * Format one entry as a readable line.
 * @param entry - Entry to format.
 * @param uppercase - Uppercase the key when true.
 * @returns Formatted summary line.
 * @example
 * \`\`\`ts
 * formatEntry({ key: 'theme', value: 'light' }, true)
 * \`\`\`
 */
export function formatEntry(entry: Entry, uppercase?: boolean): string {
  return \`\${uppercase ? entry.key.toUpperCase() : entry.key}=\${entry.value}\`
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
/** Shared overview for the read helper across its call forms. */
export function read(implReadRequest: string | readonly string[]): Entry | readonly Entry[] {
  return typeof implReadRequest === 'string' ? { key: implReadRequest, value: '' } : implReadRequest.map((key) => ({ key, value: '' }))
}

/** Inspect one key and return its single detail record.
 * @param key - Single lookup key.
 * @returns Detailed single lookup result. */
export function inspectValue(key: string): SingleDetail
/** Inspect many keys and return a batch detail record.
 * @param keys - Batch lookup keys.
 * @returns Detailed batch lookup result. */
export function inspectValue(keys: readonly string[]): BatchDetail
export function inspectValue(implInspectReq: string | readonly string[]): SingleDetail | BatchDetail {
  return typeof implInspectReq === 'string'
    ? { singleTag: 'one', item: { key: implInspectReq, value: '' } }
    : { batchCount: implInspectReq.length, items: implInspectReq.map((key) => ({ key, value: '' })) }
}

/** Parse a text payload. @param input - UTF-8 text input. @returns Parsed string token. */
export function parseEqualArity(input: string): string
/** Parse a binary payload. @param input - Raw binary bytes. @returns Byte length token. */
export function parseEqualArity(input: Uint8Array): number
export function parseEqualArity(implParseRaw: string | Uint8Array): string | number {
  return typeof implParseRaw === 'string' ? implParseRaw : implParseRaw.byteLength
}

/** Resolve a generic entry with a default type argument. @param key - Entry key. @returns Resolved entry value. */
export function resolveGeneric<T extends Entry = Entry>(key: string): T
/** Resolve a single projected property from an entry. @param key - Entry key. @param field - Field name to project. @returns Projected field value. */
export function resolveGeneric<T extends Entry, K extends keyof T>(key: string, field: K): T[K]
export function resolveGeneric(implKey: string, implField?: PropertyKey): unknown {
  const entry: Entry = { key: implKey, value: '' }
  return implField !== undefined ? (entry as unknown as Record<PropertyKey, unknown>)[implField] : entry
}

/** Ambient lookup for one identifier. @param id - Single ambient identifier. @returns Matching ambient entry. */
export declare function ambientLookup(id: string): Entry
/** Ambient lookup for multiple identifiers. @param ids - Ordered ambient identifiers. @returns Matching ambient entries. */
export declare function ambientLookup(ids: readonly string[]): readonly Entry[]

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
  /** STORE_IMPL_COMMENT_DETAIL */
  read(implStoreReq: string | readonly string[]): Entry | readonly Entry[] {
    return typeof implStoreReq === 'string' ? read(implStoreReq) : read(implStoreReq)
  }

  /** Inspect one store entry. @param key - Store key. @returns Single detail payload. */
  inspect(key: string): SingleDetail
  /** Inspect multiple store entries. @param keys - Store keys. @returns Batch detail payload. */
  inspect(keys: readonly string[]): BatchDetail
  inspect(implStoreInspect: string | readonly string[]): SingleDetail | BatchDetail {
    return typeof implStoreInspect === 'string' ? inspectValue(implStoreInspect) : inspectValue(implStoreInspect)
  }

  /** PRIVATE_METHOD_SENTINEL_MUST_NOT_LEAK */
  private hiddenHelper(secretMethodParam: string): string { return secretMethodParam }
  /** Static factory kept separate from instance methods. */
  static createDefault(): Store { return new Store() }
}

/** Ambient class with overloaded methods (no implementation signature). */
export declare class AmbientStore {
  /** Ambient store single read. @param key - Ambient single key. @returns Ambient single entry. */
  read(key: string): Entry
  /** Ambient store batch read. @param keys - Ambient batch keys. @returns Ambient entry array. */
  read(keys: readonly string[]): readonly Entry[]
}

/** Interface with overloaded methods. */
export interface EntryReader<V = Entry> {
  /** Interface single fetch. @param key - Reader key. @returns Single value or undefined. */
  get(key: string): V | undefined
  /** Interface batch fetch. @param keys - Reader keys. @returns Batch values. */
  get(keys: readonly string[]): readonly (V | undefined)[]
}

/** Two-hop generic derived repository. */
export class EntryRepo extends MidRepo<Entry> {}
/** Direct one-hop equivalent generic repository. */
export class DirectEntryRepo extends BaseRepo<Entry, number> {}

/** Derived repository replacing inherited lookup (2 overloads -> 1 own method) while keeping inherited has. */
export class ReplacedRepo extends BaseRepo<Entry, string> {
  /** Replaced own lookup for a single string key. @param ownKey - Custom replaced lookup key. @param ownFallback - Optional custom fallback. @returns Custom replaced entry. */
  override lookup(ownKey: string, ownFallback?: Entry): Entry { return ownFallback ?? { key: ownKey, value: 'replaced' } }
}

/** Grouped alpha overload one. @param key - Grouped alpha key. @returns Grouped alpha entry. */
function groupedRead(key: string): Entry
/** Grouped alpha overload two. @param keys - Grouped alpha keys. @returns Grouped alpha entries. */
function groupedRead(keys: readonly string[]): readonly Entry[]
function groupedRead(implGroupedReq: string | readonly string[]): Entry | readonly Entry[] {
  return typeof implGroupedReq === 'string' ? read(implGroupedReq) : read(implGroupedReq)
}

class GroupedStoreA {
  /** Store A single read. @param aKey - Store A key. @returns Store A entry. */
  read(aKey: string): Entry
  /** Store A batch read. @param aKeys - Store A keys. @returns Store A entries. */
  read(aKeys: readonly string[]): readonly Entry[]
  read(implA: string | readonly string[]): Entry | readonly Entry[] { return typeof implA === 'string' ? read(implA) : read(implA) }
}

class GroupedStoreB {
  /** Store B single read. @param bKey - Store B key. @returns Store B entry. */
  read(bKey: string): Entry
  /** Store B batch read. @param bKeys - Store B keys. @returns Store B entries. */
  read(bKeys: readonly string[]): readonly Entry[]
  read(implB: string | readonly string[]): Entry | readonly Entry[] { return typeof implB === 'string' ? read(implB) : read(implB) }
}

/** @page Grouped Callables */
export { groupedRead, GroupedStoreA, GroupedStoreB }
`

const overrideSimpleStoreSource = `import type { Entry } from '../index.ts'

/** A store with one documented method signature. */
export class SimpleStore {
  /**
   * Read a saved entry. Throws when the key is absent. See [nested helper](./helper.ts) and [override guide](../../docs/override-guide.md).
   * @param key - The saved entry's key.
   * @returns The saved entry.
   * @example
   * \`\`\`ts
   * // SIMPLE_STORE_READ_EX
   * store.read('theme')
   * \`\`\`
   */
  read(key: string): Entry { return { key, value: 'saved' } }
}
`

const overrideVaultBaseSource = `/** Generic vault base with a single documented retrieval signature. */
export class VaultBase<T, K = string> {
  /**
   * Retrieve a sealed value from the vault. See [nested helper](./helper.ts) and [override guide](../../docs/override-guide.md).
   * @param id - Vault lookup identifier.
   * @returns The sealed value stored in the vault.
   * @example
   * \`\`\`ts
   * // VAULT_BASE_OPEN_EX
   * vault.open(id)
   * \`\`\`
   */
  open(id: K): T { void id; return undefined as unknown as T }
}
`

const overrideLookupStoreSource = `import type { Entry } from '../index.ts'

/** A store with separately documented lookup calls. */
export class LookupStore {
  /**
   * Read an existing entry. Throws when the key is absent. See [nested helper](./helper.ts) and [override guide](../../docs/override-guide.md).
   * @param key - The key that must exist.
   * @returns The existing entry.
   * @example
   * \`\`\`ts
   * // LOOKUP_STRICT_EX
   * store.lookup('theme')
   * \`\`\`
   */
  lookup(key: string): Entry
  /**
   * Read an entry, using the fallback when the key is absent. See [nested helper](./helper.ts).
   * @param key - The key to look for.
   * @param fallback - The entry to return when no key matches.
   * @returns The saved entry or the supplied fallback.
   * @example
   * \`\`\`ts
   * // LOOKUP_FALLBACK_EX
   * store.lookup('theme', defaultEntry)
   * \`\`\`
   */
  lookup(key: string, fallback: Entry): Entry
  lookup(implLookupKey: string, implLookupFallback?: Entry): Entry {
    return implLookupFallback ?? { key: implLookupKey, value: 'saved' }
  }

  /**
   * Describe a stored key without modifying it.
   * @param key - Key to describe.
   * @returns Human-readable key label.
   */
  describe(key: string): string { return key }
}
`

const overrideArchiveStoreSource = `import type { Entry } from '../index.ts'

/** An archive supporting three distinct query call forms. */
export class ArchiveStore {
  /**
   * Query an entry by string key. See [nested helper](./helper.ts).
   * @param key - String archive key.
   * @returns Archived entry for the string key.
   * @example
   * \`\`\`ts
   * // ARCHIVE_BY_KEY_EX
   * archive.query('theme')
   * \`\`\`
   */
  query(key: string): Entry
  /**
   * Query an entry by numeric revision. See [override guide](../../docs/override-guide.md).
   * @param revision - Numeric archive revision.
   * @returns Archived entry for the numeric revision.
   * @example
   * \`\`\`ts
   * // ARCHIVE_BY_REV_EX
   * archive.query(42)
   * \`\`\`
   */
  query(revision: number): Entry
  /**
   * Query an entry with an explicit fallback when missing.
   * @param key - String archive key to try first.
   * @param fallback - Entry returned when key is absent.
   * @returns Archived entry or the provided fallback.
   * @example
   * \`\`\`ts
   * // ARCHIVE_WITH_FALLBACK_EX
   * archive.query('theme', fallbackEntry)
   * \`\`\`
   */
  query(key: string, fallback: Entry): Entry
  query(implArchiveTarget: string | number, implArchiveFallback?: Entry): Entry {
    return implArchiveFallback ?? { key: String(implArchiveTarget), value: 'archived' }
  }
}
`

const overrideIndexSpecimenSource = `import { SimpleStore } from './nested/simple-store.ts'
import { VaultBase } from './nested/vault-base.ts'
import { MidVault } from './mid-vault.ts'
import { LookupStore } from './nested/lookup-store.ts'
import { ArchiveStore } from './nested/archive-store.ts'

export { SimpleStore, VaultBase, MidVault, LookupStore, ArchiveStore }

/** A saved entry. */
export interface Entry { readonly key: string; readonly value: string }

/** Unambiguous 1-to-1 undocumented override preserving SimpleStore.read docs and source context. */
export class SimpleOverride extends SimpleStore {
  override read(key: string): Entry { return super.read(key) }
}

/** Unambiguous multi-hop generic undocumented override preserving VaultBase.open docs and source context. */
export class EntryVaultOverride extends MidVault<Entry> {
  override open(id: number): Entry { return super.open(id) }
}

/** Ambiguous 2-to-1 undocumented override: preserves child signature and attributes each LookupStore.lookup overload separately. */
export class CombinedOverride extends LookupStore {
  override lookup(ownKey: string, ownFallback?: Entry): Entry {
    return ownFallback ? super.lookup(ownKey, ownFallback) : super.lookup(ownKey)
  }
}

/** Ambiguous 3-to-1 undocumented override: preserves child signature and attributes all three ArchiveStore.query overloads separately. */
export class UnifiedArchiveOverride extends ArchiveStore {
  override query(target: string | number, fallbackEntry?: Entry): Entry {
    if (typeof target === 'number') return super.query(target)
    return fallbackEntry ? super.query(target, fallbackEntry) : super.query(target)
  }
}

/** Documented override of LookupStore.lookup: child own docs replace parent docs completely. */
export class DocumentedLookupOverride extends LookupStore {
  /**
   * Own documented lookup replacing all inherited lookup prose. See [root helper](./helper.ts).
   * @param ownKey - Documented child lookup key.
   * @param ownFallback - Documented child fallback entry.
   * @returns Documented child lookup result.
   * @example
   * \`\`\`ts
   * // DOC_OVERRIDE_EX
   * store.lookup('theme')
   * \`\`\`
   */
  override lookup(ownKey: string, ownFallback?: Entry): Entry {
    return ownFallback ? super.lookup(ownKey, ownFallback) : super.lookup(ownKey)
  }
}
`

before(async () => {
  highlighter = await CodeHighlighter.create()
  specimenProject = createProject(
    'authored-callable-specimen',
    {
      'docs/core-guide.md': '# Core Guide\n\nGuide referenced from nested source files.\n',
      'src/helper.ts': "export const rootHelperTag = 'root-decoy-helper'\n",
      'src/nested/helper.ts': "export const nestedHelperTag = 'nested-helper'\n",
      'src/nested/base.ts': nestedBaseSource,
      'src/mid.ts': "import { BaseRepo } from './nested/base.ts'\nexport class MidRepo<V> extends BaseRepo<V, number> {}\n",
      'src/index.ts': indexSpecimenSource,
    },
    ['../docs/core-guide.md'],
  )
  overrideSpecimenProject = createProject(
    'authored-override-specimen',
    {
      'docs/override-guide.md': '# Override Guide\n\nGuide referenced from parent method authoring files.\n',
      'src/helper.ts': "export const rootOverrideDecoy = 'root-decoy'\n",
      'src/nested/helper.ts': "export const nestedOverrideHelper = 'nested-helper'\n",
      'src/nested/simple-store.ts': overrideSimpleStoreSource,
      'src/nested/vault-base.ts': overrideVaultBaseSource,
      'src/mid-vault.ts': "import { VaultBase } from './nested/vault-base.ts'\nexport class MidVault<V> extends VaultBase<V, number> {}\n",
      'src/nested/lookup-store.ts': overrideLookupStoreSource,
      'src/nested/archive-store.ts': overrideArchiveStoreSource,
      'src/index.ts': overrideIndexSpecimenSource,
    },
    ['../docs/override-guide.md'],
  )
})

after(async () => {
  await Promise.all(openSites.map((site) => site.close()))
  rmSync(baseDir, { recursive: true, force: true })
})

test('authored callable specimen compiles with zero TypeScript diagnostics', async () => {
  await assertZeroDiagnostics(specimenProject.site, 'authoredCallableSpecimen')
})

test('authored override specimen compiles with zero TypeScript diagnostics', async () => {
  await assertZeroDiagnostics(overrideSpecimenProject.site, 'authoredOverrideSpecimen')
})

test('functions: single, overloaded concrete with shared intro, equal-arity, generic constraints/defaults, and ambient overloads', async () => {
  const single = await loadDeclarationPage(specimenProject.site, 'formatEntry')
  assertCallableRows(
    functionOverloadBlocksOf(single.main, 'formatEntry'),
    single.ownText,
    {
      overloads: [ov([/formatEntry/, /entry\s*:\s*Entry/, /uppercase\?\s*:\s*boolean/, /string/], 'Format one entry as a readable line.', ['Entry to format.', 'Uppercase the key when true.'], 'Formatted summary line.', ["formatEntry({ key: 'theme', value: 'light' }, true)"])],
      requireRowAnchors: false,
    },
    'formatEntry',
  )

  const overloaded = await loadDeclarationPage(specimenProject.site, 'read')
  assertCallableRows(
    functionOverloadBlocksOf(overloaded.main, 'read'),
    overloaded.ownText,
    {
      overloads: [
        ov([/read\(/, /key\s*:\s*string/, /Entry/], 'Read one entry by its key.', ['The exact key to look up.'], 'The entry stored under that key.', ["read('theme')"]),
        ov([/read\(/, /keys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Read several entries, preserving the requested order.', ['Keys in the order you want the results.'], 'One entry for each requested key, in the same order.', ["read(['theme', 'locale'])"]),
      ],
      sharedIntro: 'Shared overview for the read helper across its call forms.',
      forbiddenEverywhere: ['implReadRequest'],
    },
    'read',
  )
  const readLinks = await resolvePageLinks(specimenProject.site, overloaded.page.url, overloaded.main, 'read')
  assert.ok(readLinks.length >= 2, 'overloaded function page should contain resolving type/source links')

  const equalArity = await loadDeclarationPage(specimenProject.site, 'parseEqualArity')
  assertCallableRows(
    functionOverloadBlocksOf(equalArity.main, 'parseEqualArity'),
    equalArity.ownText,
    {
      overloads: [
        ov([/input\s*:\s*string/, /:\s*string\b/], 'Parse a text payload.', ['UTF-8 text input.'], 'Parsed string token.'),
        ov([/input\s*:\s*Uint8Array/, /:\s*number\b/], 'Parse a binary payload.', ['Raw binary bytes.'], 'Byte length token.'),
      ],
      forbiddenEverywhere: ['implParseRaw'],
    },
    'parseEqualArity',
  )

  const generic = await loadDeclarationPage(specimenProject.site, 'resolveGeneric')
  assertCallableRows(
    functionOverloadBlocksOf(generic.main, 'resolveGeneric'),
    generic.ownText,
    {
      overloads: [
        ov([/T\s+extends\s+Entry\s*=\s*Entry/, /key\s*:\s*string/, /:\s*T\b/], 'Resolve a generic entry with a default type argument.', ['Entry key.'], 'Resolved entry value.'),
        ov([/T\s+extends\s+Entry/, /K\s+extends\s+keyof\s+T/, /field\s*:\s*K/, /T\[K\]/], 'Resolve a single projected property from an entry.', ['Entry key.', 'Field name to project.'], 'Projected field value.'),
      ],
      forbiddenEverywhere: ['implKey', 'implField'],
    },
    'resolveGeneric',
  )

  const ambient = await loadDeclarationPage(specimenProject.site, 'ambientLookup')
  assertCallableRows(
    functionOverloadBlocksOf(ambient.main, 'ambientLookup'),
    ambient.ownText,
    {
      overloads: [
        ov([/id\s*:\s*string/, /Entry/], 'Ambient lookup for one identifier.', ['Single ambient identifier.'], 'Matching ambient entry.'),
        ov([/ids\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Ambient lookup for multiple identifiers.', ['Ordered ambient identifiers.'], 'Matching ambient entries.'),
      ],
    },
    'ambientLookup',
  )
})

test('methods: concrete class, ambient class, and interface overloads with implementation erasure and private exclusion', async () => {
  const store = await loadDeclarationPage(specimenProject.site, 'Store')
  assertCallableRows(
    methodRowsOf(store.main, 'read'),
    store.ownText,
    {
      overloads: [
        ov([/read\(/, /key\s*:\s*string/, /Entry/], 'Read one entry from this store.', ['The exact key within this store.'], 'The matching entry in this store.', ["new Store().read('theme')"]),
        ov([/read\(/, /keys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Read several entries from this store, in order.', ['Store keys in the desired result order.'], 'Entries from this store in the requested order.', ["new Store().read(['theme', 'locale'])"]),
      ],
      sharedIntro: 'STORE_IMPL_COMMENT_DETAIL',
      forbiddenEverywhere: ['implStoreReq', 'PRIVATE_METHOD_SENTINEL_MUST_NOT_LEAK', 'hiddenHelper', 'secretMethodParam'],
      forbiddenInRows: ['STORE_IMPL_COMMENT_DETAIL'],
    },
    'Store.read',
  )
  await resolvePageLinks(specimenProject.site, store.page.url, store.main, 'Store')

  const ambientStore = await loadDeclarationPage(specimenProject.site, 'AmbientStore')
  assertCallableRows(
    methodRowsOf(ambientStore.main, 'read'),
    ambientStore.ownText,
    {
      overloads: [
        ov([/key\s*:\s*string/, /Entry/], 'Ambient store single read.', ['Ambient single key.'], 'Ambient single entry.'),
        ov([/keys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Ambient store batch read.', ['Ambient batch keys.'], 'Ambient entry array.'),
      ],
    },
    'AmbientStore.read',
  )

  const reader = await loadDeclarationPage(specimenProject.site, 'EntryReader')
  assertCallableRows(
    methodRowsOf(reader.main, 'get'),
    reader.ownText,
    {
      overloads: [
        ov([/key\s*:\s*string/, /V\s*\|\s*undefined/], 'Interface single fetch.', ['Reader key.'], 'Single value or undefined.'),
        ov([/keys\s*:\s*readonly\s+string\[\]/, /V\s*\|\s*undefined/], 'Interface batch fetch.', ['Reader keys.'], 'Batch values.'),
      ],
    },
    'EntryReader.get',
  )
})

test('inherited methods: multi-hop generic substitution, provenance, own replacement, and relative prose resolution', async () => {
  const entryRepo = await loadDeclarationPage(specimenProject.site, 'EntryRepo')
  const entryFetchRows = methodRowsOf(entryRepo.main, 'fetch')
  assertCallableRows(
    entryFetchRows,
    entryRepo.ownText,
    {
      overloads: [
        ov([/key\s*:\s*number/, /:\s*Entry\b/], 'Fetch one item from BaseRepo', ['Primary lookup key in BaseRepo.'], 'Single item stored in BaseRepo.', ['BASE_FETCH_ONE_EX']),
        ov([/keys\s*:\s*readonly\s+number\[\]/, /readonly\s+Entry\[\]/], 'Fetch many items from BaseRepo in order.', ['Ordered lookup keys in BaseRepo.'], 'Array of items stored in BaseRepo.', ['BASE_FETCH_MANY_EX']),
      ],
      origin: 'BaseRepo',
      sharedIntro: 'BASE_FETCH_IMPL_SENTINEL',
      forbiddenEverywhere: ['implBaseFetchArg'],
    },
    'EntryRepo.fetch',
  )

  // Relative links inside inherited BaseRepo.fetch and re-exported nestedRead must resolve from src/nested/base.ts.
  for (const [label, page, row] of [
    ['EntryRepo.fetch[0]', entryRepo, entryFetchRows[0]!],
    ['nestedRead[0]', await loadDeclarationPage(specimenProject.site, 'nestedRead'), functionOverloadBlocksOf((await loadDeclarationPage(specimenProject.site, 'nestedRead')).main, 'nestedRead')[0]!],
  ] as const) {
    const links = await resolvePageLinks(specimenProject.site, page.page.url, row, label)
    const helperLink = links.find((l) => l.text.includes('nested helper'))
    const guideLink = links.find((l) => l.text.includes('core guide'))
    assert.ok(helperLink && /src\/nested\/helper\.ts\.html$/.test(helperLink.destination), `${label} helper link resolved to ${helperLink?.destination}`)
    assert.ok(guideLink && /core-guide\.html$/.test(guideLink.destination), `${label} guide link resolved to ${guideLink?.destination}`)
  }

  const replaced = await loadDeclarationPage(specimenProject.site, 'ReplacedRepo')
  assertCallableRows(
    methodRowsOf(replaced.main, 'lookup'),
    replaced.ownText,
    {
      overloads: [ov([/ownKey\s*:\s*string/, /ownFallback\?\s*:\s*Entry/, /:\s*Entry\b/], 'Replaced own lookup for a single string key.', ['Custom replaced lookup key.', 'Optional custom fallback.'], 'Custom replaced entry.')],
      overrides: 'BaseRepo',
      forbiddenEverywhere: ['Lookup one item by key in BaseRepo.', 'Lookup one item by key with a fallback in BaseRepo.', 'Lookup key in BaseRepo.', 'Fallback value when missing.'],
    },
    'ReplacedRepo.lookup',
  )
  assertCallableRows(
    methodRowsOf(replaced.main, 'has'),
    replaced.ownText,
    { overloads: [ov([/key\s*:\s*string/, /:\s*boolean\b/], 'Check whether a key exists in BaseRepo.', ['Key to check for presence.'], 'True when the key is present.')], origin: 'BaseRepo' },
    'ReplacedRepo.has',
  )
})

// Expected to fail on current baseline/pre-override-fix code pending Fable's implementation of the
// user-approved override documentation policy (unambiguous full inheritance + authoring context,
// and ambiguous many-to-one per-overload parent attribution without first-match or merged child prose).
test('undocumented overrides (approved policy; expected failures pending Fable implementation): unambiguous preservation, ambiguous parent-overload attribution, documented replacement, and original authoring context', async () => {
  // 1. Unambiguous 1-to-1 cross-file override: preserves summary, @param, @returns, @example, and SimpleStore's authoring context.
  const simpleOverride = await loadDeclarationPage(overrideSpecimenProject.site, 'SimpleOverride')
  const simpleReadRows = methodRowsOf(simpleOverride.main, 'read')
  assertCallableRows(
    simpleReadRows,
    simpleOverride.ownText,
    {
      overloads: [
        ov(
          [/read\(/, /\bkey\s*:\s*string\s*,?\s*\)/, /:\s*Entry\b/],
          'Read a saved entry. Throws when the key is absent.',
          ["The saved entry's key."],
          'The saved entry.',
          ['SIMPLE_STORE_READ_EX'],
        ),
      ],
      overrides: 'SimpleStore',
    },
    'SimpleOverride.read',
  )
  const simpleLinks = await resolvePageLinks(overrideSpecimenProject.site, simpleOverride.page.url, simpleReadRows[0]!, 'SimpleOverride.read')
  const simpleHelper = simpleLinks.find((l) => l.text.includes('nested helper'))
  const simpleGuide = simpleLinks.find((l) => l.text.includes('override guide'))
  assert.ok(simpleHelper && /src\/nested\/helper\.ts\.html$/.test(simpleHelper.destination), `SimpleOverride.read helper resolved to ${simpleHelper?.destination} (expected nested helper, not root decoy)`)
  assert.ok(simpleGuide && /override-guide\.html$/.test(simpleGuide.destination), `SimpleOverride.read guide resolved to ${simpleGuide?.destination}`)

  // 2. Unambiguous multi-hop generic cross-file override: preserves VaultBase.open docs and original authoring context.
  const vaultOverride = await loadDeclarationPage(overrideSpecimenProject.site, 'EntryVaultOverride')
  const vaultOpenRows = methodRowsOf(vaultOverride.main, 'open')
  assertCallableRows(
    vaultOpenRows,
    vaultOverride.ownText,
    {
      overloads: [
        ov(
          [/open\(/, /\bid\s*:\s*number\s*,?\s*\)/, /:\s*Entry\b/],
          'Retrieve a sealed value from the vault.',
          ['Vault lookup identifier.'],
          'The sealed value stored in the vault.',
          ['VAULT_BASE_OPEN_EX'],
        ),
      ],
      overrides: 'VaultBase',
    },
    'EntryVaultOverride.open',
  )
  const vaultLinks = await resolvePageLinks(overrideSpecimenProject.site, vaultOverride.page.url, vaultOpenRows[0]!, 'EntryVaultOverride.open')
  const vaultHelper = vaultLinks.find((l) => l.text.includes('nested helper'))
  const vaultGuide = vaultLinks.find((l) => l.text.includes('override guide'))
  assert.ok(vaultHelper && /src\/nested\/helper\.ts\.html$/.test(vaultHelper.destination), `EntryVaultOverride.open helper resolved to ${vaultHelper?.destination}`)
  assert.ok(vaultGuide && /override-guide\.html$/.test(vaultGuide.destination), `EntryVaultOverride.open guide resolved to ${vaultGuide?.destination}`)

  // 3. Ambiguous 2-to-1 cross-file override (LookupStore -> CombinedOverride): child signature preserved,
  //    each LookupStore overload explicitly attributed to its own parent signature, no first-match/merged child prose.
  const combined = await loadDeclarationPage(overrideSpecimenProject.site, 'CombinedOverride')
  const combinedBlocks = assertAmbiguousOverrideRow(
    methodRowsOf(combined.main, 'lookup'),
    combined.ownText,
    {
      methodName: 'lookup',
      childSignaturePatterns: [/lookup\(/, /\bownKey\s*:\s*string/, /\bownFallback\?\s*:\s*Entry/, /:\s*Entry\b/],
      parentName: 'LookupStore',
      parentOverloads: [
        ov(
          [/lookup\(/, /\bkey\s*:\s*string\s*,?\s*\)/, /:\s*Entry\b/],
          'Read an existing entry. Throws when the key is absent.',
          ['The key that must exist.'],
          'The existing entry.',
          ['LOOKUP_STRICT_EX'],
        ),
        ov(
          [/lookup\(/, /\bkey\s*:\s*string/, /\bfallback\s*:\s*Entry/, /:\s*Entry\b/],
          'Read an entry, using the fallback when the key is absent.',
          ['The key to look for.', 'The entry to return when no key matches.'],
          'The saved entry or the supplied fallback.',
          ['LOOKUP_FALLBACK_EX'],
        ),
      ],
      forbiddenEverywhere: ['implLookupKey', 'implLookupFallback'],
    },
    'CombinedOverride.lookup',
  )
  const combinedLinks0 = await resolveBlockLinks(overrideSpecimenProject.site, combined.page.url, combinedBlocks[0]!.roots, 'CombinedOverride.lookup parent[0]')
  assert.ok(combinedLinks0.some((l) => l.text.includes('nested helper') && /src\/nested\/helper\.ts\.html$/.test(l.destination)), 'CombinedOverride.lookup parent[0] helper resolves from src/nested/lookup-store.ts')
  assert.ok(combinedLinks0.some((l) => l.text.includes('override guide') && /override-guide\.html$/.test(l.destination)), 'CombinedOverride.lookup parent[0] guide resolves from src/nested/lookup-store.ts')
  const combinedLinks1 = await resolveBlockLinks(overrideSpecimenProject.site, combined.page.url, combinedBlocks[1]!.roots, 'CombinedOverride.lookup parent[1]')
  assert.ok(combinedLinks1.some((l) => l.text.includes('nested helper') && /src\/nested\/helper\.ts\.html$/.test(l.destination)), 'CombinedOverride.lookup parent[1] helper resolves from src/nested/lookup-store.ts')

  assertCallableRows(
    methodRowsOf(combined.main, 'describe'),
    combined.ownText,
    {
      overloads: [ov([/describe\(/, /\bkey\s*:\s*string/, /:\s*string\b/], 'Describe a stored key without modifying it.', ['Key to describe.'], 'Human-readable key label.')],
      origin: 'LookupStore',
    },
    'CombinedOverride.describe',
  )

  // 4. Ambiguous 3-to-1 cross-file override with distinct parent (ArchiveStore -> UnifiedArchiveOverride).
  const archiveOverride = await loadDeclarationPage(overrideSpecimenProject.site, 'UnifiedArchiveOverride')
  const archiveBlocks = assertAmbiguousOverrideRow(
    methodRowsOf(archiveOverride.main, 'query'),
    archiveOverride.ownText,
    {
      methodName: 'query',
      childSignaturePatterns: [/query\(/, /\btarget\s*:\s*string\s*\|\s*number/, /\bfallbackEntry\?\s*:\s*Entry/, /:\s*Entry\b/],
      parentName: 'ArchiveStore',
      parentOverloads: [
        ov(
          [/query\(/, /\bkey\s*:\s*string\s*,?\s*\)/, /:\s*Entry\b/],
          'Query an entry by string key.',
          ['String archive key.'],
          'Archived entry for the string key.',
          ['ARCHIVE_BY_KEY_EX'],
        ),
        ov(
          [/query\(/, /\brevision\s*:\s*number\s*,?\s*\)/, /:\s*Entry\b/],
          'Query an entry by numeric revision.',
          ['Numeric archive revision.'],
          'Archived entry for the numeric revision.',
          ['ARCHIVE_BY_REV_EX'],
        ),
        ov(
          [/query\(/, /\bkey\s*:\s*string/, /\bfallback\s*:\s*Entry/, /:\s*Entry\b/],
          'Query an entry with an explicit fallback when missing.',
          ['String archive key to try first.', 'Entry returned when key is absent.'],
          'Archived entry or the provided fallback.',
          ['ARCHIVE_WITH_FALLBACK_EX'],
        ),
      ],
      forbiddenEverywhere: ['implArchiveTarget', 'implArchiveFallback'],
    },
    'UnifiedArchiveOverride.query',
  )
  const archiveLinks0 = await resolveBlockLinks(overrideSpecimenProject.site, archiveOverride.page.url, archiveBlocks[0]!.roots, 'UnifiedArchiveOverride.query parent[0]')
  assert.ok(archiveLinks0.some((l) => l.text.includes('nested helper') && /src\/nested\/helper\.ts\.html$/.test(l.destination)), 'UnifiedArchiveOverride.query parent[0] helper resolves from src/nested/archive-store.ts')
  const archiveLinks1 = await resolveBlockLinks(overrideSpecimenProject.site, archiveOverride.page.url, archiveBlocks[1]!.roots, 'UnifiedArchiveOverride.query parent[1]')
  assert.ok(archiveLinks1.some((l) => l.text.includes('override guide') && /override-guide\.html$/.test(l.destination)), 'UnifiedArchiveOverride.query parent[1] guide resolves from src/nested/archive-store.ts')

  // 5. Documented override replaces parent docs completely and resolves relative links from the child's own file.
  const docOverride = await loadDeclarationPage(overrideSpecimenProject.site, 'DocumentedLookupOverride')
  const docLookupRows = methodRowsOf(docOverride.main, 'lookup')
  assertCallableRows(
    docLookupRows,
    docOverride.ownText,
    {
      overloads: [
        ov(
          [/lookup\(/, /\bownKey\s*:\s*string/, /\bownFallback\?\s*:\s*Entry/, /:\s*Entry\b/],
          'Own documented lookup replacing all inherited lookup prose.',
          ['Documented child lookup key.', 'Documented child fallback entry.'],
          'Documented child lookup result.',
          ['DOC_OVERRIDE_EX'],
        ),
      ],
      overrides: 'LookupStore',
      forbiddenEverywhere: [
        'Read an existing entry. Throws when the key is absent.',
        'Read an entry, using the fallback when the key is absent.',
        'The key that must exist.',
        'The key to look for.',
        'The entry to return when no key matches.',
        'The existing entry.',
        'The saved entry or the supplied fallback.',
        'LOOKUP_STRICT_EX',
        'LOOKUP_FALLBACK_EX',
        'implLookupKey',
        'implLookupFallback',
      ],
    },
    'DocumentedLookupOverride.lookup',
  )
  const docLinks = await resolvePageLinks(overrideSpecimenProject.site, docOverride.page.url, docLookupRows[0]!, 'DocumentedLookupOverride.lookup')
  const docHelper = docLinks.find((l) => l.text.includes('root helper'))
  assert.ok(docHelper && /files\/src\/helper\.ts\.html$/.test(docHelper.destination), `DocumentedLookupOverride.lookup root helper resolved to ${docHelper?.destination} (expected files/src/helper.ts.html, not nested helper)`)
  assertCallableRows(
    methodRowsOf(docOverride.main, 'describe'),
    docOverride.ownText,
    {
      overloads: [ov([/describe\(/, /\bkey\s*:\s*string/, /:\s*string\b/], 'Describe a stored key without modifying it.', ['Key to describe.'], 'Human-readable key label.')],
      origin: 'LookupStore',
    },
    'DocumentedLookupOverride.describe',
  )
})

test('grouped @page callables: non-colliding anchors, valid outline, and cross-declaration isolation', async () => {
  const groupedHome = (await specimenProject.site.caches.homes.get('')).value.homes['index.groupedRead']
  assert.ok(groupedHome, 'groupedRead has a home')
  const groupedRaw = (await specimenProject.site.page(groupedHome.page)).value
  assert.ok(groupedRaw?.kind === 'page' && groupedRaw.found, 'Grouped Callables @page exists')
  const grouped = parsePageHtml(groupedRaw)
  assertPageStructure(grouped, 'Grouped Callables @page')

  const sections = findElements(grouped.main, (el) => el.tagName === 'section' && hasClass(el, 'reference-section'))
  assert.equal(sections.length, 3, 'Grouped Callables page renders groupedRead, GroupedStoreA, and GroupedStoreB')

  assertCallableRows(functionOverloadBlocksOf(sections[0]!, 'groupedRead'), normalizedText(sections[0]!), {
    overloads: [
      ov([/key\s*:\s*string/, /Entry/], 'Grouped alpha overload one.', ['Grouped alpha key.'], 'Grouped alpha entry.'),
      ov([/keys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Grouped alpha overload two.', ['Grouped alpha keys.'], 'Grouped alpha entries.'),
    ],
    forbiddenEverywhere: ['implGroupedReq', 'Store A single read.', 'Store B single read.'],
  }, 'groupedRead (@page)')

  assertCallableRows(methodRowsOf(sections[1]!, 'read'), normalizedText(sections[1]!), {
    overloads: [
      ov([/aKey\s*:\s*string/, /Entry/], 'Store A single read.', ['Store A key.'], 'Store A entry.'),
      ov([/aKeys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Store A batch read.', ['Store A keys.'], 'Store A entries.'),
    ],
    forbiddenEverywhere: ['implA', 'Store B single read.', 'Grouped alpha overload one.'],
  }, 'GroupedStoreA.read (@page)')

  assertCallableRows(methodRowsOf(sections[2]!, 'read'), normalizedText(sections[2]!), {
    overloads: [
      ov([/bKey\s*:\s*string/, /Entry/], 'Store B single read.', ['Store B key.'], 'Store B entry.'),
      ov([/bKeys\s*:\s*readonly\s+string\[\]/, /readonly\s+Entry\[\]/], 'Store B batch read.', ['Store B keys.'], 'Store B entries.'),
    ],
    forbiddenEverywhere: ['implB', 'Store A single read.', 'Grouped alpha overload one.'],
  }, 'GroupedStoreB.read (@page)')

  await resolvePageLinks(specimenProject.site, grouped.page.url, grouped.main, 'Grouped Callables @page')
})

test('function overload return expansion preserves the selected invocation', async () => {
  const fnPage = await loadDeclarationPage(specimenProject.site, 'inspectValue')
  const fnRows = functionOverloadBlocksOf(fnPage.main, 'inspectValue')
  assert.equal(fnRows.length, 2, 'inspectValue has 2 public overloads')
  assert.equal(fnPage.ownText.includes('singleTag'), false, 'compact inspectValue must not eagerly inline SingleDetail')
  assert.equal(fnPage.ownText.includes('batchCount'), false, 'compact inspectValue must not eagerly inline BatchDetail')

  const fnTargets = fnRows.map((row, i) => {
    const targets = expansionTargetsOf(row)
    assert.ok(targets.length >= 1, `inspectValue overload ${i} should expose an expandable target`)
    return targets[0]!
  })
  assert.notEqual(fnTargets[0]!.declaration, fnTargets[1]!.declaration, 'overloads must expose distinct expansion target identities')

  const exp0Text = (await specimenProject.site.expansion(fnTargets[0]!.declaration, 4))?.views.map((v) => v.text).join('\n') ?? ''
  assert.match(exp0Text, /key\s*:\s*string/, 'overload 0 expansion preserves overload 0 invocation')
  assert.match(exp0Text, /singleTag/, 'overload 0 expansion expands SingleDetail')
  assert.equal(exp0Text.includes('batchCount'), false, 'overload 0 expansion must not include BatchDetail')

  const exp1Text = (await specimenProject.site.expansion(fnTargets[1]!.declaration, 4))?.views.map((v) => v.text).join('\n') ?? ''
  assert.match(exp1Text, /keys\s*:\s*readonly\s+string\[\]/, 'overload 1 expansion preserves overload 1 invocation')
  assert.match(exp1Text, /batchCount/, 'overload 1 expansion expands BatchDetail')
  assert.equal(exp1Text.includes('singleTag'), false, 'overload 1 expansion must not fall back to SingleDetail')

})

// ---------------------------------------------------------------------------
// 2. Bounded shrinkable properties (fast-check + 0 TS diagnostics first)
// ---------------------------------------------------------------------------

const primitiveTypes = ['string', 'number', 'boolean', 'bigint', 'Date', 'readonly string[]'] as const

test('property: function and method overload row isolation, declaration order, implementation erasure, and edit invariance', async () => {
  const proj = createProject('prop-callable-overloads', {
    'src/unrelated.ts': 'export const unrelatedSeed = 1\n',
    'src/index.ts': 'export const placeholder = true\n',
  })

  const overloadArb = fc
    .array(
      fc.record({
        paramType: fc.constantFrom(...primitiveTypes),
        returnType: fc.constantFrom('string', 'number', 'boolean', 'readonly string[]'),
        equalParamName: fc.boolean(),
        token: fc.integer({ min: 100, max: 999 }),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((items) =>
      items.map((item, idx) => ({
        paramName: item.equalParamName ? 'sharedInput' : `arg${idx}`,
        paramType: item.paramType,
        returnType: item.returnType,
        summaryMarker: `SUM_${idx}_${item.token}`,
        paramMarker: `PRM_${idx}_${item.token}`,
        returnsMarker: `RET_${idx}_${item.token}`,
        exampleMarker: `EX_${idx}_${item.token}`,
      })),
    )

  await assertReaderProperty(
    'property: function and method overload row isolation, declaration order, implementation erasure, and edit invariance',
    fc.asyncProperty(
      overloadArb,
      fc.constantFrom('fn-concrete' as const, 'fn-ambient' as const, 'method-concrete' as const, 'method-ambient' as const),
      fc.boolean(),
      async (overloads, kind, includeSharedIntro) => {
        const implParam = 'implHiddenUnionArg'
        const sharedIntro = 'SHARED_CALLABLE_OVERVIEW_XYZ'
        const isAmbient = kind === 'fn-ambient' || kind === 'method-ambient'
        const isFunction = kind === 'fn-concrete' || kind === 'fn-ambient'

        const buildSource = (bodyExpr: string) => {
          const declLines = overloads
            .map((item, idx) => {
              const args = overloads.length > 1 ? `tag: 'ov${idx}', ${item.paramName}: ${item.paramType}` : `${item.paramName}: ${item.paramType}`
              const callExpr = `${isFunction ? '' : 'inst.'}subject(${overloads.length > 1 ? `'ov${idx}', ` : ''}v as any)`
              const indent = isFunction ? '' : '  '
              const prefix = kind === 'fn-concrete' ? 'export function ' : kind === 'fn-ambient' ? 'export declare function ' : ''
              return `${indent}/**\n${indent} * ${item.summaryMarker}\n${indent} * @param ${item.paramName} - ${item.paramMarker}\n${indent} * @returns ${item.returnsMarker}\n${indent} * @example\n${indent} * \`\`\`ts\n${indent} * // ${item.exampleMarker}\n${indent} * ${callExpr}\n${indent} * \`\`\`\n${indent} */\n${indent}${prefix}subject(${args}): ${item.returnType}`
            })
            .join('\n')
          const implArgs = overloads.length > 1 ? `${implParam}: string, _payload: unknown` : `${implParam}: unknown`
          const implComment = includeSharedIntro && overloads.length > 1 ? `${isFunction ? '' : '  '}/** ${sharedIntro} */\n` : ''
          if (kind === 'fn-concrete') return `import { unrelatedSeed } from './unrelated.ts'\n${declLines}\n${implComment}export function subject(${implArgs}): unknown { ${bodyExpr} void ${implParam}; void unrelatedSeed; return null }\n`
          if (kind === 'fn-ambient') return `${declLines}\n`
          if (kind === 'method-concrete') return `import { unrelatedSeed } from './unrelated.ts'\n/** Generated holder. */\nexport class Holder {\n${declLines}\n${implComment}  subject(${implArgs}): unknown { ${bodyExpr} void ${implParam}; void unrelatedSeed; return null }\n}\n`
          return `/** Generated ambient holder. */\nexport declare class Holder {\n${declLines}\n}\n`
        }

        proj.write('src/index.ts', buildSource('const step = 1; void step;'))
        proj.tree.refresh(['src/index.ts'])
        await assertZeroDiagnostics(proj.site, `prop-callable-overloads (${kind})`)

        const targetName = isFunction ? 'subject' : 'Holder'
        const firstPage = await loadDeclarationPage(proj.site, targetName)
        const firstRows = isFunction ? functionOverloadBlocksOf(firstPage.main, 'subject') : methodRowsOf(firstPage.main, 'subject')
        const expectedOverloads = overloads.map((item, idx) =>
          ov([new RegExp(`\\b${item.paramName}\\s*:`), ...(overloads.length > 1 ? [new RegExp(`'ov${idx}'`)] : [])], item.summaryMarker, [item.paramMarker], item.returnsMarker, [item.exampleMarker]),
        )
        const expectIntro = !isAmbient && includeSharedIntro && overloads.length > 1
        assertCallableRows(
          firstRows,
          firstPage.ownText,
          {
            overloads: expectedOverloads,
            ...(expectIntro ? { sharedIntro } : {}),
            forbiddenEverywhere: [implParam],
            requireRowAnchors: overloads.length > 1 || !isFunction,
          },
          `prop-callable-overloads (${kind})`,
        )

        if (!isAmbient) {
          proj.write('src/index.ts', buildSource('const step = 2; const next = step + 1; void next;'))
          proj.write('src/unrelated.ts', 'export const unrelatedSeed = 2\n')
          proj.tree.refresh(['src/index.ts', 'src/unrelated.ts'])
          await assertZeroDiagnostics(proj.site, `prop-callable-overloads-mutated (${kind})`)
          const secondPage = await loadDeclarationPage(proj.site, targetName)
          const secondRows = isFunction ? functionOverloadBlocksOf(secondPage.main, 'subject') : methodRowsOf(secondPage.main, 'subject')
          assert.deepEqual(secondRows.map(normalizedText), firstRows.map(normalizedText), `${kind}: body/unrelated edits must preserve rendered rows`)
        }
      },
    ),
    { seed: 2026112201, runs: 10, testFile: TEST_FILE },
  )
})

// Approved override modes (`override-unambiguous` and `override-ambiguous`) are expected to fail
// on current baseline/pre-override-fix code pending Fable's implementation.
test('property: inherited method generic substitution equivalence and approved override documentation policy (expected failures on undocumented override modes pending Fable implementation)', async () => {
  const proj = createProject('prop-method-inheritance', { 'src/index.ts': 'export class Placeholder {}\n' })
  const typeArb = fc.constantFrom('string', 'number', 'boolean', 'Date', 'readonly string[]', 'Payload')
  const modeArb = fc.constantFrom(
    'inherit' as const,
    'override-documented' as const,
    'override-unambiguous' as const,
    'override-ambiguous' as const,
  )

  await assertReaderProperty(
    'property: inherited method generic substitution equivalence and approved override documentation policy',
    fc.asyncProperty(typeArb, typeArb, modeArb, fc.integer({ min: 10, max: 99 }), async (typeA, typeB, mode, tag) => {
      const [bSum0, bP0, bRet0, bEx0] = [`BASE_M0_SUM_${tag}`, `BASE_M0_P_${tag}`, `BASE_M0_RET_${tag}`, `BASE_M0_EX_${tag}`]
      const [bSum1, bP1Key, bP1Fallback, bRet1, bEx1] = [`BASE_M1_SUM_${tag}`, `BASE_M1_KEY_${tag}`, `BASE_M1_FB_${tag}`, `BASE_M1_RET_${tag}`, `BASE_M1_EX_${tag}`]
      const [bPeekSum, bPeekP, bPeekRet, bPeekEx] = [`BASE_PEEK_SUM_${tag}`, `BASE_PEEK_P_${tag}`, `BASE_PEEK_RET_${tag}`, `BASE_PEEK_EX_${tag}`]
      const [oSum, oPKey, oPFallback, oRet, oEx] = [`OWN_M_SUM_${tag}`, `OWN_M_KEY_${tag}`, `OWN_M_FB_${tag}`, `OWN_M_RET_${tag}`, `OWN_M_EX_${tag}`]

      const leafMethod =
        mode === 'inherit'
          ? ''
          : mode === 'override-documented'
            ? `  /**\n   * ${oSum}\n   * @param ownKey - ${oPKey}\n   * @param ownFallback - ${oPFallback}\n   * @returns ${oRet}\n   * @example\n   * \`\`\`ts\n   * // ${oEx}\n   * leaf.load(k)\n   * \`\`\`\n   */\n  override load(ownKey: ${typeA}, ownFallback?: ${typeB}): ${typeB} { return ownFallback !== undefined ? super.load(ownKey, ownFallback) : super.load(ownKey) }`
            : mode === 'override-unambiguous'
              ? `  override peek(key: ${typeA}): ${typeB} { return super.peek(key) }`
              : `  override load(ownKey: ${typeA}, ownFallback?: ${typeB}): ${typeB} { return ownFallback !== undefined ? super.load(ownKey, ownFallback) : super.load(ownKey) }`

      proj.write('src/index.ts', `/** Payload interface. */
export interface Payload { readonly id: string }
/** Generic base repository. */
export class Base<T0, T1> {
  /**
   * ${bSum0}
   * @param key - ${bP0}
   * @returns ${bRet0}
   * @example
   * \`\`\`ts
   * // ${bEx0}
   * base.load(key)
   * \`\`\`
   */
  load(key: T0): T1
  /**
   * ${bSum1}
   * @param key - ${bP1Key}
   * @param fallback - ${bP1Fallback}
   * @returns ${bRet1}
   * @example
   * \`\`\`ts
   * // ${bEx1}
   * base.load(key, fallback)
   * \`\`\`
   */
  load(key: T0, fallback: T1): T1
  load(implKey: T0, implFallback?: T1): T1 { void implKey; return implFallback as T1 }
  /**
   * ${bPeekSum}
   * @param key - ${bPeekP}
   * @returns ${bPeekRet}
   * @example
   * \`\`\`ts
   * // ${bPeekEx}
   * base.peek(key)
   * \`\`\`
   */
  peek(key: T0): T1 { void key; return undefined as unknown as T1 }
  /** Sibling inherited method. @param probe - Probe value. @returns Probe result. */
  check(probe: T0): boolean { void probe; return true }
}
export class Mid<M> extends Base<M, ${typeB}> {}
export class DeepLeaf extends Mid<${typeA}> {\n${leafMethod}\n}
export class DirectLeaf extends Base<${typeA}, ${typeB}> {}
`)
      proj.tree.refresh(['src/index.ts'])
      await assertZeroDiagnostics(proj.site, `prop-method-inheritance (${mode})`)

      const deep = await loadDeclarationPage(proj.site, 'DeepLeaf')
      const [escA, escB] = [escapeRe(typeA), escapeRe(typeB)]
      const expectedInheritedLoad = [
        ov([new RegExp(`\\bkey\\s*:\\s*${escA}\\s*,?\\s*\\)`), new RegExp(`:\\s*${escB}(?![\\w$])`)], bSum0, [bP0], bRet0, [bEx0]),
        ov([new RegExp(`\\bkey\\s*:\\s*${escA}`), new RegExp(`\\bfallback\\s*:\\s*${escB}`), new RegExp(`:\\s*${escB}(?![\\w$])`)], bSum1, [bP1Key, bP1Fallback], bRet1, [bEx1]),
      ]
      const expectedInheritedPeek = [
        ov([new RegExp(`\\bkey\\s*:\\s*${escA}\\s*,?\\s*\\)`), new RegExp(`:\\s*${escB}(?![\\w$])`)], bPeekSum, [bPeekP], bPeekRet, [bPeekEx]),
      ]
      const expectedSiblingCheck = [
        ov([new RegExp(`\\bprobe\\s*:\\s*${escA}`), /:\s*boolean\b/], 'Sibling inherited method.', ['Probe value.'], 'Probe result.'),
      ]

      if (mode === 'inherit') {
        const deepRows = methodRowsOf(deep.main, 'load')
        assertCallableRows(deepRows, deep.ownText, { overloads: expectedInheritedLoad, origin: 'Base', forbiddenEverywhere: ['implKey', 'implFallback'] }, 'DeepLeaf.load')
        const deepPeekRows = methodRowsOf(deep.main, 'peek')
        assertCallableRows(deepPeekRows, deep.ownText, { overloads: expectedInheritedPeek, origin: 'Base' }, 'DeepLeaf.peek')
        const direct = await loadDeclarationPage(proj.site, 'DirectLeaf')
        const directRows = methodRowsOf(direct.main, 'load')
        assertCallableRows(directRows, direct.ownText, { overloads: expectedInheritedLoad, origin: 'Base', forbiddenEverywhere: ['implKey', 'implFallback'] }, 'DirectLeaf.load')
        const normWrap = (s: string) => s.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
        assert.deepEqual(deepRows.map((r) => normWrap(normalizedText(r))), directRows.map((r) => normWrap(normalizedText(r))), 'two-hop inheritance matches one-hop')
      } else if (mode === 'override-documented') {
        const ownOverload = ov(
          [new RegExp(`\\bownKey\\s*:\\s*${escA}`), new RegExp(`\\bownFallback\\?\\s*:\\s*${escB}`), new RegExp(`:\\s*${escB}(?![\\w$])`)],
          oSum,
          [oPKey, oPFallback],
          oRet,
          [oEx],
        )
        assertCallableRows(
          methodRowsOf(deep.main, 'load'),
          deep.ownText,
          {
            overloads: [ownOverload],
            overrides: 'Base',
            forbiddenEverywhere: [bSum0, bP0, bRet0, bEx0, bSum1, bP1Key, bP1Fallback, bRet1, bEx1, 'implKey', 'implFallback'],
          },
          'DeepLeaf.load (override-documented)',
        )
        assertCallableRows(methodRowsOf(deep.main, 'peek'), deep.ownText, { overloads: expectedInheritedPeek, origin: 'Base' }, 'DeepLeaf.peek (override-documented)')
        assertCallableRows(methodRowsOf(deep.main, 'check'), deep.ownText, { overloads: expectedSiblingCheck, origin: 'Base' }, 'DeepLeaf.check (override-documented)')
      } else if (mode === 'override-unambiguous') {
        assertCallableRows(
          methodRowsOf(deep.main, 'peek'),
          deep.ownText,
          {
            overloads: expectedInheritedPeek,
            overrides: 'Base',
          },
          'DeepLeaf.peek (override-unambiguous)',
        )
        assertCallableRows(methodRowsOf(deep.main, 'load'), deep.ownText, { overloads: expectedInheritedLoad, origin: 'Base', forbiddenEverywhere: ['implKey', 'implFallback'] }, 'DeepLeaf.load (override-unambiguous)')
        assertCallableRows(methodRowsOf(deep.main, 'check'), deep.ownText, { overloads: expectedSiblingCheck, origin: 'Base' }, 'DeepLeaf.check (override-unambiguous)')
      } else {
        // Generic parent overload signatures may render with substituted child types or parent-declared T0/T1,
        // while strictly preserving each parent overload's own parameter list (key vs key + fallback).
        assertAmbiguousOverrideRow(
          methodRowsOf(deep.main, 'load'),
          deep.ownText,
          {
            methodName: 'load',
            childSignaturePatterns: [/load\(/, new RegExp(`\\bownKey\\s*:\\s*${escA}`), new RegExp(`\\bownFallback\\?\\s*:\\s*${escB}`), new RegExp(`:\\s*${escB}(?![\\w$])`)],
            parentName: 'Base',
            parentOverloads: [
              ov([/load\(/, new RegExp(`\\bkey\\s*:\\s*(?:${escA}|T0)\\s*,?\\s*\\)`), new RegExp(`:\\s*(?:${escB}|T1)(?![\\w$])`)], bSum0, [bP0], bRet0, [bEx0]),
              ov([/load\(/, new RegExp(`\\bkey\\s*:\\s*(?:${escA}|T0)`), new RegExp(`\\bfallback\\s*:\\s*(?:${escB}|T1)`), new RegExp(`:\\s*(?:${escB}|T1)(?![\\w$])`)], bSum1, [bP1Key, bP1Fallback], bRet1, [bEx1]),
            ],
            forbiddenEverywhere: ['implKey', 'implFallback'],
          },
          'DeepLeaf.load (override-ambiguous)',
        )
        assertCallableRows(methodRowsOf(deep.main, 'peek'), deep.ownText, { overloads: expectedInheritedPeek, origin: 'Base' }, 'DeepLeaf.peek (override-ambiguous)')
        assertCallableRows(methodRowsOf(deep.main, 'check'), deep.ownText, { overloads: expectedSiblingCheck, origin: 'Base' }, 'DeepLeaf.check (override-ambiguous)')
      }
    }),
    { seed: 2026112202, runs: 12, testFile: TEST_FILE },
  )
})

test('property: relative prose references resolve from declaring source across re-exports and inheritance', async () => {
  const proj = createProject(
    'prop-relative-prose',
    {
      'docs/topic.md': '# Topic Guide\n\nRelative target guide.\n',
      'src/note.ts': 'export const rootDecoy = true\n',
      'src/index.ts': 'export const placeholder = true\n',
    },
    ['../docs/topic.md'],
  )

  await assertReaderProperty(
    'property: relative prose references resolve from declaring source across re-exports and inheritance',
    fc.asyncProperty(
      fc.constantFrom('a', 'a/b'),
      fc.constantFrom('reexport-fn' as const, 'inherited-method' as const),
      fc.constantFrom('summary' as const, 'param' as const, 'returns' as const),
      async (subDir, surface, placement) => {
        const upToRoot = '../'.repeat(subDir.split('/').length + 1)
        const refs = `[topic guide](${upToRoot}docs/topic.md) and [local note](./note.ts)`
        const summaryLine = placement === 'summary' ? `See ${refs}.` : 'Primary overload summary.'
        const paramLine = placement === 'param' ? `Key in ${refs}.` : 'Primary key.'
        const returnsLine = placement === 'returns' ? `Result in ${refs}.` : 'Primary result.'
        const [declFile, noteFile] = [`src/${subDir}/decl.ts`, `src/${subDir}/note.ts`]

        proj.write(noteFile, `export const nestedNote = '${subDir}'\n`)
        proj.write(declFile, `/** ${summaryLine}\n * @param key - ${paramLine}\n * @returns ${returnsLine} */
export function deepOp(key: string): string
/** Secondary overload. @param keys - Secondary keys. @returns Secondary results. */
export function deepOp(keys: readonly string[]): readonly string[]
export function deepOp(implArg: string | readonly string[]): string | readonly string[] { return implArg }

export class DeepBase {
  /** ${summaryLine}\n   * @param key - ${paramLine}\n   * @returns ${returnsLine} */
  run(key: string): string
  /** Secondary method overload. @param keys - Secondary keys. @returns Secondary results. */
  run(keys: readonly string[]): readonly string[]
  run(implArg: string | readonly string[]): string | readonly string[] { return implArg }
}
`)
        proj.write('src/index.ts', `import { DeepBase, deepOp } from './${subDir}/decl.ts'\nexport { DeepBase, deepOp }\nexport class RootDerived extends DeepBase {}\n`)
        proj.tree.refresh([noteFile, declFile, 'src/index.ts'])
        await assertZeroDiagnostics(proj.site, `prop-relative-prose (${subDir}, ${surface}, ${placement})`)

        const targetDecl = surface === 'reexport-fn' ? 'deepOp' : 'RootDerived'
        const page = await loadDeclarationPage(proj.site, targetDecl)
        const rows = surface === 'reexport-fn' ? functionOverloadBlocksOf(page.main, 'deepOp') : methodRowsOf(page.main, 'run')
        assert.equal(rows.length, 2, `${targetDecl} should have 2 public overloads`)

        const links = await resolvePageLinks(proj.site, page.page.url, rows[0]!, `${targetDecl}[0] (${placement})`)
        const guideLink = links.find((l) => l.text.includes('topic guide'))
        const noteLink = links.find((l) => l.text.includes('local note'))
        assert.ok(guideLink && /topic\.html$/.test(guideLink.destination), `expected topic.html, got ${guideLink?.destination}`)
        assert.ok(noteLink && noteLink.destination.endsWith(`${noteFile}.html`), `expected ${noteFile}.html (not root decoy), got ${noteLink?.destination}`)
      },
    ),
    { seed: 2026112203, runs: 8, testFile: TEST_FILE },
  )
})

test('property: selected overload return expansion preserves invocation and excludes sibling return structures', async () => {
  const proj = createProject('prop-overload-expansion', { 'src/index.ts': 'export const placeholder = true\n' })

  await assertReaderProperty(
    'property: selected overload return expansion preserves invocation and excludes sibling return structures',
    fc.asyncProperty(fc.integer({ min: 2, max: 3 }), fc.integer({ min: 0, max: 2 }), fc.integer({ min: 100, max: 999 }), async (count, rawPick, tok) => {
      const pick = rawPick % count
      const retDecls = Array.from({ length: count }, (_, i) => `export interface Ret${i} { readonly field${i}_${tok}: string }`).join('\n')
      const signatures = Array.from({ length: count }, (_, i) => `expandTarget(mode: 'm${i}', p${i}: string): Ret${i}`)
      const functions = signatures.map((signature) => `export declare function ${signature}`).join('\n')
      const methods = `export interface Expandable {\n${signatures.join('\n')}\n}`

      proj.write('src/index.ts', `${retDecls}\n${functions}\n${methods}\n`)
      proj.tree.refresh(['src/index.ts'])
      await assertZeroDiagnostics(proj.site, 'prop-overload-expansion')

      for (const name of ['expandTarget', 'Expandable']) {
        const page = await loadDeclarationPage(proj.site, name)
        const rows = name === 'Expandable' ? methodRowsOf(page.main, 'expandTarget') : functionOverloadBlocksOf(page.main, 'expandTarget')
        assert.equal(rows.length, count, `${name} should render ${count} overload rows`)
        for (let i = 0; i < count; i++) assert.equal(page.ownText.includes(`field${i}_${tok}`), false, `compact page must not inline Ret${i}`)

        const targets = expansionTargetsOf(rows[pick]!)
        assert.equal(targets.length, 1, `${name} overload ${pick} should expose one expansion target`)
        const expanded = await proj.site.expansion(targets[0]!.declaration, 4)
        assert.ok(expanded && expanded.views.length >= 1, `${name} overload ${pick} should expand`)
        const expandedText = expanded.views.map((v) => v.text).join('\n')
        assert.match(expandedText, new RegExp(`'m${pick}'`), `expansion preserves overload ${pick} invocation`)
        assert.match(expandedText, new RegExp(`field${pick}_${tok}`), `expansion expands Ret${pick}`)
        for (let j = 0; j < count; j++) {
          if (j !== pick) assert.equal(expandedText.includes(`field${j}_${tok}`), false, `overload ${pick} expansion leaked Ret${j}`)
        }
      }
    }),
    { seed: 2026112204, runs: 8, testFile: TEST_FILE },
  )
})

// ---------------------------------------------------------------------------
// 3. Real public demand & cache boundary tests (not zero compiler work)
// ---------------------------------------------------------------------------

function wideSharedType(name: string, count: number): string {
  const choices = Array.from({ length: 4 }, (_, i) => `type ${name}Choice${i} = ${Array.from({ length: 12 }, (_, j) => `'${name}-${i}-${j}-${'x'.repeat(8)}'`).join(' | ')}`)
  const fields = Array.from({ length: count }, (_, i) => `  readonly f${i}: ${name}Choice${i % 4}`)
  return `${choices.join('\n')}\n/** Wide type ${name}. */\nexport type ${name} = {\n${fields.join('\n')}\n}\n`
}

test('demand boundary: compact callable pages avoid complete hovers and eager expansion, reuse caches, and isolate unrelated edits', async () => {
  const proj = createProject('callable-demand-boundary', {
    'src/unrelated.ts': 'export const unrelatedFlag = true\n',
    'src/index.ts': `${wideSharedType('WideAlpha', 50)}
${wideSharedType('WideBeta', 50)}
import { unrelatedFlag } from './unrelated.ts'

/** Heavy overload alpha. @param a - Wide alpha input. @returns Wide alpha output. */
export function demandFn(mode: 'a', a: WideAlpha): WideAlpha
/** Heavy overload beta. @param b - Wide beta input. @returns Wide beta output. */
export function demandFn(mode: 'b', b: WideBeta): WideBeta
export function demandFn(implMode: string, implVal: WideAlpha | WideBeta): WideAlpha | WideBeta { void implMode; void unrelatedFlag; return implVal }

/** Unrelated heavy function sharing wide types so wide types stay on their own pages. */
export function unrelatedHeavyFn(a: WideAlpha, b: WideBeta): [WideAlpha, WideBeta] { return [a, b] }

/** Heavy class with overloaded method referencing wide types. */
export class DemandService {
  /** Service overload alpha. @param a - Alpha payload. @returns Alpha response. */
  call(mode: 'a', a: WideAlpha): WideAlpha
  /** Service overload beta. @param b - Beta payload. @returns Beta response. */
  call(mode: 'b', b: WideBeta): WideBeta
  call(implMode: string, implVal: WideAlpha | WideBeta): WideAlpha | WideBeta { void implMode; return implVal }
}
`,
  })
  await assertZeroDiagnostics(proj.site, 'callable-demand-boundary')

  const compiler = await proj.site.compiler()
  const declBefore = proj.site.caches.declaration.work.computed
  const completeBefore = compiler.work.completeHovers

  const fnPage = await loadDeclarationPage(proj.site, 'demandFn')
  const fnRows = functionOverloadBlocksOf(fnPage.main, 'demandFn')
  assertCallableRows(fnRows, fnPage.ownText, {
    overloads: [
      ov([/'a'/, /a\s*:\s*WideAlpha/, /:\s*WideAlpha\b/], 'Heavy overload alpha.', ['Wide alpha input.'], 'Wide alpha output.'),
      ov([/'b'/, /b\s*:\s*WideBeta/, /:\s*WideBeta\b/], 'Heavy overload beta.', ['Wide beta input.'], 'Wide beta output.'),
    ],
    forbiddenEverywhere: ['implMode', 'implVal'],
  }, 'demandFn initial load')
  assert.equal(proj.site.caches.declaration.work.computed - declBefore, 1, 'loading demandFn computes only demandFn declaration model')
  assert.equal(compiler.work.completeHovers, completeBefore, 'compact demandFn load asks zero complete hovers')

  const hoversBeforeRepeat = compiler.work.hovers
  const declBeforeRepeat = proj.site.caches.declaration.work.computed
  const pageReusedBefore = proj.site.caches.page.work.reused
  await loadDeclarationPage(proj.site, 'demandFn')
  assert.equal(compiler.work.hovers, hoversBeforeRepeat, 're-reading demandFn asks zero new compiler hovers')
  assert.equal(proj.site.caches.declaration.work.computed, declBeforeRepeat, 're-reading demandFn reuses declaration cache')
  assert.ok(proj.site.caches.page.work.reused > pageReusedBefore, 're-reading demandFn increments page cache reuse')

  const declBeforeService = proj.site.caches.declaration.work.computed
  const servicePage = await loadDeclarationPage(proj.site, 'DemandService')
  assert.equal(methodRowsOf(servicePage.main, 'call').length, 2, 'DemandService.call renders 2 public overloads')
  assert.equal(proj.site.caches.declaration.work.computed - declBeforeService, 1, 'loading DemandService computes only DemandService declaration model')
  assert.equal(compiler.work.completeHovers, completeBefore, 'compact DemandService load asks zero complete hovers')

  proj.write('src/unrelated.ts', 'export const unrelatedFlag = false\n')
  proj.tree.refresh(['src/unrelated.ts'])
  const fnPageAfterUnrelated = await loadDeclarationPage(proj.site, 'demandFn')
  assert.deepEqual(functionOverloadBlocksOf(fnPageAfterUnrelated.main, 'demandFn').map(normalizedText), fnRows.map(normalizedText), 'unrelated edit preserves demandFn rows')
  assert.equal(compiler.work.completeHovers, completeBefore, 'unrelated edit triggers zero complete hovers')

  const targets1 = expansionTargetsOf(fnRows[1]!)
  assert.ok(targets1.length >= 1, 'demandFn overload 1 exposes an expansion target')
  const displayBeforeExpand = proj.site.caches.display.work.computed
  const expanded1 = await proj.site.expansion(targets1[0]!.declaration, 2)
  assert.ok(expanded1 && expanded1.views.length >= 1, 'demandFn overload 1 expands on demand')
  assert.match(expanded1.views.map((v) => v.text).join('\n'), /'b'/, 'demandFn overload 1 preserves selected invocation')
  assert.ok(proj.site.caches.display.work.computed > displayBeforeExpand, 'expanding overload 1 performs real on-demand display work')

  const hoversAfterFirstExpand = compiler.work.hovers
  await proj.site.expansion(targets1[0]!.declaration, 2)
  assert.equal(compiler.work.hovers, hoversAfterFirstExpand, 'repeating overload 1 expansion hits cache with zero new hovers')
})
