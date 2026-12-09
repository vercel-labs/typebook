import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Definition } from '../src/declarations.ts'
import { readFileSync } from 'node:fs'
import { comparable } from '../src/display-text.ts'
import { expansionViews, hasExpansion, returnType, type VerbosityDisplay, type VerbosityDisplays } from '../src/expansion.ts'
import type { HoverBudget } from '../src/hover-budget.ts'
import { hasElisions } from '../src/inspection.ts'

const compact = 'openComposedSession(\n  options: SessionOptions\n): Promise<HarnessSession>'
// A function's signature, as the definition a reader expands (`definitions`).
const model: Definition = {
  address: 'Session.openComposedSession',
  name: 'openComposedSession',
  signature: {
    text: compact,
    links: [
      {
        start: compact.indexOf('SessionOptions'),
        end: compact.indexOf('SessionOptions') + 14,
        target: { kind: 'declaration', name: 'Session.SessionOptions' },
      },
    ],
    origins: [{ start: 0, end: compact.length, context: 0, offset: 7 }],
  },
  returnType: { start: compact.indexOf('Promise'), end: compact.length },
}

test('the return type is found by tokens, not by the first parenthesis', () => {
  assert.equal(
    returnType('function f<T extends Map<string, () => void>>(a: (x: string) => void, b: "(" ): Promise<{\n    readonly x: () => void;\n}>', 'f'),
    'Promise<{\n    readonly x: () => void;\n}>',
  )
  assert.equal(returnType('(method) Session.close(): Promise<void>', 'close'), 'Promise<void>')
  assert.equal(returnType('(method) Store<Model.readable>.read?(key: string): Entry', 'read'), 'Entry')
  assert.equal(returnType('(method) Store<Model.readable>.forget(key: string): Entry', 'read'), undefined)
  assert.equal(returnType('const f: () => void', 'f'), undefined)
})

test('each level asks the compiler for one more verbosity, and only when a reader goes there', async () => {
  const displays: Record<number, VerbosityDisplay> = {
    // Level 0 names the return type as the author did: not a new view.
    0: { verbosity: 0, text: 'function openComposedSession(options: SessionOptions): Promise<HarnessSession>', canIncrease: true, elided: false },
    1: {
      verbosity: 1,
      text: 'function openComposedSession(options: SessionOptions): Promise<{\n    readonly close: () => Promise<void>;\n}>',
      canIncrease: true,
      elided: false,
    },
    2: {
      verbosity: 2,
      text: 'function openComposedSession(options: SessionOptions): Promise<{\n    readonly close: () => Promise<void>;\n}>',
      canIncrease: true,
      elided: false,
    },
    3: { verbosity: 3, text: 'function openComposedSession(options: { a: string; }): Promise<{ a: 1 }>', canIncrease: false, elided: false },
  }
  const asked: string[] = []
  const display = async (verbosity: number, budget: HoverBudget) => {
    asked.push(`${verbosity}@${budget}`)
    return displays[verbosity] ?? { verbosity, text: undefined, canIncrease: false, elided: false }
  }
  const [first] = (await expansionViews(model, 1, display)).views
  assert.deepEqual(
    asked,
    ['0@compact', '1@complete', '2@compact', '3@compact'],
    'level 0 is asked first, compact, and skipped because it reads as authored; the level shown at the complete budget; what follows it from compact displays, until one says more',
  )
  assert.equal(first?.fragment.text, 'openComposedSession(\n  options: SessionOptions\n): Promise<{\n  readonly close: () => Promise<void>\n}>')
  assert.deepEqual(first?.fragment.links, model.signature.links, 'the authored invocation keeps its links')
  const returnStart = compact.indexOf('Promise')
  assert.deepEqual(
    first?.fragment.origins,
    [{ start: 0, end: returnStart, context: 0, offset: 7 }],
    'the authored invocation keeps its highlighting context; the compiler text has none',
  )
  assert.equal(first?.next, true)

  asked.length = 0
  const { views, limit } = await expansionViews(model, 8, display)
  assert.deepEqual(asked, ['0@compact', '1@complete', '2@complete', '3@complete', '4@compact'], 'an identical level is skipped rather than shown twice')
  assert.equal(views.length, 2)
  assert.equal(views.at(-1)?.next, false)
  assert.equal(limit, null, 'the level past the deepest shown has nothing: no depth bound is reported')
})

/**
 * Native TypeScript 7.1 beta's actual answers for three type aliases, recorded by
 * `scripts/probe-alias-hovers.ts` (.local/reader/S06/alias-hovers.json, Nov 2).
 * Native sends `canIncreaseVerbosity` only when it is true.
 */
const recorded = (() => {
  const file = new URL('./fixtures/alias-hovers.json', import.meta.url)
  return JSON.parse(readFileSync(file, 'utf8')) as {
    readonly declarations: readonly {
      readonly qualifiedName: string
      readonly authored: string
      readonly levels: readonly { readonly verbosity: number; readonly display: string; readonly canIncreaseVerbosity?: boolean }[]
    }[]
  }
})()

function aliasModel(name: string): { model: Definition; display: VerbosityDisplays } {
  const entry = recorded.declarations.find((declaration) => declaration.qualifiedName === name)
  assert.ok(entry, name)
  const text = entry.authored
  return {
    model: { address: name, name: name.split('.')[1]!, signature: { text, links: [], origins: [] }, returnType: undefined },
    display: async (verbosity) => {
      // Recorded to verbosity 3, the deepest the reader shows.
      const level = entry.levels[verbosity]
      if (!level) return { verbosity, text: undefined, canIncrease: false, elided: false }
      // Recorded at the compact budget; none of these displays is elided there, so each is its complete display.
      return { verbosity, text: level.display, canIncrease: level.canIncreaseVerbosity === true, elided: hasElisions(level.display, 'compact') }
    },
  }
}

test('a type alias reads native level 0, then each deeper distinct level (SessionOptions)', async () => {
  const { model: options, display } = aliasModel('Session.SessionOptions')
  const { views } = await expansionViews(options, 8, display)
  assert.equal(views.length, 2, 'level 0 names the member types; level 1 resolves them')
  assert.match(views[0]!.fragment.text, /readonly behavior: ProductBehaviorId/)
  assert.equal(views[0]!.next, true)
  assert.match(views[1]!.fragment.text, /readonly behavior: "minimal-v0" \| "v0" \| "vanilla-pi"/)
  assert.equal(views[1]!.next, false)
})

test('a complete native level 0 that says more than the authored text is a reading view (SandboxExecution)', async () => {
  // Native says level 0 cannot increase, and it resolves what the author wrote: `Readonly<z.infer<typeof sandboxExecutionSchema>>`.
  const { model: execution, display } = aliasModel('Session.SandboxExecution')
  assert.equal(await hasExpansion(execution, display), true, 'it offers its native view')
  const { views } = await expansionViews(execution, 8, display)
  assert.equal(views.length, 1, 'it has one further view')
  assert.equal(views[0]!.next, false, 'and nothing beyond it')
  assert.match(views[0]!.fragment.text, /readonly previewPort: number/)
})

test('a native level 0 that lays the authored text out again is no reading view (ScriptedStep)', async () => {
  // The author wrote a union over lines, each member after a `|` and its members without `;`.
  // Native writes the same two members on one line, with `;`: nothing a reader has not read.
  const { model: step, display } = aliasModel('Session.ScriptedStep')
  assert.equal(await hasExpansion(step, display), false)
  assert.deepEqual(await expansionViews(step, 8, display), { views: [], limit: null })
})

test('a definition whose every native level reads as authored offers no expansion', async () => {
  const text = 'type Name = string'
  const alias: Definition = { ...model, signature: { text, links: [], origins: [] }, returnType: undefined }
  const asked: number[] = []
  assert.equal(await hasExpansion(alias, async (verbosity) => (asked.push(verbosity), { verbosity, text, canIncrease: false, elided: false })), false)
  assert.deepEqual(asked, [0, 1, 2, 3], 'each level the reader shows is asked once, and no deeper: that the compiler says level 0 cannot increase settles nothing')
})

test("an interface's bare level-0 header is not offered as more detail", async () => {
  const text = "interface HostedHarness {\n  readonly name: Harness['name']\n}"
  const hosted: Definition = { ...model, signature: { text, links: [], origins: [] }, returnType: undefined }
  // Native TypeScript 7.1 beta's answers (.local/reader/S06/control-hovers.json), shortened.
  const displays = ['interface HostedHarness', 'interface HostedHarness {\n    readonly name: string;\n}']
  const { views } = await expansionViews(hosted, 8, async (verbosity) => ({ verbosity, text: displays[Math.min(verbosity, 1)], canIncrease: verbosity < 1, elided: false }))
  assert.deepEqual(views.map((view) => view.fragment.text), ['interface HostedHarness {\n  readonly name: string\n}'])
})

/**
 * A display as the native compiler answers it at each budget, by verbosity: the
 * compact (12 000) display is elided past level 0 for a large type, and the
 * complete (192 000) display is elided again where even that is not enough, as
 * for a large Zod schema like conversationConfiguration (raw-hover.json, budget.json).
 */
function budgeted(table: Record<string, { text: string; canIncrease: boolean } | undefined>) {
  const asked: string[] = []
  const display: VerbosityDisplays = async (verbosity, budget) => {
    asked.push(`${verbosity}@${budget}`)
    const entry = table[`${verbosity}@${budget}`]
    // As the site's display cache keeps it: an elided complete-budget display has no text.
    const elided = entry !== undefined && hasElisions(entry.text, budget)
    return { verbosity, text: elided && budget === 'complete' ? undefined : entry?.text, canIncrease: entry?.canIncrease ?? false, elided }
  }
  return { asked, display }
}

const typeModel = (text: string): Definition => ({ ...model, signature: { text, links: [], origins: [] }, returnType: undefined })

test('an API view is never an elided display: deeper levels are complete at the complete budget, or the views end with a size bound', async () => {
  const shape = budgeted({
    '0@compact': { text: 'type Configuration = {\n    format: Format;\n}', canIncrease: true },
    '1@complete': { text: 'type Configuration = {\n    format: {\n        a: string;\n        ... 40 more ...;\n    };\n}', canIncrease: true },
  })
  const { views, limit } = await expansionViews(typeModel('type Configuration = Readonly<{ format: Format }>'), 8, shape.display)
  assert.deepEqual(views.map((view) => [view.fragment.text, view.next, view.limit]), [['type Configuration = {\n  format: Format\n}', false, 'size']], 'the complete level 0 stays; the elided level 1 is not offered')
  assert.equal(limit, 'size')
  assert.deepEqual(shape.asked, ['0@compact', '1@complete'], 'level 1 is never asked at the compact budget')
})

test('an elided compact level 0 is asked again at the complete budget, and a level that completes there is offered', async () => {
  const shape = budgeted({
    '0@compact': { text: 'type Wide = {\n    a: A;\n    ... 30 more ...;\n}', canIncrease: true },
    '0@complete': { text: 'type Wide = {\n    a: A;\n    b: B;\n}', canIncrease: true },
    '1@complete': { text: 'type Wide = {\n    a: { x: X };\n    b: B;\n}', canIncrease: false },
  })
  const { views, limit } = await expansionViews(typeModel('type Wide = Readonly<Members>'), 8, shape.display)
  assert.deepEqual(views.map((view) => view.fragment.text), ['type Wide = {\n  a: A\n  b: B\n}', 'type Wide = {\n  a: { x: X }\n  b: B\n}'])
  assert.equal(limit, null)
  assert.deepEqual(shape.asked, ['0@compact', '0@complete', '1@complete', '2@complete'], 'the compiler has no display at level 2, which ends the levels')
})

test('building a page asks only compact displays; an elided one offers expansion, which then answers what fits', async () => {
  // Whether to offer expansion is settled from compact displays alone: a page never asks a complete view.
  const wide = budgeted({ '0@compact': { text: 'type Wide = { a: A; ... 30 more ... }', canIncrease: true } })
  assert.equal(await hasExpansion(typeModel('type Wide = Members'), wide.display), true, 'an elided display may hold a view: only expanding can tell')
  assert.deepEqual(wide.asked, ['0@compact'])
  const authored = budgeted({ '0@compact': { text: 'type Same = A', canIncrease: true }, '1@compact': { text: 'type Same = { a: A; ... 3 more ... }', canIncrease: true } })
  assert.equal(await hasExpansion(typeModel('type Same = A'), authored.display), true)
  assert.deepEqual(authored.asked, ['0@compact', '1@compact'], 'deeper compact displays are asked only while each so far reads as authored')

  // Expanding asks the complete view; one still incomplete there gives no view, and says why.
  const huge = budgeted({ '0@compact': { text: 'type Huge = { a: A; ... 99 more ... }', canIncrease: true }, '0@complete': { text: 'type Huge = { a: A; ... 9 more ... }', canIncrease: true } })
  assert.equal(await hasExpansion(typeModel('type Huge = Members'), huge.display), true)
  assert.deepEqual(huge.asked, ['0@compact'])
  assert.deepEqual(await expansionViews(typeModel('type Huge = Members'), 8, huge.display), { views: [], limit: 'size' })
  assert.deepEqual(huge.asked, ['0@compact', '0@compact', '0@complete'])
})

test('a deep definition ends at the depth bound; asking for one view asks only what it needs', async () => {

  const deep = budgeted({
    '0@compact': { text: 'type Deep = D0', canIncrease: true },
    '1@complete': { text: 'type Deep = D1', canIncrease: true },
    '2@complete': { text: 'type Deep = D2', canIncrease: true },
    '3@complete': { text: 'type Deep = D3', canIncrease: true },
    '4@compact': { text: 'type Deep = D4', canIncrease: true },
  })
  const all = await expansionViews(typeModel('type Deep = Authored'), 8, deep.display)
  assert.deepEqual(all.views.map((view) => [view.fragment.text, view.limit]), [['type Deep = D0', null], ['type Deep = D1', null], ['type Deep = D2', null], ['type Deep = D3', 'depth']])
  assert.equal(all.limit, 'depth')
  assert.deepEqual(deep.asked.slice(-2), ['3@complete', '4@compact'], 'the level past the deepest shown is the evidence: asked compact, and never a view')
  // Asking for one view asks what one needs and the compact display that says another follows, and does not yet know the bound.
  const one = budgeted({ '0@compact': { text: 'type Deep = D0', canIncrease: true }, '1@compact': { text: 'type Deep = D1', canIncrease: true } })
  const first = await expansionViews(typeModel('type Deep = Authored'), 1, one.display)
  assert.deepEqual([first.views[0]?.next, first.views[0]?.limit, first.limit], [true, null, null])
  assert.deepEqual(one.asked, ['0@compact', '1@compact'])
})

/**
 * Native TypeScript 7.1 beta's answers for the Receipt specimen, verbosity 0 to 4 at the compact
 * budget, none of them cut. `canIncreaseVerbosity` is as native sent it, and is wrong at
 * `trace`'s level 0, `openEnvelope`'s level 1 and `openDispatch`'s level 3: the next level differs.
 */
const receipts = JSON.parse(readFileSync(new URL('./fixtures/receipt-hovers.json', import.meta.url), 'utf8')) as {
  readonly definitions: readonly {
    readonly address: string
    readonly authored: string
    readonly returnType: { readonly start: number; readonly end: number }
    readonly levels: readonly { readonly verbosity: number; readonly display: string; readonly canIncreaseVerbosity?: boolean }[]
  }[]
}

function receiptModel(address: string) {
  const entry = receipts.definitions.find((definition) => definition.address === address)
  assert.ok(entry, address)
  const asked: string[] = []
  const definition: Definition = { address, name: address.split(/[.:]/)[1]!, signature: { text: entry.authored, links: [], origins: [] }, returnType: entry.returnType }
  const display: VerbosityDisplays = async (verbosity, budget) => {
    asked.push(`${verbosity}@${budget}`)
    const level = entry.levels[verbosity]!
    return { verbosity, text: level.display, canIncrease: level.canIncreaseVerbosity === true, elided: hasElisions(level.display, budget) }
  }
  return { definition, display, asked, flags: entry.levels.map((level) => level.canIncreaseVerbosity === true) }
}

test("trace's second overload is offered and expands although native says its level 0 cannot increase", async () => {
  const trace = receiptModel('index.trace:2')
  assert.equal(trace.flags[0], false, 'the answer that hid the control')
  assert.equal(await hasExpansion(trace.definition, trace.display), true)
  assert.deepEqual(trace.asked, ['0@compact', '1@compact'], 'settled by the first level that says more, from compact displays')

  trace.asked.length = 0
  const { views } = await expansionViews(trace.definition, 1, trace.display)
  assert.equal(
    views[0]?.fragment.text,
    'trace(ids: readonly string[]): readonly Readonly<{\n  parcel: {\n    readonly id: string\n    readonly destination: Address\n  }\n  signedBy: string\n}>[]',
    'its own invocation, and the receipt it returns unfolded',
  )
  assert.equal(views[0]?.next, true)
  assert.deepEqual(trace.asked, ['0@compact', '1@complete', '2@compact'], 'only the level shown is asked complete')

  const all = await expansionViews(trace.definition, 8, trace.display)
  assert.equal(all.views.length, 3)
  assert.ok(all.views.every((view) => view.fragment.text.startsWith('trace(ids: readonly string[]): readonly ')))
  assert.equal(all.limit, 'depth', 'level 4 unfolds Region, which the reader does not show')
})

test('a wrong no after level 0 does not end the levels (openEnvelope), and one at the deepest level shown still reports the depth bound (openDispatch)', async () => {
  const envelope = receiptModel('index.openEnvelope')
  assert.deepEqual(envelope.flags.slice(0, 3), [true, false, true], 'native says level 1 cannot increase, and level 2 unfolds Receipt')
  const opened = await expansionViews(envelope.definition, 8, envelope.display)
  assert.equal(opened.views.length, 3)
  assert.match(opened.views[0]!.fragment.text, /readonly receipt: Receipt\n/)
  assert.match(opened.views[1]!.fragment.text, /signedBy: string/)

  const dispatch = receiptModel('more.openDispatch')
  assert.equal(dispatch.flags[3], false, 'native says the deepest level shown cannot increase')
  const dispatched = await expansionViews(dispatch.definition, 8, dispatch.display)
  assert.match(dispatched.views.at(-1)!.fragment.text, /readonly receipt: Receipt\n/, 'the last view still names Receipt')
  assert.equal(dispatched.limit, 'depth', 'level 4 unfolds it')
  assert.equal(dispatch.asked.at(-1), '4@compact')
})

test('a type inside itself is shown as native writes it, with no bound to report', async () => {
  const tree = receiptModel('index.tree')
  const body = 'function tree(): Readonly<{\n    label: string;\n    children: readonly Readonly<...>[];\n}>'
  assert.equal(await tree.display(1, 'complete').then((shown) => shown.text), body, 'the same 89 characters at every level and budget')
  assert.equal(await hasExpansion(tree.definition, tree.display), true)
  const { views, limit } = await expansionViews(tree.definition, 8, tree.display)
  assert.deepEqual(
    views.map((view) => [view.fragment.text, view.next, view.limit]),
    [['tree(): Readonly<{\n  label: string\n  children: readonly Readonly<...>[]\n}>', false, null]],
  )
  assert.equal(limit, null, 'neither too large nor past the depth shown: levels 2 to 4 say the same')
})

test('a level that spells the same type again is not offered; one that evaluates it is', async () => {
  // `'open' | 'closed'` becomes `"closed" | "open"` at level 1, and stays so.
  const respelled = receiptModel('index.statusOf')
  assert.equal(await hasExpansion(respelled.definition, respelled.display), false)
  assert.deepEqual(respelled.asked, ['0@compact', '1@compact', '2@compact', '3@compact'], 'the whole of the search a page makes')
  assert.deepEqual(await expansionViews(respelled.definition, 8, respelled.display), { views: [], limit: null })
  // `${'a' | 'b'}-x` names nothing that level 1 could unfold. Native evaluates it.
  const slug = receiptModel('index.slug')
  assert.equal(await hasExpansion(slug.definition, slug.display), true)
  assert.deepEqual((await expansionViews(slug.definition, 8, slug.display)).views.map((view) => view.fragment.text), ['slug(): "a-x" | "b-x"'])
})

test("an optional's `| undefined` is a difference the reader does not judge: the level that adds it is a view", async () => {
  // `note?: string` becomes `note?: string | undefined` at level 1. One type by default, two under `exactOptionalPropertyTypes`.
  const pick = receiptModel('more.pick')
  assert.equal(await hasExpansion(pick.definition, pick.display), true)
  const { views, limit } = await expansionViews(pick.definition, 8, pick.display)
  assert.deepEqual(views.map((view) => view.fragment.text), ['pick(id: string): {\n  readonly id: string\n  readonly note?: string | undefined\n}'])
  assert.equal(limit, null)
})

test('a level past the deepest shown that is cut is no evidence of depth', async () => {
  const wide = budgeted({
    '0@compact': { text: 'type Wide = Members', canIncrease: false },
    '1@compact': { text: 'type Wide = {\n    a: A;\n    ... 30 more ...;\n}', canIncrease: false },
    '1@complete': { text: 'type Wide = {\n    a: A;\n    b: B;\n}', canIncrease: false },
    '2@complete': { text: 'type Wide = {\n    a: A;\n    b: B;\n}', canIncrease: false },
    '3@complete': { text: 'type Wide = {\n    a: A;\n    b: B;\n}', canIncrease: false },
    '4@compact': { text: 'type Wide = {\n    a: A;\n    ... 30 more ...;\n}', canIncrease: false },
  })
  assert.equal(await hasExpansion(typeModel('type Wide = Members'), wide.display), true, 'a cut level may say more')
  assert.deepEqual(wide.asked, ['0@compact', '1@compact'])
  const { views, limit } = await expansionViews(typeModel('type Wide = Members'), 8, wide.display)
  assert.deepEqual(views.map((view) => [view.fragment.text, view.next, view.limit]), [['type Wide = {\n  a: A\n  b: B\n}', false, null]])
  assert.equal(limit, null, 'what level 4 holds is not known')
})

test('what a display is laid out in is not part of a literal it writes', async () => {
  // A template literal over lines: its indentation and its `;` are its value.
  const display = 'function banner(): `first;\n    second;\n  third` | {\n    readonly width: number;\n}'
  const banner: Definition = { ...model, name: 'banner', signature: { text: 'banner(): Banner', links: [], origins: [] }, returnType: { start: 10, end: 16 } }
  const { views } = await expansionViews(banner, 1, async (verbosity) => ({ verbosity, text: display, canIncrease: false, elided: false }))
  assert.equal(views[0]?.fragment.text, 'banner(): `first;\n    second;\n  third` | {\n  readonly width: number\n}')
})

test('two displays compare alike when they spell one type, and differ when a token or a literal does', () => {
  const alike: readonly (readonly [string, string])[] = [
    ['type T = { a: string; b: number }', 'type T = {\n    a: string,\n    b: number;\n}'],
    ['interface I {\n  a: string\n  b: number\n}', 'interface I {\n    a: string;\n    b: number;\n}'],
    ["type T = 'open' | 'closed'", 'type T = "closed" | "open"'],
    ['type T =\n  | Second\n  | First', 'type T = First | Second'],
    ["interface I {\n  mode: 'b' | 'a'\n  id: string\n}", 'interface I {\n    mode: "b" | "a";\n    id: string;\n}'],
    ['f(\n  first: A,\n  second: B,\n): C extends D\n  ? E\n  : F', 'f(first: A, second: B): C extends D ? E : F'],
    ['type T = `a b`', 'type T = "a b"'],
    ['type T = typeof import\n("./x") | ("./y")', 'type T = typeof import("./x") | ("./y")'],
  ]
  for (const [authored, display] of alike) assert.equal(comparable(authored), comparable(display), `${authored} / ${display}`)

  const different: readonly (readonly [string, string])[] = [
    ['type T = "ab"', 'type T = "a b"'],
    ['type T = "ab"', 'type T = "a;b"'],
    ['type T = "ab"', 'type T = "a,b"'],
    ['type T = "1"', 'type T = 1'],
    ['type T = `${A} ${B}`', 'type T = `${A}${B}`'],
    ['type T = () => A | B', 'type T = (() => A) | B'],
    ['type T = { a?: string }', 'type T = { a: string | undefined }'],
    ['type T = { a: string | undefined }', 'type T = { a: string }'],
    ['type T = { a?: string }', 'type T = { a?: string | undefined }'],
    ['type T = keyof\n{ a: 1 } | "b"', 'type T = keyof\n"b" | { a: 1 }'],
    ['type T = typeof import\n("./x") | ("./y")', 'type T = typeof import\n("./y") | ("./x")'],
    ['type T = { a: A; b: B }', 'type T = { a: A b: B }'],
    ['type T = keyof { a: 1; b: 2 }', 'type T = "a" | "b"'],
    ['type T = [1, 2][number]', 'type T = 1 | 2'],
    ['type T = [A, B]', 'type T = [B, A]'],
    ['type T = A & B', 'type T = A | B'],
    ['type T = { a: A; b: B }', 'type T = { a: A | B }'],
  ]
  for (const [one, other] of different) assert.notEqual(comparable(one), comparable(other), `${one} / ${other}`)
})
