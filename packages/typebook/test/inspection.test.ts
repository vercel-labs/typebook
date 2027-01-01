import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import { renderReflowLines } from '../src/code-reflow/render.ts'
import { normalizeCompilerDisplay } from '../src/display-text.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import type { HoverBudget } from '../src/hover-budget.ts'
import { hasElisions, hoverSignature, memberStart, nameInspection, parseHover, projectRelativePaths, type NameDisplay } from '../src/inspection.ts'
import { answerQuery } from '../src/reader-answers.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { inspectionNotice } from '../src/shared/type-inspector/demand-view.ts'
import { InspectionReading } from '../src/shared/type-inspector/reading-sequence.ts'

const specimen = JSON.parse(readFileSync(new URL('./fixtures/identity-hovers.json', import.meta.url), 'utf8')) as {
  readonly hovers: readonly { readonly name: string; readonly line: number; readonly verbosity: number; readonly markdown: string }[]
}
const recorded = (name: string, verbosity: number) => parseHover(specimen.hovers.find((hover) => hover.name === name && hover.verbosity === verbosity)!.markdown)!.text

/**
 * Displays as native TypeScript 7.1.0-beta wrote them for names in examples/messages, and in a
 * file of members added to a copy of it, recorded 2026-11-19 at the compact budget
 * (.local/inspector-highlighting-repair/native-member-hovers.json). `profile` is line 12 of
 * examples/messages/src/index.ts, the popup that was shown in one color.
 */
const native = {
  profile: '(property) Author.profile: {\n    readonly handle: string;\n    readonly joined: number;\n}',
  author: '(property) Message.author: Author',
  authorExpanded: '(property) Message.author: {\n    readonly name: string;\n    readonly profile: {\n        readonly handle: string;\n        readonly joined: number;\n    };\n}',
  unowned: '(property) handle: string',
  genericOwner: '(property) Box<T>.value: T',
  instantiatedOwner: '(property) Box<Author>.value: Author',
  optional: '(property) Box<Author>.optional?: number | undefined',
  quoted: "(property) Box<Author>['quoted-name']: string",
  accessor: '(accessor) Counter<Message>.size: number',
  method: '(method) Counter<Message>.add(item: Message, times?: number): Counter<Message>',
  genericMethod: '(method) Box<T>.map<U>(transform: (value: T) => U): Box<U>',
  instantiatedMethod: '(method) Box<Author>.map<string>(transform: (value: Author) => string): Box<string>',
  parameter: '(parameter) message: Message',
  enumMember: '(enum member) Tone.Formal = "formal"',
  typeParameter: '(type parameter) Item in Counter<Item>',
  local: 'const name: string',
  function: 'function describe<Kind extends string>(author: Author, kind: Kind, box: Box<Author>, counter: Counter<Message>): string',
  class: 'class Counter<Item>',
} as const

test('a display elides members only where the compiler wrote an elision', () => {
  // As native TypeScript writes them (S20 raw-hover.json, conversationConfiguration at verbosity 3).
  assert.equal(hasElisions('const c: z.ZodObject<{\n    a: string;\n    ... 40 more ...;\n    b: number;\n}>'), true)
  assert.equal(hasElisions('type U = "a" | "b" | ... 60 more ... | "z"'), true)
  assert.equal(hasElisions('type U = { a: ... (3 more ...) }'), true)
  // Where the writer stopped: `...` with nothing after it.
  assert.equal(hasElisions('const c: { a: string; b: ...'), true)
  // Among a module's exports the count closes before the ellipsis.
  assert.equal(hasElisions('module "x" {\n    export type A = string;\n    ... (253 more) ...;\n}'), true)

  assert.equal(hasElisions('function f(...args: string[]): void'), false, 'a rest parameter')
  assert.equal(hasElisions('type T = [...Head, ...Tail]'), false, 'spread in a tuple')
  assert.equal(hasElisions('const s: "... 40 more ..."'), false, 'a string literal')
  assert.equal(hasElisions("const s: 'wait...'"), false)
  assert.equal(hasElisions('type T = `${string}... 2 more ...${number}`'), false, 'a template literal type')
  assert.equal(hasElisions('type T = `${`${string}...`}x`'), false, 'nested template literal types')
  assert.equal(hasElisions('const f: (...rest: readonly unknown[]) => void'), false)
})

test('a `...` where a type would stand is a cut only in a display that fills its budget', () => {
  // Native TypeScript 7.1.0-beta, for `type Tree = Readonly<{ label: string; children: readonly Tree[] }>` returned
  // by a function: 89 characters, the same at verbosity 1 to 4 and at both budgets. The type is inside itself.
  const tree = 'function tree(): Readonly<{\n    label: string;\n    children: readonly Readonly<...>[];\n}>'
  assert.equal(hasElisions(tree, 'compact'), false)
  assert.equal(hasElisions(tree, 'complete'), false)
  assert.equal(hasElisions('type List = { head: string; tail: ... | undefined; }', 'compact'), false, 'before a union')
  assert.equal(hasElisions(tree), false, 'with no budget known, nothing says it is one')
  // The same marker in a display as long as its budget may be where the compiler ran out of length.
  const filled = `type Wide = Readonly<{\n${'    member: string;\n'.repeat(600)}    children: readonly Readonly<...>[];\n}>`
  assert.ok(filled.length > 12_000 && filled.length < 192_000)
  assert.equal(hasElisions(filled, 'compact'), true)
  assert.equal(hasElisions(filled, 'complete'), false)
  // A count of what was left out is a cut at any length, beside such a marker or not.
  assert.equal(hasElisions('type Rec = { a: string; ... 28 more ...; children: ...; }', 'complete'), true)
})

test('the elisions native TypeScript wrote for src/products/identity.ts are all recognized', () => {
  // At the 12 000 budget: level 0 of each name is complete; every deeper level of the
  // module namespace `z` and of conversationConfiguration leaves members out, including
  // z's `... (253 more) ...` among its exports.
  for (const name of ['z', 'conversationConfiguration', 'output', 'ProductBehaviorId']) assert.equal(hasElisions(recorded(name, 0)), false, `${name} at 0`)
  for (const verbosity of [1, 2, 3]) {
    assert.equal(hasElisions(recorded('z', verbosity)), true, `z at ${verbosity}`)
    assert.equal(hasElisions(recorded('conversationConfiguration', verbosity)), true, `conversationConfiguration at ${verbosity}`)
  }
  assert.match(recorded('z', 1), /\.\.\. \(253 more\) \.\.\.;/)
  // Rest parameters in the same display are syntax, not elisions.
  assert.match(recorded('z', 1), /check\(\.\.\.checks:/)
})

test('module names that are absolute paths into the project are written relative to the inspected file', () => {
  const root = '/work/project'
  const directory = '/work/project/src/products'
  assert.equal(
    projectRelativePaths('module "/work/project/node_modules/zod/v4/classic/external" {\n    export { "/work/project/node_modules/zod/v4/classic/coerce" as coerce };\n}', directory, root),
    'module "../../node_modules/zod/v4/classic/external" {\n    export { "../../node_modules/zod/v4/classic/coerce" as coerce };\n}',
  )
  // A string literal type that happens to be a path, and paths outside the project, are kept.
  assert.equal(projectRelativePaths('const p: "/work/project/src/a.ts"', directory, root), 'const p: "/work/project/src/a.ts"')
  assert.equal(projectRelativePaths('module "/usr/lib/node/x"', directory, root), 'module "/usr/lib/node/x"')
})

test("the signature leaves out the compiler's category and an alias's provenance, and keeps the category and an overload count apart", () => {
  // Native displays recorded for src/products/identity.ts (S20 raw-hover.json).
  assert.deepEqual(hoverSignature('(alias) const conversationConfiguration: z.ZodObject<{\n    format: z.ZodLiteral<"v0">;\n}, z.core.$strip>'), {
    text: 'const conversationConfiguration: z.ZodObject<{\n    format: z.ZodLiteral<"v0">;\n}, z.core.$strip>',
    category: 'alias',
  })
  assert.deepEqual(hoverSignature('(alias) module "../../node_modules/zod/v4/classic/external.cjs"'), { text: 'module "../../node_modules/zod/v4/classic/external.cjs"', category: 'alias' })
  assert.deepEqual(hoverSignature('(alias) type output<T> = T extends {\n    _zod: {\n        output: any;\n    };\n} ? T["_zod"]["output"] : unknown'), {
    text: 'type output<T> = T extends {\n    _zod: {\n        output: any;\n    };\n} ? T["_zod"]["output"] : unknown',
    category: 'alias',
  })
  assert.deepEqual(hoverSignature('(property) Session.id: string'), { text: 'Session.id: string', category: 'property' })
  assert.deepEqual(hoverSignature('(local var) count: number'), { text: 'count: number', category: 'local var' })
  assert.deepEqual(hoverSignature('(JSX attribute) href: string'), { text: 'href: string', category: 'JSX attribute' })
  // The categories native TypeScript wrote for the members of examples/messages (see `native`, below).
  assert.deepEqual(hoverSignature(native.profile), { text: 'Author.profile: {\n    readonly handle: string;\n    readonly joined: number;\n}', category: 'property' })
  assert.deepEqual(hoverSignature(native.method), { text: 'Counter<Message>.add(item: Message, times?: number): Counter<Message>', category: 'method' })
  assert.deepEqual(hoverSignature(native.accessor), { text: 'Counter<Message>.size: number', category: 'accessor' })
  assert.deepEqual(hoverSignature(native.parameter), { text: 'message: Message', category: 'parameter' })
  assert.deepEqual(hoverSignature(native.enumMember), { text: 'Tone.Formal = "formal"', category: 'enum member' })
  assert.deepEqual(hoverSignature(native.typeParameter), { text: 'Item in Counter<Item>', category: 'type parameter' })
  // A declaration has no category.
  assert.deepEqual(hoverSignature(native.local), { text: 'const name: string' })

  // An alias display can end with the import or export that brought the name.
  assert.deepEqual(hoverSignature('(alias) const value: number\nimport value'), { text: 'const value: number', category: 'alias' })
  assert.deepEqual(hoverSignature('(alias) class Session\nexport Session'), { text: 'class Session', category: 'alias' })
  // `import` inside the type, or on a display that is no alias, is the signature.
  assert.deepEqual(hoverSignature('(alias) type Options = {\n    import: string;\n}'), { text: 'type Options = {\n    import: string;\n}', category: 'alias' })
  assert.deepEqual(hoverSignature('type Options = {\n    a: string;\n}\nexport'), { text: 'type Options = {\n    a: string;\n}\nexport' })

  // A display that starts with a parenthesized type is not a category.
  assert.deepEqual(hoverSignature('(x) => void'), { text: '(x) => void' })
  assert.deepEqual(hoverSignature('(a | b)[]'), { text: '(a | b)[]' })
  assert.deepEqual(hoverSignature('(x: number) => string'), { text: '(x: number) => string' })

  assert.deepEqual(hoverSignature('function parse(text: string): Result (+1 overload)'), { text: 'function parse(text: string): Result', annotation: '(+1 overload)' })
  assert.deepEqual(hoverSignature('(alias) function parse(text: string): Result (+2 overloads)\nimport parse'), {
    text: 'function parse(text: string): Result',
    category: 'alias',
    annotation: '(+2 overloads)',
  })
  assert.deepEqual(hoverSignature('const label: "(+1 overload)"'), { text: 'const label: "(+1 overload)"' }, 'inside a literal')
})

const highlighter = { html: (text: string) => text } as unknown as CodeHighlighter

/** Displays by verbosity and budget; each records being asked. */
function displays(table: Record<string, Partial<NameDisplay> | undefined>) {
  const asked: string[] = []
  return {
    asked,
    display: async (verbosity: number, budget: HoverBudget): Promise<NameDisplay | undefined> => {
      const key = `${verbosity}@${budget}`
      asked.push(key)
      const entry = table[key]
      return entry && { verbosity, text: '', documentation: 'Docs.', canIncrease: false, elided: false, ...entry }
    },
  }
}

const inspect = (upTo: number, display: ReturnType<typeof displays>['display']) =>
  nameInspection('value', upTo, display, async () => undefined, highlighter)

test('hover documentation preserves labels when only some compiler links lead to published source', async () => {
  const documentation = '[**local type**](file:///project/published.ts#4,1) and [other](file:///private/unpublished.ts#2,1). ' +
    '[Web](https://example.com/api) and ![private image](file:///private/image.png).'
  const shape = displays({ '0@compact': { text: 'const x: Entry', documentation } })
  const result = await nameInspection('x', 0, shape.display, async () => undefined, highlighter, async (uri) =>
    uri.pathname === '/project/published.ts' ? './published.ts.html#L4' : undefined,
  )
  assert.equal(result?.documentation.trim(),
    '<p><a href="./published.ts.html#L4"><strong>local type</strong></a> and other. <a href="https://example.com/api">Web</a> and private image.</p>',
  )
})

test('deeper levels are complete views at the complete budget, and stop at the first that is not', async () => {
  // conversationConfiguration as native TypeScript answers it: level 0 complete at the compact
  // budget; level 1 still elided at 192 000 characters (S20 budget.json).
  const shape = displays({
    '0@compact': { text: 'const c: z.ZodObject<{ a: A }>', canIncrease: true },
    '1@complete': { canIncrease: true, elided: true },
    '1@compact': { text: 'const c: { ... 56 more ... }', canIncrease: true, elided: true },
  })
  const result = await inspect(1, shape.display)
  assert.deepEqual(result?.views.map((view) => view.text), ['const c: z.ZodObject<{ a: A }>'])
  assert.equal(result?.limit, 'size')
  assert.deepEqual(shape.asked, ['0@compact', '1@complete'], 'the level a reader expands to is asked at the complete budget, not the compact one')
})

test('selecting a name asks only compact displays, and offers the level one of them shows although the compiler says none follows', async () => {
  // `trace` where its second overload is declared (line 55 of the Receipt specimen), as native TypeScript 7.1 beta
  // answers it at the compact budget: no deeper level at verbosity 0, it says, and verbosity 1 unfolds the Receipt.
  const invocation = 'function trace(ids: readonly string[]): readonly '
  const unfolded = `${invocation}Readonly<{\n    parcel: {\n        readonly id: string;\n        readonly destination: Address;\n    };\n    signedBy: string;\n}>[]`
  const deeper = `${invocation}Readonly<{\n    parcel: {\n        readonly id: string;\n        readonly destination: {\n            readonly street: string;\n            readonly city: City;\n        };\n    };\n    signedBy: string;\n}>[]`
  const trace = displays({
    '0@compact': { text: `${invocation}Receipt[]`, canIncrease: false, documentation: 'Trace several parcels at once.' },
    '1@compact': { text: unfolded, canIncrease: true },
    '1@complete': { text: unfolded, canIncrease: true },
    '2@compact': { text: deeper, canIncrease: true },
  })
  const selected = await inspect(0, trace.display)
  assert.deepEqual(selected?.views.map((view) => view.text), [`${invocation}Receipt[]`], 'the level selected, and no other')
  assert.deepEqual([selected?.next, selected?.multiple, selected?.limit], [true, true, null], 'two further levels are established')
  assert.deepEqual(trace.asked, ['0@compact', '1@compact', '2@compact'], 'from compact displays, and no more of them than settle it')

  trace.asked.length = 0
  const expanded = await inspect(1, trace.display)
  const formatted = `${invocation}Readonly<{\n  parcel: {\n    readonly id: string\n    readonly destination: Address\n  }\n  signedBy: string\n}>[]`
  assert.deepEqual(expanded?.views.map((view) => view.text), [`${invocation}Receipt[]`, formatted])
  assert.deepEqual([expanded?.next, expanded?.multiple], [true, true], 'the current expansion and its distinct successor warrant Fully expand')
  assert.deepEqual(trace.asked.filter((key) => key.endsWith('@complete')), ['1@complete'], 'only the level expanded to is asked complete')
  assert.equal(expanded?.documentation.trim(), '<p>Trace several parcels at once.</p>', "the documentation stays the selected overload's")
})

test('a level 0 the compiler cut is shown as it is when selected, and whole at the first level a reader expands to', async () => {
  const shape = displays({
    '0@compact': { text: 'type T = { ... 3 more ... }', canIncrease: false, elided: true },
    '0@complete': { text: 'type T = { a: A; b: B; c: C; d: D }', canIncrease: true },
    '1@complete': { text: 'type T = { a: { x: X }; b: B; c: C; d: D }', canIncrease: false },
  })
  const selected = await inspect(0, shape.display)
  assert.deepEqual(selected?.views.map((view) => [view.text, view.partial]), [['type T = { ... 3 more ... }', true]])
  assert.deepEqual([selected?.next, selected?.limit], [true, null], 'what it leaves out may fit the complete budget: only asking can tell')
  assert.deepEqual(shape.asked, ['0@compact'], 'selecting asks no complete display')

  const result = await inspect(2, shape.display)
  assert.deepEqual(
    result?.views.map((view) => [view.text, view.partial]),
    [['type T = { ... 3 more ... }', true], ['type T = { a: A; b: B; c: C; d: D }', false], ['type T = { a: { x: X }; b: B; c: C; d: D }', false]],
  )
  assert.equal(result?.limit, null, 'nothing deeper differs')
  assert.equal(result?.documentation.trim(), '<p>Docs.</p>')
})

test('a level 0 that is incomplete even at the complete budget is shown as the compact display, marked partial', async () => {
  const shape = displays({
    '0@compact': { text: 'type T = { ... 9 more ... }', canIncrease: true, elided: true },
    '0@complete': { canIncrease: true, elided: true },
  })
  const result = await inspect(3, shape.display)
  assert.deepEqual(result?.views.map((view) => [view.text, view.partial]), [['type T = { ... 9 more ... }', true]])
  assert.equal(result?.limit, 'size')
  assert.deepEqual(shape.asked, ['0@compact', '0@complete'])

  // Complete levels say so: conversationConfiguration's level 0 is whole, and the bound is the next level's.
  const complete = await inspect(1, displays({ '0@compact': { text: 'const c: Whole', canIncrease: true }, '1@complete': { canIncrease: true, elided: true } }).display)
  assert.deepEqual(complete?.views.map((view) => view.partial), [false])
  assert.equal(complete?.limit, 'size')
})

test('the reader says which: the level shown is partial, or it is whole and the next is too large', () => {
  // A partial level says so wherever it is shown, the preview included; a bound on the next
  // level is said where levels are offered.
  assert.deepEqual(inspectionNotice({ html: '', text: '', partial: true }, 'size'), { text: 'Some members are left out: this type is too large to show completely.', about: 'shown' })
  // Before a reader has asked for it whole, nothing is known of its size.
  assert.deepEqual(inspectionNotice({ html: '', text: '', partial: true }, null), { text: 'Some members are left out.', about: 'shown' })
  assert.deepEqual(inspectionNotice({ html: '', text: '', partial: false }, 'size'), { text: 'The next level is too large to show completely.', about: 'next' })
  assert.deepEqual(inspectionNotice({ html: '', text: '' }, 'depth'), { text: 'Expanded as far as the reader shows.', about: 'next' })
  assert.equal(inspectionNotice({ html: '', text: '' }, null), undefined)
})

/** The inspection endpoint over a site that answers one name with `levels`. */
async function ask(levels: Parameters<typeof nameInspection>[2], level: number) {
  const main = '<code data-inspection-file="src/a.ts"><span data-at="5">value</span></code>'
  const site = {
    isInspectable: async (file: string) => file === 'src/a.ts',
    publishedPage: async () => ({ fingerprint: 'page', value: { kind: 'page', main } }),
    sourceFreshness: async () => 'identity',
    inspectName: (_file: string, _at: number, upTo: number) => nameInspection('value', upTo, levels, async () => undefined, highlighter),
  } as unknown as DocumentationSite
  const url = new URL(`http://reader/_reader/inspection?page=a.html&visible=page&file=src/a.ts&at=5&level=${level}`)
  return (await answerQuery(site, { revision: 1 } as unknown as SourceTree, 'inspection', url, 'GET', async () => '')).value as {
    readonly status: string
    readonly view: { readonly text: string; readonly partial: boolean }
    readonly ended?: boolean
    readonly next: string | null
    readonly limit: string | null
  }
}

test('the inspection answer offers a level on what a compact display shows, and carries the bound once that level is asked', async () => {
  const levels = displays({
    '0@compact': { text: 'v0', canIncrease: true },
    '1@compact': { text: 'v1', canIncrease: true },
    '1@complete': { text: 'v1', canIncrease: true },
    '2@compact': { text: 'v ... 9 more ...', canIncrease: true, elided: true },
    '2@complete': { canIncrease: true, elided: true },
  })
  const first = await ask(levels.display, 0)
  assert.equal(first.view.text, 'v0')
  assert.ok(first.next, 'the compact level 1 is whole and says more, so it is offered')
  assert.equal(first.limit, null)
  assert.deepEqual(levels.asked, ['0@compact', '1@compact', '2@compact'], 'selecting asks no complete display')

  const second = await ask(levels.display, 1)
  assert.deepEqual([second.view.text, second.view.partial, second.limit], ['v1', false, null])
  assert.ok(second.next, 'level 2 is cut at the compact budget: it may be whole at the complete one')
  assert.equal(levels.asked.includes('2@complete'), false, 'which is asked only when a reader expands to it')

  // It is not: the reader stays at level 1, which now says why it is the last.
  const third = await ask(levels.display, 2)
  assert.deepEqual([third.view.text, third.ended, third.next, third.limit], ['v1', true, null, 'size'])
  assert.equal((await ask(levels.display, 3)).status, 'missing', 'a level that was never offered is no level')

  const cut = displays({ '0@compact': { text: 'v ... 9 more ...', canIncrease: true, elided: true }, '0@complete': { canIncrease: true, elided: true } })
  const partial = await ask(cut.display, 0)
  assert.deepEqual([partial.view.partial, partial.limit], [true, null])
  assert.ok(partial.next, 'a cut level 0 may be whole at the complete budget')
  assert.deepEqual(cut.asked, ['0@compact'])
  const whole = await ask(cut.display, 1)
  assert.deepEqual([whole.view.text, whole.view.partial, whole.ended, whole.next, whole.limit], ['v ... 9 more ...', true, true, null, 'size'])
})

test('a level that was offered and does not come leaves the reader at the level shown, which then says why', async () => {
  const asked: string[] = []
  const reading = new InspectionReading<string>(
    ['v1'],
    { next: 'level 2', multiple: false },
    async (address) => (asked.push(address), { view: 'v1, and the next is too large', next: null, ended: true }),
    async () => {},
    () => {},
  )
  assert.equal(reading.availability.next, true)
  await reading.select('1')
  assert.deepEqual([reading.level, reading.view, reading.failed, reading.availability.next], [0, 'v1, and the next is too large', false, false])
  await reading.select('1')
  assert.deepEqual(asked, ['level 2'], 'and is not asked again')
})

test('levels end at the deepest verbosity, a repeated display is no level, and only needed displays are asked', async () => {
  const deep = displays({
    '0@compact': { text: 'v0', canIncrease: true },
    '1@complete': { text: 'v: 1', canIncrease: true },
    '2@complete': { text: 'v:\n    1', canIncrease: true },
    '3@complete': { text: 'v3', canIncrease: false, annotation: '(+1 overload)' },
    '4@compact': { text: 'v4', canIncrease: false },
  })
  const all = await inspect(8, deep.display)
  assert.deepEqual(all?.views.map((view) => view.text), ['v0', 'v: 1', 'v3'], 'level 2 lays level 1 out again, between the same tokens')
  assert.equal(all?.views[2]?.annotation, '(+1 overload)')
  assert.deepEqual([all?.next, all?.limit], [false, 'depth'], 'verbosity 4 says more, and is past what the reader shows')
  assert.deepEqual(deep.asked, ['0@compact', '1@complete', '2@complete', '3@complete', '4@compact'], 'it is asked compact, as evidence, and is no level')

  // A type that says the same again past the deepest level shown has no bound to report, whatever the compiler's flag says.
  const settled = await inspect(8, displays({
    '0@compact': { text: 'v0', canIncrease: true },
    '1@complete': { text: 'v1', canIncrease: true },
    '2@complete': { text: 'v1', canIncrease: true },
    '3@complete': { text: 'v1', canIncrease: true },
    '4@compact': { text: 'v1', canIncrease: true },
  }).display)
  assert.deepEqual([settled?.views.map((view) => view.text), settled?.limit], [['v0', 'v1'], null])

  const first = displays({ '0@compact': { text: 'v0', canIncrease: true }, '1@complete': { text: 'v1', canIncrease: true }, '2@compact': { text: 'v2', canIncrease: false } })
  const shallow = await inspect(1, first.display)
  assert.deepEqual(shallow?.views.map((view) => view.text), ['v0', 'v1'])
  assert.deepEqual([shallow?.next, shallow?.limit], [true, null], 'a level not yet asked is no bound')
  assert.deepEqual(first.asked, ['0@compact', '1@complete', '2@compact'], 'one distinct successor establishes both controls after the first expansion')

  assert.equal(await inspect(0, displays({}).display), undefined)
})

/** The source the specimen is declared in, and every name a member display can be compared with. */
const messages = readFileSync(new URL('../../../examples/messages/src/index.ts', import.meta.url), 'utf8')
let colored: CodeHighlighter
before(async () => {
  colored = await CodeHighlighter.create()
})

/** Highlighted markup as a reader sees it: its text, and for each character the colors of the run it is in. */
function shown(markup: string): { readonly text: string; readonly styles: readonly string[] } {
  let text = ''
  let style = ''
  const styles: string[] = []
  for (const [, opened, closed, characters] of markup.matchAll(/<span style="([^"]*)">|(<\/span>)|<[^>]*>|([^<]+)/g)) {
    if (opened !== undefined) style = opened
    else if (closed) style = ''
    else if (characters !== undefined) {
      const run = characters.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
      text += run
      for (let index = 0; index < run.length; index++) styles.push(style)
    }
  }
  return { text, styles }
}

/** The colors of `word` where it first appears at or after `from`; the whole word has them. */
function colorsOf(markup: string, word: string, from = ''): string {
  const { text, styles } = shown(markup)
  const at = text.indexOf(word, text.indexOf(from))
  assert.ok(at >= 0, `${JSON.stringify(word)} is in the markup`)
  const colors = new Set(styles.slice(at, at + word.length))
  assert.equal(colors.size, 1, `${JSON.stringify(word)} is one color`)
  return styles[at]!
}

/** The first level a reader sees on inspecting `name`, whose display the compiler wrote as `display`. */
async function inspected(name: string, display: string, highlighter = colored) {
  const level: NameDisplay = { verbosity: 0, documentation: '', canIncrease: false, elided: false, ...hoverSignature(display) }
  const inspection = await nameInspection(name, 0, async () => level, async () => undefined, highlighter)
  return inspection!.views[0]!
}

/** A display read by itself, which is how every display was highlighted before members were given their context. */
const asWritten = (text: string) =>
  `<pre class="highlighted"><code>${renderReflowLines({ code: text, language: 'typescript', highlighter: colored, marks: [], syntactic: true, wrapLines: true }).join('\n')}</code></pre>`

test('formatting the displayed and copied signature preserves whitespace inside a template literal type', async () => {
  const literal = '`first ${T};\n    second`'
  const display = `function banner<T extends string>(): {\n    title: ${literal};\n}`
  const view = await inspected('banner', display)
  const expected = `function banner<T extends string>(): {\n  title: ${literal}\n}`
  assert.equal(view.text, expected)
  assert.equal(shown(view.html).text, expected)
})

test('a member has its declaration’s colors in both multiline and compact displays', async () => {
  const declared = colored.html(messages, 'typescript')
  // As native TypeScript breaks the type across lines, and on one line, as the popup was reported.
  for (const [display, expected] of [
    [native.profile, 'Author.profile: {\n  readonly handle: string\n  readonly joined: number\n}'],
    ['(property) Author.profile: { readonly handle: string; readonly joined: number; }', 'Author.profile: { readonly handle: string; readonly joined: number; }'],
  ] as const) {
    const view = await inspected('profile', display)
    assert.equal(view.text, expected)
    assert.equal(shown(view.html).text, view.text, 'the markup reads as the display, character for character')
    // Each word has the colors it has in `interface Author` in examples/messages/src/index.ts.
    for (const word of ['profile', 'readonly', 'handle', 'joined', 'string', 'number'])
      assert.equal(colorsOf(view.html, word), colorsOf(declared, word, 'interface Author'), word)
    // A keyword, a property name and a type are told apart.
    assert.equal(new Set(['readonly', 'handle', 'string'].map((word) => colorsOf(view.html, word))).size, 3)
  }
})

test('a member starts at its name, after its owner and that owner’s type arguments', () => {
  const from = (text: string, name: string) => {
    const start = memberStart(text, name)
    return start === undefined ? undefined : text.slice(start)
  }
  const member = (display: string, name: string) => from(hoverSignature(display).text, name)
  assert.equal(member(native.profile, 'profile'), 'profile: {\n    readonly handle: string;\n    readonly joined: number;\n}')
  assert.equal(member(native.unowned, 'handle'), 'handle: string')
  assert.equal(member(native.parameter, 'message'), 'message: Message')
  assert.equal(member(native.genericOwner, 'value'), 'value: T')
  assert.equal(member(native.instantiatedOwner, 'value'), 'value: Author')
  assert.equal(member(native.optional, 'optional'), 'optional?: number | undefined')
  assert.equal(member(native.accessor, 'size'), 'size: number')
  assert.equal(member(native.method, 'add'), 'add(item: Message, times?: number): Counter<Message>')
  // A method's own type arguments follow its name; the `value` among its parameters is not the member.
  assert.equal(member(native.genericMethod, 'map'), 'map<U>(transform: (value: T) => U): Box<U>')
  assert.equal(member(native.instantiatedMethod, 'map'), 'map<string>(transform: (value: Author) => string): Box<string>')
  assert.equal(member(native.instantiatedMethod, 'value'), undefined)
  // Owners written by hand: nested type arguments, arguments that hold the member's own name, a namespace, a keyword as a name.
  assert.equal(from('Map<string, Box<Author>>.size: number', 'size'), 'size: number')
  assert.equal(from('Registry<{ value: (value: Author) => Box<Author> }>.value: Author', 'value'), 'value: Author')
  assert.equal(from('z.core.Internals<T>.def: Definition', 'def'), 'def: Definition')
  assert.equal(from('Options.default: string', 'default'), 'default: string')

  // Where the member is cannot be told, or the display is of something else.
  assert.equal(member(native.quoted, 'quoted'), undefined, 'a quoted name is no path')
  assert.equal(member(native.profile, 'handle'), undefined, 'the name inspected is not the member the display declares')
  assert.equal(member(native.enumMember, 'Formal'), undefined, 'an enum member is given a value, not a type')
  assert.equal(member(native.typeParameter, 'Item'), undefined)
  assert.equal(from('Box<Author.value: Author', 'value'), undefined, 'type arguments that do not close')
  // The scanner reads `<<` as one token, so a generic function as a type argument places nothing.
  assert.equal(from('Box<<T>(value: T) => void>.value: string', 'value'), undefined)
  assert.equal(from('', 'value'), undefined)
})

test('members with generic owners, methods, accessors and parameters take their colors from a class body', async () => {
  const inClass = (member: string) => colored.html(`class Preview { ${member}\n}`, 'typescript')
  for (const [name, display, words] of [
    ['value', native.instantiatedOwner, ['value', 'Author']],
    ['size', native.accessor, ['size', 'number']],
    ['add', native.method, ['add', 'item', 'times', 'number']],
    ['map', native.instantiatedMethod, ['map', 'transform', 'value', 'string']],
    ['message', native.parameter, ['message', 'Message']],
  ] as const) {
    const view = await inspected(name, display)
    const { text } = hoverSignature(display)
    const member = text.slice(memberStart(text, name))
    assert.equal(shown(view.html).text, text, display)
    for (const word of words) assert.equal(colorsOf(view.html, word, member), colorsOf(inClass(member), word), `${word} in ${display}`)
    assert.notEqual(view.html, asWritten(text), display)
  }
})

test('a display that is no member, or whose member cannot be placed, is highlighted as written', async () => {
  for (const [name, display] of [
    ['quoted', native.quoted],
    ['handle', native.profile],
    ['Formal', native.enumMember],
    ['Item', native.typeParameter],
    ['name', native.local],
    ['describe', native.function],
    ['Counter', native.class],
    ['count', '(local var) count: number'],
    ['conversationConfiguration', '(alias) const conversationConfiguration: z.ZodObject<{\n    format: z.ZodLiteral<"v0">;\n}, z.core.$strip>'],
    // Shaped like a member, and said to be none.
    ['value', 'value: string'],
  ] as const) {
    const view = await inspected(name, display)
    assert.equal(view.html, asWritten(view.text), display)
    assert.equal(shown(view.html).text, view.text, display)
  }
})

test('every level of a member is colored, and its levels, overload count and bound are as they were', async () => {
  const level = (display: string, more: Partial<NameDisplay>): NameDisplay => ({ verbosity: 0, documentation: 'Docs.', canIncrease: false, elided: false, ...hoverSignature(display), ...more })
  // Message.author as native TypeScript answers it at verbosity 0 and 1; then a level made too large to complete, so the levels end at a bound.
  const levels: Record<string, NameDisplay> = {
    '0@compact': level(native.author, { canIncrease: true }),
    '1@complete': level(native.authorExpanded, { verbosity: 1, canIncrease: true }),
    '2@complete': level(native.authorExpanded, { verbosity: 2, canIncrease: true, elided: true }),
  }
  const asked = async (displays: Record<string, NameDisplay>) =>
    (await nameInspection('author', 3, async (verbosity, budget) => displays[`${verbosity}@${budget}`], async () => ({ file: 'src/index.ts', line: 18 }), colored))!
  const inspection = await asked(levels)
  assert.deepEqual(inspection.views.map((view) => [view.level, view.text, view.partial]), [
    [0, 'Message.author: Author', false],
    [1, 'Message.author: {\n  readonly name: string\n  readonly profile: {\n    readonly handle: string\n    readonly joined: number\n  }\n}', false],
  ])
  assert.equal(inspection.limit, 'size')
  assert.equal(inspection.definition, 'files/src/index.ts.html#L18')
  const declared = colored.html(messages, 'typescript')
  for (const view of inspection.views) {
    assert.equal(shown(view.html).text, view.text)
    assert.equal(colorsOf(view.html, 'author'), colorsOf(declared, 'author', 'interface Message'))
  }
  for (const word of ['readonly', 'profile', 'handle', 'number']) assert.equal(colorsOf(inspection.views[1]!.html, word), colorsOf(declared, word, 'interface Author'), word)
  // The category decides the colors and nothing else: without it the same displays give the same inspection, read as written.
  const uncategorized = await asked(Object.fromEntries(Object.entries(levels).map(([key, { category: _category, ...display }]) => [key, display])))
  assert.deepEqual(uncategorized.views.map((view) => view.html), inspection.views.map((view) => asWritten(view.text)))
  const withoutMarkup = (result: typeof inspection) => ({ ...result, views: result.views.map(({ html: _html, ...view }) => view) })
  assert.deepEqual(withoutMarkup(inspection), withoutMarkup(uncategorized))

  // An overloaded method's count stays apart from its signature, and out of the markup.
  const overloaded = await inspected('parse', '(method) Parser.parse(text: string): Result (+1 overload)')
  assert.deepEqual([overloaded.text, overloaded.annotation], ['Parser.parse(text: string): Result', '(+1 overload)'])
  assert.equal(shown(overloaded.html).text, 'Parser.parse(text: string): Result')
  assert.equal(colorsOf(overloaded.html, 'parse'), colorsOf(colored.html('class Preview { parse(text: string): Result\n}', 'typescript'), 'parse'))
})

test('the Messages specimen, as the compiler answers it: inspecting profile on line 12 shows its declaration’s colors', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-inspection-'))
  cpSync(path.resolve(import.meta.dirname, '../../../examples/messages'), root, { recursive: true })
  execFileSync('git', ['init', '-q', root])
  const site = new DocumentationSite(new SourceTree(root), colored)
  try {
    const at = messages.indexOf('profile: {')
    assert.equal(messages.slice(0, at).split('\n').length, 12, 'the specimen is line 12')
    const view = (await site.inspectName('src/index.ts', at, 0))?.views[0]
    assert.ok(view)
    assert.equal(view.text, 'Author.profile: {\n  readonly handle: string\n  readonly joined: number\n}')
    assert.equal(shown(view.html).text, view.text)
    const declared = colored.html(messages, 'typescript')
    for (const word of ['profile', 'readonly', 'handle', 'joined', 'string', 'number'])
      assert.equal(colorsOf(view.html, word), colorsOf(declared, word, 'interface Author'), word)
    assert.equal(new Set(['readonly', 'handle', 'string'].map((word) => colorsOf(view.html, word))).size, 3)
    // A declaration in the same file is answered as before.
    const introduce = (await site.inspectName('src/index.ts', messages.indexOf('introduce('), 0))?.views[0]
    assert.ok(introduce)
    assert.equal(introduce.html, asWritten(introduce.text))
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('adaptive compiler formatting collapses single-member wrappers while preserving multi-member schemas and emitting LineDoc groups', async () => {
  const outputView = await inspected('output', recorded('output', 0))
  assert.equal(outputView.text, 'type output<T> = T extends { _zod: { output: any } } ? T["_zod"]["output"] : unknown')
  assert.equal(shown(outputView.html).text, outputView.text)
  assert.match(outputView.html, /data-axm-inline="group"/)
  assert.match(outputView.html, /data-axm-inline="break"/)

  const configView = await inspected('conversationConfiguration', recorded('conversationConfiguration', 0))
  assert.equal(shown(configView.html).text, configView.text)
  assert.match(configView.text, /z\.ZodObject<\{ text: z\.ZodString \}, z\.core\.\$strip>/, 'single-member branch collapses inline')
  assert.match(configView.text, /toolName: z\.ZodString\n\s+input: z\.ZodRecord<z\.ZodString, z\.ZodUnknown>/, 'multi-member branch stays vertical')
  assert.match(configView.html, /data-axm-inline="group"><span style="[^"]*">&lt;<\/span>.*?ZodString.*?ZodUnknown/, 'generic type arguments form a Wadler-Lindig group')

  // Edge cases in normalizeCompilerDisplay: empty blocks, line comments, block comments, strings, templates, truncated hovers
  assert.equal(normalizeCompilerDisplay('type Empty = {\n\n}'), 'type Empty = {}')
  assert.equal(normalizeCompilerDisplay('{\n  x: number // note\n}'), '{\n  x: number // note\n}')
  assert.equal(normalizeCompilerDisplay('type C = {\n  /* { */ x: string /* } */\n}'), 'type C = { /* { */ x: string /* } */ }')
  assert.equal(normalizeCompilerDisplay('type S = {\n  quote: "a\\"}"\n}'), 'type S = { quote: "a\\"}" }')
  assert.equal(
    normalizeCompilerDisplay('type Tpl = {\n  k: `${{ a: string }}`\n}'),
    'type Tpl = { k: `${{ a: string }}` }',
  )
  assert.equal(
    normalizeCompilerDisplay('type MultiTpl = {\n  banner: `line1\n    line2`\n}'),
    'type MultiTpl = {\n  banner: `line1\n    line2`\n}',
  )
  assert.equal(normalizeCompilerDisplay('const big: {\n  a: string\n  ... 40 more ...'), 'const big: {\n  a: string\n  ... 40 more ...')
})
