import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entryRestoration, parseEntry, withEntry, type ReaderEntry } from '../src/reader/navigation-entry.ts'

const context = { page: 'types/Session.SessionOptions.html', visible: 'v1', inspection: 'i1' }
const entry: ReaderEntry = {
  context,
  declarations: [
    { name: 'Session.SessionOptions', level: 2 },
    { name: 'Session.ScriptedStep', level: 1 },
    { name: 'Session.SandboxExecution', level: 0 },
  ],
  anchor: { id: 'supporting-ScriptedStep', offset: 0, top: 63.75 },
  focus: 'control:session-sessionoptions:-1',
}
const present = new Set(['Session.SessionOptions', 'Session.ScriptedStep', 'Session.SandboxExecution'])

test('a returning document restores the levels, reading block and focus its entry recorded', () => {
  // The entry survives history serialization and keeps other state.
  const state = structuredClone(withEntry({ other: 1 }, entry))
  assert.equal(state['other'], 1)
  assert.deepEqual(entryRestoration(state, context, present), {
    levels: [
      { name: 'Session.SessionOptions', level: 2 },
      { name: 'Session.ScriptedStep', level: 1 },
    ],
    anchor: entry.anchor,
    focus: entry.focus,
    inspection: undefined,
    changed: false,
  })
})

test('changed sources still restore levels, and say the page is newer than the entry', () => {
  const restoration = entryRestoration(withEntry(null, entry), { ...context, inspection: 'i2' }, present)
  assert.equal(restoration?.changed, true)
  assert.equal(restoration?.levels.length, 2)
})

test('an entry for another page, or for definitions no longer present, restores nothing it cannot', () => {
  assert.equal(entryRestoration(withEntry(null, entry), { ...context, page: 'types/Session.HarnessSession.html' }, present), undefined)
  const restoration = entryRestoration(withEntry(null, entry), context, new Set(['Session.SessionOptions']))
  assert.deepEqual(restoration?.levels, [{ name: 'Session.SessionOptions', level: 2 }])
  assert.equal(entryRestoration(null, context, present), undefined, 'a first visit has no entry')
  assert.equal(entryRestoration({ reader: { context, declarations: [{ name: 'x', level: '2' }] } }, context, present), undefined)
  assert.equal(parseEntry({ context: { page: 1 } }), undefined, 'unrecognized history state is ignored')
})

test('an older inspection entry restores its offset only while the displayed source is unchanged', () => {
  const context = { page: 'files/a.ts.html', visible: 'v', inspection: 'none' }
  const state = withEntry(undefined, { context, declarations: [], anchor: undefined, focus: 'inspector', inspection: { file: 'a.ts', at: 12, level: 2 } })
  assert.deepEqual(entryRestoration(state, context, new Set())?.inspection, { file: 'a.ts', at: 12, level: 2 })
  assert.equal(entryRestoration(state, { ...context, visible: 'edited' }, new Set())?.inspection, undefined)
  const broken = withEntry(undefined, { context, declarations: [], anchor: undefined, focus: undefined, inspection: { file: 'a.ts', at: 1.5, level: 2 } })
  assert.equal(entryRestoration(broken, context, new Set())?.inspection, undefined, 'a malformed inspection is ignored')
})

test('the selected source occurrence survives history serialization without storing a type answer', () => {
  const occurrence = { text: 'call(value)', start: 5, end: 10 }
  const inspection = { file: 'a.ts', at: 5, level: 2, occurrence }
  const state = withEntry(undefined, { context, declarations: [], anchor: undefined, focus: 'inspector', inspection })
  assert.deepEqual(entryRestoration(JSON.parse(JSON.stringify(state)), { ...context, visible: 'edited' }, new Set())?.inspection, inspection)
  const invalid = { ...state, reader: { ...(state['reader'] as object), inspection: { ...inspection, occurrence: { ...occurrence, end: 50 } } } }
  assert.equal(parseEntry(invalid['reader'])?.inspection, undefined)
})
