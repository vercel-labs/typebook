import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FragmentBuilder, deleteRanges, replaceRange } from '../src/fragments.ts'
import { CodeHighlighter } from '../src/highlight.ts'

function copied(text: string, context: number, offset: number) {
  const builder = new FragmentBuilder()
  for (const [index, character] of [...text].entries()) builder.copy(character, context, offset + index)
  return builder
}

test('contiguous copies are one origin; a removal splits it and links keep their characters', () => {
  const builder = copied('a:  Foo', 0, 10)
  builder.link(4, 7, { kind: 'declaration', name: 'M.Foo' })
  const fragment = builder.build()
  assert.deepEqual(fragment.origins, [{ start: 0, end: 7, context: 0, offset: 10 }])
  const tidy = deleteRanges(fragment, [{ start: 2, end: 3 }])
  assert.equal(tidy.text, 'a: Foo')
  assert.deepEqual(tidy.links, [{ start: 3, end: 6, target: { kind: 'declaration', name: 'M.Foo' } }])
  assert.deepEqual(tidy.origins, [
    { context: 0, start: 0, end: 2, offset: 10 },
    { context: 0, start: 2, end: 6, offset: 13 },
  ])
})

test('a replaced range takes its links and origins with it', () => {
  const builder = copied('f(): Old', 0, 0)
  builder.link(5, 8, { kind: 'declaration', name: 'M.Old' })
  const result = replaceRange(builder.build(), 5, 8, { text: 'Promise<New>', links: [], origins: [] })
  assert.equal(result.text, 'f(): Promise<New>')
  assert.deepEqual(result.links, [])
  assert.deepEqual(result.origins, [{ context: 0, start: 0, end: 5, offset: 0 }])
})

test('an excerpt is highlighted as it reads in its file, and a stale origin is not trusted', async () => {
  const highlighter = await CodeHighlighter.create()
  const file = 'interface Options {\n  skillsDirectory?: string\n  behavior: Behavior\n}\n'
  const start = file.indexOf('skillsDirectory')
  const excerpt = 'skillsDirectory?: string'
  const inContext = highlighter.fragment(excerpt, 'typescript', [], [
    { start: 0, end: excerpt.length, offset: start, context: { text: file, language: 'typescript' } },
  ])
  const whole = highlighter.html(file, 'typescript')
  const style = (markup: string, text: string) => new RegExp(`<span style="([^"]*)">${text}</span>`).exec(markup)?.[1]
  assert.ok(style(whole, 'skillsDirectory'), 'the declaration colors the property name')
  assert.equal(style(inContext, 'skillsDirectory'), style(whole, 'skillsDirectory'), 'the excerpt keeps the property color')

  const stale = highlighter.fragment(excerpt, 'typescript', [], [
    { start: 0, end: excerpt.length, offset: start + 1, context: { text: file, language: 'typescript' } },
  ])
  assert.equal(stale, highlighter.fragment(excerpt, 'typescript', [], []), 'mismatched characters fall back to the excerpt itself')
})
