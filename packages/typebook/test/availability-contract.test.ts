// Independent behavioral contract tests for expansion availability and truthful limits.
// Uses real DocumentationSite rendering, real native TypeScript compiler answers, and public
// expansion entrypoints without importing production comparators, elision detectors, or
// deriving expected link targets from `site.caches.homes`.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path/posix'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseFragment } from 'parse5'
import type { Definition } from '../src/declarations.ts'
import { expansionViews, hasExpansion, type VerbosityDisplay, type VerbosityDisplays } from '../src/expansion.ts'
import type { DocumentationSite } from '../src/site.ts'
import { availabilityFixtureSource, receiptSpecimenSource, recursiveWideSource } from './support/availability-fixture.ts'
import { assertReaderProperty, fc } from './support/property.ts'
import {
  all,
  attribute,
  byId,
  declarationPage,
  hasClass,
  isElement,
  text,
  writeProject,
  type Element,
  type Node,
  type Project,
} from './support/rendered-pages.ts'

const TEST_FILE = 'test/availability-contract.test.ts'
const PURE_PROPERTY_SEED = 2026112311
const COMPILER_PROPERTY_SEED = 2026112312
/** Four native verbosity levels (0 through 3) — independently stated reader discovery bound per definition. */
const MAX_COMPACT_HOVERS_PER_DEFINITION = 4

// ---------------------------------------------------------------------------
// Small independent observation helpers (no production comparator/parser imports)
// ---------------------------------------------------------------------------

async function verifyZeroDiagnostics(site: DocumentationSite, label: string): Promise<void> {
  const compiler = await site.compiler()
  const diagnostics = await compiler.use(async (state) => {
    const results = await Promise.all([
      state.program.getSyntacticDiagnostics(),
      state.program.getBindDiagnostics(),
      state.program.getSemanticDiagnostics(),
    ])
    return results.flat().map(({ code, text: message }) => ({ code, message }))
  })
  assert.deepEqual(diagnostics, [], `${label} must be valid strict TypeScript`)
}

function declarationElement(root: Node, address: string): Element {
  const matches = all(
    root,
    (el) => el.tagName === 'harness-declaration' && attribute(el, 'data-declaration') === address,
  )
  assert.equal(matches.length, 1, `expected exactly one harness-declaration for ${address}, found ${matches.length}`)
  return matches[0]!
}

function isExpandable(root: Node, address: string): boolean {
  const raw = attribute(declarationElement(root, address), 'data-expandable')
  assert.ok(raw === 'true' || raw === 'false', `${address} must declare data-expandable`)
  return raw === 'true'
}

function compactSignatureText(root: Node, address: string): string {
  const sig = all(declarationElement(root, address), (el) => hasClass(el, 'signature'))[0]
  assert.ok(sig, `${address} must render a compact .signature`)
  return text(sig)
}

/** Verifies the authored invocation prefix and returns the trimmed return-type text after `:`. */
function returnTypeAfter(signature: string, expectedInvocation: string): string {
  const prefix = `${expectedInvocation}:`
  assert.ok(signature.startsWith(prefix), `expected signature to start with ${JSON.stringify(prefix)}, got:\n${signature}`)
  return signature.slice(prefix.length).trim()
}

/** Detects length-budget truncation (`... N more ...` or trailing `...`) without importing `hasElisions`. */
function hasBudgetTruncation(display: string): boolean {
  return /\.\.\.\s*\(?\d+\s+more\b/.test(display) || /\.\.\.\s*$/.test(display)
}

function resolveSiteHref(fromPage: string, href: string): { readonly page: string; readonly anchor: string | undefined } {
  const resolved = new URL(href, `https://reader.test/${fromPage}`)
  return {
    page: resolved.pathname.replace(/^\//, ''),
    anchor: resolved.hash ? decodeURIComponent(resolved.hash.slice(1)) : undefined,
  }
}

/**
 * Verifies the followed destination itself (the targeted supporting/section container when hashed,
 * or the standalone page's own title and non-supporting content when unhashed) is authored `Parcel`,
 * never accepting a page that merely mentions or embeds `Parcel` under a different target.
 */
function assertDestinationIsParcel(targetMain: Node, anchor: string | undefined): void {
  if (anchor !== undefined) {
    const heading = byId(targetMain, anchor)
    assert.ok(heading, `target page must contain anchor #${anchor}`)
    const container = all(
      targetMain,
      (el) =>
        el.tagName === 'section' &&
        (hasClass(el, 'supporting-type') || hasClass(el, 'reference-section')) &&
        el.childNodes.includes(heading),
    )[0]
    assert.ok(container, `anchor #${anchor} must belong to a supporting-type or reference-section container`)
    const headingCode = all(heading, (el) => el.tagName === 'code')[0]
    assert.equal(headingCode ? text(headingCode) : text(heading), 'Parcel', `target heading #${anchor} must name Parcel`)
    const ownChildren = container.childNodes.filter(
      (child) => !(isElement(child) && child.tagName === 'section' && hasClass(child, 'supporting-types')),
    )
    const decls = ownChildren.flatMap((child) =>
      all(child, (el) => el.tagName === 'harness-declaration' && attribute(el, 'data-declaration') === 'index.Parcel'),
    )
    assert.equal(decls.length, 1, `target container #${anchor} must directly own harness-declaration[data-declaration="index.Parcel"]`)
    const containerText = ownChildren.map(text).join(' ')
    assert.match(containerText, /Something to deliver\./, 'target container must carry Parcel authored documentation')
    assert.match(containerText, /readonly destination:\s*Address/, 'target container must carry Parcel members')
    assert.doesNotMatch(containerText, /DECOY-PARCEL-MARKER/, 'target container must not be ParcelDecoy')
    return
  }

  const title = all(targetMain, (el) => el.tagName === 'h1')[0]
  assert.equal(title ? text(title) : '', 'Parcel', 'standalone target page title must be Parcel')
  const ownChildren = ('childNodes' in targetMain ? targetMain.childNodes : []).filter(
    (child) => !(isElement(child) && child.tagName === 'section' && hasClass(child, 'supporting-types')),
  )
  const decls = ownChildren.flatMap((child) =>
    all(child, (el) => el.tagName === 'harness-declaration' && attribute(el, 'data-declaration') === 'index.Parcel'),
  )
  assert.equal(decls.length, 1, 'standalone target page must directly own harness-declaration[data-declaration="index.Parcel"]')
  const ownText = ownChildren.map(text).join(' ')
  assert.match(ownText, /Something to deliver\./, 'standalone target page must carry Parcel authored documentation')
  assert.match(ownText, /readonly destination:\s*Address/, 'standalone target page must carry Parcel members')
  assert.doesNotMatch(ownText, /DECOY-PARCEL-MARKER/, 'standalone target page must not be ParcelDecoy')
}

function syntheticDefinition(textValue: string): Definition {
  return {
    address: 'test.Subject',
    name: 'Subject',
    signature: { text: textValue, links: [], origins: [] },
    returnType: undefined,
  }
}

function mockDisplays(levels: readonly { readonly text: string; readonly canIncrease?: boolean; readonly elided?: boolean }[]): VerbosityDisplays {
  return async (verbosity): Promise<VerbosityDisplay> => {
    const entry = levels[Math.min(verbosity, levels.length - 1)]!
    return {
      verbosity,
      text: entry.text,
      canIncrease: entry.canIncrease ?? verbosity < levels.length - 1,
      elided: entry.elided ?? false,
    }
  }
}

/** Distinct authored/displayed types must remain distinct through both availability and actual expansion. */
async function assertDistinctDisplays(authored: string, displayed: string, reason: string): Promise<void> {
  const definition = syntheticDefinition(authored)
  const displays = mockDisplays([{ text: displayed, canIncrease: false }])
  assert.equal(await hasExpansion(definition, displays), true, reason)
  const result = await expansionViews(definition, 1, displays)
  assert.equal(result.views.length, 1, reason)
  assert.equal(result.views[0]!.fragment.text, displayed, 'the expanded display preserves the distinct type')
}

// ---------------------------------------------------------------------------
// 1. Real-compiler behavioral contract suite
// ---------------------------------------------------------------------------

describe('availability and truthful expansion limits — real compiler contract', () => {
  let project: Project
  let site: DocumentationSite

  before(async () => {
    project = await writeProject('availability-contract', ['src/index.ts'], { 'src/index.ts': availabilityFixtureSource })
    site = project.site
    await verifyZeroDiagnostics(site, 'availability contract fixture')
  })

  after(() => project?.close())

  test('the hover probe distinguishes compact compiler observations from the views a reader can open', () => {
    const probe = fileURLToPath(new URL('../scripts/probe-alias-hovers.ts', import.meta.url))
    const report = path.join(project.tree.root, 'hover-report.json')
    execFileSync(process.execPath, [probe, project.tree.root, report, 'index.statusOf', 'index.wideRecord', 'index.Receipt'])
    const { declarations: [status, wide, receipt] } = JSON.parse(readFileSync(report, 'utf8'))

    assert.equal(status.distinctDisplays, 1, 'reordering and requoting the same two literals adds no distinct display')
    assert.equal(status.currentReader.expandable, false)
    assert.doesNotMatch(wide.levels[1].display, /field550/)
    assert.equal(wide.currentReader.expandable, true)
    assert.match(wide.currentReader.views[0].text, /field550: string/)
    assert.equal(receipt.levels.at(-1).verbosity, 4)
    assert.equal(receipt.currentReader.views.length, 4, 'verbosity zero can itself contribute a view')
    assert.match(receipt.currentReader.views.at(-1).text, /region: Region/)
    assert.equal(receipt.currentReader.limit, 'depth')
  })

  test('Receipt trace overloads offer scoped controls, expand second independently, and preserve retained links against a decoy', async () => {
    const compiler = await site.compiler()
    const completeBefore = compiler.work.completeHovers

    const tracePage = await declarationPage(site, 'index.trace')
    assert.equal(compiler.work.completeHovers, completeBefore, 'building trace page requests zero complete hovers')

    // Both overloads exist and offer expansion; neither compact signature embeds expanded fields.
    assert.equal(isExpandable(tracePage.main, 'index.trace'), true, 'first trace overload must offer expansion')
    assert.equal(isExpandable(tracePage.main, 'index.trace:2'), true, 'second trace overload must offer expansion')
    const compactFirst = compactSignatureText(tracePage.main, 'index.trace')
    const compactSecond = compactSignatureText(tracePage.main, 'index.trace:2')
    assert.equal(compactFirst, 'trace(id: string): Receipt')
    assert.equal(compactSecond, 'trace(ids: readonly string[]): readonly Receipt[]')
    assert.doesNotMatch(compactSecond, /signedBy|destination/)

    // Expanding the second overload first keeps its exact invocation and unfolds readonly Receipt[].
    const secondExp = await site.expansion('index.trace:2', 8)
    assert.ok(secondExp && secondExp.views.length >= 1, 'second trace overload expands to useful detail')
    assert.ok(compiler.work.completeHovers > completeBefore, 'demand expansion asks complete budget')

    const secondL1 = returnTypeAfter(secondExp.views[0]!.text, 'trace(ids: readonly string[])')
    assert.match(secondL1, /^readonly\s+/, 'unfolded return stays readonly')
    assert.match(secondL1, /\[\]$/, 'unfolded return stays an array')
    assert.match(secondL1, /parcel/, 'unfolded return exposes parcel')
    assert.match(secondL1, /signedBy:\s*string/, 'unfolded return exposes signedBy')
    assert.doesNotMatch(secondL1, /Receipt\s*\|\s*readonly\s+Receipt\[\]/, 'implementation union never leaks')

    const secondDeepest = returnTypeAfter(secondExp.views.at(-1)!.text, 'trace(ids: readonly string[])')
    assert.match(secondDeepest, /^readonly\s+/, 'deepest unfolded return stays readonly')
    assert.match(secondDeepest, /\[\]$/, 'deepest unfolded return stays an array')
    assert.match(secondDeepest, /street:\s*string/, 'final-level expansion unfolds Address.street')
    assert.match(secondDeepest, /city/, 'final-level expansion unfolds Address.city')

    // First overload expands independently with its own invocation and Receipt return shape.
    const firstExp = await site.expansion('index.trace', 8)
    assert.ok(firstExp && firstExp.views.length >= 1, 'first trace overload expands independently')
    const firstL1 = returnTypeAfter(firstExp.views[0]!.text, 'trace(id: string)')
    assert.match(firstL1, /parcel/)
    assert.match(firstL1, /signedBy:\s*string/)
    assert.doesNotMatch(firstL1, /\[\]$/)
    const firstDeepest = returnTypeAfter(firstExp.views.at(-1)!.text, 'trace(id: string)')
    assert.match(firstDeepest, /street:\s*string/, 'first overload final-level expansion unfolds Address.street')
    assert.match(firstDeepest, /city/, 'first overload final-level expansion unfolds Address.city')

    // Retained type link with wrong-destination decoy control: follow actual link without reading homes.
    const decoyPage = await declarationPage(site, 'index.ParcelDecoy')
    assert.match(text(decoyPage.main), /DECOY-PARCEL-MARKER/, 'wrong-destination decoy exists as a real target')
    assert.throws(
      () => assertDestinationIsParcel(decoyPage.main, undefined),
      'ParcelDecoy must fail the strict Parcel destination observer',
    )

    const dispatchPage = await declarationPage(site, 'index.dispatchReceipt')
    assert.equal(isExpandable(dispatchPage.main, 'index.dispatchReceipt'), true)
    assert.equal(isExpandable(dispatchPage.main, 'index.dispatchReceipt:2'), true)
    const compactDispatch2 = declarationElement(dispatchPage.main, 'index.dispatchReceipt:2')
    const compactParcelLink = all(compactDispatch2, (el) => el.tagName === 'a' && text(el) === 'Parcel')[0]
    assert.ok(compactParcelLink, 'compact dispatchReceipt:2 invocation links to Parcel')
    const compactHref = attribute(compactParcelLink, 'href')
    assert.ok(compactHref, 'compact Parcel link has an href')

    const dispatch2Exp = await site.expansion('index.dispatchReceipt:2', 1)
    assert.ok(dispatch2Exp && dispatch2Exp.views.length === 1)
    const expandedDispatch2 = returnTypeAfter(dispatch2Exp.views[0]!.text, 'dispatchReceipt(parcel: Parcel, note: string)')
    assert.match(expandedDispatch2, /signedBy:\s*string/)

    const expandedDom = parseFragment(dispatch2Exp.views[0]!.html)
    const retainedLink = all(expandedDom, (el) => el.tagName === 'a' && text(el) === 'Parcel')[0]
    assert.ok(retainedLink, 'expanded dispatchReceipt:2 retains the Parcel link in its invocation')
    const retainedHref = attribute(retainedLink, 'href')
    assert.equal(retainedHref, compactHref, 'retained link matches the authored compact link')

    const destination = resolveSiteHref(dispatchPage.url, retainedHref!)
    const targetAnswer = (await site.page(destination.page)).value
    assert.ok(targetAnswer?.kind === 'page' && targetAnswer.found, `retained href resolves to a real page: ${destination.page}`)
    const targetMain = parseFragment(targetAnswer.main)
    assertDestinationIsParcel(targetMain, destination.anchor)
    if (destination.anchor !== undefined) {
      assert.throws(
        () => assertDestinationIsParcel(targetMain, undefined),
        'an unhashed owner page must not pass as a standalone Parcel destination',
      )
    }
  })

  test('computed literal and type-level evaluations count as detail while formatting-only controls do not', async () => {
    const compiler = await site.compiler()
    const completeBefore = compiler.work.completeHovers

    const positiveCases: readonly { readonly name: string; readonly invocation: string; readonly expected: readonly RegExp[] }[] = [
      { name: 'index.slug', invocation: 'slug()', expected: [/"a-x"/, /"b-x"/] },
      { name: 'index.keysOf', invocation: 'keysOf()', expected: [/"a"/, /"b"/] },
      { name: 'index.oneOf', invocation: 'oneOf()', expected: [/\b1\b/, /\b2\b/] },
      { name: 'index.chosen', invocation: 'chosen()', expected: [/"yes"/] },
      { name: 'index.choose', invocation: 'choose()', expected: [/^"yes"$/] },
      { name: 'index.spacedLiteral', invocation: 'spacedLiteral()', expected: [/"a b"/] },
      { name: 'index.semicolonLiteral', invocation: 'semicolonLiteral()', expected: [/"a;b"/] },
      { name: 'index.commaLiteral', invocation: 'commaLiteral()', expected: [/"a,b"/] },
      { name: 'index.computedGroupedCallback', invocation: 'computedGroupedCallback()', expected: [/onDeliver\?:\s*\(\(\)\s*=>\s*void\)\s*\|\s*undefined/] },
      { name: 'index.computedRequiredUndefined', invocation: 'computedRequiredUndefined()', expected: [/readonly note:\s*string\s*\|\s*undefined/] },
    ]
    const formattingControls = [
      'index.statusOf',
      'index.punctUnion',
      'index.plainInlineRegion',
      'index.plainText',
    ] as const

    // Build all pages first and verify zero complete hovers during availability discovery.
    for (const { name } of positiveCases) {
      const page = await declarationPage(site, name)
      assert.equal(isExpandable(page.main, name), true, `${name} computes real detail and must offer expansion`)
    }
    for (const name of formattingControls) {
      const page = await declarationPage(site, name)
      assert.equal(isExpandable(page.main, name), false, `${name} has only formatting/reordering differences and must not offer expansion`)
    }
    assert.equal(compiler.work.completeHovers, completeBefore, 'building computed and formatting-control pages asks zero complete hovers')

    // Now verify each positive control actually expands to its evaluated type/literal.
    for (const { name, invocation, expected } of positiveCases) {
      const expansion = await site.expansion(name, 8)
      assert.ok(expansion && expansion.views.length >= 1, `${name} returns an expanded view on demand`)
      const returnType = returnTypeAfter(expansion.views[0]!.text, invocation)
      for (const pattern of expected) {
        assert.match(returnType, pattern, `${name} expanded return preserves ${pattern}: ${returnType}`)
      }
    }

    // Required-with-undefined must not lose its non-optional distinction.
    const reqUndef = await site.expansion('index.computedRequiredUndefined', 8)
    assert.doesNotMatch(returnTypeAfter(reqUndef!.views[0]!.text, 'computedRequiredUndefined()'), /note\?:/)
  })

  test('later false-negative flags continue expanding and bare interface headers are never offered as detail', async () => {
    const compiler = await site.compiler()
    const completeBefore = compiler.work.completeHovers

    const openEnvPage = await declarationPage(site, 'index.openEnvelope')
    const cratePage = await declarationPage(site, 'index.Crate')
    const regionPage = await declarationPage(site, 'index.Region')
    const cityPage = await declarationPage(site, 'index.City')
    const envelopePage = await declarationPage(site, 'index.Envelope')
    assert.equal(compiler.work.completeHovers, completeBefore, 'page builds request zero complete hovers')

    // Bare interface headers: flat Region is not expandable; City and Envelope unfold past their authored body.
    assert.equal(isExpandable(regionPage.main, 'index.Region'), false, 'flat Region interface has no further detail')
    assert.equal(isExpandable(cityPage.main, 'index.City'), true, 'City unfolds its Region property')
    assert.equal(isExpandable(envelopePage.main, 'index.Envelope'), true, 'Envelope unfolds its Receipt property')

    const regionExp = await site.expansion('index.Region', 8)
    assert.deepEqual(regionExp, { views: [], limit: null }, 'flat interface never offers its bare header as a view')

    const cityExp = await site.expansion('index.City', 8)
    assert.ok(cityExp && cityExp.views.length >= 1)
    assert.doesNotMatch(cityExp.views[0]!.text.trim(), /^interface City$/, 'City never offers bare header')
    assert.match(cityExp.views[0]!.text, /code:\s*string/, 'City first expanded view unfolds Region.code')
    assert.match(cityExp.views[0]!.text, /name:\s*string/, 'City first expanded view unfolds Region.name')

    const envelopeExp = await site.expansion('index.Envelope', 8)
    assert.ok(envelopeExp && envelopeExp.views.length >= 1)
    assert.doesNotMatch(envelopeExp.views[0]!.text.trim(), /^interface Envelope$/, 'Envelope never offers bare header')
    assert.match(envelopeExp.views.at(-1)!.text, /signedBy:\s*string/, 'Envelope unfolds Receipt')

    // Later false-negative flags: openEnvelope and Crate must NOT stall at `receipt: Receipt`.
    assert.equal(isExpandable(openEnvPage.main, 'index.openEnvelope'), true)
    const openEnvExp = await site.expansion('index.openEnvelope', 8)
    assert.ok(openEnvExp && openEnvExp.views.length >= 1, 'openEnvelope continues past verbosity-1 false negative')
    const envDeepest = returnTypeAfter(openEnvExp.views.at(-1)!.text, 'openEnvelope(id: string)')
    assert.match(envDeepest, /signedBy:\s*string/, 'openEnvelope unfolds Receipt past verbosity-1 false negative')
    assert.match(envDeepest, /parcel/, 'openEnvelope unfolds Receipt.parcel')

    assert.equal(isExpandable(cratePage.main, 'index.Crate'), true)
    const crateExp = await site.expansion('index.Crate', 8)
    assert.ok(crateExp && crateExp.views.length >= 1, 'Crate continues past verbosity-1 false negative')
    assert.match(crateExp.views.at(-1)!.text, /signedBy:\s*string/, 'Crate unfolds Receipt past verbosity-1 false negative')
    assert.match(crateExp.views.at(-1)!.text, /parcel/, 'Crate unfolds Receipt.parcel past verbosity-1 false negative')
  })

  test('truthful limits: compact-truncated completes on demand, over-budget reports size, recursion never reports size, deep chain reports depth', async () => {
    const compiler = await site.compiler()
    const completeBefore = compiler.work.completeHovers

    const widePage = await declarationPage(site, 'index.wideRecord')
    const oversizedPage = await declarationPage(site, 'index.OversizedMapped')
    const treePage = await declarationPage(site, 'index.tree')
    const deepPage = await declarationPage(site, 'index.deepChain')

    assert.equal(isExpandable(widePage.main, 'index.wideRecord'), true, 'compact-truncated wideRecord must remain expandable')
    assert.equal(isExpandable(oversizedPage.main, 'index.OversizedMapped'), true, 'OversizedMapped offers expansion until complete budget settles it')
    assert.equal(isExpandable(treePage.main, 'index.tree'), true, 'short recursive tree() reveals label and children')
    assert.equal(isExpandable(deepPage.main, 'index.deepChain'), true, 'deepChain offers expansion')
    assert.equal(compiler.work.completeHovers, completeBefore, 'building wide, oversized, recursive, and deep pages asks zero complete hovers')

    // 1. Compact-truncated (>12k, omitting 99 middle fields) but complete-fittable (<192k) completes cleanly on demand.
    const wideExp = await site.expansion('index.wideRecord', 8)
    assert.ok(wideExp && wideExp.views.length >= 1, 'wideRecord returns its complete expanded view')
    assert.equal(wideExp.limit, null, 'wideRecord fits complete budget with no size limit')
    const wideBody = returnTypeAfter(wideExp.views[0]!.text, 'wideRecord()')
    for (let i = 0; i < 600; i++) {
      const field = `field${String(i).padStart(3, '0')}: string`
      assert.ok(wideBody.includes(field), `complete wideRecord view must include ${field}`)
    }
    assert.equal(hasBudgetTruncation(wideExp.views[0]!.text), false, 'complete wideRecord view has no budget truncation')

    // 2. Over complete budget (>192k) ends truthfully with `limit: 'size'` and never returns a truncated view.
    const oversizedExp = await site.expansion('index.OversizedMapped', 8)
    assert.ok(oversizedExp)
    assert.equal(oversizedExp.limit, 'size', 'over-complete-budget declaration reports limit: size')
    for (const view of oversizedExp.views) {
      assert.equal(hasBudgetTruncation(view.text), false, 'no budget-truncated view is ever returned')
    }
    if (oversizedExp.views.length > 0) {
      assert.equal(oversizedExp.views.at(-1)!.limit, 'size')
      assert.equal(oversizedExp.views.at(-1)!.next, false)
    }

    // 3. Short recursive display (~89 chars with Readonly<...>) must NEVER be misclassified as `limit: 'size'`.
    const treeExp = await site.expansion('index.tree', 8)
    assert.ok(treeExp && treeExp.views.length >= 1, 'short recursive tree() shows its unfolded structure')
    const treeL1 = returnTypeAfter(treeExp.views[0]!.text, 'tree()')
    assert.match(treeL1, /label:\s*string/)
    assert.match(treeL1, /children:/)
    assert.notEqual(treeExp.limit, 'size', '89-char recursive display must not report size limit')
    assert.notEqual(treeExp.limit, 'depth', 'identical recursive views do not establish more distinct detail beyond the reader bound')
    for (const view of treeExp.views) {
      assert.notEqual(view.limit, 'size', 'no view of short recursive tree() may report size limit')
      assert.notEqual(view.limit, 'depth', 'the repeated recursive display must not be reported as a depth limit')
    }

    // 4. Shared name-inspection path (`hasElisions`): Tree shows its recursive body without `limit: 'size'` or `partial: true`,
    // while OversizedMapped retains numeric-omission `limit: 'size'`.
    const treeNameAt = availabilityFixtureSource.indexOf('export type Tree') + 'export type '.length
    const treeInspection = await site.inspectName('src/index.ts', treeNameAt, 3)
    assert.ok(treeInspection && treeInspection.views.length >= 1, 'inspecting Tree returns its recursive type body')
    assert.match(treeInspection.views[0]!.text, /label:\s*string/, 'Tree name inspection shows label field')
    assert.match(treeInspection.views[0]!.text, /children:/, 'Tree name inspection shows children field')
    assert.notEqual(treeInspection.limit, 'size', 'Tree name inspection must not misclassify recursion as size')
    for (const view of treeInspection.views) {
      assert.equal(view.partial, false, 'Tree name inspection must not mark short recursive body as partial')
    }

    const oversizedNameAt = availabilityFixtureSource.indexOf('export type OversizedMapped') + 'export type '.length
    const oversizedInspection = await site.inspectName('src/index.ts', oversizedNameAt, 3)
    assert.ok(oversizedInspection && oversizedInspection.views.length >= 1, 'inspecting OversizedMapped returns its compact level')
    assert.equal(oversizedInspection.views[0]!.partial, false, 'OversizedMapped level 0 fits complete budget')
    assert.equal(oversizedInspection.limit, 'size', 'OversizedMapped name inspection preserves numeric-omission size limit')

    // 5. Deep chain hits reader depth bound truthfully (`limit: 'depth'`), distinct from `size` or `null`.
    const deepExp = await site.expansion('index.deepChain', 8)
    assert.ok(deepExp && deepExp.views.length >= 1)
    assert.equal(deepExp.limit, 'depth', 'chain deeper than reader bound reports limit: depth')
    assert.equal(deepExp.views.at(-1)!.limit, 'depth')
    assert.equal(deepExp.views.at(-1)!.next, false)
    for (const view of deepExp.views) {
      assert.equal(hasBudgetTruncation(view.text), false)
    }
  })
})

test('a wide recursive type recovers omitted members on demand without confusing recursion with size', async () => {
  const project = await writeProject('availability-recursive-wide', ['src/index.ts'], { 'src/index.ts': recursiveWideSource })
  try {
    const site = project.site
    await verifyZeroDiagnostics(site, 'wide recursive fixture')
    const compiler = await site.compiler()
    const before = compiler.work.completeHovers
    const page = await declarationPage(site, 'index.Rec600')
    assert.equal(isExpandable(page.main, 'index.Rec600'), true)
    assert.equal(compiler.work.completeHovers, before, 'wide recursive page asks only compact displays')

    const expanded = await site.expansion('index.Rec600', 8)
    assert.ok(expanded && expanded.views.length > 0, 'reader can reveal the wide recursive type')
    assert.ok(compiler.work.completeHovers > before, 'complete displays are requested on demand')
    assert.notEqual(expanded.limit, 'size', 'the complete budget fits the wide recursive body')
    const final = expanded.views.at(-1)!.text
    for (let i = 0; i < 600; i++) {
      const field = `r${String(i).padStart(4, '0')}: string`
      assert.ok(final.includes(field), `expanded recursive view restores ${field}`)
    }
    assert.ok((final.match(/\br0585: string/g) ?? []).length >= 2, 'the omitted middle member is restored in both the outer type and its expanded child')
    for (const view of expanded.views) assert.equal(hasBudgetTruncation(view.text), false, 'returned views omit no members for size')

    // Supporting cache-contract coverage: numeric omissions still mean incomplete when a
    // recursive marker coexists. This alone does not establish a visible failure, because
    // expansion requests the complete budget for level 1 independently of this compact answer.
    const compact = (await site.caches.display.get('index.Rec600@1@compact')).value
    assert.ok(compact.text)
    assert.ok(/\.\.\.\s+\d+\s+more\s+\.\.\./.test(compact.text), 'compact level 1 omits members for size')
    assert.ok(/children:\s*\.\.\./.test(compact.text), 'the same compact display also contains a recursion marker')
    assert.equal(compact.text.includes('r0585: string'), false, 'compact output omits a known middle member')
    assert.equal(compact.elided, true, 'recursion cannot override numeric size omissions')
  } finally {
    await project.close()
  }
})

// ---------------------------------------------------------------------------
// 2. Work boundary, cache reuse, sibling isolation, and edit invalidation
// ---------------------------------------------------------------------------

describe('availability work boundary, caching, and invalidation', () => {
  const baseSource = `${receiptSpecimenSource}
/** Formatting-only sibling page used to verify unrelated pages are not eagerly expanded. */
export function unrelatedStatus(): 'idle' | 'busy' {
  throw new Error('fixture')
}
`

  let project: Project

  before(async () => {
    project = await writeProject('availability-work', ['src/index.ts'], { 'src/index.ts': baseSource })
    await verifyZeroDiagnostics(project.site, 'work-boundary initial fixture')
    // Prime shared catalog/homes caches so per-page measurements isolate declaration builds.
    await project.site.caches.homes.get('')
  })

  after(() => project?.close())

  test('bounded compact discovery, zero page-build complete hovers, repeat reuse, and targeted edit invalidation', async (t) => {
    const site = project.site
    const compiler = await site.compiler()
    // Observe real requests and forward every call unchanged. Expected positions come from
    // this fixture's authored second overload, independently of the site's declaration index.
    const hoverCalls: { readonly file: string; readonly position: number; readonly budget: 'compact' | 'complete' }[] = []
    const originalHover = compiler.hover
    compiler.hover = (...args) => {
      const [, file, position, , budget = 'compact'] = args
      hoverCalls.push({ file, position, budget })
      return originalHover.call(compiler, ...args)
    }
    t.after(() => { compiler.hover = originalHover })
    const assertSelectedCompleteCalls = (since: number, source: string) => {
      const written = 'export function trace(ids: readonly string[])'
      const start = source.indexOf(written)
      assert.ok(start >= 0 && source.indexOf(written, start + 1) === -1, 'fixture has one authored second trace overload')
      const expectedPosition = start + 'export function '.length
      const calls = hoverCalls.slice(since).filter(({ budget }) => budget === 'complete')
      assert.ok(calls.length > 0, 'selected expansion performs complete-budget work')
      for (const call of calls) {
        assert.equal(call.file, 'src/index.ts', 'complete display belongs to the selected source file')
        assert.equal(call.position, expectedPosition, 'complete display belongs only to the selected second overload')
      }
    }
    // Note: `compiler.work` observes hover/query/sync boundaries at NativeCompiler, not every internal checker RPC.
    const snap = () => ({
      completeHovers: compiler.work.completeHovers,
      hovers: compiler.work.hovers,
      queries: compiler.work.queries,
    })

    // Cold build of trace page (two overloads plus any supporting definitions on that page):
    // zero complete hovers, bounded by actual page.declarations count × 4 native verbosity levels.
    const beforeTrace = snap()
    const tracePage = await declarationPage(site, 'index.trace')
    const afterTrace = snap()
    assert.equal(afterTrace.completeHovers - beforeTrace.completeHovers, 0, 'trace page build asks zero complete hovers')
    const traceDefCount = tracePage.declarations.length
    assert.ok(traceDefCount >= 2, `trace page must present at least its two overloads (observed ${traceDefCount} definitions)`)
    const traceCompactHovers = afterTrace.hovers - beforeTrace.hovers
    const traceCompactBound = traceDefCount * MAX_COMPACT_HOVERS_PER_DEFINITION
    assert.ok(
      traceCompactHovers >= traceDefCount && traceCompactHovers <= traceCompactBound,
      `trace page compact discovery must stay bounded: observed ${traceCompactHovers} hovers for ${traceDefCount} definitions × ${MAX_COMPACT_HOVERS_PER_DEFINITION} max = ${traceCompactBound}`,
    )
    assert.equal(isExpandable(tracePage.main, 'index.trace'), true)
    assert.equal(isExpandable(tracePage.main, 'index.trace:2'), true)

    // Cold build of single formatting-only sibling page: zero complete hovers, bounded by its definitions.
    const beforeUnrelated = snap()
    const unrelatedPage = await declarationPage(site, 'index.unrelatedStatus')
    const afterUnrelated = snap()
    assert.equal(afterUnrelated.completeHovers - beforeUnrelated.completeHovers, 0)
    const unrelatedDefCount = unrelatedPage.declarations.length
    const unrelatedCompactHovers = afterUnrelated.hovers - beforeUnrelated.hovers
    const unrelatedCompactBound = unrelatedDefCount * MAX_COMPACT_HOVERS_PER_DEFINITION
    assert.ok(
      unrelatedCompactHovers <= unrelatedCompactBound,
      `unrelated sibling compact discovery must stay bounded: observed ${unrelatedCompactHovers} hovers for ${unrelatedDefCount} definitions × ${MAX_COMPACT_HOVERS_PER_DEFINITION} max = ${unrelatedCompactBound}`,
    )
    assert.equal(isExpandable(unrelatedPage.main, 'index.unrelatedStatus'), false)

    // Expand only second trace overload: complete work happens now, and repeat call reuses cache with zero work.
    const beforeExpand = snap()
    const beforeExpandCalls = hoverCalls.length
    const firstCall = await site.expansion('index.trace:2', 1)
    const afterExpand = snap()
    assert.ok(firstCall && firstCall.views.length === 1)
    assert.ok(afterExpand.completeHovers > beforeExpand.completeHovers, 'demand expansion triggers complete hover')
    assertSelectedCompleteCalls(beforeExpandCalls, baseSource)

    const repeatCall = await site.expansion('index.trace:2', 1)
    const afterRepeat = snap()
    assert.deepEqual(repeatCall, firstCall)
    assert.equal(afterRepeat.completeHovers, afterExpand.completeHovers, 'repeat expansion triggers zero complete hovers')
    assert.equal(afterRepeat.hovers, afterExpand.hovers, 'repeat expansion triggers zero hovers')
    assert.equal(afterRepeat.queries, afterExpand.queries, 'repeat expansion triggers zero compiler queries')

    // Mutate Receipt in place (updating both type alias and trace factory object so strict TS stays valid):
    // page rebuild still asks zero complete hovers, and re-expanding trace:2 reflects the edit.
    const oldReceiptType = 'export type Receipt = Readonly<{ parcel: Parcel; signedBy: string }>'
    const newReceiptType = 'export type Receipt = Readonly<{ parcel: Parcel; signedBy: string; trackingCode: string }>'
    const oldReceiptFactory = "signedBy: '' })"
    const newReceiptFactory = "signedBy: '', trackingCode: '' })"
    assert.ok(baseSource.includes(oldReceiptType), 'work-boundary fixture must contain original Receipt alias')
    assert.ok(baseSource.includes(oldReceiptFactory), 'work-boundary fixture must contain original receipt factory')
    const updatedSource = baseSource.replace(oldReceiptType, newReceiptType).replace(oldReceiptFactory, newReceiptFactory)
    assert.ok(updatedSource.includes(newReceiptType), 'Receipt alias replacement applied')
    assert.ok(updatedSource.includes(newReceiptFactory), 'receipt factory replacement applied')

    writeFileSync(path.join(project.tree.root, 'src/index.ts'), updatedSource)
    assert.ok(project.tree.refresh(['src/index.ts']), 'editing src/index.ts refreshes tracked input')

    const beforeRebuild = snap()
    const rebuiltTrace = await declarationPage(site, 'index.trace')
    const rebuiltUnrelated = await declarationPage(site, 'index.unrelatedStatus')
    const afterRebuild = snap()
    assert.equal(afterRebuild.completeHovers - beforeRebuild.completeHovers, 0, 'post-edit page rebuilds ask zero complete hovers')
    assert.equal(isExpandable(rebuiltTrace.main, 'index.trace:2'), true)
    assert.equal(isExpandable(rebuiltUnrelated.main, 'index.unrelatedStatus'), false)

    const beforeUpdatedCalls = hoverCalls.length
    const updatedExp = await site.expansion('index.trace:2', 1)
    assert.ok(updatedExp && updatedExp.views.length === 1)
    assert.match(updatedExp.views[0]!.text, /trackingCode:\s*string/, 'invalidated expansion reflects the edited Receipt field')
    assertSelectedCompleteCalls(beforeUpdatedCalls, updatedSource)
    await verifyZeroDiagnostics(site, 'mutated work-boundary fixture')
  })
})

// ---------------------------------------------------------------------------
// 3. Focused property / metamorphic tests (literal/layout & real-compiler eval)
// ---------------------------------------------------------------------------

describe('availability display comparison and evaluated-type properties', () => {
  test('numeric literals remain distinct from string literals with the same characters', async () => {
    await assertDistinctDisplays('type Subject = 1', 'type Subject = "1"', 'number 1 and string "1" are different types')
  })

  test('optional fields preserve an explicitly authored undefined alternative', async () => {
    await assertDistinctDisplays(
      'type Subject = { readonly p?: string }',
      'type Subject = { readonly p?: string | undefined }',
      'optional p and optional p with explicit undefined differ under exactOptionalPropertyTypes',
    )
  })

  test('line breaks preserve unary type-operator operands', async () => {
    await assertDistinctDisplays(
      'type Subject = keyof\n{ a: 1 } | "b"',
      'type Subject = keyof\n"b" | { a: 1 }',
      'keyof applies only to its operand even when that operand begins on the next line',
    )
    await assertDistinctDisplays(
      'type Subject = readonly\n[1] | [2]',
      'type Subject = readonly\n[2] | [1]',
      'readonly applies to a particular tuple rather than to both union alternatives',
    )
  })

  test('import type operands remain associated across line breaks', async () => {
    const authored = 'type Subject = typeof import\n("./x") | ("./y")'
    await assertDistinctDisplays(
      authored,
      'type Subject = typeof import\n("./y") | ("./x")',
      'the imported module and the separate string literal are different operands',
    )
    const definition = syntheticDefinition(authored)
    const layoutOnly = mockDisplays([{ text: 'type Subject = typeof import("./x") | ("./y")', canIncrease: false }])
    assert.equal(await hasExpansion(definition, layoutOnly), false, 'moving the import operand onto the same line changes only layout')
    assert.equal((await expansionViews(definition, 1, layoutOnly)).views.length, 0)
  })

  test('expanded multiline template literals preserve their contents', async () => {
    const displayed = ['type Subject = `first;', '    second;', '  third`'].join('\n')
    const result = await expansionViews(
      syntheticDefinition('type Subject = Original'),
      1,
      mockDisplays([{ text: displayed, canIncrease: false }]),
    )
    assert.equal(result.views.length, 1, 'the authored alias reveals the literal')
    assert.equal(result.views[0]!.fragment.text, displayed, 'formatting preserves literal indentation and line-final semicolons')
  })

  test('pure display comparison preserves literal/structural distinctions and ignores layout-only changes', async () => {
    // Fixed same-quote negative controls: catch blanket whitespace/semicolon/comma stripping inside literals
    // without relying on quote-style differences.
    for (const quote of ["'", '"'] as const) {
      for (const variant of ['a b', 'a;b', 'a,b'] as const) {
        const def = syntheticDefinition(`type Subject = ${quote}ab${quote}`)
        const display = mockDisplays([{ text: `type Subject = ${quote}${variant}${quote}`, canIncrease: false }])
        assert.equal(
          await hasExpansion(def, display),
          true,
          `same-quote literal ${quote}ab${quote} vs ${quote}${variant}${quote} must remain distinct`,
        )
        const views = await expansionViews(def, 4, display)
        assert.equal(views.views.length, 1)
        assert.ok(views.views[0]!.fragment.text.includes(`${quote}${variant}${quote}`))
      }
    }

    const tokenArb = fc.stringMatching(/^[a-z]{1,4}$/)
    const separatorArb = fc.constantFrom(' ', ';', ',')
    const scenarioArb = fc.record({
      left: tokenArb,
      right: tokenArb,
      sep: separatorArb,
      quote: fc.constantFrom("'", '"'),
      prop: fc.constantFrom('alpha', 'beta', 'note', 'mode'),
      value: fc.integer({ min: 0, max: 9999 }),
      primitive: fc.constantFrom('string', 'number', 'boolean'),
    })

    const name = 'pure display comparison preserves literal/structural distinctions and ignores layout-only changes'
    await assertReaderProperty(
      name,
      fc.asyncProperty(scenarioArb, async ({ left, right, sep, quote, prop, value, primitive }) => {
        const joined = `${left}${right}`
        const separated = `${left}${sep}${right}`

        // 1. Literal content distinction (SAME quote delimiter on both sides): 'ab' vs 'a b' / 'a;b' / 'a,b'.
        const litDef = syntheticDefinition(`type Subject = ${quote}${joined}${quote}`)
        const litDisplay = mockDisplays([
          { text: `type Subject = ${quote}${separated}${quote}`, canIncrease: false },
        ])
        assert.equal(
          await hasExpansion(litDef, litDisplay),
          true,
          `same-quote literal ${quote}${joined}${quote} vs ${quote}${separated}${quote} must be distinct`,
        )
        const litViews = await expansionViews(litDef, 4, litDisplay)
        assert.equal(litViews.views.length, 1)
        assert.ok(litViews.views[0]!.fragment.text.includes(`${quote}${separated}${quote}`))

        // 2. Formatting-only invariance (separate control): quote style, separator, indentation, literal-union reorder.
        const unionA = `${left}${sep}1`
        const unionB = `${right}${sep}2`
        const altQuote = quote === "'" ? '"' : "'"
        const layoutDef = syntheticDefinition(`type Subject = { readonly ${prop}: ${quote}${unionA}${quote} | ${quote}${unionB}${quote} }`)
        const layoutDisplay = mockDisplays([
          {
            text: `type Subject = {\n    readonly ${prop}: ${altQuote}${unionB}${altQuote} | ${altQuote}${unionA}${altQuote};\n}`,
            canIncrease: false,
          },
          {
            text: `type Subject = {\n    readonly ${prop}: ${altQuote}${unionA}${altQuote} | ${altQuote}${unionB}${altQuote},\n}`,
            canIncrease: false,
          },
        ])
        assert.equal(await hasExpansion(layoutDef, layoutDisplay), false, 'quote/separator/reorder alone must not offer expansion')
        assert.equal((await expansionViews(layoutDef, 4, layoutDisplay)).views.length, 0)

        // 3. Structural distinctions: grouping and optional-vs-required-undefined MUST be preserved.
        const groupDef = syntheticDefinition(`type Subject = () => ${left} | ${right}`)
        const groupDisplay = mockDisplays([
          { text: `type Subject = (() => ${left}) | ${right}`, canIncrease: false },
        ])
        assert.equal(await hasExpansion(groupDef, groupDisplay), true, 'function-return vs union grouping must stay distinct')

        const optDef = syntheticDefinition(`type Subject = { readonly ${prop}?: string }`)
        const optDisplay = mockDisplays([
          { text: `type Subject = { readonly ${prop}: string | undefined }`, canIncrease: false },
        ])
        assert.equal(await hasExpansion(optDef, optDisplay), true, 'optional property vs required undefined must stay distinct')

        // The literal's token kind matters even when its characters are identical.
        await assertDistinctDisplays(`type Subject = ${value}`, `type Subject = "${value}"`, 'numeric and string literals remain distinct')
        // Both fields are optional here. Explicit undefined remains authored information,
        // independently of the optional-versus-required distinction checked above.
        await assertDistinctDisplays(
          `type Subject = { readonly ${prop}?: ${primitive} }`,
          `type Subject = { readonly ${prop}?: ${primitive} | undefined }`,
          'optional fields retain an explicit undefined alternative',
        )
      }),
      { seed: PURE_PROPERTY_SEED, runs: 40, testFile: TEST_FILE },
    )
  })

  test('generated evaluated types offer detail preserving exact values while formatting controls stay unexpandable', async () => {
    const live = await writeProject('availability-prop', ['src/index.ts'], { 'src/index.ts': 'export const init = 1\n' })
    try {
      await live.site.caches.homes.get('')
      const wordArb = fc.stringMatching(/^[a-z]{2,5}$/).map((w) => `k${w}`)
      const scenarioArb = fc.record({
        prefix: wordArb,
        suffix: wordArb,
        sep: fc.constantFrom(' ', ';', ',', '-'),
        branch: fc.boolean(),
      }).filter(({ prefix, suffix }) => prefix !== suffix)

      const name = 'generated evaluated types offer detail preserving exact values while formatting controls stay unexpandable'
      await assertReaderProperty(
        name,
        fc.asyncProperty(scenarioArb, async ({ prefix, suffix, sep, branch }) => {
          const expectedTemplate = `${prefix}${sep}${suffix}`
          const expectedCond = branch ? prefix : suffix
          const condExpr = branch ? `1 extends number ? '${prefix}' : '${suffix}'` : `string extends number ? '${prefix}' : '${suffix}'`

          const source = `
/** Evaluated template literal. */
export function evalTemplate(): \`\${'${prefix}'}${sep}\${'${suffix}'}\` { throw new Error('prop') }
/** Evaluated keyof union. */
export function evalKeyof(): keyof { ${prefix}: 1; ${suffix}: 2 } { throw new Error('prop') }
/** Evaluated conditional branch. */
export function evalCond(): ${condExpr} { throw new Error('prop') }
/** Formatting-only literal union control. */
export function formattingOnly(): '${prefix}${sep}a' | '${suffix}${sep}b' { throw new Error('prop') }
`
          writeFileSync(path.join(live.tree.root, 'src/index.ts'), source)
          live.tree.refresh(['src/index.ts'])
          await verifyZeroDiagnostics(live.site, 'generated availability property fixture')

          const compiler = await live.site.compiler()
          const completeBefore = compiler.work.completeHovers
          const [tplPage, keyPage, condPage, fmtPage] = await Promise.all([
            declarationPage(live.site, 'index.evalTemplate'),
            declarationPage(live.site, 'index.evalKeyof'),
            declarationPage(live.site, 'index.evalCond'),
            declarationPage(live.site, 'index.formattingOnly'),
          ])
          assert.equal(compiler.work.completeHovers, completeBefore, 'generated page builds request zero complete hovers')

          assert.equal(isExpandable(tplPage.main, 'index.evalTemplate'), true)
          assert.equal(isExpandable(keyPage.main, 'index.evalKeyof'), true)
          assert.equal(isExpandable(condPage.main, 'index.evalCond'), true)
          assert.equal(isExpandable(fmtPage.main, 'index.formattingOnly'), false)

          const tplExp = await live.site.expansion('index.evalTemplate', 4)
          assert.ok(tplExp && tplExp.views.length >= 1)
          assert.ok(returnTypeAfter(tplExp.views[0]!.text, 'evalTemplate()').includes(`"${expectedTemplate}"`))

          const keyExp = await live.site.expansion('index.evalKeyof', 4)
          assert.ok(keyExp && keyExp.views.length >= 1)
          const keyReturn = returnTypeAfter(keyExp.views[0]!.text, 'evalKeyof()')
          assert.ok(keyReturn.includes(`"${prefix}"`) && keyReturn.includes(`"${suffix}"`))

          const condExp = await live.site.expansion('index.evalCond', 4)
          assert.ok(condExp && condExp.views.length >= 1)
          assert.ok(returnTypeAfter(condExp.views[0]!.text, 'evalCond()').includes(`"${expectedCond}"`))
        }),
        { seed: COMPILER_PROPERTY_SEED, runs: 8, testFile: TEST_FILE },
      )
    } finally {
      await live.close()
    }
  })
})
