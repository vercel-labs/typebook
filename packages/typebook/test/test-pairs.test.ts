// Which tests Files shows as views of their source, by the original reader's rule (files/test-pairs.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testPairs } from '../src/test-pairs.ts'

test('a test beside exactly one implementation of its stem is a view of it, whatever the extensions', () => {
  const pairs = testPairs(['project/viewer-targets.ts', 'project/viewer-targets.test.mjs', 'project/branding.test.mjs'])
  assert.equal(pairs.sourceFor('project/viewer-targets.test.mjs'), 'project/viewer-targets.ts')
  assert.equal(pairs.isPairedTest('project/viewer-targets.test.mjs'), true)
  assert.deepEqual(pairs.viewsFor('project/viewer-targets.ts'), [
    { file: 'project/viewer-targets.ts', label: 'Source' },
    { file: 'project/viewer-targets.test.mjs', label: 'Tests' },
  ])
  assert.deepEqual(pairs.viewsFor('project/viewer-targets.test.mjs'), pairs.viewsFor('project/viewer-targets.ts'), 'both pages show the same tabs')
  // No implementation: the test stands on its own.
  assert.equal(pairs.isPairedTest('project/branding.test.mjs'), false)
  assert.equal(pairs.sourceFor('project/branding.test.mjs'), 'project/branding.test.mjs')
  assert.deepEqual(pairs.viewsFor('project/branding.test.mjs'), [])
})

test('several tests of one source each have a tab, named by their suffix', () => {
  const pairs = testPairs(['src/a.ts', 'src/a.test.ts', 'src/a.spec.tsx'])
  assert.deepEqual(
    pairs.viewsFor('src/a.spec.tsx').map((view) => view.label),
    ['Source', 'Tests (.test.ts)', 'Tests (.spec.tsx)'],
  )
})

test('ambiguity, other directories, declarations and non-scripts are never paired', () => {
  const pairs = testPairs([
    // Two implementations of the stem: which one the test covers is not known.
    'src/b.ts',
    'src/b.tsx',
    'src/b.test.ts',
    // The implementation is in another directory, as with __tests__.
    'src/c.ts',
    'src/__tests__/c.test.ts',
    // A declaration file is no implementation.
    'src/d.d.ts',
    'src/d.test.ts',
    // Only scripts are tests.
    'docs/e.md',
    'docs/e.test.md',
  ])
  for (const file of ['src/b.test.ts', 'src/__tests__/c.test.ts', 'src/d.test.ts', 'docs/e.test.md'])
    assert.equal(pairs.isPairedTest(file), false, file)
  for (const file of ['src/b.ts', 'src/c.ts', 'src/d.d.ts']) assert.deepEqual(pairs.viewsFor(file), [], file)
})
