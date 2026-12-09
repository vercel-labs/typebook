// Orientation maps joined from their three owners: a declaration's JSDoc role, the site's
// pattern, and the chapter's marker. These are the parts that need no project: what one file
// declares, what a document imports, and the join. `orientation-maps.test.ts` follows a
// chapter's names through the compiler.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { API } from 'typescript/async'
import { documentImports, importedModule, readImports } from '../src/document-imports.ts'
import { renderMarkdown, withTrailingMarkup, type LinkContext } from '../src/guides.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import {
  memberPlace,
  orientationDeclarations,
  requireShown,
  resolveMap,
  roleChoices,
  type OrientationDeclaration,
  type OrientationMember,
  type OrientationPattern,
  type RoleChoice,
} from '../src/orientation.ts'
import { renderGuide } from '../src/render/pages.ts'
import { renderOrientationMap } from '../src/render/shell.ts'

const api = new API()
after(() => api.close())

/** What `text` declares, read from its syntax tree as the reader reads a published file. */
async function declared(text: string): Promise<readonly OrientationDeclaration[]> {
  const lease = await api.createSourceFile('/project/src/file.ts', text)
  try {
    return orientationDeclarations(lease.sourceFile)
  } finally {
    await lease.dispose()
  }
}

const inFile = async (file: string, text: string): Promise<OrientationMember[]> => (await declared(text)).map((declaration) => ({ ...declaration, file }))

/** A chapter's choices by role. */
const chosen = (choices: Readonly<Record<string, RoleChoice>> = {}) => new Map(Object.entries(choices))

const pattern: OrientationPattern = {
  title: 'Instructions in a harness',
  roles: [
    { id: 'definition', label: 'Definition', question: 'What is defined?' },
    { id: 'binding', label: 'Product binding', question: 'How is it provided?' },
    { id: 'composition', label: 'Composition', question: 'Where is it used?' },
  ],
}

const guidance = `import type { Instructions } from './contracts.js'

/**
 * Build model instructions and the corresponding inspectable sections together.
 *
 * Section IDs must be nonempty and unique.
 *
 * @see [Assemble a harness](../../documentation/onboarding/assemble.md)
 * @orientation instructions.definition
 */
export function defineInstructions(sections: readonly string[]): Instructions {
  return { sections }
}
`
const products = `/**
 * Add authored guidance while retaining the product's preparation and disposal.
 *
 * @orientation instructions.binding
 * @orientation instructions.binding
 */
export function appendProductInstructions() {}
`
const harness = `// #region composition
/**
 * Choose the engine, product, and local environment for this website assistant.
 *
 * @orientation instructions.composition
 */
export async function createSessionComposition() {}

/** Not part of any pattern. */
export const other = 1
`

let members: OrientationMember[]
before(async () => {
  members = [
    ...(await inFile('src/guidance/instructions.ts', guidance)),
    ...(await inFile('src/products/instructions.ts', products)),
    ...(await inFile('examples/website-assistant/harness.ts', harness)),
  ]
})

test('a declaration declares its role in its own JSDoc; its summary is its first paragraph', () => {
  assert.deepEqual(
    members.map(({ file, name, exported, line, roles, summaries, unreadable }) => [file, name, exported, line, roles, summaries, unreadable]),
    [
      ['src/guidance/instructions.ts', 'defineInstructions', true, 11, [{ pattern: 'instructions', role: 'definition' }], ['Build model instructions and the corresponding inspectable sections together.'], []],
      ['src/products/instructions.ts', 'appendProductInstructions', true, 7, [{ pattern: 'instructions', role: 'binding' }], ["Add authored guidance while retaining the product's preparation and disposal."], []],
      ['examples/website-assistant/harness.ts', 'createSessionComposition', true, 7, [{ pattern: 'instructions', role: 'composition' }], ['Choose the engine, product, and local environment for this website assistant.'], []],
    ],
    'a repeated identical tag is one role; a declaration without a tag declares nothing',
  )
})

const comment = '/** Define the text.\n * @orientation instructions.definition\n */'
const defined = { name: 'define', exported: true, roles: [{ pattern: 'instructions', role: 'definition' }], summaries: ['Define the text.'], unreadable: [] }

// Each layout is the same declaration. Its role, summary and name do not depend on how the
// comment ends or how the module exports it; only the line its name is written on differs.
for (const [layout, text, line] of [
  ['a direct export', `${comment}\nexport function define() {}`, 4],
  ['a comment that ends on its line', `${comment} export function define() {}`, 3],
  ['a single-line comment', '/** Define the text. @orientation instructions.definition */ export function define() {}', 1],
  ['a later export', `${comment}\nfunction define() {}\nexport { define }`, 4],
  ['a renamed export', `${comment}\nfunction define() {}\nexport { define as definition }`, 4],
  ['a default export of its name', `${comment}\nfunction define() {}\nexport default define`, 4],
  ['a default export of a constant', `${comment}\nconst define = () => {}\nexport default define`, 4],
  ['a default export of a class', `${comment}\nclass define {}\nexport default define`, 4],
  ['a named default function', `${comment}\nexport default function define() {}`, 4],
  ['an exported constant', `${comment}\nexport const define = () => {}`, 4],
  ['a type exported by a type-only list', `${comment}\ninterface define {}\nexport type { define }`, 4],
  ['an indented declaration after other code', `const before = 1\n\n  ${comment}\n  export   async   function   define() {}`, 6],
] as const)
  test(`a declaration keeps its role, summary and name as ${layout}`, async () => {
    assert.deepEqual(await declared(text), [{ ...defined, line }])
  })

test('what a module does not export from itself is recorded, not dropped', async () => {
  assert.deepEqual(await declared(`${comment}\nfunction define() {}`), [{ ...defined, exported: false, line: 4 }])
  assert.deepEqual(await declared(`${comment}\nfunction define() {}\nexport { define } from './elsewhere'`), [{ ...defined, exported: false, line: 4 }], 're-exporting another module’s name exports nothing of this one')
  assert.deepEqual(await declared(`${comment}\nexport default function () {}`), [{ ...defined, name: 'default', line: 4 }], 'an anonymous default export is named default')
  assert.deepEqual(await declared(`export class Store {\n  ${comment}\n  read() {}\n}\nnamespace inner { ${comment}\n export function define() {} }`), [], 'a role belongs to a declaration at the top level of its module')
})

test('a tag is what TypeScript reads as one: a mention in prose is a tag that names no role, and code is not a comment', async () => {
  assert.deepEqual(await declared('/** Reads the @orientation tag of a comment. */\nexport const text = "@orientation instructions.definition"'), [
    { name: 'text', exported: true, line: 2, roles: [], summaries: ['Reads the'], unreadable: ['tag of a comment.'] },
  ])
})

test('overloads are one declaration: their comments are read together and never chosen between', async () => {
  const [agreeing] = await declared(`${comment}\nexport function define(a: string): void\n${comment}\nexport function define(a: number): void\nexport function define(a: unknown): void {}`)
  assert.deepEqual(agreeing, { ...defined, line: 4 })
  const [conflicting] = await declared(
    `${comment}\nexport function define(a: string): void\n/** Define the text.\n * @orientation instructions.binding\n */\nexport function define(a: number): void\nexport function define(a: unknown): void {}`,
  )
  assert.deepEqual(conflicting!.roles, [{ pattern: 'instructions', role: 'definition' }, { pattern: 'instructions', role: 'binding' }])
  const [differing] = await declared(`${comment}\nexport function define(a: string): void\n/** Define numbers.\n * @orientation instructions.definition\n */\nexport function define(a: number): void\nexport function define(a: unknown): void {}`)
  assert.deepEqual(differing!.summaries, ['Define the text.', 'Define numbers.'])
})

test('a map fills each role with its one candidate, or the chapter chooses among several', async () => {
  const map = resolveMap('instructions', pattern, members, chosen())
  assert.deepEqual(map.roles.map((role) => [role.label, role.member.name]), [
    ['Definition', 'defineInstructions'],
    ['Product binding', 'appendProductInstructions'],
    ['Composition', 'createSessionComposition'],
  ])
  const [another] = await inFile('examples/reference-app/composition.ts', '/**\n * Compose the reference host.\n *\n * @orientation instructions.composition\n */\nexport function createPiHostComposition() {}\n')
  assert.throws(() => resolveMap('instructions', pattern, [...members, another!], chosen()), /Several declarations are instructions\.composition: createSessionComposition \(examples\/website-assistant\/harness\.ts\), createPiHostComposition \(examples\/reference-app\/composition\.ts\); choose one under orientations\.instructions\.composition/)
  // The chapter's name for its choice is its own; the declaration it resolved to fills the role.
  assert.equal(resolveMap('instructions', pattern, [...members, another!], chosen({ composition: { written: 'compose', member: another! } })).roles[2]!.member.name, 'createPiHostComposition')
  assert.throws(() => resolveMap('instructions', pattern, members.slice(1), chosen()), /^Error: No declaration is instructions\.definition$/)
  assert.throws(() => resolveMap('elsewhere', undefined, members, chosen()), /Unknown orientation pattern: elsewhere/)
})

test('a choice is the declaration the chapter imported, and must declare the role it is chosen for', () => {
  const [definition, binding] = members
  assert.throws(
    () => resolveMap('instructions', pattern, members, chosen({ composition: { written: 'compose', member: binding! } })),
    /orientations\.instructions\.composition chooses compose, which is appendProductInstructions \(src\/products\/instructions\.ts\); it declares instructions\.binding/,
  )
  assert.throws(
    () => resolveMap('instructions', pattern, members, chosen({ definition: { written: 'define', member: { ...definition!, roles: [{ pattern: 'elsewhere', role: 'definition' }] } } })),
    /chooses define, which is defineInstructions \(src\/guidance\/instructions\.ts\); it declares no instructions role/,
  )
  assert.throws(() => resolveMap('instructions', pattern, members, chosen({ compositon: { written: 'compose', member: binding! } })), /orientations\.instructions\.compositon names no role of instructions: definition, binding, composition/)
})

test('metadata that contradicts itself is an error of the pattern it is in, and of no other', async () => {
  const file = 'src/broken.ts'
  const broken = async (text: string) => [...members, ...(await inFile(file, text))]
  const two = await broken('/**\n * A.\n * @orientation instructions.definition\n * @orientation instructions.binding\n */\nexport const a = 1\n')
  assert.throws(() => resolveMap('instructions', pattern, two, chosen()), /a \(src\/broken\.ts\) declares two instructions roles, definition and binding/)
  const undocumented = await broken('/**\n * @orientation instructions.definition\n */\nexport const a = 1\n')
  assert.throws(() => resolveMap('instructions', pattern, undocumented, chosen()), /a \(src\/broken\.ts\) declares an orientation role without a JSDoc summary/)
  const unknown = await broken('/** A.\n * @orientation instructions.typo\n */\nexport const a = 1\n')
  assert.throws(() => resolveMap('instructions', pattern, unknown, chosen()), /a \(src\/broken\.ts\) declares instructions\.typo, which is not a role of instructions: definition, binding, composition/)
  const hidden = await broken('/** A.\n * @orientation instructions.definition\n */\nconst a = 1\n')
  assert.throws(() => resolveMap('instructions', pattern, hidden, chosen()), /a \(src\/broken\.ts\) declares instructions\.definition but its module does not export it/)
  const differing = await broken('/** A.\n * @orientation instructions.binding\n */\nexport function a(): void\n/** B.\n * @orientation instructions.binding\n */\nexport function a(x: 1): void\nexport function a() {}\n')
  assert.throws(() => resolveMap('instructions', pattern, differing, chosen()), /a \(src\/broken\.ts\) declares its role in comments with different summaries/)

  // The same mistakes in another pattern leave this map as it is.
  for (const elsewhere of [two, undocumented, unknown, hidden, differing].map((list) => list.map((member) => (member.file === file ? { ...member, roles: member.roles.map((role) => ({ ...role, pattern: 'lifecycle' })) } : member))))
    assert.equal(resolveMap('instructions', pattern, elsewhere, chosen()).roles.length, 3)

  const unreadable = [...members.slice(1), ...(await inFile(file, '/** A.\n * @orientation instructions definition\n */\nexport const a = 1\n'))]
  assert.throws(() => resolveMap('instructions', pattern, unreadable, chosen()), /No declaration is instructions\.definition; a \(src\/broken\.ts\) has an @orientation tag that names no pattern\.role: instructions definition/)
})

test('a tag that names no role is reported even beside one that does', async () => {
  const file = 'src/mixed.ts'
  const mixed = await inFile(file, '/** A.\n * @orientation instructions.definition\n * @orientation typo\n * @orientation also wrong\n */\nexport const a = 1\n')
  assert.deepEqual(mixed[0]!.roles, [{ pattern: 'instructions', role: 'definition' }])
  assert.deepEqual(mixed[0]!.unreadable, ['typo', 'also wrong'])
  const problem = /^Error: a \(src\/mixed\.ts\) has an @orientation tag that names no pattern\.role: typo, also wrong$/
  // As the one candidate for its role, as one of several, as a chapter's choice, and under a marker.
  assert.throws(() => resolveMap('instructions', pattern, [...members.slice(1), ...mixed], chosen()), problem)
  assert.throws(() => resolveMap('instructions', pattern, [...members, ...mixed], chosen()), problem)
  assert.throws(() => resolveMap('instructions', pattern, members, chosen({ definition: { written: 'define', member: mixed[0]! } })), problem)
  assert.throws(() => memberPlace(mixed[0]!), problem)
  // It is a mistake of the pattern it does name: a map of another pattern stands.
  const lifecycle: OrientationPattern = { title: 'Lifecycle', roles: [{ id: 'start', label: 'Start', question: 'Where does it start?' }] }
  const [start] = await inFile('src/start.ts', '/** Start.\n * @orientation lifecycle.start\n */\nexport const start = 1\n')
  assert.equal(resolveMap('lifecycle', lifecycle, [...members, ...mixed, start!], chosen()).roles[0]!.member.name, 'start')
})

test('a role may have any name a pattern gives it', () => {
  // Role ids are a site's own words; one that an object treats specially is still a role.
  const odd: OrientationPattern = { title: 'Odd', roles: [{ id: '__proto__', label: 'Prototype', question: 'What is it made from?' }, { id: 'constructor', label: 'Constructor', question: 'What makes it?' }] }
  const member = (name: string, role: string): OrientationMember => ({ file: 'src/odd.ts', name, exported: true, line: 1, roles: [{ pattern: 'odd', role }], summaries: [`${name}.`], unreadable: [] })
  const [first, second, third] = [member('first', '__proto__'), member('second', 'constructor'), member('third', '__proto__')]
  assert.deepEqual(resolveMap('odd', odd, [first, second], chosen()).roles.map((role) => [role.id, role.member.name]), [['__proto__', 'first'], ['constructor', 'second']])
  const choice = new Map([['__proto__', { written: 'made', member: third }]])
  assert.deepEqual(resolveMap('odd', odd, [first, second, third], choice).roles.map((role) => role.member.name), ['third', 'second'], 'a choice for such a role is honored, not dropped')
  assert.throws(() => resolveMap('odd', odd, [first, second], new Map([['toString', { written: 'made', member: first }]])), /orientations\.odd\.toString names no role of odd: __proto__, constructor/)
})

test('a marker shows the one place its declaration declares, and the chapter’s map agrees', async () => {
  const [definition, , composition] = members
  assert.deepEqual(memberPlace(definition!), { pattern: 'instructions', role: 'definition' })
  const [several] = await inFile('src/a.ts', '/** A.\n * @orientation instructions.definition\n * @orientation lifecycle.start\n */\nexport const a = 1\n')
  assert.throws(() => memberPlace(several!), /a \(src\/a\.ts\) takes part in several patterns: instructions, lifecycle/)
  const [two] = await inFile('src/a.ts', '/** A.\n * @orientation instructions.definition\n * @orientation instructions.binding\n */\nexport const a = 1\n')
  assert.throws(() => memberPlace(two!), /a \(src\/a\.ts\) declares two instructions roles, definition and binding/)
  const [unreadable] = await inFile('src/a.ts', '/** A.\n * @orientation instructions\n */\nexport const a = 1\n')
  assert.throws(() => memberPlace(unreadable!), /a \(src\/a\.ts\) has an @orientation tag that names no pattern\.role: instructions/)
  const [plain] = await inFile('src/a.ts', '/** A.\n * @orientation instructions.definition\n */\nexport const a = 1\n')
  assert.throws(() => memberPlace({ ...plain!, roles: [] }), /^Error: a \(src\/a\.ts\) declares no @orientation role$/)

  const map = resolveMap('instructions', pattern, members, chosen())
  requireShown(map, 'compose', composition!, 'composition')
  const [another] = await inFile('examples/reference-app/composition.ts', '/** Compose the reference host.\n * @orientation instructions.composition\n */\nexport function createPiHostComposition() {}\n')
  assert.throws(
    () => requireShown(map, 'compose', another!, 'composition'),
    /:orientation\[compose\] is createPiHostComposition \(examples\/reference-app\/composition\.ts\), but this chapter's instructions map shows createSessionComposition \(examples\/website-assistant\/harness\.ts\) as instructions\.composition; choose one under orientations\.instructions\.composition/,
  )
  assert.throws(() => requireShown(map, 'compose', another!, 'typo'), /declares instructions\.typo, which is not a role of instructions: definition, binding, composition/)
})

test('a chapter’s role choices are a pattern’s roles by name, or nothing', () => {
  assert.deepEqual(roleChoices(undefined), {})
  assert.deepEqual(roleChoices({ instructions: { composition: 'compose' } }), { instructions: { composition: 'compose' } })
  for (const mistaken of ['compose', { instructions: 'compose' }, { instructions: { composition: ['compose'] } }, [{ instructions: {} }]])
    assert.throws(() => roleChoices(mistaken), /orientations maps each pattern to its roles, and each role to a name the chapter imports/)
})

/** A frontmatter import block as the reader reads one. */
async function imported(text: string) {
  const lease = await api.createSourceFile('/project/document-imports.ts', text)
  try {
    return readImports(lease.sourceFile)
  } finally {
    await lease.dispose()
  }
}

test('a document’s imports keep the name the module exports beside the name the document uses', async () => {
  assert.deepEqual(
    await imported(
      "import { defineInstructions } from '@acme/kit/guidance'\nimport type { A, B as C } from '../../x.ts'\nimport { type D, default as E } from \"./d.js\"\nimport F, * as G from './g.ts'\nimport { createSessionComposition } from '../../examples/website-assistant/harness.ts'",
    ),
    {
      bindings: [
        { local: 'defineInstructions', imported: 'defineInstructions', from: '@acme/kit/guidance' },
        { local: 'A', imported: 'A', from: '../../x.ts' },
        { local: 'C', imported: 'B', from: '../../x.ts' },
        { local: 'D', imported: 'D', from: './d.js' },
        { local: 'E', imported: 'default', from: './d.js' },
        { local: 'F', imported: 'default', from: './g.ts' },
        { local: 'G', imported: '*', from: './g.ts' },
        { local: 'createSessionComposition', imported: 'createSessionComposition', from: '../../examples/website-assistant/harness.ts' },
      ],
    },
  )
  assert.deepEqual(await imported("import { a from './x.ts'"), { problem: "the frontmatter's imports are not TypeScript import declarations" }, 'a block that does not parse is not half-read')
  assert.deepEqual(importedModule('documentation/onboarding/assemble.md', '../../src/session/define-session.js'), { file: 'src/session/define-session.ts' })
  assert.deepEqual(importedModule('documentation/onboarding/assemble.md', '@acme/kit/guidance'), { specifier: '@acme/kit/guidance' })
})

test('a name the document imports twice has one meaning, or the block has none', async () => {
  // TypeScript's parser accepts each of these; only one says a single thing.
  for (const [block, problem] of [
    ["import { first as local } from './first'\nimport { second as local } from './second'", 'the frontmatter imports two things as local: first from ./first, and second from ./second. Give each its own name'],
    ["import { first as local, second as local } from './api'", 'the frontmatter imports two things as local: first from ./api, and second from ./api. Give each its own name'],
    ["import local from './api'\nimport * as local from './api'", 'the frontmatter imports two things as local: default from ./api, and everything from ./api. Give each its own name'],
    ["import { define } from './first'\nimport { define } from './second'", 'the frontmatter imports two things as define: define from ./first, and define from ./second. Give each its own name'],
  ] as const)
    assert.deepEqual(await imported(block), { problem }, block)
  assert.deepEqual(
    await imported("import { define } from './api'\nimport { type define, other } from './api'"),
    { bindings: [{ local: 'define', imported: 'define', from: './api' }, { local: 'other', imported: 'other', from: './api' }] },
    'the same export under the same name, written twice, is one binding',
  )
})

test('every identifier is a name a document may import under', async () => {
  // Names an object already has, or treats specially. Each is an ordinary identifier to TypeScript.
  const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '__defineGetter__']
  const read = await imported(names.map((name) => `import { begin as ${name} } from './${name}.ts'`).join('\n'))
  assert.ok('bindings' in read)
  assert.deepEqual(read.bindings.map(({ local, imported, from }) => [local, imported, from]), names.map((name) => [name, 'begin', `./${name}.ts`]))
  const imports = documentImports(read.bindings)
  for (const name of names) assert.deepEqual(imports.get(name), { local: name, imported: 'begin', from: `./${name}.ts` }, name)
  assert.equal(imports.size, names.length)
  // What the document did not import is not found, whatever an object would answer for it.
  const none = documentImports([])
  for (const name of names) assert.equal(none.has(name), false, name)
  // The answer an import block is remembered as keeps every one of them.
  assert.deepEqual((JSON.parse(JSON.stringify(read)) as typeof read), read)
  assert.deepEqual(await imported("import { first as __proto__ } from './a'\nimport { second as __proto__ } from './b'"), {
    problem: 'the frontmatter imports two things as __proto__: first from ./a, and second from ./b. Give each its own name',
  })
})

let context: LinkContext
before(async () => {
  context = {
    page: 'getting-started/assemble.html',
    file: 'documentation/onboarding/assemble.md',
    index: { modules: [], declarations: {}, names: {} },
    homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    guides: {},
    exists: () => false,
    source: (file) => (file === 'examples/website-assistant/harness.ts' ? harness : undefined),
    highlighter: await CodeHighlighter.create(),
    imports: documentImports([{ local: 'createSessionComposition', imported: 'createSessionComposition', from: '../../examples/website-assistant/harness.ts' }]),
  }
})

test('a marker wraps the link it was resolved to and names its role; without a place it is an ordinary link', () => {
  const link = '<a class="reference" href="../files/examples/website-assistant/harness.ts.html#L7"><code>compose</code></a>'
  const orientation = (name: string) => (name === 'compose' ? { pattern: 'instructions', role: 'composition', link } : undefined)
  const body = renderMarkdown('# Assemble\n\nThe example’s :orientation[compose] chooses. And :orientation[createSessionComposition] too.\n\n```md\n:orientation[shown]\n```\n', { ...context, orientation })
  assert.ok(body.html.includes(`<harness-orientation-map data-pattern="instructions" current-role="composition">${link}</harness-orientation-map>`))
  assert.match(body.html, /And <a class="reference" data-destination="source" href="\.\.\/files\/examples\/website-assistant\/harness\.ts\.html#L7"[^>]*><svg[\s\S]*?<\/svg><code>createSessionComposition<\/code><\/a> too/, 'a name without a place keeps the link of an imported name')
  assert.equal(body.html.match(/<harness-orientation-map/g)?.length, 1, 'a marker shown as code is not rendered')
  assert.deepEqual(body.orientations, ['instructions'])

  const template = renderOrientationMap(resolveMap('instructions', pattern, members, chosen()), (member) => ({ link: `<a href="#${member.name}">${member.name}</a>`, summary: `<p>${member.summaries[0]}</p>` }))
  assert.match(template, /^<template data-orientation-pattern="instructions" data-title="Instructions in a harness"><section data-role="definition" data-label="Definition" data-question="What is defined\?"><a href="#defineInstructions">defineInstructions<\/a><div data-summary><p>Build model instructions/)
  assert.equal(template.match(/<section data-role=/g)?.length, 3, 'one section per role, in the pattern’s order')

  // A guide shows what follows its opening heading, and a chapter shows the whole: both end with the map.
  const published = withTrailingMarkup(body, template)
  assert.ok(published.html.endsWith(template) && published.opening?.rest.endsWith(template))
  assert.ok(renderGuide(context.page, 'Assemble', [], published).text.includes(template), 'a guide with an opening heading publishes its map')
})
