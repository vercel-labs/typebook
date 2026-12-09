import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pairReplacements, proseWords, sequenceChanges } from '../src/changes.ts'
import { proseBlocks } from '../src/reading.ts'

test('sequenceChanges, proseWords, and pairReplacements preserve inline Markdown tokens', () => {
  const words = proseWords('Run `pnpm test` and **verify** [docs](https://typebook.invalid).')
  assert.ok(words.includes('`pnpm test`'))
  assert.ok(words.includes('**verify**'))
  assert.ok(words.includes('[docs](https://typebook.invalid)'))

  const diff = pairReplacements(
    sequenceChanges(['a', 'old', 'b'], ['a', 'new', 'b'], (s) => s),
  )
  assert.deepEqual(diff, [
    { kind: 'same', value: 'a' },
    { kind: 'removed', value: 'old' },
    { kind: 'added', value: 'new' },
    { kind: 'same', value: 'b' },
  ])
})

test('proseBlocks splits headings, lists, JSON payloads, and fenced code without Prettier or Shiki', () => {
  const blocks = proseBlocks(
    [
      '## Run checks',
      '',
      '- First item',
      '- Second item',
      '',
      '```ts',
      'export const ok = true',
      '```',
      '',
      '```json',
      '{"passed": 4}',
      '```',
    ].join('\n'),
  )
  assert.deepEqual(blocks, [
    { kind: 'heading', level: 5, text: 'Run checks' },
    {
      kind: 'list',
      ordered: false,
      items: [
        { text: 'First item', value: null },
        { text: 'Second item', value: null },
      ],
    },
    {
      kind: 'source',
      text: 'export const ok = true\n',
      label: 'ts',
      sourceKind: 'typescript',
    },
    { kind: 'json', text: '{"passed": 4}\n' },
  ])
})
