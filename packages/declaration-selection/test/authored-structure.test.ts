/**
 * Generated files, checked against what they were generated from.
 *
 * Each test builds a small module as data (`support/authored.ts`), prints it,
 * and has the native parser read the text. The expected declarations, paths
 * and offsets come from the printer's own record of what it wrote.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSelector, selectDeclaration, type SelectorSegment } from '../src/index.ts'
import { authoredModule } from './support/arbitraries.ts'
import { indexedTargets, printModule, targetsByPath } from './support/authored.ts'
import { assertResult, expectedResult, spell, type Spelling } from './support/expected.ts'
import { useNativeParser } from './support/native.ts'
import { againstSource, assertProperty, fc } from './support/property.ts'

const parser = useNativeParser()
const file = 'generated.ts'
const spelling = fc.constantFrom<Spelling>('bare', 'json', 'escaped')

/**
 * Establishes: the index holds every declaration the file was written with and
 * no others, each under the names it was written inside, with its kind, its
 * name token and its extent at the exact UTF-16 offsets the printer wrote
 * them. This is where a returned `{ name }`, a call argument nobody names, or a
 * literal behind a function would show up as an extra entry.
 *
 * Does not establish anything about constructs the model cannot print:
 * decorators, enums, overloads, imports and JSX are covered by specimens.
 */
test('property: an index holds exactly the declarations a file was written with', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(authoredModule, async (module) => {
      const printed = printModule(module)
      const index = await parser.index(printed.text, file)
      await againstSource(printed.text, () => {
        assert.equal(index.syntaxErrors, undefined, 'the generated file parses cleanly')
        assert.deepEqual(indexedTargets(index), printed.targets)
      })
    }),
    { runs: 300 },
  )
})

/**
 * Establishes: for every path the file was written with, a selector spelled
 * any allowed way selects the one declaration at that path, with ranges and
 * line positions computed here from the text; or, when several declarations
 * share the path, reports all of them and selects none. It also establishes
 * that the index needs nothing from the syntax tree: every selection is made
 * after the lease is released, and again from a JSON copy of the index.
 */
test('property: every authored path selects its declaration, or lists the declarations that share it', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(authoredModule, spelling, async (module, style) => {
      const printed = printModule(module)
      const index = await parser.index(printed.text, file)
      assert.equal(parser.leases.released, parser.leases.created, 'the tree was released before any selection')
      const copy = JSON.parse(JSON.stringify(index))
      await againstSource(printed.text, () => {
        assert.deepStrictEqual(copy, index, 'the index is plain data')
        for (const { path, targets } of targetsByPath(printed.targets)) {
          const expected = expectedResult(printed.text, file, targets)
          assertResult(selectDeclaration(index, spell(path, style)), path, expected)
          assertResult(selectDeclaration(index, path), path, expected)
          assertResult(selectDeclaration(copy, path), path, expected)
        }
      })
    }),
    { runs: 300 },
  )
})

const nowhere: SelectorSegment = { kind: 'ordinary', text: 'nowhere' }

/**
 * Establishes: a name that was not written inside the declarations a path
 * reaches is reported missing at that step, with the names that are written
 * there; nothing is selected by falling back to some other declaration.
 */
test('property: a name written nowhere inside a path is reported missing at that step', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(authoredModule, fc.nat(), async (module, pick) => {
      const printed = printModule(module)
      const index = await parser.index(printed.text, file)
      const groups = targetsByPath(printed.targets)
      // Sometimes the missing name is the first one.
      const within = groups[pick % (groups.length + 1)]?.path ?? []
      const sameSegments = (a: readonly SelectorSegment[], b: readonly SelectorSegment[]): boolean => JSON.stringify(a) === JSON.stringify(b)
      const writtenThere = printed.targets.filter((target) => sameSegments(target.path.slice(0, -1), within)).map((target) => JSON.stringify(target.path.at(-1)))
      const reached = printed.targets.filter((target) => sameSegments(target.path, within))
      await againstSource(printed.text, () => {
        const result = selectDeclaration(index, [...within, nowhere])
        assert.ok(!result.ok && result.reason === 'missing', `expected a missing name, got ${JSON.stringify(result)}`)
        assert.equal(result.segment, within.length)
        assert.equal(result.name, 'nowhere')
        assert.deepEqual(result.within === undefined ? [] : segmentsOf(result.within), within)
        // The package writes each available name as a one-name selector; the selector tests establish that reading one is sound.
        assert.deepEqual(new Set(result.available.map((name) => JSON.stringify(segmentsOf(name)[0]))), new Set(writtenThere))
        assert.deepEqual(result.suggestions, [])
        assert.deepEqual(
          result.typeReferences.map((reference) => reference.typeName),
          reached.flatMap((target) => (target.typeReference === undefined ? [] : [target.typeReference])),
        )
      })
    }),
    { runs: 200 },
  )
})

function segmentsOf(selector: string): readonly SelectorSegment[] {
  const parsed = parseSelector(selector)
  assert.ok(parsed.ok, `${JSON.stringify(selector)} is a selector`)
  return parsed.segments
}
