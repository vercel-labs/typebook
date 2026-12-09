import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { declarationSource, isPackageSource } from '../src/declaration-source.ts'
import { isRecognizedSource } from '../src/source-files.ts'
import { isSourcePath } from '../src/source-paths.ts'
import { SourceTree } from '../src/sources.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'

const base = mkdtempSync(path.join(tmpdir(), 'reader-declaration-maps-'))
after(() => rmSync(base, { recursive: true, force: true }))
function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const authored = '/** Source documentation. */\n\n// Implementation context absent from the .d.ts\n\n\nexport function run(value: string): string {\n  return value.trim()\n}\n'
const declaration = 'export declare function run(value: string): string;\n//# sourceMappingURL=api.d.ts.map\n'
const mapping = { version: 3, file: 'api.d.ts', sourceRoot: '', sources: ['../src/api.ts'], names: [], mappings: 'AAKA' }

test('package source paths retain the last installed-package boundary', () => {
  const cases: readonly [string, boolean][] = [
    ['node_modules/pkg/src/api.ts', true],
    ['examples/app/node_modules/@scope/pkg/src/api.ts', true],
    ['node_modules/outer/node_modules/inner/src/api.ts', true],
    ['node_modules/@scope/file.ts', true],
    ['node_modules/@scope/pkg/src/api.ts', true],
    ['node_modules/@scope\n/pkg/src/api.ts', true],
    ['node_modules/@scope/pkg\n/src/api.ts', true],
    ['node_modules/pkg\n/src/api.ts', true],
    ['node_modules/@scope/\nfile.ts', false],
    ['node_modules/@scope/pkg/src/\nfile.ts', false],
    ['node_modules/pkg/src/file.ts\n', false],
    ['node_modules/pkg/src/file\rname.ts', false],
    ['node_modules/pkg/src/file\u2028name.ts', false],
    ['node_modules/pkg/src/file\u2029name.ts', false],
    ['node_modules/pkg/.github/workflows/check.yml', true],
    ['node_modules/pkg/.gitignore', true],
    ['.github/node_modules/pkg/src/api.ts', false],
    ['node_modules/pkg/.env/secrets.ts', false],
    ['node_modules/pkg/src/image.png', false],
    ['node_modules/pkg/node_modules/file.ts', false],
    ['node_modules/pkg', false],
    ['node_modules/pkg/', false],
    ['node_modules//pkg/file.ts', false],
    ['../node_modules/pkg/file.ts', false],
    ['/node_modules/pkg/file.ts', false],
    ['node_modules/pkg/../file.ts', false],
    ['node_modules/pkg/file\\name.ts', false],
    ['node_modules/pkg/file\0name.ts', false],
  ]
  for (const [file, expected] of cases) assert.equal(isPackageSource(file), expected, file)
})

test('package source path parsing agrees with the old matcher on bounded paths', () => {
  function previous(file: string): boolean {
    const match = /^(?:[^.][^/]*\/)*node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(file)
    return isSourcePath(file) && !!match && isRecognizedSource(match[1]! + '/' + match[2]!) && !match[2]!.split('/').includes('node_modules')
  }
  const names = ['a', '@x', '@', '.github', '.env', 'node_modules', 'file.ts', '', '..']
  for (const a of names) for (const b of names) for (const c of names) for (const d of names) {
    const file = [a, b, c, d].join('/')
    assert.equal(isPackageSource(file), previous(file), file)
  }
})

test('long nonmatching package source paths are rejected', () => {
  assert.equal(isPackageSource(`${'segment/'.repeat(10_000)}missing.ts`), false)
  assert.equal(isPackageSource(`node_modules/pkg/${'segment/'.repeat(10_000)}node_modules`), false)
})
function fixture(name: string): { root: string; tree: SourceTree } {
  const root = path.join(base, name)
  write(root, 'src/api.ts', authored)
  write(root, 'dist/api.d.ts', declaration)
  write(root, 'dist/api.d.ts.map', JSON.stringify(mapping))
  return { root, tree: new SourceTree(root, { recordedInventory: ['src/api.ts'] }) }
}

test('a declaration map uses the authored line, and map edits invalidate the answer inputs', () => {
  const { root, tree } = fixture('workspace')
  const reads = new Reads()
  assert.deepEqual(declarationSource(tree, reads, 'dist/api.d.ts', 24), { file: 'src/api.ts', line: 6, mapped: true })
  assert.ok(reads.dependencies.has('file:dist/api.d.ts.map'))
  assert.ok(reads.dependencies.has('file:src/api.ts'))
  write(root, 'dist/api.d.ts.map', JSON.stringify({ ...mapping, mappings: 'AAMA' }))
  tree.refresh(['dist/api.d.ts.map'])
  assert.equal(declarationSource(tree, new Reads(), 'dist/api.d.ts', 24)?.line, 7)
})

test('missing, malformed, unmapped and escaping targets preserve the declaration fallback', () => {
  const { root, tree } = fixture('fallbacks')
  for (const serialized of ['{}', '{broken', JSON.stringify({ ...mapping, mappings: '' }),
    JSON.stringify({ ...mapping, sources: ['../src/missing.ts'] }),
    JSON.stringify({ ...mapping, sources: ['../../outside.ts'] }),
    JSON.stringify({ ...mapping, sources: ['../private.ts'] })]) {
    write(root, 'dist/api.d.ts.map', serialized)
    tree.refresh(['dist/api.d.ts.map'])
    assert.equal(declarationSource(tree, new Reads(), 'dist/api.d.ts', 24), undefined)
  }
})

test('sourceRoot and renamed map files are resolved from the map, not the declaration', () => {
  const { root, tree } = fixture('source-root')
  write(root, 'dist/api.d.ts', declaration.replace('api.d.ts.map', 'maps/renamed.map'))
  write(root, 'dist/maps/renamed.map', JSON.stringify({ ...mapping, sourceRoot: '../../src/', sources: ['api.ts'] }))
  assert.equal(declarationSource(tree, new Reads(), 'dist/api.d.ts', 24)?.file, 'src/api.ts')
})

for (const prefix of ['', 'examples/consumer/']) test(`installed package maps support source inspection (${prefix || 'root'})`, async () => {
  const root = path.join(base, prefix ? 'nested-consumer' : 'consumer')
  const store = path.join(base, prefix ? 'nested-store/node_modules/@example/plugin' : 'store/node_modules/@example/plugin')
  write(store, 'package.json', JSON.stringify({ name: '@example/plugin', type: 'module', exports: { '.': { types: './dist/api.d.ts' } } }))
  write(store, 'src/api.ts', authored)
  write(store, 'src/private.ts', 'export const secret = 1\n')
  write(store, 'dist/api.d.ts', declaration)
  write(store, 'dist/api.d.ts.map', JSON.stringify(mapping))
  write(root, 'package.json', '{"type":"module"}')
  write(root, 'src/index.ts', `export { run } from '../${prefix}node_modules/@example/plugin/dist/api.js'\n`)
  if (prefix) write(root, `${prefix}tsconfig.json`, JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext' }, include: ['*.ts'] }))
  write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['src'] }))
  write(root, 'documentation/typebook.json', '{"name":"Fixture"}')
  write(root, 'documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write(root, 'README.md', '# Fixture\n')
  mkdirSync(path.join(root, prefix, 'node_modules/@example'), { recursive: true })
  symlinkSync(store, path.join(root, prefix, 'node_modules/@example/plugin'))
  const tree = new SourceTree(root, { recordedInventory: ['src/index.ts', 'package.json', 'tsconfig.json', 'documentation/typebook.json', 'documentation/typedoc.json', 'README.md'] })
  const site = new DocumentationSite(tree, await CodeHighlighter.create())
  try {
    const page = (await site.page('functions/index.run.html')).value
    assert.ok(page?.kind === 'page' && page.found)
    assert.ok(page.main.includes(`href="../files/${prefix}node_modules/@example/plugin/src/api.ts.html#L6"`))
    assert.match(page.main, /@example\/plugin\/src\/api.ts/)
    assert.doesNotMatch(page.main, /dist\/api.d.ts/)
    const source = (await site.page(`files/${prefix}node_modules/@example/plugin/src/api.ts.html`)).value
    assert.ok(source?.kind === 'page' && source.found)
    assert.match(source.main, /id="L6"/)
    assert.match(source.main, /Implementation context absent/)
    const inspected = await site.inspectName(`${prefix}node_modules/@example/plugin/src/api.ts`, authored.indexOf('run('), 0)
    assert.ok(inspected, 'authored package source supports type inspection')
    assert.match(inspected.views[0]!.text, /run.*string/)
    assert.equal(await site.isPublished(`${prefix}node_modules/@example/plugin/src/private.ts`, new Reads()), false)
    assert.equal(await site.isPublished(`${prefix}node_modules/@example/plugin/dist/api.d.ts`, new Reads()), false)
  } finally {
    await site.close()
  }
})

for (const configured of [false, true]) test(`mapped installed sources retain their ${configured ? 'configured' : 'inferred'} implementation graph for hosted inspections without publishing helpers`, async () => {
  const root = path.join(realpathSync(base), configured ? 'configured-consumer' : 'implementation-consumer')
  const installed = 'node_modules/@example/plugin'
  const source = `${installed}/src/api.ts`
  const helper = `${installed}/src/helper.ts`
  const module = configured ? 'normalize-helper' : './helper.js'
  const implementation = authored.replace('value.trim()', 'normalize(value)') + `\nimport { normalize } from '${module}'\n`
  const inventory = ['src/index.ts', 'package.json', 'tsconfig.json', 'documentation/typebook.json', 'documentation/typedoc.json', 'README.md']
  write(root, 'package.json', '{"type":"module"}')
  write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024' }, include: ['src'] }))
  write(root, 'src/index.ts', "export { run } from '@example/plugin'\n")
  write(root, 'documentation/typebook.json', '{"name":"Fixture"}')
  write(root, 'documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write(root, 'README.md', '# Fixture\n')
  write(root, `${installed}/package.json`, JSON.stringify({ name: '@example/plugin', version: '1.0.0', type: 'module', exports: { '.': { types: './dist/api.d.ts' } } }))
  write(root, `${installed}/dist/api.d.ts`, declaration)
  write(root, `${installed}/dist/api.d.ts.map`, JSON.stringify(mapping))
  write(root, source, implementation)
  write(root, helper, 'export function normalize(value: string): string { return value.trim() }\n')
  if (configured) {
    write(root, `${installed}/tsconfig.json`, JSON.stringify({ extends: './config/base.json', include: ['src'] }))
    write(root, `${installed}/config/base.json`, JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', paths: { 'normalize-helper': ['../src/helper.ts'] } } }))
  }
  const highlighter = await CodeHighlighter.create()
  const tree = new SourceTree(root, { recordedInventory: inventory })
  const site = new DocumentationSite(tree, highlighter)
  const hosted = path.join(realpathSync(base), configured ? 'configured-hosted' : 'implementation-hosted')
  let held: readonly string[]
  let identity: string | undefined
  let expected: string | undefined
  try {
    await site.page(`files/${source}.html`)
    // Packaging demands source identities before any reader has requested a hover.
    identity = await site.sourceIdentity(source)
    held = await (await site.compiler()).use(async (state) => state.files)
    assert.ok(held.includes(path.join(root, helper)), 'the private implementation import is held before the first hover')
    if (configured) {
      assert.ok(held.includes(path.join(root, installed, 'tsconfig.json')), 'the installed project config is retained')
      assert.ok(held.includes(path.join(root, installed, 'config/base.json')), 'its extended config is retained')
      const config = `${installed}/config/base.json`
      const original = readFileSync(path.join(root, config), 'utf8')
      write(root, config, original.replace('"strict":true', '"strict":false'))
      tree.refresh([config])
      assert.notEqual(await site.sourceIdentity(source), identity, 'extended compiler options are fingerprinted')
      write(root, config, original)
      tree.refresh([config])
      assert.equal(await site.sourceIdentity(source), identity, 'restoring options restores the identity')
    }
    expected = (await site.inspectName(source, implementation.indexOf('normalize(value)'), 0))?.views[0]?.text
    assert.match(expected!, /normalize\(value: string\): string/)
    assert.equal(await site.isPublished(helper, new Reads()), false)
    // The hosted function copies compiler members and build inputs, not the entire install.
    const files = new Set([...inventory, `${installed}/package.json`, `${installed}/dist/api.d.ts.map`, source])
    for (const file of held) {
      const relative = path.relative(root, file)
      if (!relative.startsWith('..')) files.add(relative)
    }
    for (const [file] of tree.inputs().files) if (tree.read(file).text !== undefined) files.add(file)
    for (const file of files) {
      mkdirSync(path.dirname(path.join(hosted, file)), { recursive: true })
      copyFileSync(path.join(root, file), path.join(hosted, file))
    }
  } finally {
    await site.close()
  }
  // Remove the original install so a matching answer must come from the held inputs.
  rmSync(root, { recursive: true, force: true })
  const copy = new DocumentationSite(new SourceTree(hosted, { recordedInventory: inventory }), highlighter)
  try {
    await copy.page(`files/${source}.html`)
    assert.equal(await copy.sourceIdentity(source), identity)
    assert.equal((await copy.inspectName(source, readFileSync(path.join(hosted, source), 'utf8').indexOf('normalize(value)'), 0))?.views[0]?.text, expected)
    assert.equal(await copy.isPublished(helper, new Reads()), false)
  } finally {
    await copy.close()
  }
})
