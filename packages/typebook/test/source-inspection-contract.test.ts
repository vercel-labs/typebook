// Source-name inspection through the same endpoint as the reader. Real compiler
// requests establish when work happens; authored source supplies the expected detail.
import assert from 'node:assert/strict'
import { after, before, test, type TestContext } from 'node:test'
import type { NativeCompiler } from '../src/compiler.ts'
import type { HoverBudget } from '../src/hover-budget.ts'
import type { NameInspection, NameView } from '../src/inspection.ts'
import { answerQuery } from '../src/reader-answers.ts'
import { availabilityFixtureSource as source } from './support/availability-fixture.ts'
import { writeProject, type Project } from './support/rendered-pages.ts'

const file = 'src/index.ts'
const page = `files/${file}.html`
const overload = 'export function trace(ids: readonly string[]): readonly Receipt[]'

function at(anchor: string, name: string): number {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0 && source.indexOf(anchor, start + 1) < 0, `${anchor} is written once`)
  const offset = anchor.indexOf(name)
  assert.ok(offset >= 0 && anchor.indexOf(name, offset + 1) < 0, `${name} occurs once in its anchor`)
  return start + offset
}

const trace = at(overload, 'trace')
const receipt = at(overload, 'Receipt')

// Only the fields these checks read. Values come from the real HTTP answer;
// expected declarations and limits below come from the authored fixture.
type Answer = Pick<NameInspection, 'name' | 'documentation' | 'limit'> & {
  readonly view: NameView
  readonly next: string | null
  readonly ended?: boolean
}

interface Call {
  readonly file: string
  readonly position: number
  readonly verbosity: number
  readonly budget: HoverBudget
}

function observe(compiler: NativeCompiler, t: TestContext) {
  const calls: Call[] = []
  const rawHover = compiler.rawHover
  compiler.rawHover = (...args) => {
    const [, file, position, verbosity, budget] = args
    calls.push({ file, position, verbosity, budget })
    return rawHover.call(compiler, ...args)
  }
  t.after(() => { compiler.rawHover = rawHover })
  return calls
}

let project: Project
before(async () => {
  project = await writeProject('source-inspection', [file], { [file]: source })
  const compiler = await project.site.compiler()
  const diagnostics = await compiler.use(async ({ program }) => (await Promise.all([
    program.getSyntacticDiagnostics(), program.getBindDiagnostics(), program.getSemanticDiagnostics(),
  ])).flat())
  assert.deepEqual(diagnostics, [], 'the specimen is valid TypeScript')
})
after(() => project?.close())

async function request(url: URL): Promise<Answer> {
  const response = await answerQuery(project.site, project.tree, 'inspection', url, 'GET', async () => '')
  assert.equal(response.status, 200, `inspection returns an answer: ${JSON.stringify(response.value)}`)
  return response.value as Answer
}

async function preview(position: number): Promise<Answer> {
  const shown = await project.site.page(page)
  const url = new URL('http://reader/_reader/inspection')
  url.search = new URLSearchParams({ page, visible: shown.fingerprint, file, at: String(position), level: '0' }).toString()
  return request(url)
}

const follow = (next: string) => request(new URL(next, 'http://reader/_reader/'))

/** Follow the offered continuations, including a terminal answer that retains the current level. */
async function finish(first: Answer) {
  const views = [first.view]
  const visited = new Set<string>()
  let answer = first
  while (answer.next) {
    assert.ok(!visited.has(answer.next) && visited.size < 8, 'continuations terminate')
    visited.add(answer.next)
    const next = await follow(answer.next)
    const previous = views.at(-1)!
    if (next.ended) {
      assert.deepEqual(next.view, previous, 'settling an offer preserves the displayed view')
      assert.equal(next.next, null, 'an unchanged answer ends the continuation')
    } else {
      assert.equal(next.view.level, previous.level + 1, 'only a new display adds a reading level')
      assert.ok(!views.some(({ text }) => text === next.view.text), 'a repeated display is not another reading level')
      views.push(next.view)
    }
    answer = next
  }
  return { answer, views }
}

function selected(calls: readonly Call[], position: number): void {
  assert.ok(calls.length > 0, 'the real compiler was asked')
  for (const call of calls) {
    assert.equal(call.file, file)
    assert.equal(call.position, position, 'only the selected occurrence is inspected')
  }
}

function compact(calls: readonly Call[], position: number): void {
  selected(calls, position)
  assert.ok(calls.length <= 5, 'a preview uses at most five compact hovers')
  assert.ok(calls.every((call) => call.budget === 'compact'), 'a preview never requests a complete display')
}

function noLengthOmissions(view: NameView): void {
  assert.equal(view.partial, false)
  assert.doesNotMatch(view.text, /\.\.\.\s*\(?\d+\s+more\b|\.\.\.\s*$/, 'a complete view does not omit members for length')
}

test('opening a source file asks about no name', async (t) => {
  const calls = observe(await project.site.compiler(), t)
  const shown = await project.site.page(page)
  assert.ok(shown.value?.kind === 'page' && shown.value.found)
  assert.equal(calls.length, 0)
})

for (const [name, position] of [['trace', trace], ['Receipt', receipt]] as const) {
  test(`${name} on line 55 previews compactly, expands only that occurrence, and reuses answers`, async (t) => {
    assert.equal(source.slice(0, position).split('\n').length, 55)
    const calls = observe(await project.site.compiler(), t)
    const initial = await preview(position)
    compact(calls, position)
    assert.equal(initial.name, name)
    assert.ok(initial.next, `${name} offers useful detail`)

    const before = calls.length
    const expanded = await finish(initial)
    const work = calls.slice(before)
    selected(work, position)
    assert.ok(work.some((call) => call.budget === 'complete'), 'requested expansion uses complete displays')
    assert.match(expanded.answer.view.text, /street:\s*string/, 'expansion reaches the returned Address')
    assert.match(expanded.answer.view.text, /signedBy:\s*string/)
    assert.equal(expanded.answer.limit, 'depth', 'further distinct detail is beyond the reader depth')

    const complete = calls.length
    assert.deepEqual((await preview(position)).view, initial.view)
    assert.deepEqual((await finish(initial)).views, expanded.views)
    assert.equal(calls.length, complete, 'revisiting previews and levels asks no compiler hovers')
  })
}

test('a wide expansion restores omitted fields and an unchanged continuation settles on the current level', async (t) => {
  const position = at('export function wideRecord(): WideRecord', 'wideRecord')
  const calls = observe(await project.site.compiler(), t)
  const initial = await preview(position)
  compact(calls, position)
  assert.ok(initial.next, 'the compact cut offers a complete view on demand')
  assert.equal(initial.limit, null, 'a compact cut does not establish a size limit')

  const first = await follow(initial.next)
  noLengthOmissions(first.view)
  for (let i = 0; i < 600; i++) {
    assert.ok(first.view.text.includes(`field${String(i).padStart(3, '0')}: string`), `field ${i} is restored`)
  }
  assert.ok(first.next, 'later compact cuts leave availability unsettled')
  const settled = await finish(first)
  assert.equal(settled.views.length, 1, 'the same complete display never adds another level')
  assert.equal(settled.answer.limit, null, 'repeated detail is neither a size nor depth limit')
  selected(calls, position)
})

test('a compact offer that exceeds the complete budget settles with a size limit through the reader endpoint', async (t) => {
  const position = at('export type OversizedMapped =', 'OversizedMapped')
  const calls = observe(await project.site.compiler(), t)
  const initial = await preview(position)
  compact(calls, position)
  assert.ok(initial.next, 'a compact cut leaves complete availability open')
  assert.equal(initial.limit, null, 'the preview cannot claim the unrequested complete display is too large')
  noLengthOmissions(initial.view)
  const before = calls.length
  const settled = await finish(initial)
  assert.equal(settled.answer.limit, 'size')
  assert.equal(settled.views.length, 1, 'an oversized candidate is not a new partial level')
  assert.deepEqual(settled.answer.view, initial.view, 'the prior complete view remains readable')
  assert.ok(calls.slice(before).some((call) => call.budget === 'complete'))
  selected(calls, position)
})

test('short recursive displays stop without a false size or depth limit', async (t) => {
  const position = at('export function tree(): Tree', 'tree')
  const calls = observe(await project.site.compiler(), t)
  const initial = await preview(position)
  compact(calls, position)
  assert.ok(initial.next)
  const expanded = await finish(initial)
  assert.match(expanded.answer.view.text, /label:\s*string/)
  assert.match(expanded.answer.view.text, /children:/)
  assert.equal(expanded.answer.limit, null)
  assert.equal(expanded.views.length, 2, 'the recursive body is the only distinct expansion')
  for (const view of expanded.views) noLengthOmissions(view)
})
