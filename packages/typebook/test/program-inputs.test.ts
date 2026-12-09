import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

test('later queries keep demanded example and inferred inputs without computing types or collecting unopened projects', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'reader-query-inputs-')))
  const write = (file: string, value: string | object) => {
    const target = path.join(root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
  }
  execFileSync('git', ['init', '-q', root])
  write('.gitignore', 'node_modules/\n*.private\n')
  write('package.json', { name: '@fixture/root', type: 'module' })
  write('tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', types: [] }, files: ['index.ts'] })
  write('index.ts', 'export interface Root { value: 1 }\n')
  write('documentation/typebook.json', { name: 'Query inputs' })
  write('documentation/typedoc.json', { tsconfig: '../tsconfig.json', entryPoints: ['../index.ts'], readme: 'README.md' })
  write('documentation/README.md', '# Examples\n\n```ts twoslash\nconst checked = { value: 2 }\n```\n')
  for (const name of ['used', 'unopened']) {
    write(`examples/${name}/package.json`, { name, type: 'module' })
    write(`examples/${name}/tsconfig.json`, { compilerOptions: { strict: true, module: 'NodeNext', types: [] }, files: ['index.ts'] })
    write(`examples/${name}/pnpm-lock.yaml`, "lockfileVersion: '9.0'\n")
    write(`examples/${name}/index.ts`, `export type Example = import('${name}').Value\n`)
    write(`examples/${name}/node_modules/${name}/package.json`, { types: './value.d.ts' })
    write(`examples/${name}/node_modules/${name}/value.d.ts`, 'export type Value = 3\n')
  }
  write('node_modules/source/package.json', { name: 'source', type: 'module' })
  write('node_modules/source/implementation.ts', 'export interface Source { value: 4 }\n')
  write('node_modules/source/unread.ts', 'export interface Unread { value: 5 }\n')
  const site = new DocumentationSite(new SourceTree(root), await CodeHighlighter.create())
  try {
    for (const file of ['examples/used/index.ts', 'documentation/README.md#example-0', 'node_modules/source/implementation.ts'])
      assert.ok(await site.sourceIdentity(file), `the test actually opens ${file}`)
    const compiler = await site.compiler()
    const typeWork = () => ({ hovers: compiler.work.hovers, completeHovers: compiler.work.completeHovers, syncs: compiler.work.syncs, installRefreshes: compiler.work.installRefreshes })
    const before = typeWork()
    const files = await compiler.use(async (state) => [...await compiler.queryFiles(state)]
      .map((file) => compiler.sourcePlace(file))
      .filter((file) => file !== undefined)
      .map((file) => path.relative(root, file)))
    for (const file of [
      'index.ts', 'tsconfig.json', 'documentation/README.md',
      'examples/used/index.ts', 'examples/used/tsconfig.json', 'examples/used/package.json', 'examples/used/pnpm-lock.yaml',
      'examples/used/node_modules/used/package.json', 'examples/used/node_modules/used/value.d.ts',
      'node_modules/source/implementation.ts', 'node_modules/source/package.json',
    ]) assert.ok(files.includes(file), `${file} is needed to answer a selected program's later queries`)
    assert.equal(files.some((file) => file.startsWith('examples/unopened/')), false, 'an unopened program does not contribute inputs')
    assert.equal(files.includes('node_modules/source/unread.ts'), false, 'one installed source does not bring its neighbors')
    assert.deepEqual(typeWork(), before, 'collecting physical inputs does not refresh the live compiler or compute displays')
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('copied query inputs preserve an installed source identity beneath a nearer package scope', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'reader-version-inputs-')))
  const relocated = realpathSync(mkdtempSync(path.join(tmpdir(), 'reader-version-relocated-')))
  const write = (file: string, value: string | object) => {
    const target = path.join(root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
  }
  write('.gitignore', 'node_modules/\n')
  write('package.json', { name: 'version-inputs', type: 'module' })
  write('tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', types: [] }, files: ['index.ts'] })
  write('index.ts', 'export interface Root { value: 1 }\n')
  write('documentation/typebook.json', { name: 'Version inputs' })
  write('documentation/typedoc.json', { tsconfig: '../tsconfig.json', entryPoints: ['../index.ts'], readme: 'README.md' })
  write('documentation/README.md', '# Version inputs\n')
  write('node_modules/nested/package.json', { name: 'nested', version: '3.0.0' })
  write('node_modules/nested/src/package.json', { type: 'module' })
  const source = 'node_modules/nested/src/implementation.ts'
  write(source, 'export interface Nested { value: 3 }\n')
  const highlighter = await CodeHighlighter.create()
  const site = new DocumentationSite(new SourceTree(root), highlighter)
  try {
    const expected = await site.sourceIdentity(source)
    assert.ok(expected)
    const compiler = await site.compiler()
    const inputs = await compiler.use(async (state) => [...await compiler.queryFiles(state)]
      .map((file) => compiler.sourcePlace(file))
      .filter((file) => file !== undefined)
      .map((file) => path.relative(root, file)))
    // The new reader gets the same authored settings and only the selected
    // query inputs from the installation. It cannot borrow the old package.
    for (const file of new Set([...inputs, '.gitignore', 'package.json', 'documentation/typebook.json', 'documentation/typedoc.json', 'documentation/README.md'])) {
      mkdirSync(path.dirname(path.join(relocated, file)), { recursive: true })
      cpSync(path.join(root, file), path.join(relocated, file))
    }
    const identity = async () => {
      const reader = new DocumentationSite(new SourceTree(relocated), highlighter)
      try { return await reader.sourceIdentity(source) }
      finally { await reader.close() }
    }
    assert.equal(await identity(), expected, 'the same inspection remains current after its inputs are copied')
    rmSync(path.join(relocated, 'node_modules/nested/package.json'))
    assert.notEqual(await identity(), expected, 'the root version, not the nearer module scope, names this installed member')
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(relocated, { recursive: true, force: true })
  }
})
