/**
 * Named cases: the examples the specification opens with, and constructs the
 * generated files do not reach. Every expected range is found by searching the
 * specimen's text for the source it should cover.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { describeSelectionFailure, indexDeclarations, selectDeclaration, type Candidate, type DeclarationIndex, type DeclarationKind, type SelectionFailure, type SelectionResult } from '../src/index.ts'
import { rangeAt } from './support/authored.ts'
import { useNativeParser } from './support/native.ts'

const parser = useNativeParser()

/** A specimen that has been parsed, indexed and released. */
interface Specimen {
  readonly text: string
  readonly index: DeclarationIndex
  readonly select: (selector: string) => SelectionResult
}

async function specimen(text: string, fileName = '/virtual/specimen.ts'): Promise<Specimen> {
  const index = await parser.parse(text, (sourceFile) => indexDeclarations(sourceFile, { file: 'specimen.ts' }), fileName)
  return { text, index, select: (selector) => selectDeclaration(index, selector) }
}

/** Where `snippet` is written. It must be written exactly once, so an expectation cannot land on the wrong copy. */
function spanOf(text: string, snippet: string): readonly [number, number] {
  const start = text.indexOf(snippet)
  assert.ok(start >= 0, `the specimen contains ${JSON.stringify(snippet)}`)
  assert.equal(text.indexOf(snippet, start + 1), -1, `the specimen contains ${JSON.stringify(snippet)} only once`)
  return [start, start + snippet.length]
}

interface Expected {
  readonly kind: DeclarationKind
  readonly static?: true
  /** The complete construct, as written. */
  readonly declaration: string
  /** The name token, as written: the first place it occurs in `declaration`. */
  readonly name: string
  /** The construct with its documentation comment, when one is attached. */
  readonly excerpt?: string
  /** Source that is written once and contains `declaration`, when `declaration` alone is written more than once. */
  readonly within?: string
}

function assertSelected({ text, select }: Specimen, selector: string, expected: Expected): void {
  const context = expected.within === undefined ? undefined : spanOf(text, expected.within)
  const start = context === undefined ? spanOf(text, expected.declaration)[0] : context[0] + (expected.within ?? '').indexOf(expected.declaration)
  const declaration = [start, start + expected.declaration.length] as const
  const nameStart = declaration[0] + expected.declaration.indexOf(expected.name)
  const excerpt = expected.excerpt === undefined ? declaration : spanOf(text, expected.excerpt)
  assert.equal(excerpt[1], declaration[1], 'an excerpt ends where its declaration ends')
  assert.deepEqual(select(selector), {
    ok: true,
    file: 'specimen.ts',
    selector,
    kind: expected.kind,
    ...(expected.static ? { static: true } : {}),
    name: rangeAt(text, [nameStart, nameStart + expected.name.length]),
    declaration: rangeAt(text, declaration),
    excerpt: rangeAt(text, excerpt),
  })
}

function failure<Reason extends SelectionFailure['reason']>({ select }: Specimen, selector: string, reason: Reason): Extract<SelectionFailure, { reason: Reason }> {
  const result = select(selector)
  assert.ok(!result.ok && result.reason === reason, `${selector} should fail as ${reason}, got ${JSON.stringify(result)}`)
  return result as Extract<SelectionFailure, { reason: Reason }>
}

/** Candidates as "kind at line", one-based, the way an author would look for them. */
function described(candidates: readonly Candidate[]): string[] {
  return candidates.map((candidate) => `${candidate.static ? 'static ' : ''}${candidate.kind} at ${candidate.name.start.line + 1}${candidate.unsupported ? ` (${candidate.unsupported})` : ''}`)
}

const messages = readFileSync(new URL('../../../examples/messages/src/index.ts', import.meta.url), 'utf8')

test('the Messages example: a function, a property, a local and an inline field', async () => {
  const file = await specimen(messages)
  const introduce = 'export function introduce(message: Message): string {\n  const name = message.author.name\n  return `${name}: ${message.text}`\n}'
  assertSelected(file, 'introduce', { kind: 'function', declaration: introduce, name: 'introduce', excerpt: `/** Introduce the author before their message. */\n${introduce}` })
  assertSelected(file, 'Author.profile', { kind: 'property', declaration: 'readonly profile: { readonly handle: string; readonly joined: number }', name: 'profile' })
  assertSelected(file, 'introduce.name', { kind: 'variable', declaration: 'const name = message.author.name', name: 'name' })
  assertSelected(file, 'introduce.message', { kind: 'parameter', declaration: 'message: Message', name: 'message' })
  // One field of a type written on a single line: the range is the field, not the line.
  assertSelected(file, 'Author.profile.handle', { kind: 'property', declaration: 'readonly handle: string;', name: 'handle' })
  assertSelected(file, 'Author.profile.joined', { kind: 'property', declaration: 'readonly joined: number', name: 'joined' })

  const link = file.select('introduce')
  assert.ok(link.ok)
  assert.equal(link.name.start.line + 1, 23, 'a link to introduce lands on its name')
})

test('the Messages example: the comment above Author is its own, not the file comment or the region marker', async () => {
  const file = await specimen(messages)
  const author = 'export interface Author {\n  readonly name: string\n  readonly profile: { readonly handle: string; readonly joined: number }\n}'
  assertSelected(file, 'Author', { kind: 'interface', declaration: author, name: 'Author', excerpt: `/** The person who wrote a message. */\n${author}` })
})

test('the Messages example: a path does not follow a type written by name', async () => {
  const file = await specimen(messages)
  const stopped = failure(file, 'Message.author.name', 'missing')
  assert.equal(stopped.segment, 2)
  assert.equal(stopped.within, 'Message.author')
  assert.deepEqual(
    stopped.typeReferences.map((reference) => reference.typeName),
    ['Author'],
  )
  assert.match(describeSelectionFailure(stopped), /named type Author/)

  const misplaced = failure(file, 'Author.handle', 'missing')
  assert.deepEqual(misplaced.available, ['name', 'profile'])
  assert.deepEqual(misplaced.suggestions, ['Author.profile.handle'])

  const bare = failure(file, 'name', 'missing')
  assert.equal(bare.within, undefined)
  assert.deepEqual(bare.suggestions, ['Author.name', 'introduce.name'])
})

const testing = `import { defineInstruction } from './instructions.js'

/** Instructions for writing tests. */
export const testing = defineInstruction({
  name: 'testing',
  /** Gather what the instruction needs. */
  prepare: ({ text }, input) => {
    const name = input.project.name
    const summary = { name, text }
    return { name, summary }
  },
  'quoted-key': true,
  'a.b': 1,
  42: 'numeric',
  [computedKey]: 1,
})

register({ name: 'unassigned' })
`

test('a property in a call argument belongs to the declaration the call initializes', async () => {
  const file = await specimen(testing)
  const prepare = 'prepare: ({ text }, input) => {\n    const name = input.project.name\n    const summary = { name, text }\n    return { name, summary }\n  }'
  assertSelected(file, 'testing.prepare', { kind: 'property', declaration: prepare, name: 'prepare', excerpt: `/** Gather what the instruction needs. */\n  ${prepare}` })
  assertSelected(file, 'testing.name', { kind: 'property', declaration: "name: 'testing'", name: 'name' })
  assertSelected(file, 'testing.prepare.input', { kind: 'parameter', declaration: 'input', name: 'input', within: '({ text }, input)' })
  // A destructured parameter is shown as the parameter that holds the pattern.
  assertSelected(file, 'testing.prepare.text', { kind: 'parameter', declaration: '{ text }', name: 'text' })
})

test('a returned object literal declares nothing, and a literal assigned to a local does', async () => {
  const file = await specimen(testing)
  // `return { name, summary }` would make this ambiguous if a returned literal introduced names.
  assertSelected(file, 'testing.prepare.name', { kind: 'variable', declaration: 'const name = input.project.name', name: 'name' })
  assertSelected(file, 'testing.prepare.summary', { kind: 'variable', declaration: 'const summary = { name, text }', name: 'summary' })
  const shorthand = file.select('testing.prepare.summary.text')
  assert.ok(shorthand.ok && shorthand.kind === 'property')
  assert.equal(file.text.slice(shorthand.declaration.start.offset, shorthand.declaration.end.offset), 'text')
  assert.deepEqual(shorthand.declaration, shorthand.name)
})

test('an object literal nobody names declares nothing', async () => {
  const file = await specimen(testing)
  const missing = failure(file, 'name', 'missing')
  assert.deepEqual(missing.available, ['testing'])
  assert.deepEqual(missing.suggestions, ['testing.name'])
})

test('quoted, dotted and numeric property names are selected by their decoded text', async () => {
  const file = await specimen(testing)
  assertSelected(file, 'testing["quoted-key"]', { kind: 'property', declaration: "'quoted-key': true", name: "'quoted-key'" })
  assertSelected(file, 'testing["a.b"]', { kind: 'property', declaration: "'a.b': 1", name: "'a.b'" })
  assertSelected(file, 'testing["42"]', { kind: 'property', declaration: "42: 'numeric'", name: '42' })
  assert.equal(failure(file, 'testing.a.b', 'missing').segment, 1)

  const table = await specimen("const table = { 0x10: 'hex', 1e3: 'exponent', 1n: 'bigint' }")
  assertSelected(table, 'table["16"]', { kind: 'property', declaration: "0x10: 'hex'", name: '0x10' })
  assertSelected(table, 'table["1000"]', { kind: 'property', declaration: "1e3: 'exponent'", name: '1e3' })
  assert.equal(failure(table, 'table["1n"]', 'missing').unselectableNames.length, 1)
})

test('a computed name cannot be selected, and the failure says one is there', async () => {
  const file = await specimen(testing)
  const missing = failure(file, 'testing.computedKey', 'missing')
  assert.deepEqual(missing.available, ['name', 'prepare', '["quoted-key"]', '["a.b"]', '["42"]'])
  assert.deepEqual(missing.unselectableNames, [rangeAt(file.text, spanOf(file.text, '[computedKey]'))])
  assert.match(describeSelectionFailure(missing), /line 15/)
})

const counter = `export class Counter {
  static create(): Counter { return new Counter() }
  create(): Counter { return this }
  #count = 1
  "#count" = 2
  /** How many were counted. */
  get size(): number { return this.#count }
  set size(next: number) { this.#count = next }
  private constructor(readonly step = 1) { super() }
}
`

test('adjacent static and instance methods with one name are ambiguous, never grouped', async () => {
  const file = await specimen(counter)
  const ambiguous = failure(file, 'Counter.create', 'ambiguous')
  assert.deepEqual(described(ambiguous.candidates), ['static method at 2', 'method at 3'])
  assert.match(describeSelectionFailure(ambiguous), /static method at line 2 and method at line 3/)
})

test('a getter and its setter are two declarations', async () => {
  const file = await specimen(counter)
  assert.deepEqual(described(failure(file, 'Counter.size', 'ambiguous').candidates), ['getter at 7', 'setter at 8'])
  // The path may pass through both to a name only one of them holds.
  assertSelected(file, 'Counter.size.next', { kind: 'parameter', declaration: 'next: number', name: 'next' })
})

test('a private field and a quoted property with the same text are different names', async () => {
  const file = await specimen(counter)
  assertSelected(file, 'Counter.#count', { kind: 'property', declaration: '#count = 1', name: '#count' })
  assertSelected(file, 'Counter["#count"]', { kind: 'property', declaration: '"#count" = 2', name: '"#count"' })
})

test('a constructor is named by its keyword, after its modifiers', async () => {
  const file = await specimen(counter)
  assertSelected(file, 'Counter.constructor', { kind: 'constructor', declaration: 'private constructor(readonly step = 1) { super() }', name: 'constructor' })
  assertSelected(file, 'Counter.constructor.step', { kind: 'parameter', declaration: 'readonly step = 1', name: 'step' })
})

test('adjacent value and type declarations with one name are ambiguous', async () => {
  const file = await specimen('const Tone = 1; type Tone = number;')
  assert.deepEqual(described(failure(file, 'Tone', 'ambiguous').candidates), ['variable at 1', 'type-alias at 1'])
})

test('overloads are separate declarations, and so are their parameters', async () => {
  const file = await specimen(`export function parse(text: string): Result
/** With strict parsing. */
export function parse(text: string, strict: boolean): Result
export function parse(text: string, strict = false): Result {
  return { text, strict }
}
`)
  assert.deepEqual(described(failure(file, 'parse', 'ambiguous').candidates), ['function at 1', 'function at 3', 'function at 4'])
  assert.deepEqual(described(failure(file, 'parse.text', 'ambiguous').candidates), ['parameter at 1', 'parameter at 3', 'parameter at 4'])
  assert.deepEqual(described(failure(file, 'parse.strict', 'ambiguous').candidates), ['parameter at 3', 'parameter at 4'])
})

const bindings = `function load(source: Source) {
  const first = 1, second = { deep: 2 }
  const { handle, joined: since, ...rest } = source
  const [head, , tail = { fallback: true }] = rest.items
  const { literal } = { literal: 1 }
  return { first, since }
}
`

test('each binding of a multi-binding statement is shown as the whole statement', async () => {
  const file = await specimen(bindings)
  const statement = 'const first = 1, second = { deep: 2 }'
  assertSelected(file, 'load.first', { kind: 'variable', declaration: statement, name: 'first' })
  assertSelected(file, 'load.second', { kind: 'variable', declaration: statement, name: 'second' })
  assertSelected(file, 'load.second.deep', { kind: 'property', declaration: 'deep: 2', name: 'deep' })
})

test('a destructured binding is selected by the name it declares, not the property it reads', async () => {
  const file = await specimen(bindings)
  const statement = 'const { handle, joined: since, ...rest } = source'
  assertSelected(file, 'load.since', { kind: 'variable', declaration: statement, name: 'since' })
  assertSelected(file, 'load.handle', { kind: 'variable', declaration: statement, name: 'handle' })
  assertSelected(file, 'load.rest', { kind: 'variable', declaration: statement, name: 'rest' })
  assert.ok(failure(file, 'load.joined', 'missing').available.includes('since'))

  const array = 'const [head, , tail = { fallback: true }] = rest.items'
  assertSelected(file, 'load.head', { kind: 'variable', declaration: array, name: 'head' })
  assertSelected(file, 'load.tail', { kind: 'variable', declaration: array, name: 'tail' })
  assertSelected(file, 'load.tail.fallback', { kind: 'property', declaration: 'fallback: true', name: 'fallback' })
})

test('a literal that a pattern reads from belongs to no name', async () => {
  const file = await specimen(bindings)
  // `{ literal: 1 }` would make this ambiguous if the pattern's source introduced names.
  assertSelected(file, 'load.literal', { kind: 'variable', declaration: 'const { literal } = { literal: 1 }', name: 'literal' })
})

test('a binding in a for header or a catch clause is reported, not shown as a partial statement', async () => {
  const file = await specimen(`function scan(items: string[]) {
  for (const item of items) { const length = item.length }
  for (let i = 0, j = 1; i < j; i++) {}
  for (const key in items) {}
  try {} catch (error) { const message = String(error) }
}
`)
  for (const [selector, construct, line] of [
    ['scan.item', 'for-header', 2],
    ['scan.i', 'for-header', 3],
    ['scan.j', 'for-header', 3],
    ['scan.key', 'for-header', 4],
    ['scan.error', 'catch-clause', 5],
  ] as const) {
    const unsupported = failure(file, selector, 'unsupported')
    assert.equal(unsupported.construct, construct)
    assert.ok('declaration' in unsupported)
    assert.deepEqual(described([unsupported.declaration]), [`variable at ${line} (${construct})`])
  }
  assert.match(describeSelectionFailure(failure(file, 'scan.item', 'unsupported')), /header of a for statement at line 2/)
  // Locals in the bodies are ordinary declarations of the enclosing function.
  assertSelected(file, 'scan.length', { kind: 'variable', declaration: 'const length = item.length', name: 'length' })
  assertSelected(file, 'scan.message', { kind: 'variable', declaration: 'const message = String(error)', name: 'message' })
})

const namespaces = `export namespace Shapes { export const unit = 1 }
export namespace Shapes { export function scale(by: number) { return by * unit } }
namespace Outer.Inner.Core { export const depth = 3 }
declare module './augmented.js' { interface Author { nickname?: string } }
`

test('a path passes through every namespace block with a name, and must still end at one declaration', async () => {
  const file = await specimen(namespaces)
  assertSelected(file, 'Shapes.unit', { kind: 'variable', declaration: 'export const unit = 1', name: 'unit' })
  assertSelected(file, 'Shapes.scale', { kind: 'function', declaration: 'export function scale(by: number) { return by * unit }', name: 'scale' })
  assert.deepEqual(described(failure(file, 'Shapes', 'ambiguous').candidates), ['namespace at 1', 'namespace at 2'])
})

test('each name of a dotted namespace is a step, shown as the whole statement', async () => {
  const file = await specimen(namespaces)
  const statement = 'namespace Outer.Inner.Core { export const depth = 3 }'
  assertSelected(file, 'Outer', { kind: 'namespace', declaration: statement, name: 'Outer' })
  assertSelected(file, 'Outer.Inner', { kind: 'namespace', declaration: statement, name: 'Inner' })
  assertSelected(file, 'Outer.Inner.Core', { kind: 'namespace', declaration: statement, name: 'Core' })
  assertSelected(file, 'Outer.Inner.Core.depth', { kind: 'variable', declaration: 'export const depth = 3', name: 'depth' })
})

test('a module augmentation is named by its quoted specifier', async () => {
  const file = await specimen(namespaces)
  assertSelected(file, '["./augmented.js"].Author.nickname', { kind: 'property', declaration: 'nickname?: string', name: 'nickname' })
})

const commented = `/**
 * Everything about sealing.
 *
 * @packageDocumentation
 */
/** A sealed thing. */
@sealed
export class Sealed {
  /** Its label. */
  @observed() label = 'x'

  /** A blank line follows, so this is not attached. */

  detached = 1
  // A line comment is never attached.
  plain = 2
  /** First of two. */
  /** Second of two. */
  twice = 3
  /** Before a region marker. */
  // #region marked
  marked = 4
  /* An ordinary block comment. */
  block = 5
  /**/
  empty = 6
  before = 7 /** Trailing the line above, so it belongs there. */
  after = 8
  /** On the same line. */ inline = 9
}
`

test('decorators begin a declaration, and the documentation comment above them begins its excerpt', async () => {
  const file = await specimen(commented)
  const declaration = file.text.slice(file.text.indexOf('@sealed'), file.text.lastIndexOf('}') + 1)
  assertSelected(file, 'Sealed', { kind: 'class', declaration, name: 'Sealed', excerpt: `/** A sealed thing. */\n${declaration}` })
  assertSelected(file, 'Sealed.label', { kind: 'property', declaration: "@observed() label = 'x'", name: 'label', excerpt: "/** Its label. */\n  @observed() label = 'x'" })
})

test('only the last documentation comment directly above a declaration is attached', async () => {
  const file = await specimen(commented)
  assertSelected(file, 'Sealed.twice', { kind: 'property', declaration: 'twice = 3', name: 'twice', excerpt: '/** Second of two. */\n  twice = 3' })
  assertSelected(file, 'Sealed.inline', { kind: 'property', declaration: 'inline = 9', name: 'inline', excerpt: '/** On the same line. */ inline = 9' })
  for (const [selector, declaration] of [
    ['Sealed.detached', 'detached = 1'],
    ['Sealed.plain', 'plain = 2'],
    ['Sealed.marked', 'marked = 4'],
    ['Sealed.block', 'block = 5'],
    ['Sealed.empty', 'empty = 6'],
    ['Sealed.after', 'after = 8'],
  ] as const) {
    assertSelected(file, selector, { kind: 'property', declaration, name: selector.slice('Sealed.'.length) })
  }
})

test('a comment that documents the file is not attached to the first declaration', async () => {
  for (const tag of ['@packageDocumentation', '@module']) {
    const file = await specimen(`/**\n * About this file.\n * ${tag}\n */\nexport const first = 1\n`)
    assertSelected(file, 'first', { kind: 'variable', declaration: 'export const first = 1', name: 'first' })
  }
  const plain = await specimen('/** About first. */\nexport const first = 1\n')
  assertSelected(plain, 'first', { kind: 'variable', declaration: 'export const first = 1', name: 'first', excerpt: '/** About first. */\nexport const first = 1' })
})

test('locals of callbacks belong to the nearest named declaration, or to the file', async () => {
  const file = await specimen(`describe('greetings', () => {
  const subject = 'Ada'
  it('greets', () => {
    const greeting = greet(subject)
  })
})

export function build() {
  const name = 'x'
  return { name, nested: { name } }
}

const handler = async (request: Request) => ({ status: 200 })

const run = function inner() { const local = 1 }
const Model = class Named { field = 1 }

export default defineInstruction({ label: 'default', prepare() { const prepared = 1; return {} } })
`)
  assertSelected(file, 'subject', { kind: 'variable', declaration: "const subject = 'Ada'", name: 'subject' })
  assertSelected(file, 'greeting', { kind: 'variable', declaration: 'const greeting = greet(subject)', name: 'greeting' })
  assertSelected(file, 'build.name', { kind: 'variable', declaration: "const name = 'x'", name: 'name' })
  assertSelected(file, 'handler.request', { kind: 'parameter', declaration: 'request: Request', name: 'request' })
  assert.equal(failure(file, 'handler.status', 'missing').segment, 1)
  // A function or class expression has no name of its own on the path.
  assertSelected(file, 'run.local', { kind: 'variable', declaration: 'const local = 1', name: 'local' })
  assertSelected(file, 'Model.field', { kind: 'property', declaration: 'field = 1', name: 'field' })
  assert.equal(failure(file, 'inner', 'missing').segment, 0)
  assert.equal(failure(file, 'Named', 'missing').segment, 0)
  // A default export has no name, so its literal belongs to nothing; a local inside it still belongs to the file.
  assert.equal(failure(file, 'label', 'missing').segment, 0)
  assertSelected(file, 'prepared', { kind: 'variable', declaration: 'const prepared = 1;', name: 'prepared' })
})

test('a type and a default written for one parameter both declare its members', async () => {
  const file = await specimen("function configure(options: { strict: boolean } = { strict: true }) {}\ntype Destination = { kind: 'page' } | { kind: 'file'; path: string }\n")
  assert.deepEqual(described(failure(file, 'configure.options.strict', 'ambiguous').candidates), ['property at 1', 'property at 1'])
  assert.deepEqual(described(failure(file, 'Destination.kind', 'ambiguous').candidates), ['property at 2', 'property at 2'])
  assertSelected(file, 'Destination.path', { kind: 'property', declaration: 'path: string', name: 'path' })
})

test('signatures add no step; their parameters are bindings, except an index signature key', async () => {
  const file = await specimen('interface Dictionary { [key: string]: unknown; (argument: string): void; new (initial: number): Dictionary; method(parameter: number): void }\ntype Handler = (options: { strict: boolean }) => { ok: boolean }\n')
  assert.equal(failure(file, 'Dictionary.key', 'missing').segment, 1)
  assertSelected(file, 'Dictionary.argument', { kind: 'parameter', declaration: 'argument: string', name: 'argument' })
  assertSelected(file, 'Dictionary.initial', { kind: 'parameter', declaration: 'initial: number', name: 'initial' })
  assertSelected(file, 'Dictionary.method.parameter', { kind: 'parameter', declaration: 'parameter: number', name: 'parameter' })
  assertSelected(file, 'Handler.options.strict', { kind: 'property', declaration: 'strict: boolean', name: 'strict' })
  // A returned shape is not the alias's own structure.
  assert.equal(failure(file, 'Handler.ok', 'missing').segment, 1)
})

test('enum members are selected inside their enum', async () => {
  const file = await specimen("enum Color { Red, Green = 'green', 'dark-blue' = 3 }")
  assertSelected(file, 'Color.Red', { kind: 'enum-member', declaration: 'Red', name: 'Red' })
  assertSelected(file, 'Color.Green', { kind: 'enum-member', declaration: "Green = 'green'", name: 'Green' })
  assertSelected(file, 'Color["dark-blue"]', { kind: 'enum-member', declaration: "'dark-blue' = 3", name: "'dark-blue'" })
})

const aliases = `import fallback, { helper as assist, type Context } from './helper.js'
import * as shapes from './shapes.js'
import legacy = require('./legacy.js')
export { Message } from './index.js'
export { assist as support }
export * as everything from './all.js'
function local() {}
export { local }
`

test('an imported or re-exported name is reported with where it comes from, and never followed', async () => {
  const file = await specimen(aliases)
  for (const [selector, construct, from, line] of [
    ['fallback', 'import', './helper.js', 1],
    ['assist', 'import', './helper.js', 1],
    ['Context', 'import', './helper.js', 1],
    ['shapes', 'import', './shapes.js', 2],
    ['legacy', 'import', './legacy.js', 3],
    ['Message', 'export', './index.js', 4],
    ['support', 'export', undefined, 5],
    ['everything', 'export', './all.js', 6],
  ] as const) {
    const unsupported = failure(file, selector, 'unsupported')
    assert.equal(unsupported.construct, construct)
    assert.ok('aliases' in unsupported)
    assert.equal(unsupported.segment, 0)
    assert.equal(unsupported.name, selector)
    assert.deepEqual(
      unsupported.aliases.map((alias) => [alias.from, alias.name.start.line + 1]),
      [[from, line]],
    )
  }
  assert.match(describeSelectionFailure(failure(file, 'assist', 'unsupported')), /assist is imported from ".\/helper.js" at line 1/)
  // The path stops at the alias; nothing after it is looked for.
  const followed = failure(file, 'shapes.Circle.radius', 'unsupported')
  assert.ok('aliases' in followed)
  assert.deepEqual([followed.segment, followed.name], [0, 'shapes'])
  // The name a module exports is not a name this file uses.
  assert.equal(failure(file, 'helper', 'missing').segment, 0)
})

test('a declaration in the file is selected even when the file also exports it by name', async () => {
  const file = await specimen(aliases)
  assertSelected(file, 'local', { kind: 'function', declaration: 'function local() {}', name: 'local' })
})

test('a file with a syntax error declares nothing until it parses', async () => {
  const broken = await specimen('function open( { const inside = 1 }\nexport const after = 2\n')
  assert.deepEqual(broken.index.declarations, [])
  for (const selector of ['after', 'open', 'open.inside']) {
    const refused = failure(broken, selector, 'file-syntax')
    assert.ok(refused.errors.length > 0)
    assert.ok(refused.errors.every((position) => position.offset >= 0 && position.offset <= broken.text.length))
    assert.match(describeSelectionFailure(refused), /syntax error near line 1/)
  }
  // A malformed selector is the author's first problem, whatever state the file is in.
  assert.equal(failure(broken, 'after.', 'selector-syntax').problem, 'expected-name')

  const unterminated = await specimen('const fine = 1\nconst text = "unterminated\nconst later = 2\n')
  assert.equal(failure(unterminated, 'fine', 'file-syntax').errors[0]?.line, 1)
})

test('types TypeScript reads out of documentation comments in JavaScript are not authored structure', async () => {
  const file = await specimen('/** @param {{ a: string }} options */\nfunction configure(options) {}\n/** @typedef {{ b: number }} Shape */\n', '/virtual/specimen.js')
  assertSelected(file, 'configure.options', { kind: 'parameter', declaration: 'options', name: 'options', within: 'configure(options)' })
  assert.equal(failure(file, 'configure.options.a', 'missing').segment, 2)
  assert.equal(failure(file, 'Shape', 'missing').segment, 0)
})

test('offsets are UTF-16 units and lines follow CRLF, after characters outside the BMP', async () => {
  const text = '// 😀 𝒳\r\n/* é */ const 𝒳 = {\r\n\t"😀": 1,\r\n}\r\n'
  const file = await specimen(text)
  assertSelected(file, '𝒳["😀"]', { kind: 'property', declaration: '"😀": 1', name: '"😀"' })
  const selection = file.select('𝒳["😀"]')
  assert.ok(selection.ok)
  // Line 0 is 8 units and CRLF; line 1 is 20 units and CRLF; the name follows one tab on line 2.
  assert.deepEqual(selection.name, { start: { offset: 33, line: 2, character: 1 }, end: { offset: 37, line: 2, character: 5 } })
})

test('a selection carries the file name its index was given, or the name the tree was parsed under', async () => {
  const named = await parser.parse('const a = 1', (sourceFile) => indexDeclarations(sourceFile, { file: 'docs/example.ts' }))
  const unnamed = await parser.parse('const a = 1', (sourceFile) => indexDeclarations(sourceFile), '/virtual/unnamed.ts')
  assert.equal(selectDeclaration(named, 'a').file, 'docs/example.ts')
  assert.equal(selectDeclaration(unnamed, 'a').file, '/virtual/unnamed.ts')
  assert.equal(selectDeclaration(named, 'b').file, 'docs/example.ts')
})

test('an index written in another format is refused', async () => {
  const { index } = await specimen('const a = 1')
  assert.throws(() => selectDeclaration({ ...index, format: 2 } as unknown as DeclarationIndex, 'a'), TypeError)
  assert.throws(() => selectDeclaration(index, []), TypeError)
})

test('backticked tag names are prose, while parsed file tags exclude the comment', async () => {
  for (const tag of ['module', 'packageDocumentation']) {
    const comment = '/** Explain the `@' + tag + '` tag. */'
    const file = await specimen('/** @packageDocumentation */\n' + comment + '\nexport const explained = 1\n')
    assertSelected(file, 'explained', { kind: 'variable', name: 'explained', declaration: 'export const explained = 1', excerpt: comment + '\nexport const explained = 1' })
    const tagged = await specimen(`/** @${tag} */\nexport const marked = 2\n`)
    assertSelected(tagged, 'marked', { kind: 'variable', name: 'marked', declaration: 'export const marked = 2' })
  }
})

test('generic arguments retain authored members and omit plain-reference advice', async () => {
  const file = await specimen('interface Author { profile: Readonly<{ handle: string }>; other: Box<External> }\ninterface External { remote: string }')
  assertSelected(file, 'Author.profile.handle', { kind: 'property', name: 'handle', declaration: 'handle: string' })
  const absent = failure(file, 'Author.other.remote', 'missing')
  assert.deepEqual(absent.typeReferences, [])
  assert.deepEqual(absent.available, [])
  assertSelected(file, 'External.remote', { kind: 'property', name: 'remote', declaration: 'remote: string' })
})

test('an async parser callback holds its lease until it returns or throws', async () => {
  const released = parser.leases.released
  const text = 'const live = 1'
  const value = await parser.parse(text, async (sourceFile) => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(parser.leases.released, released)
    return sourceFile.text
  })
  assert.equal(value, text)
  assert.equal(parser.leases.released, released + 1)
  const expected = new Error('callback failed')
  await assert.rejects(parser.parse(text, async (sourceFile) => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(parser.leases.released, released + 1)
    assert.equal(sourceFile.text, text)
    throw expected
  }), (error) => error === expected)
  assert.equal(parser.leases.released, released + 2)
})
