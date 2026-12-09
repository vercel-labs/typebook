import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildSite, buildSiteFrom, sourcesSinceBuild } from '../src/build.ts'
import { openReader } from '../src/development-reader.ts'
import { SourceTree } from '../src/sources.ts'

test('a build reusing warm answers retains the private configuration and prose they need', async (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-input-ownership-')))
  const root = path.join(base, 'project')
  const out = path.join(base, 'site')
  const settingsFile = 'vendor/typebook.json'
  const readme = 'vendor/README.md'
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  t.after(() => rmSync(base, { recursive: true, force: true }))
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  write('.gitignore', 'vendor/\n')
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('src/index.ts', 'export interface Kept { readonly value: string }\n')
  write(settingsFile, JSON.stringify({ name: 'Private configuration' }))
  write('vendor/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: 'README.md' }))
  write(readme, '# Private prose\n\nWords required by the home page.\n')
  const reader = await openReader({ root, settingsFile })
  try {
    await reader.staticAnswer('index.html')
    const { configuration, page } = reader.site.caches
    const warm = { configurations: configuration.work.computed, reusedPages: page.work.reused }
    const report = await buildSiteFrom(reader, out)
    assert.equal(report.attempts, 1)
    assert.equal(configuration.work.computed, warm.configurations, 'the warmed configuration was reused')
    assert.ok(page.work.reused > warm.reusedPages, 'the build reused pages rendered before its attempt began')
    assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /Words required by the home page/)
    for (const file of [settingsFile, 'vendor/typedoc.json', readme])
      assert.ok(file in report.manifest.sources.files, `${file} remains required even when its answer was reused`)
    assert.deepEqual(report.manifest.sources.published.filter((file) => file.startsWith('vendor/')), [], 'the required private inputs are not public source pages')
    const changed = () => sourcesSinceBuild(report.manifest, new SourceTree(root, { settingsFile, recordedInventory: report.manifest.sources.published }))
    assert.deepEqual(changed(), [])

    write(readme, '# Private prose\n\nThe required prose changed.\n')
    assert.deepEqual(changed(), [readme], 'an ignored but required input still invalidates the built site')
    reader.tree.refresh([path.join(root, readme)])
    await buildSiteFrom(reader, out)
    assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /The required prose changed/)
    assert.doesNotMatch(readFileSync(path.join(out, 'index.html'), 'utf8'), /Words required by the home page/)

    write(settingsFile, JSON.stringify({ name: 'Changed private configuration' }))
    assert.deepEqual(changed().toSorted(), [readme, settingsFile].sort(), 'the ignored settings remain required too')
    reader.tree.refresh([path.join(root, settingsFile)])
    await buildSiteFrom(reader, out)
    assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /Changed private configuration/)
  } finally {
    await reader.site.close()
  }
})

for (const boundary of ['after the last route', 'while finishing compiler work'] as const) {
  test(`a watched build retries a configuration change ${boundary}`, async (t) => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-stale-configuration-')))
    const root = path.join(base, 'project')
    const out = path.join(base, 'site')
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), text)
    }
    const configuration = (entry: string) => JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: [`../src/${entry}.ts`], readme: '../README.md' })
    mkdirSync(root)
    execFileSync('git', ['init', '-q', root])
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
    write('documentation/typebook.json', JSON.stringify({ name: 'Configuration during a build' }))
    write('documentation/typedoc.json', configuration('first'))
    write('README.md', '# Configuration during a build\n')
    write('src/first.ts', 'export interface First { readonly first: string }\n')
    write('src/second.ts', 'export interface Second { readonly second: string }\n')
    const reader = await openReader({ root })
    reader.tree.watch()
    t.after(async () => {
      reader.tree.close()
      await reader.site.close()
      rmSync(base, { recursive: true, force: true })
    })

    // Locate the actual end of this site's traversal without depending on a
    // particular asset list or a hardcoded source-page ordering.
    const baselineRoutes: string[] = []
    await buildSiteFrom({ ...reader, staticAnswer: async (route, options) => {
      baselineRoutes.push(route)
      return reader.staticAnswer(route, options)
    } }, out)
    const last = baselineRoutes.at(-1)
    assert.ok(last)

    let edited = false
    let lastAnswered = false
    const edit = () => {
      edited = true
      write('documentation/typedoc.json', configuration('second'))
      // Deliver the watcher notification at a deterministic point; the
      // assertion concerns the resulting publication, not OS event timing.
      reader.tree.refresh(['documentation/typedoc.json'])
    }
    const compiler = reader.site.compiler.bind(reader.site)
    if (boundary === 'while finishing compiler work') {
      // Let the post-route query begin while the attempt is still current,
      // then deliver an edit as it returns. This changes the sources after
      // an end-of-queue stale check could have run, before input collection.
      reader.site.compiler = async (reads) => {
        const answer = await compiler(reads)
        if (lastAnswered && !edited) edit()
        return answer
      }
    }
    const firstAttemptRoutes: string[] = []
    const report = await buildSiteFrom({ ...reader, staticAnswer: async (route, options) => {
      if (!edited) firstAttemptRoutes.push(route)
      const answer = await reader.staticAnswer(route, options)
      if (!edited && route === last) {
        assert.deepEqual(firstAttemptRoutes, baselineRoutes, 'the edit follows the actual final answer of the original site')
        lastAnswered = true
        if (boundary === 'after the last route') edit()
      }
      return answer
    } }, out)

    assert.equal(edited, true)
    assert.equal(report.attempts, 2, 'the stale candidate is discarded and the settled configuration is published')
    assert.deepEqual(Object.keys(report.manifest.files).filter(file => file.startsWith('interfaces/')), ['interfaces/second.Second.html'], 'only the newly selected API remains')
    const fresh = await buildSite({ root, out: path.join(base, 'fresh') })
    assert.deepEqual(report.manifest.files, fresh.manifest.files, 'every published file agrees with a fresh build')
    assert.deepEqual(report.manifest.sources, fresh.manifest.sources, 'the published requirements agree exactly with a fresh build')
  })
}
