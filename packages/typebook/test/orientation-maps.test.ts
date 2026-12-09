// A chapter's orientation names followed to their declarations: through the chapter's own
// imports, a package's exports, barrels, and an example's own project. Each check reads the
// published page and follows its links, as a reader would.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { parseFragment } from 'parse5'
import { byId, text, writeProject, type Project } from './support/rendered-pages.ts'
import { followed, orientationPage } from './support/orientation-pages.ts'

const roles = (...ids: string[]) => ids.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1), question: `What is the ${id}?` }))
const tagged = (summary: string, ...tags: string[]) => `/**\n * ${summary}\n *\n${tags.map((tag) => ` * @orientation ${tag}\n`).join('')} */`
const documents = (...names: string[]) => JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md', projectDocuments: names.map((name) => `../docs/${name}.md`) })
const chapter = (imports: readonly string[], body: string, orientations = '') => `---\nimports: |\n${imports.map((line) => `  ${line}\n`).join('')}${orientations}---\n# A chapter\n\n${body}\n`

/** The projects an answer asked, by their tsconfig, from the dependencies it recorded. */
function projectsAsked(fixture: Project, dependencies: ReadonlyMap<string, unknown>): string[] {
  return [...dependencies.keys()].flatMap((key) => (key.startsWith('compiler:') ? [fixture.tree.relative(key.slice('compiler:'.length))] : key === 'compiler' ? ['the documentation’s'] : []))
}

function edit(fixture: Project, file: string, change: (text: string) => string): void {
  const target = path.join(fixture.tree.root, file)
  writeFileSync(target, change(fixture.tree.text(file)))
  assert.ok(fixture.tree.refresh([file]), `${file} changed`)
}

const explanations = {
  definition: 'Build the instructions and their inspectable sections together.',
  binding: 'Add authored guidance while keeping the product’s preparation.',
  website: 'Choose the engine and product for the website assistant.',
  reference: 'Choose the engine and product for the reference host.',
}

/**
 * A package organized into modules and examples: a module reached by the package's own name,
 * a barrel, and examples with projects of their own. The documentation has a tsconfig
 * of its own, whose entry points re-export the package's sources, so a source file belongs to
 * the package's project and is also read by the documentation's.
 */
function harness(): Promise<Project> {
  const options = { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', types: [] }
  const composition = (name: string) => `orientations:\n  instructions:\n    composition: ${name}\n`
  const imports = ["import { defineInstructions as instruct } from '@acme/kit/guidance'", "import { appendProductInstructions } from '../src/products.js'"]
  return writeProject('orientation-harness', ['src/index.ts'], {
    '.gitignore': 'node_modules/\ndist/\n',
    'package.json': JSON.stringify({ name: '@acme/kit', type: 'module', exports: { '.': './dist/index.js', './guidance': './dist/guidance.js' } }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { ...options, rootDir: 'src', outDir: 'dist', declaration: true }, include: ['src'] }),
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { instructions: { title: 'Instructions in a harness', roles: roles('definition', 'binding', 'composition') } } }),
    'documentation/typedoc.json': JSON.stringify({ tsconfig: './tsconfig.json', entryPoints: ['./api/index.ts'], readme: '../README.md', projectDocuments: ['../docs/website.md', '../docs/reference.md'] }),
    'documentation/tsconfig.json': JSON.stringify({ extends: '../tsconfig.json', include: ['api/*.ts'], compilerOptions: { rootDir: '..', noEmit: true } }),
    'documentation/api/index.ts': "export * from '../../src/guidance.js'\nexport { appendProductInstructions } from '../../src/products.js'\n",
    'src/index.ts': "export * from './guidance.js'\nexport { appendProductInstructions } from './products.js'\n",
    'src/guidance.ts': "export { defineInstructions } from './guidance/instructions.js'\n",
    'src/guidance/instructions.ts': `${tagged(explanations.definition, 'instructions.definition')}\nexport function defineInstructions(sections: readonly string[]) {\n  return { sections }\n}\n`,
    'src/products.ts': `${tagged(explanations.binding, 'instructions.binding')}\nexport function appendProductInstructions() {}\n`,
    'examples/website/tsconfig.json': JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }),
    'examples/website/harness.ts': `import { defineInstructions } from '@acme/kit/guidance'\n\nexport const instructions = defineInstructions([])\n\n${tagged(explanations.website, 'instructions.composition')}\nexport function createSessionComposition() {}\n`,
    'examples/reference/tsconfig.json': JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }),
    'examples/reference/composition.ts': `${tagged(explanations.reference, 'instructions.composition')}\nfunction createPiHostComposition() {}\nexport { createPiHostComposition as compose }\n`,
    'docs/website.md': chapter(
      [...imports, "import { createSessionComposition } from '../examples/website/harness.ts'"],
      'First :orientation[instruct], then :orientation[appendProductInstructions], inside :orientation[createSessionComposition]. Again :orientation[instruct].',
      composition('createSessionComposition'),
    ),
    'docs/reference.md': chapter(
      [...imports, "import { compose as createReferenceHost } from '../examples/reference/composition.js'"],
      'The reference host’s :orientation[createReferenceHost] uses the same :orientation[instruct].',
      composition('createReferenceHost'),
    ),
  })
}

test('two chapters choose different declarations for one role and share the others’ metadata', async () => {
  const fixture = await harness()
  try {
    const website = await orientationPage(fixture.site, 'documents/website.html')
    const reference = await orientationPage(fixture.site, 'documents/reference.html')

    assert.deepEqual(website.markers.map(({ label, role }) => [label, role]), [
      ['instruct', 'definition'],
      ['appendProductInstructions', 'binding'],
      ['createSessionComposition', 'composition'],
      ['instruct', 'definition'],
    ])
    assert.deepEqual(Object.keys(website.maps), ['instructions'], 'repeated markers share one published map')
    // A marker keeps the chapter's name for it. The shared map names a declaration by the name
    // the chapter chose it under, as each composition is, and otherwise as the API publishes it.
    assert.deepEqual(website.maps['instructions']!.map(({ role, label, summary }) => [role, label, summary]), [
      ['definition', 'defineInstructions', explanations.definition],
      ['binding', 'appendProductInstructions', explanations.binding],
      ['composition', 'createSessionComposition', explanations.website],
    ])
    assert.deepEqual(reference.maps['instructions']!.map(({ role, label, summary }) => [role, label, summary]), [
      ['definition', 'defineInstructions', explanations.definition],
      ['binding', 'appendProductInstructions', explanations.binding],
      ['composition', 'createReferenceHost', explanations.reference],
    ])

    // A name reached through the package's own name and a barrel leads to the declaration's API home.
    const definition = await followed(fixture.site, website.url, website.markers[0]!.href)
    assert.equal(definition.url, 'functions/index.defineInstructions.html')
    assert.ok(definition.text.includes(explanations.definition))
    assert.equal(website.maps['instructions']![0]!.href, website.markers[0]!.href, 'a marker and its place in the map lead to the same declaration')
    // The package's own project said what the package's module exports; the API, read by the
    // documentation's project, says where that declaration is published. They agree on the declaration.
    const meaning = await fixture.site.caches.importedDeclaration.get(JSON.stringify(['src/guidance.ts', 'defineInstructions']))
    assert.deepEqual(meaning.value, { kind: 'declaration', file: 'src/guidance/instructions.ts', name: 'defineInstructions' })
    assert.deepEqual(projectsAsked(fixture, meaning.dependencies), ['tsconfig.json'])

    // An example's declaration is not in the API: it leads to its own line in Files, in each example.
    for (const [page, summary, file, written] of [
      [website, explanations.website, 'examples/website/harness.ts', 'export function createSessionComposition() {}'],
      [reference, explanations.reference, 'examples/reference/composition.ts', 'function createPiHostComposition() {}'],
    ] as const) {
      const composition = page.maps['instructions']!.find(({ role }) => role === 'composition')!
      const destination = await followed(fixture.site, page.url, composition.href)
      assert.equal(destination.url, `files/${file}.html`)
      assert.ok(text(byId(destination.main, destination.fragment)!).endsWith(written), 'the link names the line the declaration is written on')
      assert.ok(destination.text.includes(summary))
    }
  } finally {
    await fixture.close()
  }
})

const define = `${tagged('Define the instructions.', 'instructions.definition')}\nexport function define() {}\n`
const bind = `${tagged('Bind the instructions.', 'instructions.binding')}\nexport function bind() {}\n`

test('illustrative markers do not resolve imports or read orientation metadata', async () => {
  const fixture = await writeProject('orientation-illustrative-demand', ['src/index.ts'], {
    'src/index.ts': define,
    'documentation/typedoc.json': documents('illustrated'),
    'docs/illustrated.md': chapter(["import { define } from '../src/index.ts'"], [
      'Mention `define` in prose. Show `:orientation[define]` as syntax.',
      '```md\n:orientation[define]\n```',
      '> ```md\n> :orientation[define]\n> ```',
      '<!-- :orientation[define] -->',
      '![Example :orientation[define] and :orientation[missing]](https://example.com/diagram.png)',
    ].join('\n\n')),
  })
  try {
    const page = await orientationPage(fixture.site, 'documents/illustrated.html')
    assert.deepEqual(page.markers, [])
    assert.deepEqual(page.maps, {})
    const { importedDeclaration, orientationSource, publishedBindings, orientation } = fixture.site.caches
    assert.deepEqual([
      importedDeclaration.work.computed, orientationSource.work.computed,
      publishedBindings.work.computed, orientation.work.computed,
    ], [0, 0, 0, 0], 'showing the syntax asks for no declaration or map')
  } finally {
    await fixture.close()
  }
})

test('rendered examples and captions retain their orientation markers', async () => {
  const fixture = await writeProject('orientation-caption-demand', ['src/index.ts'], {
    'src/index.ts': define,
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { instructions: { title: 'Instructions', roles: roles('definition') } } }),
    'documentation/typedoc.json': documents('captions'),
    'docs/media/example.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
    'docs/captions.md': chapter(["import { define } from '../src/index.ts'"], [
      ':::: markdown-example\nUse :orientation[define].\n::::',
      '::: screenshot media/example.svg\nalt: Example\n\nUse :orientation[define].\n:::',
      '::: test-result\ncommand: node --test\npassed: 1\nfailed: 0\n\nUse :orientation[define].\n:::',
    ].join('\n\n')),
  })
  try {
    const page = await orientationPage(fixture.site, 'documents/captions.html')
    assert.deepEqual(page.markers.map(({ label, role }) => [label, role]), Array.from({ length: 3 }, () => ['define', 'definition']))
    assert.equal(page.maps['instructions']?.[0]?.summary, 'Define the instructions.')
    for (const marker of page.markers) {
      const target = await followed(fixture.site, page.url, marker.href)
      assert.equal(target.url, 'functions/index.define.html')
      assert.ok(target.text.includes('Define the instructions.'))
    }
  } finally {
    await fixture.close()
  }
})

/** One project whose guides each make one mistake, or use one form of name. A mistake in one pattern's metadata leaves the others' maps alone. */
function authoring(): Promise<Project> {
  const guides: Readonly<Record<string, string>> = {
    valid: chapter(["import { define, bind } from '../src/index.ts'"], 'Use :orientation[define] with :orientation[bind].'),
    namespace: chapter(["import * as api from '../src/index.ts'"], 'Use :orientation[api.define].'),
    defaulted: chapter(["import definition from '../src/defaulted.ts'"], 'Use :orientation[definition].'),
    illustrated: chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[define].\n\n```md\nWrite :orientation[anything] where you explain a name.\n```'),
    unimported: chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[bind].'),
    'no-export': chapter(["import { missing } from '../src/index.ts'"], 'Use :orientation[missing].'),
    'no-project': chapter(["import { outside } from '../other/outside.ts'"], 'Use :orientation[outside].'),
    'no-file': chapter(["import { define } from '../src/nowhere.ts'"], 'Use :orientation[define].'),
    'beyond-sources': chapter(["import { define } from '../../elsewhere.ts'"], 'Use :orientation[define].'),
    'other-package': chapter(["import { pad } from 'left-pad'"], 'Use :orientation[pad].'),
    'whole-namespace': chapter(["import * as api from '../src/index.ts'"], 'Use :orientation[api].'),
    'not-a-namespace': chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[define.inner].'),
    'nested-declaration': chapter(["import { inner } from '../src/index.ts'"], 'Use :orientation[inner].'),
    'no-role': chapter(["import { plain } from '../src/index.ts'"], 'Use :orientation[plain].'),
    'unpublished-choice': chapter(["import { secret } from '../src/internal.ts'"], 'Use :orientation[secret].', 'orientations:\n  instructions:\n    definition: secret\n'),
    unpublished: chapter(["import { secret } from '../src/internal.ts'"], 'Use :orientation[secret].'),
    'wrong-role': chapter(["import { define, bind } from '../src/index.ts'"], 'Use :orientation[define].', 'orientations:\n  instructions:\n    binding: define\n'),
    'unknown-role': chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[define].', 'orientations:\n  instructions:\n    bindng: define\n'),
    'unresolved-choice': chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[define].', 'orientations:\n  instructions:\n    binding: bind\n'),
    'mistyped-choices': chapter(["import { define } from '../src/index.ts'"], 'Use :orientation[define].', 'orientations:\n  instructions: define\n'),
    'unknown-pattern': chapter(["import { unconfigured } from '../src/index.ts'"], 'Use :orientation[unconfigured].'),
    'several-patterns': chapter(["import { everywhere } from '../src/index.ts'"], 'Use :orientation[everywhere].'),
    'conflicting-overloads': chapter(["import { clash } from '../src/index.ts'"], 'Use :orientation[clash].'),
    undocumented: chapter(["import { silent } from '../src/index.ts'"], 'Use :orientation[silent].'),
    'private-member': chapter(["import { shown } from '../src/index.ts'"], 'Use :orientation[shown].'),
    'unreadable-tag': chapter(["import { half } from '../src/index.ts'"], 'Use :orientation[half].'),
    ambiguous: chapter(["import { alternative } from '../src/index.ts'"], 'Use :orientation[alternative].'),
    'other-member': chapter(["import { everywhere, alternative } from '../src/index.ts'"], 'Use :orientation[alternative].', 'orientations:\n  choices:\n    definition: everywhere\n'),
    'unparsed-imports': chapter(["import { define from '../src/index.ts'"], 'Use :orientation[define].'),
    'duplicate-imports': chapter(["import { define as local } from '../src/index.ts'", "import { bind as local } from '../src/index.ts'"], 'Use :orientation[local].'),
    'duplicate-plain': chapter(["import { define as local } from '../src/index.ts'", "import { bind as local } from '../src/index.ts'"], 'Use `local`.'),
    'malformed-beside-valid': chapter(["import { muddled } from '../src/index.ts'"], 'Use :orientation[muddled].'),
    // Names that are only shown: in a fence, and in inline code. Each is one that could not be rendered.
    'shown-only': chapter(
      ["import { define, everywhere, plain, muddled } from '../src/index.ts'"],
      'Use :orientation[define].\n\n```md\nWrite :orientation[everywhere], :orientation[plain] or :orientation[muddled].\n```\n\nOr `:orientation[everywhere]` in a sentence.',
    ),
    // Names an object already has. Each is an ordinary identifier, imported and used as any other.
    'odd-names': chapter(["import { define as __proto__, bind as constructor } from '../src/index.ts'"], 'Use :orientation[__proto__], then :orientation[constructor]. `__proto__` links, and `toString` is only code.'),
    'odd-choice': chapter(["import { define as __proto__, bind as constructor } from '../src/index.ts'"], 'Use :orientation[__proto__].', 'orientations:\n  instructions:\n    definition: __proto__\n    binding: constructor\n'),
  }
  return writeProject('orientation-authoring', ['src/index.ts'], {
    '.gitignore': 'src/private.ts\n',
    'documentation/typebook.json': JSON.stringify({
      orientationPatterns: {
        instructions: { title: 'Instructions', roles: roles('definition', 'binding') },
        conflicts: { title: 'Conflicts', roles: roles('first', 'second') },
        undocumented: { title: 'Undocumented', roles: roles('first') },
        hidden: { title: 'Hidden', roles: roles('first', 'second') },
        incomplete: { title: 'Incomplete', roles: roles('first', 'second') },
        choices: { title: 'Choices', roles: roles('definition') },
        defaults: { title: 'Defaults', roles: roles('definition') },
        lifecycle: { title: 'Lifecycle', roles: roles('start') },
        mixed: { title: 'Mixed', roles: roles('first') },
      },
    }),
    'documentation/typedoc.json': documents(...Object.keys(guides)),
    'src/index.ts': [
      define,
      bind,
      '/** Plays no role. */\nexport function plain() {}',
      'export namespace outer { export function inner() {} }\nexport import inner = outer.inner',
      `${tagged('A role in a pattern the site does not configure.', 'unconfigured.role')}\nexport function unconfigured() {}`,
      `${tagged('A role in two patterns.', 'choices.definition', 'lifecycle.start')}\nexport function everywhere() {}`,
      `${tagged('One overload.', 'conflicts.first')}\nexport function clash(value: string): void\n${tagged('One overload.', 'conflicts.second')}\nexport function clash(value: number): void\nexport function clash() {}`,
      '/**\n * @orientation undocumented.first\n */\nexport function silent() {}',
      `${tagged('Shown.', 'hidden.first')}\nexport function shown() {}\n${tagged('Kept inside the module.', 'hidden.second')}\nfunction concealed() {}\nvoid concealed`,
      `${tagged('Half of a pattern.', 'incomplete.first')}\nexport function half() {}\n/**\n * The other half.\n *\n * @orientation incomplete second\n */\nexport function other() {}`,
      `${tagged('Another definition.', 'choices.definition')}\nexport function alternative() {}`,
      '/**\n * A readable tag beside one that is not.\n *\n * @orientation mixed.first\n * @orientation typo\n */\nexport function muddled() {}',
    ].join('\n\n'),
    // Compiled, and not part of the documented API: nothing publishes the file it re-exports from.
    'src/internal.ts': "export { secret } from './private.ts'\n",
    'src/defaulted.ts': `${tagged('Define by default.', 'defaults.definition')}\nexport default function () {}\n`,
    'src/private.ts': `${tagged('A secret explanation.', 'instructions.definition')}\nexport function secret() {}\n`,
    'other/outside.ts': `${tagged('Outside every project.', 'lifecycle.start')}\nexport function outside() {}\n`,
    ...Object.fromEntries(Object.entries(guides).map(([name, guide]) => [`docs/${name}.md`, guide])),
  })
}

test('a name is followed through each form of import, and a marker shown as code asks nothing', async () => {
  const fixture = await authoring()
  try {
    const instructions = [['definition', 'Define the instructions.'], ['binding', 'Bind the instructions.']]
    const valid = await orientationPage(fixture.site, 'documents/valid.html')
    assert.deepEqual(valid.markers.map(({ label, role }) => [label, role]), [['define', 'definition'], ['bind', 'binding']])
    assert.deepEqual(valid.maps['instructions']!.map(({ role, summary }) => [role, summary]), instructions)

    // A member of a namespace import is that module's export. The marker reads as the chapter
    // wrote it; the map, which the chapter did not choose a name for, reads as the API publishes it.
    const namespace = await orientationPage(fixture.site, 'documents/namespace.html')
    assert.deepEqual(namespace.markers.map(({ label, role, href }) => [label, role, href]), [['api.define', 'definition', valid.markers[0]!.href]])
    assert.deepEqual(namespace.maps['instructions']!.map(({ label, href, summary }) => [label, href, summary]), [
      ['define', valid.markers[0]!.href, 'Define the instructions.'],
      ['bind', valid.markers[1]!.href, 'Bind the instructions.'],
    ])

    // A default import is the module's default, here a function without a name of its own that
    // the API does not publish: `default` is the only name it has.
    const defaulted = await orientationPage(fixture.site, 'documents/defaulted.html')
    assert.deepEqual(defaulted.markers.map(({ label, pattern, role }) => [label, pattern, role]), [['definition', 'defaults', 'definition']])
    assert.deepEqual(defaulted.maps['defaults']!.map(({ label, href, summary }) => [label, href, summary]), [['default', defaulted.markers[0]!.href, 'Define by default.']])
    const destination = await followed(fixture.site, defaulted.url, defaulted.markers[0]!.href)
    assert.equal(destination.url, 'files/src/defaulted.ts.html')
    assert.ok(text(byId(destination.main, destination.fragment)!).endsWith('export default function () {}'))

    const illustrated = await orientationPage(fixture.site, 'documents/illustrated.html')
    assert.deepEqual(illustrated.markers.map(({ label }) => label), ['define'], 'the name written in a code block is neither a marker nor an error')

    // Names that could not be rendered are only shown here: one in two patterns, one with no
    // role, one whose tag is unreadable. Rendered, each is an error (the next check); shown, none is.
    const shown = await orientationPage(fixture.site, 'documents/shown-only.html')
    assert.deepEqual(shown.markers.map(({ label, role }) => [label, role]), [['define', 'definition']])
    assert.deepEqual(Object.keys(shown.maps), ['instructions'], 'and no map is published for a pattern only shown')
    const answer = (await fixture.site.page('documents/shown-only.html')).value
    assert.ok(answer?.kind === 'page')
    const reading = text(parseFragment(answer.main))
    assert.ok(reading.includes('Write :orientation[everywhere], :orientation[plain] or :orientation[muddled].'), 'the fenced markers are shown as written')
    assert.ok(reading.includes('Or :orientation[everywhere] in a sentence.'), 'and so is the one in inline code')

    // `__proto__` and `constructor` are names like any other: imported, marked, linked and chosen.
    const odd = await orientationPage(fixture.site, 'documents/odd-names.html')
    assert.deepEqual(odd.markers.map(({ label, role, href }) => [label, role, href]), [['__proto__', 'definition', valid.markers[0]!.href], ['constructor', 'binding', valid.markers[1]!.href]])
    assert.deepEqual(odd.maps['instructions']!.map(({ label, summary }) => [label, summary]), [['define', 'Define the instructions.'], ['bind', 'Bind the instructions.']])
    const oddPage = (await fixture.site.page('documents/odd-names.html')).value
    assert.ok(oddPage?.kind === 'page')
    assert.match(oddPage.main, /<a class="reference" data-destination="api" href="\.\.\/functions\/index\.define\.html"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<code>__proto__<\/code><\/a> links/, 'the name in backticks links as an imported name')
    assert.match(oddPage.main, /and <code>toString<\/code> is only code/, 'a name the document did not import is not found on an object')
    const oddChoice = await orientationPage(fixture.site, 'documents/odd-choice.html')
    assert.deepEqual(oddChoice.maps['instructions']!.map(({ label, summary }) => [label, summary]), [['__proto__', 'Define the instructions.'], ['constructor', 'Bind the instructions.']])
  } finally {
    await fixture.close()
  }
})

test('every name that cannot be followed, and every contradiction, says what is wrong and where', async () => {
  const fixture = await authoring()
  const failure = async (guide: string): Promise<string> => {
    try {
      await orientationPage(fixture.site, `documents/${guide}.html`)
    } catch (error) {
      return (error as Error).message
    }
    return assert.fail(`documents/${guide}.html rendered`)
  }
  try {
    for (const [guide, message] of [
      ['unimported', /docs\/unimported\.md: orientation name bind is not imported by the document \(it imports define\); add it to the frontmatter's imports/],
      ['no-export', /docs\/no-export\.md: orientation name missing imports missing from \.\.\/src\/index\.ts: src\/index\.ts exports no missing/],
      ['no-project', /orientation name outside imports outside from \.\.\/other\/outside\.ts: no TypeScript project of this site reads other\/outside\.ts as a module/],
      ['no-file', /imports define from \.\.\/src\/nowhere\.ts: no TypeScript project of this site reads src\/nowhere\.ts as a module/],
      ['beyond-sources', /imports define from \.\.\/\.\.\/elsewhere\.ts: \.\.\/elsewhere\.ts is not a file of this site's sources/],
      ['other-package', /imports pad from left-pad, which is neither a path from the document nor a module the documented package exports from its sources/],
      ['whole-namespace', /orientation name api: api is a namespace; name one of its exports, as api\.name/],
      ['not-a-namespace', /orientation name define\.inner: define is not a namespace, so it has no define\.name/],
      ['nested-declaration', /imports inner from \.\.\/src\/index\.ts: inner of src\/index\.ts is not a declaration at the top level of a module/],
      ['no-role', /imports plain from \.\.\/src\/index\.ts, which is plain \(src\/index\.ts\); it declares no @orientation role/],
      ['unpublished-choice', /imports secret from \.\.\/src\/internal\.ts, which is secret in src\/private\.ts; the site does not publish that file/],
      ['unpublished', /imports secret from \.\.\/src\/internal\.ts, which is secret in src\/private\.ts; the site does not publish that file/],
      ['wrong-role', /orientations\.instructions\.binding chooses define, which is define \(src\/index\.ts\); it declares instructions\.definition/],
      ['unknown-role', /orientations\.instructions\.bindng names no role of instructions: definition, binding/],
      ['unresolved-choice', /docs\/unresolved-choice\.md: orientation name bind is not imported by the document \(it imports define\)/],
      ['mistyped-choices', /orientations maps each pattern to its roles, and each role to a name the chapter imports/],
      ['unknown-pattern', /Unknown orientation pattern: unconfigured/],
      ['several-patterns', /everywhere \(src\/index\.ts\) takes part in several patterns: choices, lifecycle/],
      ['conflicting-overloads', /clash \(src\/index\.ts\) declares two conflicts roles, first and second/],
      ['undocumented', /silent \(src\/index\.ts\) declares an orientation role without a JSDoc summary/],
      ['private-member', /concealed \(src\/index\.ts\) declares hidden\.second but its module does not export it/],
      // Every tag that names no role is a candidate for the role nothing declares.
      ['unreadable-tag', /^No declaration is incomplete\.second; other \(src\/index\.ts\) has an @orientation tag that names no pattern\.role: incomplete second; muddled \(src\/index\.ts\) has an @orientation tag that names no pattern\.role: typo$/],
      ['malformed-beside-valid', /^muddled \(src\/index\.ts\) has an @orientation tag that names no pattern\.role: typo$/],
      ['duplicate-imports', /^docs\/duplicate-imports\.md: the frontmatter imports two things as local: define from \.\.\/src\/index\.ts, and bind from \.\.\/src\/index\.ts\. Give each its own name$/],
      ['duplicate-plain', /^docs\/duplicate-plain\.md: the frontmatter imports two things as local: define from \.\.\/src\/index\.ts, and bind from \.\.\/src\/index\.ts\. Give each its own name$/],
      ['ambiguous', /Several declarations are choices\.definition: everywhere \(src\/index\.ts\), alternative \(src\/index\.ts\); choose one under orientations\.choices\.definition/],
      ['other-member', /:orientation\[alternative\] is alternative \(src\/index\.ts\), but this chapter's choices map shows everywhere \(src\/index\.ts\) as choices\.definition; choose one under orientations\.choices\.definition/],
      ['unparsed-imports', /docs\/unparsed-imports\.md: the frontmatter's imports are not TypeScript import declarations/],
    ] as const)
      assert.match(await failure(guide), message, guide)

    // Resolving a name publishes nothing: the unpublished file's comment is never read into an answer.
    assert.doesNotMatch(await failure('unpublished'), /secret explanation/i)
    await assert.rejects(fixture.site.caches.orientationSource.get('src/private.ts'), /Orientation source is not published: src\/private\.ts/)
    assert.equal((await fixture.site.caches.orientation.get('')).value.some((member) => member.file === 'src/private.ts'), false, 'and it supplies no candidate')

    // Each mistake belongs to its own document or pattern: a chapter of another pattern reads as written.
    assert.equal((await orientationPage(fixture.site, 'documents/valid.html')).markers.length, 2)
  } finally {
    await fixture.close()
  }
})

const summaries = {
  define: 'Define the instructions.',
  redefine: 'Define the instructions and name their sections.',
  alternate: 'Define a different set of instructions.',
  bind: 'Bind the instructions.',
}

/**
 * A chapter that reaches one declaration under its own name through two barrels, the second of
 * which it never names, and another declaration directly. Neither is part of the documented
 * API, so each leads to its line in Files.
 */
function edited(): Promise<Project> {
  return writeProject('orientation-edits', ['src/index.ts'], {
    'documentation/typebook.json': JSON.stringify({
      orientationPatterns: {
        instructions: { title: 'Instructions', roles: roles('definition', 'binding') },
        lifecycle: { title: 'Lifecycle', roles: roles('start') },
      },
    }),
    'documentation/typedoc.json': documents('use', 'other'),
    'src/index.ts': "import { value } from './unrelated'\n\n/** What instructions are written for. */\nexport interface Target {\n  readonly name: string\n}\n\nexport const published = value\n",
    'src/unrelated.ts': 'export const value = 1\n',
    'src/helpers.ts': `import type { Target } from './index'\n\n/**\n * ${summaries.define} They are written for a {@link Target}.\n *\n * @orientation instructions.definition\n */\nexport function define(target?: Target) {\n  return target\n}\n\n${tagged(summaries.bind, 'instructions.binding')}\nexport function bind() {}\n`,
    'src/alternate.ts': `${tagged(summaries.alternate, 'instructions.definition')}\nexport function define() {}\n`,
    'src/barrel.ts': "export { publicDefinition } from './middle'\n",
    'src/middle.ts': "export { define as publicDefinition } from './helpers'\n",
    'docs/use.md': chapter(
      ["import { publicDefinition as useInstructions } from '../src/barrel.ts'", "import { bind } from '../src/helpers.ts'"],
      'Use :orientation[useInstructions], then :orientation[bind].',
      'orientations:\n  instructions:\n    definition: useInstructions\n',
    ),
    'docs/other.md': '# Another guide\n\nNothing about instructions.\n',
  })
}

const read = (fixture: Project) => orientationPage(fixture.site, 'documents/use.html')
const definitionOf = (page: Awaited<ReturnType<typeof read>>) => page.maps['instructions']!.find(({ role }) => role === 'definition')!

test('a guide’s maps ask the compiler what its imports mean, and nothing about types', async () => {
  const fixture = await edited()
  try {
    const page = await read(fixture)
    assert.deepEqual(page.maps['instructions']!.map(({ label, summary }) => [label, summary]), [
      ['useInstructions', `${summaries.define} They are written for a Target.`],
      ['bind', summaries.bind],
    ])
    const { caches } = fixture.site
    const compiler = await fixture.site.compiler()
    assert.equal(caches.importedDeclaration.work.computed, 2, 'one question for each name the chapter uses')
    assert.deepEqual([compiler.work.hovers, compiler.work.completeHovers], [0, 0], 'no type is displayed')
    assert.deepEqual([caches.display.work.computed, caches.availability.work.computed, caches.declaration.work.computed], [0, 0, 0], 'no declaration is modeled or expanded')
  } finally {
    await fixture.close()
  }
})

test('an unrelated edit asks again what the imports mean and reuses the maps', async () => {
  const fixture = await edited()
  try {
    const before = await fixture.site.page('documents/use.html')
    const { caches } = fixture.site
    const work = () => ({ page: { ...caches.page.work }, meaning: { ...caches.importedDeclaration.work }, declared: { ...caches.orientationSource.work }, members: { ...caches.orientation.work } })
    const first = work()

    // A file the project compiles, which no map reads.
    edit(fixture, 'src/unrelated.ts', (text) => text.replace('= 1', '= 2'))
    const afterSource = await fixture.site.page('documents/use.html')
    const second = work()
    assert.equal(afterSource.fingerprint, before.fingerprint)
    assert.equal(second.page.computed, first.page.computed, 'the page is not rendered again')
    assert.equal(second.meaning.computed - first.meaning.computed, 2, 'the project changed, so each import is asked again')
    assert.equal(second.meaning.unchanged - first.meaning.unchanged, 2, 'and means the declaration it meant')
    assert.equal(second.declared.computed - first.declared.computed, 1, 'only the edited file is read for roles again')
    assert.equal(second.members.computed, first.members.computed, 'and the candidates stand, since it declares what it did')

    // Another guide.
    edit(fixture, 'docs/other.md', (text) => text.replace('Nothing', 'Still nothing'))
    await fixture.site.page('documents/other.html')
    assert.equal((await fixture.site.page('documents/use.html')).fingerprint, before.fingerprint)
    const third = work()
    assert.equal(third.page.computed - second.page.computed, 1, 'only the edited guide is rendered')
    assert.equal(third.meaning.computed, second.meaning.computed, 'a guide is not a compiler input: nothing is asked')
    const compiler = await fixture.site.compiler()
    assert.equal(compiler.work.hovers, 0)
  } finally {
    await fixture.close()
  }
})

test('editing a summary, a role, an export or an import changes the maps that read it', async () => {
  const fixture = await edited()
  try {
    const { caches } = fixture.site
    assert.equal(definitionOf(await read(fixture)).summary, `${summaries.define} They are written for a Target.`)

    // The declaration's own prose.
    const declared = caches.orientationSource.work.computed
    edit(fixture, 'src/helpers.ts', (text) => text.replace(summaries.define, summaries.redefine))
    assert.equal(definitionOf(await read(fixture)).summary, `${summaries.redefine} They are written for a Target.`)
    assert.equal(caches.orientationSource.work.computed - declared, 1, 'only the edited file’s roles are read again')

    // Its role: the chapter's choice no longer fits, and says so. Restoring the role restores the map.
    edit(fixture, 'src/helpers.ts', (text) => text.replace('@orientation instructions.definition', '@orientation instructions.binding'))
    await assert.rejects(read(fixture), /orientations\.instructions\.definition chooses useInstructions, which is define \(src\/helpers\.ts\); it declares instructions\.binding/)
    edit(fixture, 'src/helpers.ts', (text) => text.replace('@orientation instructions.binding\n */\nexport function define', '@orientation instructions.definition\n */\nexport function define'))
    assert.equal((await read(fixture)).markers[0]!.role, 'definition')

    // The export's name: the chapter's import now names nothing, until the chapter follows the rename.
    edit(fixture, 'src/barrel.ts', (text) => text.replace('{ publicDefinition }', '{ publicDefinition as renamedDefinition }'))
    await assert.rejects(read(fixture), /orientation name useInstructions imports publicDefinition from \.\.\/src\/barrel\.ts: src\/barrel\.ts exports no publicDefinition/)
    edit(fixture, 'docs/use.md', (text) => text.replace('publicDefinition as', 'renamedDefinition as'))
    const renamed = await read(fixture)
    assert.deepEqual([renamed.markers[0]!.label, definitionOf(renamed).summary], ['useInstructions', `${summaries.redefine} They are written for a Target.`], 'a renamed export changes neither the chapter’s name nor the declaration')

    // The chapter's import: the same name now means another declaration, with its prose and its place.
    edit(fixture, 'docs/use.md', (text) => text.replace("{ renamedDefinition as useInstructions } from '../src/barrel.ts'", "{ define as useInstructions } from '../src/alternate.ts'"))
    const reimported = await read(fixture)
    assert.deepEqual([reimported.markers[0]!.label, definitionOf(reimported).summary], ['useInstructions', summaries.alternate])
    assert.equal((await followed(fixture.site, reimported.url, reimported.markers[0]!.href)).url, 'files/src/alternate.ts.html')
  } finally {
    await fixture.close()
  }
})

test('an edit to a module the chapter never names changes what its import means', async () => {
  const fixture = await edited()
  try {
    const before = await read(fixture)
    assert.equal(definitionOf(before).summary, `${summaries.define} They are written for a Target.`)
    // Neither the chapter nor the module it imports from changes: only the compiler knows the name now leads elsewhere.
    edit(fixture, 'src/middle.ts', (text) => text.replace("'./helpers'", "'./alternate'"))
    const after = await read(fixture)
    assert.deepEqual([after.markers[0]!.label, definitionOf(after).summary], ['useInstructions', summaries.alternate])
    assert.equal((await followed(fixture.site, after.url, after.markers[0]!.href)).url, 'files/src/alternate.ts.html')
    assert.deepEqual(after.markers[1], before.markers[1], 'the name that was not re-exported is as it was')
  } finally {
    await fixture.close()
  }
})

test('a declaration moved by an edit keeps its own explanation, links and line; what took its place lends it nothing', async () => {
  const fixture = await edited()
  try {
    const target = (page: Awaited<ReturnType<typeof read>>) => fixture.site.page(page.url).then((answer) => (answer.value?.kind === 'page' ? /<div data-summary>[^]*?<a[^>]*href="([^"]*)"[^>]*>(?:<svg[^]*?<\/svg>)?<code>Target<\/code>/.exec(answer.value.main)?.[1] : undefined))
    const before = await read(fixture)
    const place = await followed(fixture.site, before.url, definitionOf(before).href)
    assert.ok(text(byId(place.main, place.fragment)!).endsWith('export function define(target?: Target) {'))
    assert.equal(await target(before), '../interfaces/index.Target.html', 'the explanation’s link is read where the declaration was written')

    // A declaration with a role of its own now stands exactly where `define` stood. Its
    // comment names a `Target` too: its own type parameter, which is no part of the API.
    edit(fixture, 'src/helpers.ts', (text) =>
      text.replace('/**\n * Define', `/**\n * Start a {@link Target} before anything else is defined.\n *\n * @orientation lifecycle.start\n */\nexport function start<Target>(target?: Target) {\n  return target\n}\n\n/**\n * Define`),
    )
    const after = await read(fixture)
    assert.equal(definitionOf(after).summary, `${summaries.define} They are written for a Target.`)
    assert.equal(await target(after), '../interfaces/index.Target.html')
    assert.notEqual(definitionOf(after).href, definitionOf(before).href, 'its line moved')
    const moved = await followed(fixture.site, after.url, definitionOf(after).href)
    assert.ok(text(byId(moved.main, moved.fragment)!).endsWith('export function define(target?: Target) {'), 'and the link moved with it')
    const displaced = await followed(fixture.site, before.url, definitionOf(before).href)
    assert.ok(text(byId(displaced.main, displaced.fragment)!).endsWith('export function start<Target>(target?: Target) {'), 'the old line now holds another declaration')
  } finally {
    await fixture.close()
  }
})

/**
 * One declaration under two of a chapter's names, and declarations exported as defaults. The
 * pattern's four roles are filled by: a function its module exports under another name, a
 * function exported as the default by name, a default function with a name of its own, and
 * one in a file the API does not publish.
 */
function labelled(): Promise<Project> {
  const imports = [
    "import third, { publicMake as first, publicMake as second } from '../src/index.ts'",
    "import fourth from '../src/bound.ts'",
    "import fifth from '../src/composed.ts'",
  ]
  const forward = 'Use :orientation[first], or :orientation[second]; then :orientation[third], :orientation[fourth] and :orientation[fifth].'
  const backward = 'Use :orientation[fifth], :orientation[fourth] and :orientation[third]; then :orientation[second], or :orientation[first].'
  const choice = 'orientations:\n  labels:\n    made: second\n'
  return writeProject('orientation-labels', ['src/index.ts', 'src/bound.ts'], {
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { labels: { title: 'Labels', roles: roles('made', 'defined', 'bound', 'composed') } } }),
    'documentation/typedoc.json': JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts', '../src/bound.ts'], readme: '../README.md', projectDocuments: ['forward', 'backward', 'chosen-forward', 'chosen-backward'].map((name) => `../docs/${name}.md`) }),
    'src/index.ts': `${tagged('Make it.', 'labels.made')}\nfunction make() {}\nexport { make as publicMake }\n\n${tagged('Define it.', 'labels.defined')}\nfunction define() {}\nexport default define\n`,
    'src/bound.ts': `${tagged('Bind it.', 'labels.bound')}\nexport default function bind() {}\n`,
    'src/composed.ts': `${tagged('Compose it.', 'labels.composed')}\nexport default function compose() {}\n`,
    'docs/forward.md': chapter(imports, forward),
    'docs/backward.md': chapter(imports, backward),
    'docs/chosen-forward.md': chapter(imports, forward, choice),
    'docs/chosen-backward.md': chapter(imports, backward, choice),
  })
}

test('each marker keeps its own name, and the map they share names a declaration the same way in any order', async () => {
  const fixture = await labelled()
  try {
    const page = (name: string) => orientationPage(fixture.site, `documents/${name}.html`)
    const [forward, backward, chosenForward, chosenBackward] = await Promise.all(['forward', 'backward', 'chosen-forward', 'chosen-backward'].map(page))
    const written = ['first', 'second', 'third', 'fourth', 'fifth']
    const mapOf = (read: Awaited<ReturnType<typeof page>>) => read.maps['labels']!.map(({ role, label, href, summary }) => [role, label, href, summary])

    // Two names for one declaration each read as written, and lead to the same place.
    assert.deepEqual(forward!.markers.map(({ label, role }) => [label, role]), [['first', 'made'], ['second', 'made'], ['third', 'defined'], ['fourth', 'bound'], ['fifth', 'composed']])
    assert.deepEqual(backward!.markers.map(({ label }) => label), [...written].reverse())
    const hrefOf = (read: Awaited<ReturnType<typeof page>>, label: string) => read.markers.find((marker) => marker.label === label)!.href
    assert.equal(hrefOf(forward!, 'first'), hrefOf(forward!, 'second'))
    for (const label of written) assert.equal(hrefOf(backward!, label), hrefOf(forward!, label), label)

    // The map names each declaration as it is published: by the name the API gives it, or by
    // the name it declares where the API knows it only as a default, or does not publish it.
    const published = [
      ['made', 'publicMake', hrefOf(forward!, 'first'), 'Make it.'],
      ['defined', 'define', hrefOf(forward!, 'third'), 'Define it.'],
      ['bound', 'bind', hrefOf(forward!, 'fourth'), 'Bind it.'],
      ['composed', 'compose', hrefOf(forward!, 'fifth'), 'Compose it.'],
    ]
    assert.deepEqual(mapOf(forward!), published)
    assert.deepEqual(mapOf(backward!), published, 'whichever marker comes first')

    // A name the chapter chose a declaration under is the map's name for it, in either order.
    const chosen = [['made', 'second', hrefOf(forward!, 'first'), 'Make it.'], ...published.slice(1)]
    assert.deepEqual(mapOf(chosenForward!), chosen)
    assert.deepEqual(mapOf(chosenBackward!), chosen)
    assert.deepEqual(chosenBackward!.markers.map(({ label }) => label), [...written].reverse(), 'and the markers still read as written')

    // The defaults lead to their declarations: two API homes, and a line in Files.
    assert.equal((await followed(fixture.site, forward!.url, hrefOf(forward!, 'third'))).url, 'functions/index.default.html')
    assert.equal((await followed(fixture.site, forward!.url, hrefOf(forward!, 'fourth'))).url, 'functions/bound.default.html')
    const composed = await followed(fixture.site, forward!.url, hrefOf(forward!, 'fifth'))
    assert.equal(composed.url, 'files/src/composed.ts.html')
    assert.ok(text(byId(composed.main, composed.fragment)!).endsWith('export default function compose() {}'))
  } finally {
    await fixture.close()
  }
})

const scoped = {
  actual: 'Open the target the author imported.',
  decoy: 'Open the target the documentation’s project would choose.',
}

/**
 * An example with a project of its own, which the documentation's project also includes. The
 * two resolve `#reference` differently: the example to `actual.ts`, the documentation to
 * `decoy.ts`. Both files declare the same names, and both classes have API pages, so either
 * answer is a destination that exists.
 */
function overlapping(): Promise<Project> {
  const options = { strict: true, module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', types: [], noEmit: true }
  const target = (summary: string) => `export class Reference {}\n\n${tagged(summary, 'flow.target')}\nexport function open() {}\n`
  return writeProject('orientation-overlapping', ['src/index.ts'], {
    'tsconfig.json': JSON.stringify({ compilerOptions: { ...options, paths: { '#reference': ['./src/decoy.ts'] } }, include: ['src', 'examples'] }),
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { flow: { title: 'Flow', roles: roles('entry', 'target') } } }),
    'documentation/typedoc.json': documents('use'),
    'src/index.ts': "export { Reference as Actual } from './actual'\nexport { Reference as Decoy } from './decoy'\n",
    'src/actual.ts': `/** The author imported this class. */\n${target(scoped.actual)}`,
    'src/decoy.ts': `/** The documentation’s project chooses this different class. */\n${target(scoped.decoy)}`,
    'examples/flow/tsconfig.json': JSON.stringify({ compilerOptions: { ...options, paths: { '#reference': ['../../src/actual.ts'] } }, include: ['*.ts'] }),
    'examples/flow/index.ts': `import { Reference } from '#reference'\nexport { open } from '#reference'\n\n/**\n * Follow {@link Reference} to begin.\n *\n * @orientation flow.entry\n */\nexport function begin() {\n  return new Reference()\n}\n`,
    'docs/use.md': chapter(["import { begin, open } from '../examples/flow/index.ts'"], 'Use :orientation[begin], then :orientation[open].', 'orientations:\n  flow:\n    target: open\n'),
  })
}

test('a name in an example means what the example’s own project makes it mean, though the documentation’s project also reads the file', async () => {
  const fixture = await overlapping()
  try {
    const flow = async () => (await orientationPage(fixture.site, 'documents/use.html')).maps['flow']!
    const [entry, target] = await flow()
    // Measured before any declaration page is opened: the guide alone asked the example's project.
    const { caches } = fixture.site
    const compiler = await fixture.site.compiler()
    assert.deepEqual([compiler.work.hovers, caches.display.work.computed, caches.declaration.work.computed], [0, 0, 0], 'asking another project displays and models nothing')

    // The explanation's link is the class the example imported, not the one spelled like it that
    // the documentation's project would find. Both have pages.
    assert.deepEqual(entry!.links, [{ label: 'Reference', href: '../classes/index.Actual.html' }])
    for (const published of ['classes/index.Actual.html', 'classes/index.Decoy.html']) assert.ok((await fixture.site.page(published)).value?.kind === 'page')
    // The name the example re-exports is the declaration its own project resolves.
    assert.equal(target!.summary, scoped.actual)
    const opened = await followed(fixture.site, 'documents/use.html', target!.href)
    assert.equal(opened.url, 'files/src/actual.ts.html')
    assert.ok(text(byId(opened.main, opened.fragment)!).endsWith('export function open() {}'))

    // Each answer records the project that gave it.
    const links = await caches.summaryLinks.get(JSON.stringify({ kind: 'orientation', file: 'examples/flow/index.ts', name: 'begin' }))
    assert.deepEqual(links.value, { Reference: 'index.Actual' })
    const meaning = await caches.importedDeclaration.get(JSON.stringify(['examples/flow/index.ts', 'open']))
    assert.deepEqual(meaning.value, { kind: 'declaration', file: 'src/actual.ts', name: 'open' })
    assert.deepEqual([projectsAsked(fixture, links.dependencies), projectsAsked(fixture, meaning.dependencies)], [['examples/flow/tsconfig.json'], ['examples/flow/tsconfig.json']])

    // The example's project decides: when it resolves the name elsewhere, both answers follow.
    edit(fixture, 'examples/flow/tsconfig.json', (config) => config.replace('../../src/actual.ts', '../../src/decoy.ts'))
    const [movedEntry, movedTarget] = await flow()
    assert.deepEqual(movedEntry!.links, [{ label: 'Reference', href: '../classes/index.Decoy.html' }])
    assert.equal(movedTarget!.summary, scoped.decoy)
    // And the documentation's project does not: changing what it resolves the name to changes nothing here.
    const before = await fixture.site.page('documents/use.html')
    edit(fixture, 'tsconfig.json', (config) => config.replace('./src/decoy.ts', './src/actual.ts'))
    const after = await fixture.site.page('documents/use.html')
    assert.equal(after.fingerprint, before.fingerprint)
    assert.deepEqual((await flow())[0]!.links, [{ label: 'Reference', href: '../classes/index.Decoy.html' }])
  } finally {
    await fixture.close()
  }
})

test('an explanation written in an example the documentation’s project does not read links what the example imported', async () => {
  const options = { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', types: [] }
  const fixture = await writeProject('orientation-summary-scope', ['src/index.ts'], {
    'package.json': JSON.stringify({ name: '@acme/kit', type: 'module', exports: { '.': './dist/index.js' } }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { ...options, rootDir: 'src', outDir: 'dist', declaration: true }, include: ['src'] }),
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { instructions: { title: 'Instructions', roles: roles('definition') } } }),
    'documentation/typedoc.json': documents('use'),
    // `Reference` is also a published class of its own: the example's name for `Actual` is spelled like it.
    'src/index.ts': '/** The target the author imported. */\nexport class Actual {}\n/** A different API with the local spelling. */\nexport class Reference {}\n/** Not part of what the example imports. */\nexport class Unrelated {}\n',
    'examples/flow/tsconfig.json': JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }),
    'examples/flow/index.ts': "import { Actual as Reference } from '@acme/kit'\n\n/**\n * Follow {@link Reference} to build these instructions, not {@link Unrelated} or {@link Local}.\n *\n * @orientation instructions.definition\n */\nexport function compose() {\n  return new Reference()\n}\n\nexport class Local {}\n",
    'docs/use.md': chapter(["import { compose } from '../examples/flow/index.ts'"], 'Call :orientation[compose].'),
  })
  try {
    const [definition] = (await orientationPage(fixture.site, 'documents/use.html')).maps['instructions']!
    assert.equal(definition!.summary, 'Follow Reference to build these instructions, not Unrelated or Local.')
    // Only the name the example imported is a link, and it leads to what the example imported.
    // A name the example does not import is not found in the API by its spelling, and a class
    // the example declares for itself has no API page.
    assert.deepEqual(definition!.links, [{ label: 'Reference', href: '../classes/index.Actual.html' }])
    const links = await fixture.site.caches.summaryLinks.get(JSON.stringify({ kind: 'orientation', file: 'examples/flow/index.ts', name: 'compose' }))
    assert.deepEqual(links.value, { Reference: 'index.Actual', Local: null })
    assert.deepEqual(projectsAsked(fixture, links.dependencies), ['examples/flow/tsconfig.json'])
  } finally {
    await fixture.close()
  }
})
