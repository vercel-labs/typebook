/**
 * Declaration selection behind the reader's answer caches.
 *
 * These tests qualify a fixture (`declaration-selection-host.ts`), not a
 * feature of the reader. They ask two separate questions of it. Is every
 * answer correct after an edit: equal to a fresh evaluation, and to ranges
 * worked out here from the text? And how much work did that answer take:
 * parses, index computations, and consumers that ran again?
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import fc from 'fast-check'
import { API } from 'typescript/async'
import { AnswerCache } from '../src/answers.ts'
import { SourceTree } from '../src/sources.ts'
import { SelectionHost, request, type ExcerptAnswer, type Interruptions, type LinkAnswer } from './declaration-selection-host.ts'

/**
 * A failing property reports a seed and a path. Setting both replays its
 * shrunk counterexample; `DECLARATION_SELECTION_RUNS` tries more sequences.
 */
const replay: fc.Parameters<unknown> = {
  numRuns: Number(process.env['DECLARATION_SELECTION_RUNS'] ?? 40),
  ...(process.env['DECLARATION_SELECTION_SEED'] === undefined ? {} : { seed: Number(process.env['DECLARATION_SELECTION_SEED']) }),
  ...(process.env['DECLARATION_SELECTION_PATH'] === undefined ? {} : { path: process.env['DECLARATION_SELECTION_PATH'], endOnFailure: true }),
}

const api = new API()
const hosts: SelectionHost[] = []
const base = mkdtempSync(path.join(tmpdir(), 'reader-declaration-selection-'))
after(async () => {
  await api.close()
  rmSync(base, { recursive: true, force: true })
  for (const host of hosts) assert.equal(host.work.leases.released, host.work.leases.created, 'every source-file lease was released')
})

/** The file under test, as three parts whose lengths give every expected offset. */
interface Guide {
  readonly above: string
  readonly comment: string
  readonly declaration: string
  readonly below: string
}

const guide: Guide = {
  above: '/**\n * Messages.\n * @packageDocumentation\n */\n\nexport interface Author {\n  readonly profile: { readonly handle: string }\n}\n\n',
  comment: '/** Introduce the author. */\n',
  declaration: 'export function introduce(author: Author): string {\n  const name = author.profile.handle\n  return name\n}',
  below: '\n\nexport const after = 1\n',
}

const textOf = (file: Guide): string => file.above + file.comment + file.declaration + file.below
const linesIn = (text: string): number => text.split('\n').length - 1

/** The link to `introduce`, from the parts of the file. */
function expectedLink(file: Guide): LinkAnswer {
  const before = file.above + file.comment + file.declaration.slice(0, file.declaration.indexOf('introduce'))
  return { ok: true, file: 'guide.ts', line: linesIn(before) + 1, column: before.length - before.lastIndexOf('\n') }
}

/** The excerpt of `introduce`, from the parts of the file. */
function expectedExcerpt(file: Guide): ExcerptAnswer {
  const start = file.above.length
  const text = file.comment + file.declaration
  return { ok: true, file: 'guide.ts', text, origin: { start, end: start + text.length }, firstLine: linesIn(file.above) + 1 }
}

interface Workspace {
  readonly tree: SourceTree
  readonly host: SelectionHost
  readonly write: (file: string, text: string) => void
  /** A host with empty caches over the same files: what a fresh evaluation answers. */
  readonly fresh: () => SelectionHost
}

function workspace(files: Record<string, string>, interruptions: Interruptions = {}): Workspace {
  const root = mkdtempSync(path.join(base, 'workspace-'))
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text)
  const tree = new SourceTree(root)
  const hostOver = (interrupted: Interruptions): SelectionHost => {
    const host = new SelectionHost(tree, api, interrupted)
    hosts.push(host)
    return host
  }
  const write = (file: string, text: string): void => {
    writeFileSync(path.join(root, file), text)
    tree.refresh([file])
  }
  return { tree, host: hostOver(interruptions), write, fresh: () => hostOver({}) }
}

/** Two consumers, as a guide page would be: one shows a link, one shows an excerpt. */
function consumers({ tree, host }: Workspace) {
  const linkPage = new AnswerCache('link-page', () => tree.revision, async (key, reads) => {
    const link = await host.links.read(key, reads)
    return link.ok ? `[${key}](${link.file}#L${link.line})` : `error: ${link.reason}`
  })
  const excerptPage = new AnswerCache('excerpt-page', () => tree.revision, async (key, reads) => {
    const excerpt = await host.excerpts.read(key, reads)
    return excerpt.ok ? `<pre data-file="${excerpt.file}" data-at="${excerpt.origin.start}" data-line="${excerpt.firstLine}">${excerpt.text}</pre>` : `error: ${excerpt.reason}`
  })
  return { linkPage, excerptPage }
}

const introduce = request('guide.ts', 'introduce')

test('an unchanged request is answered from remembered evidence: nothing is parsed or outlined again', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  const { linkPage, excerptPage } = consumers(space)
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(guide))
  await linkPage.get(introduce)
  await excerptPage.get(introduce)
  assert.equal(host.parses('guide.ts'), 1)

  for (let again = 0; again < 3; again++) {
    assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
    assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(guide))
    await linkPage.get(introduce)
    await excerptPage.get(introduce)
  }
  assert.equal(host.parses('guide.ts'), 1)
  assert.equal(host.indexes.work.computed, 1)
  assert.equal(host.selections.work.computed, 1)
  assert.equal(host.links.work.computed, 1)
  assert.equal(host.excerpts.work.computed, 1)
  assert.deepEqual([linkPage.work.computed, excerptPage.work.computed], [1, 1])
})

test('several selectors of one unchanged file share one index', async () => {
  const { host } = workspace({ 'guide.ts': textOf(guide) })
  const link = await host.link('guide.ts', 'Author.profile')
  const local = await host.excerpt('guide.ts', 'introduce.name')
  const field = await host.excerpt('guide.ts', 'Author.profile.handle')
  const absent = await host.link('guide.ts', 'Author.handle')
  assert.ok(link.ok && local.ok && field.ok)
  assert.equal(local.text, 'const name = author.profile.handle')
  assert.equal(field.text, 'readonly handle: string')
  assert.ok(!absent.ok && absent.reason === 'missing')
  assert.equal(host.parses('guide.ts'), 1)
  assert.equal(host.indexes.work.computed, 1)
  assert.equal(host.selections.work.computed, 4)
})

test('a change to another file computes nothing for this one', async () => {
  const space = workspace({ 'guide.ts': textOf(guide), 'other.ts': 'export const other = 1\n' })
  const { host, tree } = space
  await host.link('guide.ts', 'introduce')
  await host.link('other.ts', 'other')
  const revision = tree.revision
  space.write('other.ts', '\n\nexport const other = 2\n')
  assert.ok(tree.revision > revision, 'the other file is an input someone read, so the edit is a new revision')

  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(guide))
  assert.equal(host.parses('guide.ts'), 1)
  assert.equal(host.parses('other.ts'), 1, 'nobody asked about the other file again, so it was not parsed again')
  assert.equal(host.indexes.work.computed, 2)

  const moved = await host.link('other.ts', 'other')
  assert.ok(moved.ok && moved.line === 3)
  assert.equal(host.parses('other.ts'), 2)
  assert.equal(host.parses('guide.ts'), 1)
})

test('an edit below the target recomputes the index and keeps what consumers read', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  const { linkPage, excerptPage } = consumers(space)
  const [linkBefore, excerptBefore] = [await linkPage.get(introduce), await excerptPage.get(introduce)]

  const edited: Guide = { ...guide, below: '\n\nexport const after = 2\nexport const added = 3\n' }
  space.write('guide.ts', textOf(edited))
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(guide))
  assert.equal((await linkPage.get(introduce)).fingerprint, linkBefore.fingerprint)
  assert.equal((await excerptPage.get(introduce)).fingerprint, excerptBefore.fingerprint)

  // The upstream work is real and counted: one parse and one outline for the new text.
  assert.equal(host.parses('guide.ts'), 2)
  assert.equal(host.indexes.work.computed, 2)
  assert.equal(host.indexes.work.unchanged, 0, 'the index itself changed: it holds offsets below the target')
  // The selection ran again and came out equal, so the link never ran; the excerpt reads the text, so it ran and came out equal.
  assert.equal(host.selections.work.computed, 2)
  assert.equal(host.selections.work.unchanged, 1)
  assert.equal(host.links.work.computed, 1)
  assert.equal(host.excerpts.work.computed, 2)
  assert.equal(host.excerpts.work.unchanged, 1)
  assert.deepEqual([linkPage.work.computed, excerptPage.work.computed], [1, 1], 'neither consumer ran again')
})

test('an edit inside the target keeps the link and changes the excerpt', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  const { linkPage, excerptPage } = consumers(space)
  await linkPage.get(introduce)
  await excerptPage.get(introduce)

  const edited: Guide = { ...guide, declaration: guide.declaration.replace('return name', 'return name.trim()') }
  space.write('guide.ts', textOf(edited))
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(edited))
  await linkPage.get(introduce)
  await excerptPage.get(introduce)
  assert.equal(host.links.work.unchanged, 1, 'the link ran again, because the declaration it was read from grew, and came out equal')
  assert.deepEqual([linkPage.work.computed, excerptPage.work.computed], [1, 2], 'only the page that shows the excerpt ran again')
})

test('a same-width body edit preserves the index and link while updating the excerpt', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  const { linkPage, excerptPage } = consumers(space)
  const beforeLink = await linkPage.get(introduce)
  const beforeExcerpt = await excerptPage.get(introduce)
  const beforeIndex = await host.indexes.get('guide.ts')
  const edited: Guide = { ...guide, declaration: guide.declaration.replace('return name', "return 'Hi'") }
  assert.equal(textOf(edited).length, textOf(guide).length)
  space.write('guide.ts', textOf(edited))
  assert.equal((await host.indexes.get('guide.ts')).fingerprint, beforeIndex.fingerprint)
  assert.equal(host.indexes.work.computed, 2)
  assert.equal(host.indexes.work.unchanged, 1)
  assert.equal((await linkPage.get(introduce)).fingerprint, beforeLink.fingerprint)
  assert.notEqual((await excerptPage.get(introduce)).fingerprint, beforeExcerpt.fingerprint)
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(edited))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(edited))
  assert.equal(host.selections.work.computed, 1)
  assert.equal(host.links.work.computed, 1)
  assert.equal(host.excerpts.work.computed, 2)
  assert.deepEqual([linkPage.work.computed, excerptPage.work.computed], [1, 2])
})

test('an insertion above the target moves the link and the excerpt origin, and the excerpt text stays the same', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  const { linkPage, excerptPage } = consumers(space)
  await linkPage.get(introduce)
  await excerptPage.get(introduce)

  const inserted = '// Two lines, one of them with 😀.\n// And CRLF.\r\n'
  const edited: Guide = { ...guide, above: guide.above + inserted }
  space.write('guide.ts', textOf(edited))
  const [link, excerpt] = [await host.link('guide.ts', 'introduce'), await host.excerpt('guide.ts', 'introduce')]
  const [linkBefore, excerptBefore] = [expectedLink(guide), expectedExcerpt(guide)]
  assert.ok(link.ok && excerpt.ok && linkBefore.ok && excerptBefore.ok)
  assert.equal(link.line, linkBefore.line + 2)
  assert.equal(excerpt.text, excerptBefore.text)
  assert.equal(excerpt.origin.start, excerptBefore.origin.start + inserted.length)
  assert.equal(excerpt.firstLine, excerptBefore.firstLine + 2)
  assert.deepEqual(link, expectedLink(edited))
  assert.deepEqual(excerpt, expectedExcerpt(edited))

  // Equal text is not an equal answer: a page that embeds the origin has to be rendered again.
  await linkPage.get(introduce)
  await excerptPage.get(introduce)
  assert.deepEqual([linkPage.work.computed, excerptPage.work.computed], [2, 2])
  assert.match((await excerptPage.get(introduce)).value, new RegExp(`data-at="${excerpt.origin.start}" data-line="${excerpt.firstLine}"`))
})

test('a renamed or doubled declaration is a current failure, never the remembered range', async () => {
  const space = workspace({ 'guide.ts': textOf(guide) })
  const { host } = space
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))

  space.write('guide.ts', textOf({ ...guide, declaration: guide.declaration.replace('introduce', 'present') }))
  const renamed = await host.link('guide.ts', 'introduce')
  assert.ok(!renamed.ok && renamed.reason === 'missing')
  assert.deepEqual(renamed.available, ['Author', 'present', 'after'])
  const excerpt = await host.excerpt('guide.ts', 'introduce')
  assert.ok(!excerpt.ok && excerpt.reason === 'missing')

  space.write('guide.ts', textOf({ ...guide, below: `${guide.below}export type introduce = string\n` }))
  const doubled = await host.link('guide.ts', 'introduce')
  assert.ok(!doubled.ok && doubled.reason === 'ambiguous')
  assert.deepEqual(
    doubled.candidates.map((candidate) => candidate.kind),
    ['function', 'type-alias'],
  )

  space.write('guide.ts', textOf(guide))
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(guide))
  assert.deepEqual(await host.excerpt('guide.ts', 'introduce'), expectedExcerpt(guide))
})

test('source that changes while it is being parsed is never paired with the earlier ranges', async () => {
  const edited: Guide = { ...guide, above: `// Inserted while the first parse was in flight.\n${guide.above}` }
  let interrupt = true
  const space = workspace(
    { 'guide.ts': textOf(guide) },
    {
      afterParse: () => {
        if (!interrupt) return
        interrupt = false
        space.write('guide.ts', textOf(edited))
      },
    },
  )
  const { host } = space
  const excerpt = await host.excerpt('guide.ts', 'introduce')
  assert.deepEqual(excerpt, expectedExcerpt(edited))
  assert.ok(excerpt.ok)
  assert.equal(space.tree.text('guide.ts').slice(excerpt.origin.start, excerpt.origin.end), excerpt.text)
  assert.deepEqual(await host.link('guide.ts', 'introduce'), expectedLink(edited))
  assert.equal(host.parses('guide.ts'), 2, 'the first parse was of text that no longer exists')
  assert.equal(host.indexes.work.computed, 1, 'and its index was never remembered')
})

test('source that changes between reading a selection and reading the text is read again together', async () => {
  const edited: Guide = { ...guide, above: `${guide.above}// Inserted after the selection was read.\n` }
  let interrupt = true
  const space = workspace(
    { 'guide.ts': textOf(guide) },
    {
      beforeExcerptText: () => {
        if (!interrupt) return
        interrupt = false
        space.write('guide.ts', textOf(edited))
      },
    },
  )
  const excerpt = await space.host.excerpt('guide.ts', 'introduce')
  assert.deepEqual(excerpt, expectedExcerpt(edited))
  assert.equal(space.host.excerpts.work.computed, 1, 'the answer that mixed two states was discarded')
  assert.equal(space.host.parses('guide.ts'), 2)
})

/** One edit to the guide. Every part it changes is still text whose offsets the test can add up. */
type Edit =
  | { readonly edit: 'insert-above'; readonly line: string }
  | { readonly edit: 'drop-above' }
  | { readonly edit: 'append-below'; readonly line: string }
  | { readonly edit: 'grow-body'; readonly local: number }
  | { readonly edit: 'rename' }
  | { readonly edit: 'double' }
  | { readonly edit: 'rewrite-unchanged' }
  | { readonly edit: 'touch-other' }

interface Authored {
  readonly parts: Guide
  /** Lines added above, most recent last. */
  readonly inserted: readonly string[]
  readonly renamed: boolean
  readonly doubled: boolean
  readonly other: number
}

const neutralLine = fc
  .tuple(fc.constantFrom('// ', '/* ', ''), fc.string({ unit: fc.constantFrom('a', ' ', '\t', 'é', '😀', '𝒳'), maxLength: 6 }), fc.constantFrom('\n', '\r\n'))
  .map(([open, words, newline]) => (open === '' ? newline : `${open}${words}${open === '/* ' ? ' */' : ''}${newline}`))

const edit: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ edit: fc.constant('insert-above' as const), line: neutralLine }) },
  { weight: 1, arbitrary: fc.constant({ edit: 'drop-above' as const }) },
  { weight: 3, arbitrary: fc.record({ edit: fc.constant('append-below' as const), line: neutralLine }) },
  { weight: 2, arbitrary: fc.record({ edit: fc.constant('grow-body' as const), local: fc.nat({ max: 99 }) }) },
  { weight: 1, arbitrary: fc.constant({ edit: 'rename' as const }) },
  { weight: 1, arbitrary: fc.constant({ edit: 'double' as const }) },
  { weight: 1, arbitrary: fc.constant({ edit: 'rewrite-unchanged' as const }) },
  { weight: 1, arbitrary: fc.constant({ edit: 'touch-other' as const }) },
)

function applied(state: Authored, change: Edit): Authored {
  switch (change.edit) {
    case 'insert-above':
      return { ...state, inserted: [...state.inserted, change.line] }
    case 'drop-above':
      return { ...state, inserted: state.inserted.slice(0, -1) }
    case 'append-below':
      return { ...state, parts: { ...state.parts, below: state.parts.below + change.line } }
    case 'grow-body':
      return { ...state, parts: { ...state.parts, declaration: state.parts.declaration.replace('  return name', `  const extra${change.local} = ${change.local}\n  return name`) } }
    case 'rename':
      return { ...state, renamed: !state.renamed }
    case 'double':
      return { ...state, doubled: !state.doubled }
    case 'rewrite-unchanged':
      return state
    case 'touch-other':
      return { ...state, other: state.other + 1 }
  }
}

/** The file an authored state stands for, in the same three parts. */
function written(state: Authored): Guide {
  const declaration = state.renamed ? state.parts.declaration.replace('introduce', 'present') : state.parts.declaration
  return { above: state.parts.above + state.inserted.join(''), comment: state.parts.comment, declaration, below: state.parts.below + (state.doubled ? 'export type introduce = string\n' : '') }
}

/**
 * Establishes, over generated sequences of edits to one file: after every
 * edit, the long-lived host answers exactly as a host with empty caches does,
 * and as the ranges added up here from the file's parts say; a selector that
 * stops naming one declaration is a failure at once; and no edit costs more
 * than one parse of the file it changed, while an edit that changes no text of
 * a file costs none.
 *
 * Does not establish how the reader's Markdown preparation would schedule
 * these requests, or what any of it costs in time or memory.
 */
test('property: after any sequence of edits, remembered answers equal fresh ones and the ranges the text implies', async () => {
  const outcome = await fc.check(
    fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 8 }), async (edits) => {
      let state: Authored = { parts: guide, inserted: [], renamed: false, doubled: false, other: 0 }
      const space = workspace({ 'guide.ts': textOf(guide), 'other.ts': 'export const other = 0\n' })
      const { host } = space
      await host.link('guide.ts', 'introduce')
      await host.excerpt('guide.ts', 'introduce')
      await host.link('other.ts', 'other')
      for (const change of edits) {
        const previous = textOf(written(state))
        state = applied(state, change)
        const file = written(state)
        const text = textOf(file)
        const parsesBefore = host.parses('guide.ts')
        space.write('guide.ts', text)
        space.write('other.ts', `export const other = ${state.other}\n`)

        const [link, excerpt, local] = [await host.link('guide.ts', 'introduce'), await host.excerpt('guide.ts', 'introduce'), await host.excerpt('guide.ts', 'introduce.name')]
        const fresh = space.fresh()
        assert.deepEqual(link, await fresh.link('guide.ts', 'introduce'), 'the remembered link equals a fresh one')
        assert.deepEqual(excerpt, await fresh.excerpt('guide.ts', 'introduce'), 'the remembered excerpt equals a fresh one')
        assert.deepEqual(local, await fresh.excerpt('guide.ts', 'introduce.name'), 'the remembered local excerpt equals a fresh one')

        if (state.renamed && !state.doubled) {
          assert.ok(!link.ok && link.reason === 'missing' && !excerpt.ok && excerpt.reason === 'missing' && !local.ok && local.reason === 'missing')
        } else if (state.renamed) {
          // Only the type alias has the name now, and it holds nothing called `name`.
          assert.ok(link.ok && excerpt.ok && excerpt.text === 'export type introduce = string')
          assert.ok(!local.ok && local.reason === 'missing' && local.segment === 1)
        } else if (state.doubled) {
          assert.ok(!link.ok && link.reason === 'ambiguous' && link.candidates.length === 2)
          assert.ok(!excerpt.ok && excerpt.reason === 'ambiguous')
          // The path passes through both and ends at the one local.
          assert.ok(local.ok && local.text === 'const name = author.profile.handle')
        } else {
          assert.deepEqual(link, expectedLink(file))
          assert.deepEqual(excerpt, expectedExcerpt(file))
          assert.ok(local.ok && local.text === 'const name = author.profile.handle')
          assert.equal(text.slice(local.origin.start, local.origin.end), local.text)
        }

        assert.equal(host.parses('guide.ts') - parsesBefore, text === previous ? 0 : 1, `${change.edit} parses the guide ${text === previous ? 'not at all' : 'once'}`)
      }
      assert.equal(host.parses('other.ts'), 1, 'the other file was never asked about again')
    }),
    replay,
  )
  if (!outcome.failed) return
  const failure = outcome.errorInstance instanceof Error ? outcome.errorInstance.message : String(outcome.errorInstance)
  throw new Error(`${await fc.asyncDefaultReportMessage(outcome)}\n\n${failure}\n\nReplay: DECLARATION_SELECTION_SEED=${outcome.seed} DECLARATION_SELECTION_PATH="${outcome.counterexamplePath ?? ''}" node --test --test-name-pattern=property test/declaration-selection-host.test.ts`)
})
