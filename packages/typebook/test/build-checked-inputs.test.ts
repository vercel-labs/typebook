import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { buildSiteFrom, sourcesSinceBuild } from '../src/build.ts'
import { openReader } from '../src/development-reader.ts'
import { SourceTree } from '../src/sources.ts'

test('a prose edit keeps checked answers warm while the build owns the current authored document', async (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-checked-inputs-')))
  const root = path.join(base, 'project')
  const example = "import { kit } from '@acme/kit'\nconst checked = kit()\n"
  const file = 'README.md#example-0'
  const document = (prose: string) => `# Checked example\n\n${prose}\n\n\`\`\`ts twoslash\n${example}\`\`\`\n`
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  t.after(() => rmSync(base, { recursive: true, force: true }))
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  write('package.json', JSON.stringify({ name: '@acme/kit', version: '1.0.0', type: 'module', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } } }))
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', rootDir: 'src', outDir: 'dist', types: [] }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Checked inputs' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('src/index.ts', 'export interface Kit { readonly name: string }\nexport function kit(): Kit { return { name: "kit" } }\n')
  write('README.md', document('Before the prose edit.'))

  const reader = await openReader({ root })
  try {
    const { site, tree } = reader
    const inspect = () => site.inspectName(file, example.indexOf('checked'), 0)
    assert.equal((await inspect())?.views[0]?.text, 'const checked: Kit')
    const compiler = await site.compiler()
    const identity = await site.sourceIdentity(file)
    const freshness = await site.sourceFreshness(file)
    assert.ok(identity)
    assert.ok(freshness)

    // Observe this program's requirements by themselves: an earlier page read
    // of README.md must not conceal stale requirements behind a duplicate key.
    const programFiles = async (current: typeof reader) => {
      const reads = new Reads()
      await current.site.withSourceCompiler(reads, file, async () => undefined)
      const owned = await reads.inputs()
      assert.deepEqual(owned.changed, [])
      return Object.fromEntries(current.tree.consumed(owned.inputs).files)
    }
    const before = await programFiles(reader)
    assert.equal(before['README.md'], tree.read('README.md').fingerprint)
    const warm = { syncs: compiler.work.syncs, hovers: compiler.work.hovers, answers: site.caches.nameDisplay.work.computed }

    write('README.md', document('After the prose edit, with the same checked code.'))
    tree.refresh([path.join(root, 'README.md')])
    assert.equal(await site.sourceIdentity(file), identity, 'surrounding prose is not part of the snippet identity')
    assert.equal(await site.sourceFreshness(file), freshness)
    assert.equal((await inspect())?.views[0]?.text, 'const checked: Kit')
    const retained = await programFiles(reader)
    assert.notEqual(retained['README.md'], before['README.md'], 'physical ownership follows the current authored document')
    assert.equal(retained['README.md'], tree.read('README.md').fingerprint)
    assert.deepEqual(
      { syncs: compiler.work.syncs, hovers: compiler.work.hovers, answers: site.caches.nameDisplay.work.computed },
      warm,
      'neither ownership collection nor surrounding prose recomputes the checked type',
    )

    const out = path.join(base, 'retained')
    const built = await buildSiteFrom(reader, out)
    assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /After the prose edit/)
    assert.deepEqual(sourcesSinceBuild(built.manifest, new SourceTree(root, { recordedInventory: built.manifest.sources.published })), [])
    const fresh = await openReader({ root })
    try {
      assert.equal(await fresh.site.sourceIdentity(file), identity)
      assert.deepEqual(await programFiles(fresh), retained, 'a fresh selected program owns exactly the same current source fingerprints')
      const rebuilt = await buildSiteFrom(fresh, path.join(base, 'fresh'))
      assert.deepEqual(built.manifest.sources.files, rebuilt.manifest.sources.files, 'retained and fresh builds require exactly the same source bytes')
      assert.deepEqual(built.manifest.files, rebuilt.manifest.files, 'retained and fresh builds publish identical files')
    } finally {
      await fresh.site.close()
    }
  } finally {
    await reader.site.close()
  }
})
