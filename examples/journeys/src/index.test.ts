import assert from 'node:assert/strict'
import { test } from 'node:test'
import { greet } from './index.ts'

test('a greeting is casual unless asked otherwise', () => {
  assert.equal(greet('Ada'), 'Hi Ada!')
})

test('a formal greeting ends with a full stop', () => {
  assert.equal(greet('Ada', 'formal'), 'Good day, Ada.')
})
