import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byteRange } from '../src/development-reader.ts'

test('byte ranges: explicit, open, suffix, and those no byte of the file satisfies', () => {
  assert.equal(byteRange(undefined, 100), undefined)
  assert.equal(byteRange('bytes=0-1,5-6', 100), undefined, 'several ranges: the whole file')
  assert.deepEqual(byteRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(byteRange('bytes=90-200', 100), { start: 90, end: 99 }, 'an end past the file is clamped')
  assert.deepEqual(byteRange('bytes=50-', 100), { start: 50, end: 99 })
  assert.deepEqual(byteRange('bytes=-10', 100), { start: 90, end: 99 })
  assert.deepEqual(byteRange('bytes=-500', 100), { start: 0, end: 99 }, 'a suffix longer than the file is the whole file')
  assert.equal(byteRange('bytes=100-', 100), 'unsatisfiable')
  assert.equal(byteRange('bytes=9-5', 100), 'unsatisfiable')
  assert.equal(byteRange('bytes=-0', 100), 'unsatisfiable')
  assert.equal(byteRange('bytes=-10', 0), 'unsatisfiable')
})
