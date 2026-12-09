// An example that is its own package: its own manifest says it is an ES module, and it imports
// a dependency installed in its own node_modules, absent from the root's install, which is
// reached only through that dependency's `exports`. Inspecting a name in it is answered as the
// example's authors read it, with the documented package's exports still leading to its sources.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

let base: string
let root: string
let tree: SourceTree
let site: DocumentationSite

const plugin = 'examples/plugin/plugin.ts'
const installed = 'examples/plugin/node_modules/@fixture/skills'

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

before(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'typebook-nested-'))
  root = path.join(base, 'project')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  const options = { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', verbatimModuleSyntax: true }
  // The documented package: an ES module whose one export is built from src/.
  write('.gitignore', 'node_modules/\ndist/\n')
  write('package.json', JSON.stringify({ name: '@acme/kit', version: '1.0.0', type: 'module', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } } }))
  write('tsconfig.json', JSON.stringify({ compilerOptions: { ...options, rootDir: 'src', outDir: 'dist', declaration: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('src/index.ts', 'export interface Kit {\n  readonly name: string\n}\n\nexport function kit(): Kit {\n  return { name: "kit" }\n}\n')
  write('README.md', "# Fixture\n\n```ts twoslash\nimport { kit } from '@acme/kit'\nconst checked = kit()\n```\n")
  // An example inside the package, with only its own tsconfig: the package's manifest is its nearest.
  write('examples/app/tsconfig.json', JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }))
  write('examples/app/app.ts', "import { kit } from '@acme/kit'\nimport { defineSkill } from '@fixture/skills'\n\nexport const app = kit()\nexport const rooted = defineSkill<string>('rooted')\n")
  // An example that is its own package, with its own install.
  write('examples/plugin/package.json', JSON.stringify({ name: 'plugin-lesson', private: true, type: 'module', dependencies: { '@fixture/skills': 'file:vendor/skills.tgz' } }))
  write('examples/plugin/pnpm-lock.yaml', "lockfileVersion: '9.0'\n# skills 1.0.0\n")
  write('examples/plugin/tsconfig.json', JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }))
  write(
    plugin,
    [
      "import { defineSkill } from '@fixture/skills'",
      "import { kit } from '@acme/kit'",
      '',
      'interface TestingInput {',
      '  readonly suite: string',
      '}',
      '',
      "export const addTest = defineSkill<TestingInput>('add-test')",
      'export const owner = kit()',
      '',
    ].join('\n'),
  )
  // Reached only through `exports`: no `types` or `main`, and a different declaration for `require`.
  write(
    `${installed}/package.json`,
    JSON.stringify({
      name: '@fixture/skills',
      version: '1.0.0',
      type: 'module',
      exports: { '.': { import: { types: './dist/index.d.ts' }, require: { types: './dist/legacy.d.cts' } } },
    }),
  )
  write(`${installed}/dist/index.d.ts`, 'export interface DynamicSkill<I> {\n  readonly id: string\n  run(input: I): void\n}\nexport declare function defineSkill<I>(id: string): DynamicSkill<I>\n')
  // The root installs a different package of the same name: the example's own install is nearer.
  write('node_modules/@fixture/skills/package.json', JSON.stringify({ name: '@fixture/skills', version: '0.9.0', type: 'module', exports: { '.': { types: './index.d.ts' } } }))
  write('node_modules/@fixture/skills/index.d.ts', 'export interface RootSkill<I> {\n  readonly root: I\n}\nexport declare function defineSkill<I>(id: string): RootSkill<I>\n')
  write(`${installed}/dist/legacy.d.cts`, 'export interface LegacySkill<I> {\n  readonly legacy: I\n}\nexport declare function defineSkill<I>(id: string): LegacySkill<I>\n')
  // An example whose manifest's `imports` choose an authored helper by module kind.
  write(
    'examples/flavors/package.json',
    JSON.stringify({ name: 'flavors', private: true, type: 'module', imports: { '#flavor': { import: './esm.js', require: './cjs.js' } } }),
  )
  write('examples/flavors/tsconfig.json', JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }))
  write('examples/flavors/main.ts', "import { flavor } from '#flavor'\n\nexport const picked = flavor\n")
  write('examples/flavors/esm.ts', "export const flavor = 'esm' as const\n")
  write('examples/flavors/cjs.ts', "export const flavor = 'cjs' as const\n")
  tree = new SourceTree(root)
  site = new DocumentationSite(tree, await CodeHighlighter.create())
})

after(async () => {
  await site.close()
  rmSync(base, { recursive: true, force: true })
})

function at(file: string, name: string): number {
  const offset = readFileSync(path.join(root, file), 'utf8').indexOf(name)
  assert.ok(offset >= 0, name)
  return offset
}

async function shown(file: string, name: string): Promise<string | undefined> {
  return (await site.inspectName(file, at(file, name), 0))?.views[0]?.text
}

function edit(file: string, text: string): void {
  write(file, text)
  assert.ok(tree.refresh([file]), `${file} changed`)
}

test("a name in a nested ES module is inferred through its own install's exports, nearer than the root's", async () => {
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: DynamicSkill<TestingInput>')
  assert.equal(await shown(plugin, 'owner'), 'const owner: Kit', "the documented package's exports still lead to its sources")
  assert.equal(await shown('examples/app/app.ts', 'rooted'), 'const rooted: RootSkill<string>', "without its own install, an example finds the root's")
  const inspection = await site.inspectName(plugin, at(plugin, 'addTest'), 0)
  assert.equal(inspection?.definition, 'files/examples/plugin/plugin.ts.html#L8', 'declared in the authored file, at its own line')
  assert.equal((await site.inspectName(plugin, at(plugin, 'defineSkill'), 0))?.definition, undefined, 'an installed dependency has no page')
  assert.equal(await site.isPublished(`${installed}/dist/index.d.ts`, new Reads()), false, 'and is not a published file')

  const compiler = await site.compiler()
  const hovers = compiler.work.hovers
  const identity = await site.sourceIdentity(plugin)
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: DynamicSkill<TestingInput>')
  assert.equal(compiler.work.hovers, hovers, 'asked again, it is the remembered answer')
  assert.equal(await site.sourceIdentity(plugin), identity)
})

test("the example's manifest and lockfile are inputs to its project, and to nothing else's", async () => {
  const manifest = 'examples/plugin/package.json'
  const authored = readFileSync(path.join(root, manifest), 'utf8')
  const identity = await site.sourceIdentity(plugin)
  const documentation = await site.inspection()

  // Without `type: module` the example is CommonJS, and its import takes the `require` condition.
  const { type: _type, ...commonJs } = JSON.parse(authored) as Record<string, unknown>
  edit(manifest, JSON.stringify(commonJs))
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: LegacySkill<TestingInput>')
  const commonJsIdentity = await site.sourceIdentity(plugin)
  assert.notEqual(commonJsIdentity, identity)
  edit(manifest, authored)
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: DynamicSkill<TestingInput>', 'an ES module again')
  const restored = await site.sourceIdentity(plugin)
  assert.equal(restored, identity, 'the same inputs are the same project')

  // The lockfile identifies what is installed beside it.
  const lockfile = 'examples/plugin/pnpm-lock.yaml'
  const locked = readFileSync(path.join(root, lockfile), 'utf8')
  edit(lockfile, `${locked}# skills 1.0.1\n`)
  const relocked = await site.sourceIdentity(plugin)
  assert.notEqual(relocked, restored, 'another install is another project state')
  assert.equal(await site.inspection(), documentation, "the documentation's own project does not read the example's install")
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: DynamicSkill<TestingInput>')
  edit(lockfile, locked)
  assert.equal(await site.sourceIdentity(plugin), identity)
  assert.equal(await shown(plugin, 'addTest'), 'const addTest: DynamicSkill<TestingInput>')
})

test('an example without its own manifest, and a checked example, read as before', async () => {
  assert.equal(await shown('examples/app/app.ts', 'app'), 'const app: Kit')
  const example = "import { kit } from '@acme/kit'\nconst checked = kit()"
  assert.ok(readFileSync(path.join(root, 'README.md'), 'utf8').includes(example))
  assert.equal((await site.inspectName('README.md#example-0', example.indexOf('checked'), 0))?.views[0]?.text, 'const checked: Kit')
})

test('switching module kind back and forth, an edit to the helper now chosen is always seen', async () => {
  const main = 'examples/flavors/main.ts'
  const manifest = 'examples/flavors/package.json'
  const authored = readFileSync(path.join(root, manifest), 'utf8')
  const { type: _type, ...commonJs } = JSON.parse(authored) as Record<string, unknown>
  assert.equal(await shown(main, 'picked'), 'const picked: "esm"')
  const identities = new Map<string, string | undefined>([['esm', await site.sourceIdentity(main)]])
  for (let round = 1; round <= 2; round++) {
    edit(manifest, JSON.stringify(commonJs))
    assert.equal(await shown(main, 'picked'), 'const picked: "cjs"', `round ${round}: CommonJS chooses cjs.ts`)
    identities.set(`cjs ${round}`, await site.sourceIdentity(main))
    edit(manifest, authored)
    assert.equal(await shown(main, 'picked'), 'const picked: "esm"', `round ${round}: an ES module chooses esm.ts`)
    identities.set(`esm ${round}`, await site.sourceIdentity(main))
    // The helper the project now reads changes; the answer must follow it.
    edit('examples/flavors/esm.ts', `export const flavor = 'esm${round}' as const\n`)
    assert.equal(await shown(main, 'picked'), `const picked: "esm${round}"`, `round ${round}: the chosen helper's edit is seen`)
    edit('examples/flavors/esm.ts', "export const flavor = 'esm' as const\n")
    assert.equal(await shown(main, 'picked'), 'const picked: "esm"')
  }
  // The same manifest and helpers are the same project, whatever was read in between.
  assert.equal(identities.get('esm 1'), identities.get('esm'), 'an ES module again is the same project')
  assert.equal(identities.get('esm 2'), identities.get('esm'))
  assert.equal(identities.get('cjs 2'), identities.get('cjs 1'), 'and CommonJS again is the same CommonJS project')
  assert.notEqual(identities.get('cjs 1'), identities.get('esm'))
})
