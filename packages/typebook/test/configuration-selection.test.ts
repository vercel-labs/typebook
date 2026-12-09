import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { buildSite } from '../src/build.ts'
import { readConfiguration } from '../src/configuration.ts'
import { openReader, startDevelopmentReader } from '../src/development-reader.ts'
import { publishedFiles } from '../src/source-files.ts'
import { SourceTree } from '../src/sources.ts'

/** Two real settings files select different homes and extra files in one Git checkout. */
function fixture() {
  const base = mkdtempSync(path.join(tmpdir(), 'typebook-config-'))
  const root = path.join(base, 'project')
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write('package.json', JSON.stringify({ name: 'configuration-fixture', type: 'module' }))
  execFileSync('git', ['init', '-q', root])
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2024', module: 'NodeNext' }, include: ['src'] }))
  write('src/index.ts', 'export interface Address { readonly street: string }\nexport function address(): Address { return { street: "Here" } }\n')
  write('README.md', '# Ordinary reader\n')
  write('team.md', '# Team reader\n')
  write('LICENSE.private', 'Selected license terms.\n')
  write('LICENSE.bak', 'Withheld backup.\n')
  write('documentation/typebook.json', JSON.stringify({ name: 'Ordinary', typedoc: 'typedoc.json' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('config/team/settings.json', JSON.stringify({
    name: 'Team', typedoc: 'api.json', files: { include: ['LICENSE.private'] },
    onboarding: 'chapters.json', documentationRoots: [{ path: 'guides', section: 'getting-started' }],
  }))
  write('config/team/api.json', JSON.stringify({ tsconfig: '../../tsconfig.json', entryPoints: ['../../src/index.ts'], readme: '../../team.md' }))
  write('config/team/chapters.json', JSON.stringify({ pages: [{ id: 'index' }] }))
  write('guides/index.md', '# Team introduction\n\nStart here.\n')
  return { base, root, write, close: () => rmSync(base, { recursive: true, force: true }) }
}

test('each reader uses its selected configuration for pages, chapters and file publication', async (t) => {
  const f = fixture()
  const ordinary = await openReader({ root: f.root })
  const team = await openReader({ root: f.root, settingsFile: './config/team/settings.json' })
  t.after(async () => {
    await Promise.all([ordinary.site.close(), team.site.close()])
    f.close()
  })
  assert.equal(ordinary.site.caches.page.work.computed, 0, 'opening a reader does not render pages')
  assert.equal(team.site.caches.page.work.computed, 0)
  assert.equal(publishedFiles(ordinary.tree, new Reads()).includes('LICENSE.private'), false)
  assert.equal(publishedFiles(team.tree, new Reads()).includes('LICENSE.private'), true)
  assert.equal(publishedFiles(team.tree, new Reads()).includes('LICENSE.bak'), false)
  const home = (await ordinary.site.page('index.html')).value
  const other = (await team.site.page('index.html')).value
  assert.ok(home?.kind === 'page' && other?.kind === 'page')
  assert.match(home.main, /Ordinary reader/)
  assert.match(other.main, /Team reader/)
  const chapter = (await team.site.page('getting-started/index.html')).value
  assert.ok(chapter?.kind === 'page' && chapter.found)
  assert.match(chapter.main, /Team introduction/)
  assert.equal((await team.site.caches.configuration.get('')).value.packageRoot, '.', 'nested settings still document the root package by default')

  // Editing the selected settings invalidates only that reader's dependent answers.
  f.write('config/team/settings.json', JSON.stringify({ name: 'Changed team', typedoc: 'api.json', files: { include: [] } }))
  team.tree.refresh(['config/team/settings.json'])
  assert.equal(publishedFiles(team.tree, new Reads()).includes('LICENSE.private'), false)
  assert.equal((await team.site.caches.configuration.get('')).value.name, 'Changed team')
  assert.equal((await ordinary.site.caches.configuration.get('')).value.name, 'Ordinary')
})

test('root-level settings retain config-relative paths and a project-root package default', () => {
  const f = fixture()
  try {
    f.write('docs.json', JSON.stringify({ name: 'At root', typedoc: 'api.json', onboarding: 'chapters.json' }))
    f.write('api.json', JSON.stringify({ tsconfig: 'tsconfig.json', entryPoints: ['src/index.ts'], readme: 'README.md' }))
    f.write('chapters.json', JSON.stringify({ pages: [{ id: 'index' }] }))
    f.write('onboarding/index.md', '# Root introduction\n')
    const config = readConfiguration(new SourceTree(f.root, { settingsFile: 'docs.json' }), new Reads())
    assert.equal(config.packageRoot, '.')
    assert.equal(config.tsconfig, 'tsconfig.json')
    assert.equal(config.readme, 'README.md')
    assert.equal(config.onboarding?.pages[0]?.title, 'Root introduction')
  } finally { f.close() }
})

test('a name edit updates branding while reusing API answers, and a replacement compiler answers source changes', async (t) => {
  const f = fixture()
  f.write('src/extra.ts', 'export {}\n')
  const { site, tree } = await openReader({ root: f.root })
  t.after(async () => {
    tree.close()
    await site.close()
    f.close()
  })
  const route = 'functions/index.address.html'
  const at = readFileSync(path.join(f.root, 'src/index.ts'), 'utf8').indexOf('address()')
  const read = async () => {
    const page = (await site.page(route)).value
    assert.ok(page?.kind === 'page' && page.found)
    const inspected = await site.inspectName('src/index.ts', at, 0)
    assert.ok(inspected)
    return { page, inspected }
  }
  const before = await read()
  assert.match(before.inspected.views[0]?.text ?? '', /address\(\): Address/)
  assert.match((await site.document(route))?.html ?? '', /Ordinary/)
  const compiler = await site.compiler()
  const work = () => ({
    references: site.caches.references.work.computed,
    declarations: site.caches.declaration.work.computed,
    displays: site.caches.display.work.computed,
    nameDisplays: site.caches.nameDisplay.work.computed,
    nameDefinitions: site.caches.nameDefinition.work.computed,
    hovers: compiler.work.hovers,
    syncs: compiler.work.syncs,
  })
  const warm = work()

  f.write('documentation/typebook.json', JSON.stringify({ name: 'Changed branding', typedoc: 'typedoc.json' }))
  tree.refresh(['documentation/typebook.json'])
  assert.deepEqual(await read(), before, 'the API page and source inspection retain their answers')
  const branded = await site.document(route)
  assert.match(branded?.html ?? '', /Changed branding/)
  assert.doesNotMatch(branded?.html ?? '', /Ordinary/)
  assert.equal(await site.compiler(), compiler, 'a name edit keeps the selected compiler')
  assert.deepEqual(work(), warm, 'equal API inputs reuse compiler-derived answers and ask no native work')

  // Selecting another entry replaces the compiler. Its predecessor's cached
  // answers must be invalidated, and the changed source must actually be read.
  f.write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts', '../src/extra.ts'], readme: '../README.md' }))
  f.write('src/index.ts', 'export interface Address { readonly street: string }\nexport function address(): number { return 42 }\n')
  tree.refresh(['documentation/typedoc.json', 'src/index.ts'])
  const changed = await read()
  const replacement = await site.compiler()
  assert.notEqual(replacement, compiler)
  assert.notEqual(changed.page.main, before.page.main)
  assert.match(changed.inspected.views[0]?.text ?? '', /address\(\): number/)
  assert.ok(site.caches.declaration.work.computed > warm.declarations)
  assert.ok(site.caches.nameDisplay.work.computed > warm.nameDisplays)
  assert.ok(replacement.work.hovers > 0, 'the replacement compiler answered the new type')
})

test('a built reader retains its selected configuration and refuses a conflicting serve selection', async (t) => {
  const f = fixture()
  let opened: Awaited<ReturnType<typeof startDevelopmentReader>> | undefined
  t.after(async () => { await opened?.close(); f.close() })
  const built = path.join(f.base, 'site')
  const report = await buildSite({ root: f.root, out: built, settingsFile: 'config/team/settings.json' })
  assert.equal(report.manifest.settings.settingsFile, 'config/team/settings.json')
  assert.match(readFileSync(path.join(built, 'index.html'), 'utf8'), /Team reader/)
  assert.ok('files/LICENSE.private.html' in report.manifest.files)
  assert.equal('files/LICENSE.bak.html' in report.manifest.files, false)
  await assert.rejects(startDevelopmentReader({ root: f.root, built, port: 0, host: '127.0.0.1', settingsFile: 'documentation/typebook.json' }), /was built with --config config\/team\/settings.json/)
  const reader = opened = await startDevelopmentReader({ root: f.root, built, port: 0, host: '127.0.0.1' })
  const address = reader.server.address()
  assert.ok(address && typeof address !== 'string')
  const get = (route: string) => fetch(`http://127.0.0.1:${address.port}/${route}`)
  assert.match(await (await get('index.html')).text(), /Team reader/)
  assert.match(await (await get('files/LICENSE.private.html')).text(), /Selected license terms/)
  assert.equal((await get('files/LICENSE.bak.html')).status, 404)
  // A live edit bypasses the built page and still uses the same selected settings.
  f.write('team.md', '# Updated team reader\n')
  reader.tree.refresh(['team.md'])
  assert.match(await (await get('index.html')).text(), /Updated team reader/)
})

test('an explicit missing or out-of-project configuration is an error, not a fallback', async () => {
  const f = fixture()
  try {
    for (const settingsFile of ['', '../outside.json', '..\\outside.json', 'config/../../outside.json', '/tmp/docs.json', 'C:\\docs.json', 'a\0b'])
      await assert.rejects(openReader({ root: f.root, settingsFile }), /--config names a file within the project root/)
    const missing = await openReader({ root: f.root, settingsFile: 'missing.json' })
    try {
      await assert.rejects(missing.site.page('index.html'), /missing.json/)
      assert.throws(() => publishedFiles(missing.tree, new Reads()), /selected configuration missing.json does not exist/)
    } finally { await missing.site.close() }
  } finally { f.close() }
})

test('an occupied address refuses another reader while the existing one stays usable', { timeout: 15_000 }, async () => {
  const f = fixture()
  const first = await startDevelopmentReader({ root: f.root, port: 0, host: '127.0.0.1' })
  try {
    const address = first.server.address()
    assert.ok(address && typeof address !== 'string')
    await assert.rejects(startDevelopmentReader({ root: f.root, port: address.port, host: '127.0.0.1' }), { code: 'EADDRINUSE' })
    assert.match(await (await fetch(`http://127.0.0.1:${address.port}/index.html`)).text(), /Ordinary reader/)
  } finally {
    await first.close()
    f.close()
  }
})
