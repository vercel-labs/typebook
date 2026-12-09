import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  collectionLabel,
  collectionPreviews,
  inlineParts,
  jsonCopyText,
  nonJsonValueLabel,
  readableStringParts,
  stringCanGroup,
} from '../src/presentation.ts'
import { structuredString } from '../src/structured-string.ts'

test('structuredString parses only complete object or array documents within bounds', () => {
  assert.deepEqual(structuredString('{"a": 1}'), { a: 1 })
  assert.deepEqual(structuredString('  [1, 2]  '), [1, 2])
  assert.equal(structuredString('"hello"'), null)
  assert.equal(structuredString('123'), null)
  assert.equal(structuredString('{not json'), null)
  assert.equal(structuredString('[' + '1,'.repeat(300_000) + '1]'), null)
})

test('inlineParts formats compact primitives and bounded collections', () => {
  assert.deepEqual(
    inlineParts({ ok: true, count: 2 }),
    [
      { text: '{ ', kind: 'punctuation' },
      { text: 'ok: ', kind: 'key' },
      { text: 'true', kind: 'boolean' },
      { text: ', ', kind: 'punctuation' },
      { text: 'count: ', kind: 'key' },
      { text: '2', kind: 'number' },
      { text: ' }', kind: 'punctuation' },
    ],
  )
  assert.equal(
    inlineParts({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 }),
    null,
  )
})

test('readableStringParts and stringCanGroup project control characters cleanly', () => {
  assert.equal(stringCanGroup('hello'), true)
  assert.equal(stringCanGroup('{"nested": true}'), false)
  assert.equal(stringCanGroup('line\nbreak'), false)

  assert.deepEqual(readableStringParts('a\r\nb\u001bc'), [
    { kind: 'text', text: 'a' },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'b' },
    { kind: 'control', text: 'ESC', original: '\u001b' },
    { kind: 'text', text: 'c' },
  ])
})

test('collectionLabel, collectionPreviews, nonJsonValueLabel, and jsonCopyText preserve fidelity', () => {
  assert.equal(collectionLabel([1]), '[ 1 item ]')
  assert.equal(collectionLabel([1, 2]), '[ 2 items ]')
  assert.equal(collectionLabel({ a: 1 }), '{ 1 field }')
  assert.deepEqual(collectionPreviews({ a: 1, b: 2 }), ['{ a, b }', '{ a, … }'])
  assert.equal(nonJsonValueLabel(42n), '42n · bigint')
  assert.equal(jsonCopyText({ a: 1, b: [true, null] }), '{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}')
  const circular: Record<string, unknown> = {}
  circular['self'] = circular
  assert.equal(jsonCopyText(circular), null)
})
