import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildSite, buildSiteFrom, links, replaceSite, sourcesSinceBuild, type BuildManifest } from '../src/build.ts'
import { isPublicFile, openReader, type Reader } from '../src/development-reader.ts'
import { publishedInventory } from '../src/source-files.ts'
import { InputsUnsettledError, Reads } from '../src/answers.ts'
import { SourceTree } from '../src/sources.ts'

test('a page links to its site addresses: attributes, styles and media inside scripts', () => {
  const html = [
    '<a href="../files/src/a.ts.html#L3">a</a><a href="https://example.com/x">x</a><a href="#top">top</a>',
    '<img src="../_media/documentation/logo.svg"><a href="../files/">files</a><a href="mailto:a@b">m</a>',
    `<script>player.create('../../_capture/tui/live.cast')</script><a href="?q=x&amp;y=1">q</a>`,
  ].join('')
  assert.deepEqual(links('getting-started/run.html', html), [
    'files/src/a.ts.html',
    '_media/documentation/logo.svg',
    'files/index.html',
    'getting-started/run.html',
    '_capture/tui/live.cast',
  ])
  assert.deepEqual(links('_reader/reader.css', "src: url('fonts/Geist.woff2')"), ['_reader/fonts/Geist.woff2'])
})

test('HTML link scanning ignores url(...) inside source-viewer code blocks and preserves CSS url(...)', () => {
  const html = [
    '<style>.a { background: url("../../_media/bg.svg"); }</style>',
    '<div style="background-image: url(\'../../_media/inline.png\')"></div>',
    '<pre class="source-code"><code>const css = `src: url(&quot;../../../_reader/fonts/Geist.woff2&quot;)`;</code></pre>',
  ].join('')
  assert.deepEqual(new Set(links('files/scripts/build.ts.html', html)), new Set([
    '_media/bg.svg',
    '_media/inline.png',
  ]))
})

test('publication follows both sources of a themed screenshot', () => {
  const html = '<picture data-theme-picture><source media="(prefers-color-scheme: dark)" srcset="../_media/docs/media/dark.jpg"><img src="../_media/docs/media/light.jpg"></picture>'
  assert.deepEqual(new Set(links('documents/guide.html', html)), new Set([
    '_media/docs/media/light.jpg', '_media/docs/media/dark.jpg',
  ]))
  assert.deepEqual(links('documents/guide.html', '<source srcset="../_media/docs/media/my%20shot-dark.jpg">'), ['_media/docs/media/my shot-dark.jpg'])
})

test('the media route sends only files the project publishes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-media-'))
  try {
    execFileSync('git', ['init', '-q', root])
    writeFileSync(path.join(root, '.gitignore'), 'private/\n')
    for (const file of ['documentation/branding/logo.svg', 'package.json', 'documentation/onboarding/media-text/tui/index.html', 'private/shot.png', 'private/archive.zip', 'starter.zip', '.env', 'archive.tgz']) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), 'x\n')
    }
    const tree = new SourceTree(root)
    for (const file of ['documentation/branding/logo.svg', 'package.json', 'documentation/onboarding/media-text/tui/index.html', 'starter.zip'])
      assert.equal(isPublicFile(tree, file), true, file)
    for (const file of ['private/shot.png', 'private/archive.zip', '.env', 'src/.secret/key.ts', 'node_modules/x/index.js', '../outside.svg', 'a//b.svg', '/etc/hosts.svg', 'archive.tgz'])
      assert.equal(isPublicFile(tree, file), false, file)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a built site knows which of its inputs changed: files, absence and the published files', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-build-'))
  try {
    execFileSync('git', ['init', '-q', root])
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 1\n')
    const built = new SourceTree(root)
    built.read('src/a.ts')
    built.read('src/missing.ts')
    const published = publishedInventory(built, new Reads())
    const inputs = built.inputs()
    const manifest: BuildManifest = {
      format: 1,
      reader: { name: 'typebook', version: '0.0.0' },
      compiler: 'none',
      root: '..',
      settings: { packageSources: {} },
      sources: { files: Object.fromEntries(inputs.files), listings: Object.fromEntries(inputs.listings), published },
      files: {},
    }
    assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(root)), [])
    // A copy without Git metadata publishes what the build published.
    rmSync(path.join(root, '.git'), { recursive: true })
    assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(root, { recordedInventory: published })), [])
    assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(root)), ['the published files'])
    execFileSync('git', ['init', '-q', root])
    writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 2\n')
    writeFileSync(path.join(root, 'src/missing.ts'), 'export {}\n')
    assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(root)), ['src/a.ts', 'src/missing.ts', 'the published files'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a build never replaces the project, the reader, or a directory it did not write', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-out-'))
  try {
    mkdirSync(path.join(root, 'project'))
    mkdirSync(path.join(root, 'notes'))
    writeFileSync(path.join(root, 'notes/keep.md'), 'keep\n')
    const project = path.join(root, 'project')
    await assert.rejects(buildSite({ root: project, out: project }), /would hold the project/)
    await assert.rejects(buildSite({ root: project, out: root }), /would hold the project/)
    await assert.rejects(buildSite({ root: project, out: path.resolve(import.meta.dirname, '..') }), /would hold the reader/)
    await assert.rejects(buildSite({ root: project, out: path.join(root, 'notes') }), /is not a site this reader built/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('replacing a site keeps the previous one until the new one is in place, and restores it if the move fails', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-replace-'))
  const site = (name: string, text: string) => {
    mkdirSync(path.join(root, name))
    writeFileSync(path.join(root, name, 'index.html'), text)
  }
  const read = (name: string) => readFileSync(path.join(root, name, 'index.html'), 'utf8')
  const [out, partial, previous] = ['site', 'site.partial', 'site.previous'].map((name) => path.join(root, name)) as [string, string, string]
  try {
    site('site', 'old')
    site('site.partial', 'new')
    await replaceSite(partial, out, previous)
    assert.equal(read('site'), 'new')
    assert.deepEqual(readdirSync(root), ['site'], 'nothing else is left')

    site('site.partial', 'newer')
    const refused = new Error('EXDEV: the new site cannot be moved')
    const failing = async (from: string, to: string) => {
      if (from === partial) throw refused
      await rename(from, to)
    }
    await assert.rejects(replaceSite(partial, out, previous, failing), (error) => error === refused)
    assert.equal(read('site'), 'new', 'the previous site is back')
    assert.deepEqual(readdirSync(root).sort(), ['site', 'site.partial'])

    const stuck = async (from: string, to: string) => {
      if (from === partial || from === previous) throw refused
      await rename(from, to)
    }
    await assert.rejects(replaceSite(partial, out, previous, stuck), (error) => error instanceof AggregateError && /it is at .*site\.previous/.test(error.message))
    assert.equal(read('site.previous'), 'new', 'a previous site that cannot be moved back is kept, and named')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/**
 * A reader with something else happening around its answers, as when the
 * project is worked on while its site is written. `before` runs when a route is
 * asked for, and may fail in the answer's place; `after` runs once the answer
 * is made, which is the answer returned.
 */
function interrupted(
  reader: Reader,
  around: { readonly before?: (route: string, asked: number) => void | Promise<void>; readonly after?: (route: string, asked: number) => void | Promise<void> },
): Reader & { readonly asked: (route: string) => number } {
  const counts = new Map<string, number>()
  return {
    ...reader,
    asked: (route) => counts.get(route) ?? 0,
    staticAnswer: async (route, options) => {
      const asked = (counts.get(route) ?? 0) + 1
      counts.set(route, asked)
      await around.before?.(route, asked)
      const answer = await reader.staticAnswer(route, options)
      await around.after?.(route, asked)
      return answer
    },
  }
}

test('a site is written again, from the same reader, when the project changes while it is being written', async (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-attempts-')))
  const root = path.join(base, 'project')
  const out = path.join(base, 'site')
  const staging = `${out}.partial-${process.pid}`
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const readme = (words: string) => `# Fixture\n\n${words}\n\n![The logo](documentation/logo.svg)\n`
  const logo = (label: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><title>${label}</title></svg>\n`
  const types = (member: string) => `/** Kept as it is. */\nexport interface Kept {\n  readonly kept: string\n}\n\n/** Edited later. */\nexport interface Edited {\n  readonly ${member}: string\n}\n`
  const published = (file: string) => readFileSync(path.join(out, file), 'utf8')
  const manifest = () => published('typebook-build.json')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', readme('First words.'))
  write('documentation/logo.svg', logo('first'))
  write('notes/removed.md', '# Removed\n')
  write('src/index.ts', types('before'))
  const reader = await openReader({ root })
  t.after(async () => {
    await reader.site.close()
    rmSync(base, { recursive: true, force: true })
  })
  const { site } = reader
  const compiler = await site.compiler()
  const work = () => ({
    ...compiler.work,
    displays: site.caches.display.work.computed,
    declarations: site.caches.declaration.work.computed,
    pagesReused: site.caches.page.work.reused,
  })
  /** What a reader opened now builds from the project as it is, file for file. */
  const fresh = async () => {
    const directory = path.join(base, 'fresh')
    try {
      return (await buildSite({ root, out: directory })).manifest.files
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }

  await t.test('prose, a medium and the published files change after their pages were written', async () => {
    let again: ReturnType<typeof work> | undefined
    const building = interrupted(reader, {
      // The first route of each attempt.
      before: (route, asked) => {
        if (route === 'index.html' && asked === 2) again = work()
      },
      // The home page, the logo it shows and the page of the file to be removed are in staging by now.
      after: (route, asked) => {
        if (route !== 'files/notes/removed.md.html' || asked !== 1) return
        write('README.md', readme('Later words.'))
        write('documentation/logo.svg', logo('later'))
        rmSync(path.join(root, 'notes/removed.md'))
        write('notes/added.md', '# Added\n')
      },
    })
    const report = await buildSiteFrom(building, out)
    assert.equal(report.attempts, 2)
    assert.equal(building.asked('files/notes/removed.md.html'), 1, 'the second attempt found the routes again, and that page was not among them')
    assert.match(published('index.html'), /Later words/)
    assert.doesNotMatch(published('index.html'), /First words/)
    assert.equal(published('_media/documentation/logo.svg'), logo('later'), 'a medium is published with the bytes it has now')
    assert.equal(existsSync(path.join(out, 'files/notes/removed.md.html')), false, 'nothing the project no longer reaches is published')
    assert.match(published('files/notes/added.md.html'), /Added/)
    assert.deepEqual(report.manifest.files, await fresh(), 'file for file what a newly opened reader builds')
    const written = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length
    assert.equal(written, Object.keys(report.manifest.files).length + 1, 'the manifest and the files it names, and nothing else')
    assert.equal(existsSync(staging), false)

    // What the edits did not reach was not computed again.
    assert.ok(again, 'the site was written a second time')
    const last = work()
    assert.equal(await site.compiler(), compiler, 'one compiler served both attempts')
    assert.equal(last.syncs, 1, 'from one state: the edits were to nothing it reads')
    assert.equal(last.hovers, again.hovers, 'no type was asked of it again')
    assert.equal(last.displays, again.displays)
    assert.equal(last.declarations, again.declarations)
    assert.ok(last.pagesReused > again.pagesReused, 'and pages the edits did not reach were the ones already rendered')
  })

  await t.test('a source changes after its page was written', async () => {
    const before = work()
    const building = interrupted(reader, {
      after: (route, asked) => {
        if (route === 'interfaces/index.Edited.html' && asked === 1) write('src/index.ts', types('after'))
      },
    })
    assert.match(published('interfaces/index.Edited.html'), /before/)
    const report = await buildSiteFrom(building, out)
    assert.equal(report.attempts, 2)
    assert.match(published('interfaces/index.Edited.html'), /after/)
    assert.doesNotMatch(published('interfaces/index.Edited.html'), /before/)
    assert.deepEqual(report.manifest.files, await fresh())
    assert.equal(await site.compiler(), compiler, 'the compiler that was running was given the edit')
    assert.equal(work().documentsChanged, before.documentsChanged + 1)
  })

  await t.test('a project that changes during every attempt fails the build, which leaves the site that was there', async () => {
    const before = manifest()
    const building = interrupted(reader, {
      after: (route, asked) => {
        if (route === 'index.html') write('README.md', readme(`Words while attempt ${asked} was written.`))
      },
    })
    await assert.rejects(buildSiteFrom(building, out), /^Error: The project kept changing while its site was being built \(README\.md\)\. Nothing was published\./)
    assert.equal(building.asked('index.html'), 3, 'three attempts, and no more')
    assert.equal(manifest(), before)
    assert.match(published('index.html'), /Later words/)
    assert.equal(existsSync(staging), false)
  })

  await t.test('a failure is the build\'s, and is not tried again, whether or not the project was changing', async () => {
    const before = manifest()
    const boom = new Error('boom')
    const failed = async (building: ReturnType<typeof interrupted>, cause: unknown) => {
      await assert.rejects(buildSiteFrom(building, out), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal(error.message, 'Building files/index.html failed')
        assert.equal(error.cause, cause)
        return true
      })
      assert.equal(building.asked('index.html'), 1, 'nothing was written again')
      assert.equal(manifest(), before, 'the site that was there is as it was')
      assert.equal(existsSync(staging), false)
    }

    await failed(interrupted(reader, {
      before: (route) => {
        if (route === 'files/index.html') throw boom
      },
    }), boom)

    // An edit at the same moment does not make the failure the edit's.
    await failed(interrupted(reader, {
      before: (route) => {
        if (route !== 'files/index.html') return
        write('README.md', readme('Words written as one build failed.'))
        throw boom
      },
    }), boom)

    // Nor is a reading that could not be made coherently waited out by building again.
    const unsettled = new InputsUnsettledError('an install is under way')
    await failed(interrupted(reader, {
      before: (route) => {
        if (route !== 'files/index.html') return
        write('README.md', readme('Words written as another failed.'))
        throw unsettled
      },
    }), unsettled)

    // The reader is left as it was: the next build's first site is from what the reader had read,
    // its last look finds the edits, and the site published is from the project as it now is.
    const report = await buildSiteFrom(reader, out)
    assert.equal(report.attempts, 2)
    assert.match(published('index.html'), /Words written as another failed/)
    assert.deepEqual(report.manifest.files, await fresh())
  })

  await t.test('a failed final observation preserves the published site, and the same reader can build after repair', async () => {
    const before = manifest()
    const home = published('index.html')
    // This consumed input is private to the build, so rendering never opens it.
    // The final observation reads it after README.md, whose cached value changed.
    const unreadable = '.refresh-failure'
    write(unreadable, 'readable')
    reader.tree.read(unreadable)
    const building = interrupted(reader, {
      after: (route, asked) => {
        if (route !== 'index.html' || asked !== 1) return
        write('README.md', readme('Words observed before the failed final check.'))
        rmSync(path.join(root, unreadable))
        symlinkSync(unreadable, path.join(root, unreadable))
      },
    })
    try {
      await assert.rejects(buildSiteFrom(building, out), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal((error as NodeJS.ErrnoException).code, 'ELOOP', 'the I/O failure remains the build failure')
        assert.equal((error as NodeJS.ErrnoException).path, path.join(root, unreadable))
        return true
      })
      assert.equal(building.asked('index.html'), 1, 'a failed observation is not a reason to retry the build')
      assert.equal(manifest(), before)
      assert.equal(published('index.html'), home, 'no part of the failed candidate replaced the published site')
      assert.equal(existsSync(staging), false)
    } finally {
      rmSync(path.join(root, unreadable), { force: true })
      write(unreadable, 'readable')
    }

    const report = await buildSiteFrom(reader, out)
    assert.match(published('index.html'), /Words observed before the failed final check/)
    assert.deepEqual(report.manifest.files, await fresh(), 'the retained reader agrees with a fresh build after repair')
    assert.equal(await site.compiler(), compiler, 'repair does not require replacing the reader or compiler')
  })
})
