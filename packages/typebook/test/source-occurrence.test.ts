import assert from 'node:assert/strict'
import { test } from 'node:test'
import fc from 'fast-check'
import { mapOccurrence } from '../src/reader/source-occurrence.ts'

function selected(text: string, name: string) {
  const start = text.indexOf(name)
  assert.ok(start >= 0)
  return { text, start, end: start + name.length }
}

test('a name follows insertion above it even when the insertion shares its leading text', () => {
  const before = 'export function first() {}\n'
  const after = 'export function other() {}\n' + before
  assert.deepEqual(mapOccurrence(selected(before, 'first'), after), selected(after, 'first'))
})

test('a name before an edit stays in place, and offsets count UTF-16 code units', () => {
  const before = 'const emoji = "😀";\nuse(author)\nold ending'
  const after = before.replace('old ending', 'new ending')
  assert.deepEqual(mapOccurrence(selected(before, 'author'), after), selected(after, 'author'))
  assert.deepEqual(mapOccurrence(selected(before, 'author'), before), selected(before, 'author'))
})

test('touching the occurrence, deleting it, and ambiguous repeated text provide no successor', () => {
  for (const after of ['use(writer)', 'use()']) {
    assert.equal(mapOccurrence(selected('use(author)', 'author'), after), undefined)
  }
  assert.equal(mapOccurrence({ text: 'a a', start: 0, end: 1 }, 'a a a'), undefined)
  assert.equal(mapOccurrence({ text: 'a a', start: 2, end: 3 }, 'a a a'), undefined)
})


test('adding or removing identical statements cannot choose which occurrence survived', () => {
  fc.assert(fc.property(fc.constantFrom('author', 'entry', 'a', 'Ω'), fc.integer({ min: 2, max: 8 }), (name, count) => {
    const prefix = 'const head = 0\n'
    const suffix = 'const tail = 0\n'
    const statement = `use(${name})\n`
    const before = prefix + statement.repeat(count) + suffix
    for (const changedCount of [count - 1, count + 1]) {
      const after = prefix + statement.repeat(changedCount) + suffix
      // Any one of the identical statements could have been removed or added.
      // Text alone cannot establish the identity of any selected occurrence.
      for (let occurrence = 0; occurrence < count; occurrence++) {
        const start = prefix.length + statement.length * occurrence + 'use('.length
        assert.equal(mapOccurrence({ text: before, start, end: start + name.length }, after), undefined)
      }
      assert.deepEqual(mapOccurrence(selected(before, 'head'), after), selected(after, 'head'))
      assert.deepEqual(mapOccurrence(selected(before, 'tail'), after), selected(after, 'tail'))
    }
  }))
})
