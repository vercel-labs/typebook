// A reader that stays open while the packages it reads are replaced. The
// trees here are written by hand in the two shapes pnpm leaves (packages linked
// from `node_modules/.pnpm`, and packages placed directly in `node_modules`),
// and the test itself replaces `node_modules/.pnpm/lock.yaml`, always with the
// same bytes, as an install does. They show what the reader does once that
// marker is replaced; `integration/live-installed-dependencies.test.ts` checks
// it against real installs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { NativeCompiler } from '../src/compiler.ts'
import { buildSiteFrom } from '../src/build.ts'
import { openReader } from '../src/development-reader.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { InstallationUnsettledError } from '../src/installations.ts'
import { answerQuery } from '../src/reader-answers.ts'
import type { UpdateAnswer } from '../src/reader-protocol.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree, type SourceChange } from '../src/sources.ts'

type Layout = 'linked' | 'placed'

const source = 'src/index.ts'
const plugin = 'examples/plugin/plugin.ts'
const marker = 'node_modules/.pnpm/lock.yaml'
const detail = (fields: string) => `export interface Detail {\n${fields}}\nexport declare function detail(): Detail\n`
const releases = {
  '1.0.0': detail('  readonly release: "v1"\n'),
  '2.0.0': detail('  readonly release: "v2"\n  readonly added: number\n'),
  corrupted: detail('  readonly tampered: true\n'),
}
const skill = (release: string) => `export declare function defineSkill(): { readonly skill: "${release}" }\n`

let highlighter: CodeHighlighter
const projects: Project[] = []

before(async () => {
  highlighter = await CodeHighlighter.create()
})

after(async () => {
  for (const project of projects) await project.close()
})

class Project {
  readonly root = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-installed-')))
  readonly layout: Layout
  readonly #readers: { readonly tree: SourceTree; readonly site: DocumentationSite }[] = []

  constructor(layout: Layout) {
    this.layout = layout
    const options = { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', verbatimModuleSyntax: true }
    execFileSync('git', ['init', '-q', this.root])
    this.write('.gitignore', 'node_modules/\ndist/\n')
    this.write('package.json', JSON.stringify({ name: '@acme/kit', version: '1.0.0', type: 'module', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } } }))
    this.write('tsconfig.json', JSON.stringify({ compilerOptions: { ...options, rootDir: 'src', outDir: 'dist', declaration: true }, include: ['src'] }))
    this.write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
    this.write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
    this.write('README.md', '# Fixture\n')
    this.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
    this.write(source, "import { detail, type Detail } from '@fixture/detail'\n\n/** What a release carries. */\nexport type Envelope = { readonly detail: Detail }\n\nexport const current = detail()\n")
    this.install('.', '@fixture/detail', '1.0.0', releases['1.0.0'])
    // Two examples that are packages of their own, each with its own installation.
    for (const [example, dependency] of [['plugin', '@fixture/skills'], ['unused', '@fixture/spare']] as const) {
      this.write(`examples/${example}/package.json`, JSON.stringify({ name: `${example}-lesson`, private: true, type: 'module' }))
      this.write(`examples/${example}/tsconfig.json`, JSON.stringify({ compilerOptions: { ...options, noEmit: true }, include: ['*.ts'] }))
      this.write(`examples/${example}/${example}.ts`, `import { defineSkill } from '${dependency}'\n\nexport const lesson = defineSkill()\n`)
      this.install(`examples/${example}`, dependency, '1.0.0', skill('s1'))
    }
  }

  write(file: string, text: string): void {
    mkdirSync(path.dirname(path.join(this.root, file)), { recursive: true })
    writeFileSync(path.join(this.root, file), text)
  }

  /** Where the package imported as `name` is linked or placed in `directory`'s installation. */
  imported(directory: string, name: string): string {
    return path.join(this.root, directory, 'node_modules', name)
  }

  /** Where a version's files are: in the linked layout each version keeps a directory of its own. */
  stored(directory: string, name: string, version: string): string {
    if (this.layout === 'placed') return this.imported(directory, name)
    return path.join(this.root, directory, 'node_modules/.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules', name)
  }

  /**
   * Writes a version of a package and makes it the one imports reach, then
   * replaces the installation's marker. A linked layout keeps the files of the
   * version that was there.
   */
  install(directory: string, name: string, version: string, declaration: string): void {
    const stored = this.stored(directory, name, version)
    mkdirSync(stored, { recursive: true })
    writeFileSync(path.join(stored, 'package.json'), JSON.stringify({ name, version, type: 'module', exports: { '.': { types: './index.d.ts' } } }))
    writeFileSync(path.join(stored, 'index.d.ts'), declaration)
    if (this.layout === 'linked') {
      const link = this.imported(directory, name)
      mkdirSync(path.dirname(link), { recursive: true })
      rmSync(link, { force: true })
      symlinkSync(path.relative(path.dirname(link), stored), link, 'dir')
    }
    this.stamp(directory)
  }

  /** Replaces an installation's marker with a new file of the same bytes, as every install does. */
  stamp(directory: string): void {
    const file = path.join(this.root, directory, marker)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.replacement`, "lockfileVersion: '9.0'\n")
    renameSync(`${file}.replacement`, file)
  }

  /** Has an example's project name an installed file where its imports reach it, not where a link on the way leads. */
  preserveSymlinks(example: string): void {
    const file = `examples/${example}/tsconfig.json`
    const config = JSON.parse(readFileSync(path.join(this.root, file), 'utf8')) as { compilerOptions: object }
    this.write(file, JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, preserveSymlinks: true } }))
  }

  open<Tree extends SourceTree = SourceTree>(tree: Tree = new SourceTree(this.root) as Tree): { readonly tree: Tree; readonly site: DocumentationSite } {
    const reader = { tree, site: new DocumentationSite(tree, highlighter) }
    this.#readers.push(reader)
    return reader
  }

  at(file: string, name: string): number {
    const offset = readFileSync(path.join(this.root, file), 'utf8').indexOf(name)
    assert.ok(offset >= 0, name)
    return offset
  }

  async close(): Promise<void> {
    for (const { tree, site } of this.#readers) {
      tree.close()
      await site.close()
    }
    rmSync(this.root, { recursive: true, force: true })
  }
}

/**
 * Sources that say when the compiler begins to follow an installation: it has
 * then built a program that read from it, and has not yet looked at the
 * marker to decide whether to keep that program. A test acts there as an install that
 * finishes at that moment would.
 */
class InstallingSources extends SourceTree {
  followed: ((marker: string) => void) | undefined

  override observe(file: string, input: string, changed: () => boolean): () => void {
    const stop = super.observe(file, input, changed)
    this.followed?.(path.resolve(this.root, file))
    return stop
  }
}

/** A project whose markers are older than any reader of it, so each first reading settles. */
async function project(layout: Layout): Promise<Project> {
  const created = new Project(layout)
  projects.push(created)
  await delay(20)
  return created
}

/**
 * The next change `tree` reports that names `input`. It is listened for from
 * now, before whatever is to cause it. `change` rejects once `withinMs` have
 * passed, saying what `followed` gives; `stop` ends the wait, awaited or not.
 */
function nextReport(tree: SourceTree, input: string, followed: () => string, withinMs = 10_000): { readonly change: Promise<SourceChange>; stop(): void } {
  let stop = () => {}
  const change = new Promise<SourceChange>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No change naming ${input} was reported within ${withinMs}ms. ${followed()}`)), withinMs)
    const unsubscribe = tree.onChange((reported) => {
      if (reported.inputs.includes(input)) resolve(reported)
    })
    stop = () => {
      clearTimeout(timer)
      unsubscribe()
    }
  })
  // A wait that is given up on before it is awaited has no one else to tell.
  change.catch(() => {})
  return { change, stop }
}

/** The deepest display of the name, as a reader who expands it sees. */
async function shown(project: Project, site: DocumentationSite, file: string, name: string): Promise<string | undefined> {
  return (await site.inspectName(file, project.at(file, name), 1))?.views.at(-1)?.text
}

/** What the compiler was asked to do; looking at a marker is not among them. */
function asked(compiler: NativeCompiler) {
  const { installStats: _looks, ...work } = compiler.work
  return work
}

/** The freshness a page's definitions are held by, as the page records it for the reader's browser. */
function heldInspection(html: string): string | undefined {
  const content = /<meta name="reader-context" content="([^"]*)">/.exec(html)?.[1]
  return content && (JSON.parse(content.replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as { inspection: string }).inspection
}

const shows = {
  v1: /release: "v1"/,
  v2: /release: "v2"\s+readonly added: number/,
  corrupted: /tampered: true/,
}

for (const layout of ['linked', 'placed'] as const)
  test(`an open reader answers from what is installed now, as a newly opened one does (${layout})`, async () => {
    const fixture = await project(layout)
    const { tree, site } = fixture.open()
    const current = () => shown(fixture, site, source, 'current')
    const fresh = async () => {
      const opened = fixture.open()
      return { current: await shown(fixture, opened.site, source, 'current'), inspection: await opened.site.inspection(), identity: await opened.site.sourceIdentity(source) }
    }
    const matchesFresh = async (label: string) => {
      const opened = await fresh()
      assert.equal(await current(), opened.current, `${label}: the same answer as a newly opened reader`)
      assert.equal(await site.inspection(), opened.inspection, `${label}: under the same identity`)
      assert.equal(await site.sourceIdentity(source), opened.identity, `${label}: and the same source identity`)
    }

    assert.match((await current()) ?? '', shows.v1)
    const compiler = await site.compiler()
    assert.deepEqual(compiler.installations, [fixture.root], 'the one installation the program read from')
    const first = { identity: await site.sourceIdentity(source), freshness: await site.sourceFreshness(source) }
    assert.equal(first.freshness, first.identity, 'a reader that has read nothing again holds answers by the identity itself')

    // Asked again with nothing installed: each marker is looked at, and that is all.
    const stable = { ...compiler.work, fileReads: tree.work.fileReads }
    for (let index = 0; index < 5; index++) assert.match((await current()) ?? '', shows.v1)
    assert.ok(compiler.work.installStats > stable.installStats, 'the marker is looked at on demand')
    assert.equal(compiler.work.installRefreshes, stable.installRefreshes, 'and the installation is not read again')
    assert.equal(compiler.work.hovers, stable.hovers)
    assert.equal(compiler.work.syncs, stable.syncs)
    assert.equal(tree.work.fileReads, stable.fileReads)

    // Another version. The linked layout keeps the first version's files where the program found them.
    const kept = path.join(fixture.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts')
    fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
    if (layout === 'linked') assert.equal(readFileSync(kept, 'utf8'), releases['1.0.0'], 'the files the program holds are unchanged')
    assert.match((await current()) ?? '', shows.v2)
    assert.equal(compiler.work.installRefreshes, stable.installRefreshes + 1, 'read again once')
    const second = { identity: await site.sourceIdentity(source), freshness: await site.sourceFreshness(source) }
    assert.notEqual(second.identity, first.identity, 'another version is another identity')
    await matchesFresh('after another version')

    // The same version with other bytes, then repaired: nothing the identity names has changed.
    writeFileSync(path.join(fixture.stored('.', '@fixture/detail', '2.0.0'), 'index.d.ts'), releases.corrupted)
    fixture.stamp('.')
    assert.match((await current()) ?? '', shows.corrupted)
    assert.equal(await site.sourceIdentity(source), second.identity, 'the identity does not name installed bytes')
    const corrupted = await site.sourceFreshness(source)
    assert.notEqual(corrupted, second.freshness, 'but what was remembered is no longer held to be current')
    fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
    assert.match((await current()) ?? '', shows.v2, 'the remembered answer is not reused after the repair')
    assert.equal(await site.sourceIdentity(source), second.identity)
    assert.notEqual(await site.sourceFreshness(source), corrupted)
    await matchesFresh('after a repair in place')

    // The dependency goes missing, the program stops holding anything from the installation, and it comes back.
    rmSync(fixture.imported('.', '@fixture/detail'), { recursive: true, force: true })
    fixture.stamp('.')
    assert.equal(await current(), 'const current: any')
    await matchesFresh('while the dependency is missing')
    assert.deepEqual(compiler.installations, [fixture.root], 'the installation is still followed')
    fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
    assert.match((await current()) ?? '', shows.v2)
    await matchesFresh('after the dependency returned')

    // An install that changes nothing is one more reading, with the same answers.
    const reads = compiler.work.installRefreshes
    fixture.stamp('.')
    assert.match((await current()) ?? '', shows.v2)
    assert.equal(compiler.work.installRefreshes, reads + 1)
    await matchesFresh('after an install that changed nothing')
  })

test('files replaced without the marker are not looked for: the marker is the signal', async () => {
  const fixture = await project('placed')
  const { site } = fixture.open()
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  const compiler = await site.compiler()
  const work = { ...compiler.work }
  writeFileSync(path.join(fixture.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts'), releases.corrupted)
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  assert.equal(compiler.work.installRefreshes, work.installRefreshes)
  assert.equal(compiler.work.hovers, work.hovers)
})

test('only installations a program has read from are followed, and only the projects that read one are asked again', async () => {
  const fixture = await project('linked')
  const { tree, site } = fixture.open()
  const lesson = () => shown(fixture, site, plugin, 'lesson')
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  assert.match((await lesson()) ?? '', /skill: "s1"/)
  const compiler = await site.compiler()
  assert.deepEqual([...compiler.installations].sort(), [fixture.root, path.join(fixture.root, 'examples/plugin')], "the example's own installation, and not the one no reader asked about")
  const before = {
    documentation: { identity: await site.inspection(), freshness: await site.inspectionFreshness() },
    plugin: { identity: await site.sourceIdentity(plugin), freshness: await site.sourceFreshness(plugin) },
  }

  // An installation nothing was read from: not looked at, not announced, and nothing is asked again.
  let work = { ...compiler.work }
  fixture.install('examples/unused', '@fixture/spare', '2.0.0', skill('s2'))
  assert.equal(tree.refresh([path.join('examples/unused', marker)]), undefined, 'its marker is not observed')
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  assert.match((await lesson()) ?? '', /skill: "s1"/)
  assert.equal(compiler.work.installRefreshes, work.installRefreshes)
  assert.equal(compiler.work.hovers, work.hovers)
  assert.equal(compiler.work.syncs, work.syncs)

  // The example's installation: the example is asked again, and the documentation's project is left as it is.
  fixture.install('examples/plugin', '@fixture/skills', '2.0.0', skill('s2'))
  assert.match((await lesson()) ?? '', /skill: "s2"/)
  assert.equal(compiler.work.installRefreshes, work.installRefreshes + 1)
  assert.notEqual(await site.sourceIdentity(plugin), before.plugin.identity)
  assert.notEqual(await site.sourceFreshness(plugin), before.plugin.freshness)
  work = { ...compiler.work }
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  assert.equal(await site.inspection(), before.documentation.identity)
  assert.equal(await site.inspectionFreshness(), before.documentation.freshness, "the documentation's answers are still held to be current")
  assert.equal(compiler.work.hovers, work.hovers, 'and are the remembered ones')

  // The root's installation: the documentation's project read from it.
  fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v2)
  assert.match((await lesson()) ?? '', /skill: "s2"/, "the example's own installation is still the nearer one")
})

test('a file a program holds has a place in the sources, or none', async () => {
  const fixture = await project('linked')
  fixture.preserveSymlinks('plugin')
  const { site } = fixture.open()
  assert.match((await shown(fixture, site, plugin, 'lesson')) ?? '', /skill: "s1"/)
  const compiler = await site.compiler()
  const held = await compiler.use(async (state) => state.files)
  const outside = held.filter((file) => !file.startsWith(fixture.root + path.sep))
  const place = (file: string | undefined) => {
    assert.ok(file, 'the program holds the file')
    const found = compiler.sourcePlace(file)
    return found === undefined ? undefined : path.relative(fixture.root, found).split(path.sep).join('/')
  }

  // The example is read from a copy outside the sources, which stands for the authored file.
  assert.equal(place(outside.find((file) => file.endsWith(path.join('examples', 'plugin', 'plugin.ts')))), plugin)
  // Its package is named under the copy's link, which stands for the link in the example's own installation.
  assert.equal(place(outside.find((file) => file.endsWith(path.join('@fixture', 'skills', 'index.d.ts')))), 'examples/plugin/node_modules/@fixture/skills/index.d.ts')
  assert.equal(place(path.join(fixture.root, source)), source, 'a file in the sources is its own place')
  assert.equal(compiler.sourcePlace(path.join(path.dirname(fixture.root), 'elsewhere.ts')), undefined, 'a file outside the sources has none')
})

test('a replaced marker moves the revision without asking the compiler anything, and an open page is prepared again', async () => {
  const fixture = await project('placed')
  const { tree, site } = fixture.open()
  const page = 'types/index.Envelope.html'
  const declarations = [{ name: 'index.Envelope', level: 1 }]
  const update = async (visible: string, inspection: string) =>
    (await answerQuery(site, tree, 'update', new URL('http://reader/_reader/update'), 'POST', async () => JSON.stringify({ page, visible, inspection, declarations }))).value as UpdateAnswer

  const rendered = await site.page(page)
  assert.ok(rendered.value?.kind === 'page' && rendered.value.declarations.includes('index.Envelope'))
  const held = { visible: rendered.fingerprint, inspection: await site.inspectionFor(rendered.value) }
  assert.equal((await update(held.visible, held.inspection)).status, 'current')
  const identity = await site.inspection()
  assert.equal(held.inspection, identity, 'a page of a reader that has read nothing again holds the identity, as a built page does')

  const compiler = await site.compiler()
  const changes: SourceChange[] = []
  tree.onChange((change) => changes.push(change))
  const work = asked(compiler)
  const computed = Object.fromEntries(Object.values(site.caches).map((cache) => [cache.name, cache.work.computed]))

  // The same bytes under a new marker: a repair, or an install that changed nothing.
  fixture.stamp('.')
  const change = tree.refresh([marker])
  assert.deepEqual(change?.inputs, [`installation:${marker}`], 'what the watcher reports for the marker')
  assert.deepEqual(changes, [change])
  assert.equal(tree.refresh([marker]), undefined, 'reported once')
  assert.equal([...tree.inputs().files.keys()].some((file) => file.endsWith('lock.yaml') && file !== 'pnpm-lock.yaml'), false, 'the marker is not an input, and is never read')
  assert.deepEqual(asked(compiler), work, 'the compiler was asked nothing')
  assert.deepEqual(Object.fromEntries(Object.values(site.caches).map((cache) => [cache.name, cache.work.computed])), computed, 'and no answer was computed')

  // The page asks, as it does on a revision: its definitions are prepared again though nothing it shows changed.
  const prepared = await update(held.visible, held.inspection)
  assert.equal(prepared.status, 'prepared')
  assert.ok(prepared.status === 'prepared')
  assert.equal(prepared.visible, held.visible, 'the page reads the same')
  assert.notEqual(prepared.inspection, held.inspection, 'and its definitions are held by another freshness')
  assert.deepEqual(prepared.declarations.map(({ name, level, restored }) => ({ name, level, restored })), [{ name: 'index.Envelope', level: 1, restored: true }])
  assert.equal(await site.inspection(), identity, 'under the same identity')
  assert.equal((await update(prepared.visible, prepared.inspection)).status, 'current')
  assert.equal(compiler.work.installRefreshes, work.installRefreshes + 1)
})

test('the watcher reports a replaced marker of a followed installation under node_modules', async () => {
  const fixture = await project('linked')
  const { tree, site } = fixture.open()
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  const compiler = await site.compiler()
  const work = asked(compiler)
  tree.watch()
  // The watcher needs a moment before it reports what follows.
  await delay(200)
  const reported = new Promise<SourceChange>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The watcher did not report the marker')), 10_000)
    tree.onChange((change) => {
      if (!change.inputs.includes(`installation:${marker}`)) return
      clearTimeout(timer)
      resolve(change)
    })
  })
  fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
  fixture.install('examples/unused', '@fixture/spare', '2.0.0', skill('s2'))
  const change = await reported
  assert.equal(change.inputs.some((input) => input.includes('unused')), false, 'an installation nothing read from is not reported')
  assert.deepEqual(asked(compiler), work, 'noticing it asks the compiler nothing')
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v2, 'the next reader to ask is answered from the new version')
  assert.ok(existsSync(path.join(fixture.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts')))
})

for (const layout of ['linked', 'placed'] as const)
  test(`the watcher reports a replaced marker of an installation an example names through its overlay (${layout})`, async () => {
    const fixture = await project(layout)
    fixture.preserveSymlinks('plugin')
    const { tree, site } = fixture.open(new InstallingSources(fixture.root))
    const markers: string[] = []
    tree.followed = (followed) => markers.push(followed)
    const lesson = () => shown(fixture, site, plugin, 'lesson')
    assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
    assert.match((await lesson()) ?? '', /skill: "s1"/)
    const compiler = await site.compiler()

    // The example's program names the declaration where the import reached it: under the compiler's own
    // overlay, whose `node_modules` is a link to the example's.
    const declaration = path.join('node_modules', '@fixture/skills', 'index.d.ts')
    const held = (await compiler.use(async (state) => state.files)).filter((file) => file.endsWith(declaration))
    assert.equal(held.length, 1, held.join(', '))
    const alias = held[0]!
    assert.equal(tree.contains(alias), false, `${alias} is outside the sources`)
    assert.equal(realpathSync(path.dirname(alias)), realpathSync(fixture.stored('examples/plugin', '@fixture/skills', '1.0.0')), 'and leads to the installed package')
    const followed = () => `The program holds ${alias}; installations ${compiler.installations.join(', ')}; markers ${markers.join(', ')}`

    const before = {
      documentation: { identity: await site.inspection(), freshness: await site.inspectionFreshness() },
      plugin: { identity: await site.sourceIdentity(plugin), freshness: await site.sourceFreshness(plugin) },
    }
    const work = asked(compiler)
    const computed = () => Object.fromEntries(Object.values(site.caches).map((cache) => [cache.name, cache.work.computed]))
    const answers = computed()

    // Nothing asks from here until the watcher has reported: an open page is idle.
    tree.watch()
    await delay(200)
    const own = path.join('examples/plugin', marker)
    const report = nextReport(tree, `installation:${own}`, followed)
    try {
      fixture.install('examples/plugin', '@fixture/skills', '2.0.0', skill('s2'))
      const change = await report.change
      assert.deepEqual(change.inputs, [`installation:${own}`], 'the marker, named from the root at its own place')
    } finally {
      report.stop()
    }
    assert.deepEqual(asked(compiler), work, 'noticing it asks the compiler nothing')
    assert.deepEqual(computed(), answers, 'and no answer was computed')
    assert.deepEqual([...compiler.installations].sort(), [fixture.root, path.join(fixture.root, 'examples/plugin')], "the installation is followed where the sources hold it, not where the overlay's link names it")
    assert.deepEqual(markers, [path.join(fixture.root, marker), path.join(fixture.root, own)], 'by the marker there')

    // The next reader to ask: the server held the declaration under the overlay's name, and reads it again under that name.
    assert.match((await lesson()) ?? '', /skill: "s2"/)
    assert.equal(compiler.work.installRefreshes, work.installRefreshes + 1, 'read again once')
    assert.deepEqual((await compiler.use(async (state) => state.files)).filter((file) => file.endsWith(declaration)), [alias], 'still named as it was')
    assert.notEqual(await site.sourceIdentity(plugin), before.plugin.identity, 'another version is another identity')
    assert.notEqual(await site.sourceFreshness(plugin), before.plugin.freshness)
    const opened = fixture.open()
    assert.equal(await lesson(), await shown(fixture, opened.site, plugin, 'lesson'), 'the same answer as a newly opened reader')
    assert.equal(await site.sourceIdentity(plugin), await opened.site.sourceIdentity(plugin), 'under the same identity: the version it names was read again too')

    // The documentation's project read nothing from the example's installation.
    const hovers = compiler.work.hovers
    assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
    assert.equal(await site.inspection(), before.documentation.identity)
    assert.equal(await site.inspectionFreshness(), before.documentation.freshness, "the documentation's answers are still held to be current")
    assert.equal(compiler.work.hovers, hovers, 'and are the remembered ones')
  })

test('a program built while its installation was being replaced is discarded, and what it read is read again', async () => {
  const fixture = await project('placed')
  const { tree, site } = fixture.open(new InstallingSources(fixture.root))
  const lesson = () => shown(fixture, site, plugin, 'lesson')
  const finished: string[] = []
  // The install finishes after the server read the first version: the same paths, other bytes, a new marker.
  tree.followed = (followed) => {
    finished.push(path.relative(fixture.root, followed))
    if (followed === path.join(fixture.root, marker)) fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
    else fixture.install('examples/plugin', '@fixture/skills', '2.0.0', skill('s2'))
  }

  // The first state of all: nothing was held before it.
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v2, 'the first answer is from what the install left, not from what the discarded program read')
  const compiler = await site.compiler()
  assert.equal(compiler.work.installRefreshes, 1, 'the installation was read again before any state was made')
  assert.deepEqual(finished, [marker])
  const opened = fixture.open()
  assert.equal(await site.inspection(), await opened.site.inspection(), 'under the identity a newly opened reader has')
  assert.equal(await site.inspectionFreshness(), await site.inspection(), 'nothing was answered from the discarded program, so the first state is held by its identity')

  // A project asked about for the first time, in a state that already exists.
  assert.match((await lesson()) ?? '', /skill: "s2"/)
  assert.deepEqual(finished, [marker, path.join('examples/plugin', marker)])
  assert.equal(compiler.work.installRefreshes, 2)
  assert.equal(await site.sourceIdentity(plugin), await opened.site.sourceIdentity(plugin))
  assert.equal(await site.sourceFreshness(plugin), await site.sourceIdentity(plugin), "and so is the example's first state")
  assert.equal(await site.inspectionFreshness(), await site.inspection(), "whose own installation the documentation's project never read from")

  // Once a state has answered, reading its installation again is another freshness under the same identity.
  fixture.stamp('examples/plugin')
  assert.match((await lesson()) ?? '', /skill: "s2"/)
  assert.equal(await site.sourceIdentity(plugin), await opened.site.sourceIdentity(plugin))
  assert.notEqual(await site.sourceFreshness(plugin), await site.sourceIdentity(plugin))
})

test('while an install keeps replacing the marker no state is made; asking again once it stops is answered', { timeout: 60_000 }, async (t) => {
  const fixture = await project('placed')
  const { site } = fixture.open()
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  const compiler = await site.compiler()
  const settled = { freshness: await compiler.freshness(), syncs: compiler.work.syncs }

  writeFileSync(path.join(fixture.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts'), releases.corrupted)
  // An install that replaces the marker again whenever the reader waits for the server. It stops by
  // itself after a few seconds, or when the test is given up on, so nothing can be left waiting on it.
  const until = Date.now() + 25_000
  let writing = true
  const write = () => {
    if (!writing || t.signal.aborted || Date.now() > until) return
    fixture.stamp('.')
    setImmediate(write)
  }
  write()
  try {
    await assert.rejects(compiler.freshness(), (error: unknown) => {
      assert.ok(error instanceof InstallationUnsettledError, String(error))
      assert.deepEqual(error.installations, [fixture.root])
      assert.match(error.message, /was being replaced while the compiler read it/)
      return true
    })
    assert.equal(compiler.work.syncs, settled.syncs + 3, 'three readings, and no more for one request')
    await assert.rejects(compiler.use(async () => 'computed'), InstallationUnsettledError, 'and no computation is given a state')
    await assert.rejects(shown(fixture, site, source, 'current'), InstallationUnsettledError, 'a reader who asks is told, rather than kept waiting for the install to stop')
  } finally {
    writing = false
  }
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.corrupted, 'asked again, it reads what is there now')
  assert.notEqual(await compiler.freshness(), settled.freshness)
  const opened = fixture.open()
  assert.equal(await shown(fixture, site, source, 'current'), await shown(fixture, opened.site, source, 'current'))
})

test('a marker that cannot be looked at is reported to whoever asks, not taken for an unchanged one', async () => {
  const fixture = await project('placed')
  const { tree, site } = fixture.open()
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.v1)
  const compiler = await site.compiler()

  // Something other than a file where the marker was.
  rmSync(path.join(fixture.root, marker))
  mkdirSync(path.join(fixture.root, marker))
  writeFileSync(path.join(fixture.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts'), releases.corrupted)
  assert.deepEqual(tree.refresh([marker])?.inputs, [`installation:${marker}`], 'the watcher reports it, and is not thrown at')
  assert.equal(tree.refresh([marker]), undefined)
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(shown(fixture, site, source, 'current'), (error: unknown) => {
      assert.ok(error instanceof InstallationUnsettledError, String(error))
      assert.match(error.message, /cannot be followed: .*is not a file/)
      return true
    })
  await assert.rejects(compiler.freshness(), InstallationUnsettledError)

  rmSync(path.join(fixture.root, marker), { recursive: true })
  fixture.stamp('.')
  assert.match((await shown(fixture, site, source, 'current')) ?? '', shows.corrupted, 'looked at again, the installation is read again')
})

test('a document written to be kept names the identity, where a served one names what this reader holds it by', async () => {
  const page = 'types/index.Envelope.html'
  const fixture = await project('placed')
  const { site } = fixture.open()
  const held = async (options?: { readonly portable: boolean }) => heldInspection((await site.document(page, options))?.html ?? '')

  const identity = await site.inspection()
  assert.equal(await held(), identity, 'a reader that has read nothing again holds its pages by the identity')
  assert.equal(await held({ portable: true }), identity)

  // The same version repaired in place: another freshness, and the identity a newly opened reader has.
  fixture.stamp('.')
  const served = await held()
  assert.equal(served, await site.inspectionFreshness())
  assert.notEqual(served, identity, 'a page this reader serves is asked about again')
  assert.equal(await site.inspection(), identity)
  assert.equal(await held({ portable: true }), identity, 'a page that is kept names what any reader of these files computes')
  assert.equal(await fixture.open().site.inspection(), identity)

  // A page with nothing to inspect holds nothing, either way.
  assert.equal(heldInspection((await site.document('files/README.md.html', { portable: true }))?.html ?? ''), 'none')
})

test('the installations a compiler read from can be looked at without asking it for a state', async () => {
  const fixture = await project('placed')
  const untouched = fixture.open()
  await untouched.site.observeInstallations()
  assert.equal(await untouched.site.close(), undefined, 'looking starts no compiler')

  const reader = fixture.open()
  assert.match((await shown(fixture, reader.site, source, 'current')) ?? '', shows.v1)
  const compiler = await reader.site.compiler()
  const changes: SourceChange[] = []
  reader.tree.onChange((change) => changes.push(change))
  const work = asked(compiler)

  await reader.site.observeInstallations()
  assert.equal(changes.length, 0, 'an installation that is as it was read is no change')

  // Replaced after the last answer: nothing has asked since, and nothing is watching.
  fixture.install('.', '@fixture/detail', '2.0.0', releases['2.0.0'])
  fixture.install('examples/unused', '@fixture/spare', '2.0.0', skill('s2'))
  await reader.site.observeInstallations()
  assert.deepEqual(changes.map((change) => change.inputs), [[`installation:${marker}`]], 'the one it read from is reported, and the one it did not is not looked at')
  await reader.site.observeInstallations()
  assert.equal(changes.length, 1, 'once')
  assert.deepEqual(asked(compiler), work, 'found by looking at the marker: nothing was read again and no state was made')
  assert.match((await shown(fixture, reader.site, source, 'current')) ?? '', shows.v2, 'whoever asks next is answered from it')

  // A marker that cannot be looked at is not a change to build again after.
  rmSync(path.join(fixture.root, marker))
  mkdirSync(path.join(fixture.root, marker))
  await assert.rejects(reader.site.observeInstallations(), (error: unknown) => {
    assert.ok(error instanceof InstallationUnsettledError, String(error))
    assert.match(error.message, /cannot be followed: .*is not a file/)
    return true
  })
  assert.equal(changes.length, 1, 'and is not reported as one')
})

test('a site is published from the project as it settled when an installation is replaced after its last page', async () => {
  // A page that shows, without being expanded, which version is installed.
  const page = 'variables/index.tagged.html'
  const tagged = (release: '1.0.0' | '2.0.0') => `${releases[release]}export declare function tag(): "${release}"\n`
  const fixture = await project('placed')
  fixture.write(source, `${readFileSync(path.join(fixture.root, source), 'utf8')}\nimport { tag } from '@fixture/detail'\n\n/** What is installed. */\nexport const tagged = tag()\n`)
  fixture.install('.', '@fixture/detail', '1.0.0', tagged('1.0.0'))
  await delay(20)
  const out = `${fixture.root}-site`
  const reader = await openReader({ root: fixture.root })
  const consumed = SourceTree.prototype.consumed
  const routes = () => Object.keys(JSON.parse(readFileSync(path.join(out, 'typebook-build.json'), 'utf8')).files as object)
  try {
    const first = await buildSiteFrom(reader, out)
    assert.equal(first.attempts, 1)
    const compiler = await reader.site.compiler()
    const earlier = readFileSync(path.join(out, page), 'utf8')
    assert.match(earlier, /1\.0\.0/)
    assert.equal(heldInspection(earlier), await fixture.open().site.inspection(), 'a built page records the identity a newly opened reader has')

    // One install of another version, finishing as the site records its inputs: every page is already written.
    let installed = 0
    SourceTree.prototype.consumed = function (dependencies) {
      if (!installed++) fixture.install('.', '@fixture/detail', '2.0.0', tagged('2.0.0'))
      return consumed.call(this, dependencies)
    }
    const second = await buildSiteFrom(reader, out)
    SourceTree.prototype.consumed = consumed
    assert.equal(installed > 0, true, 'the install happened during the build')
    assert.equal(second.attempts, 2, 'the site written from the earlier installation was not published')
    assert.equal(await reader.site.compiler(), compiler, 'the same compiler wrote both')
    assert.equal(compiler.work.installRefreshes, 1, 'which read the installation again once')
    const built = readFileSync(path.join(out, page), 'utf8')
    assert.match(built, /2\.0\.0/, 'the published page is from the installation as it is now')
    assert.doesNotMatch(built, /1\.0\.0/)
    const opened = fixture.open()
    assert.equal(heldInspection(built), await opened.site.inspection(), 'and names the identity a newly opened reader has, though this reader read the installation twice')
    assert.notEqual(heldInspection(built), await reader.site.inspectionFreshness())
    assert.deepEqual(second.manifest.files, (await buildSiteFrom(await openedReader(fixture.root), `${out}-fresh`)).manifest.files, 'file for file what a newly opened reader builds')
    assert.deepEqual(routes(), Object.keys(second.manifest.files))
    assert.equal(existsSync(`${out}.partial-${process.pid}`), false)

    // A marker that cannot be looked at when the site is complete: the build fails, at once, and the site stays.
    const written = readFileSync(path.join(out, 'typebook-build.json'), 'utf8')
    const answered: string[] = []
    let blocked = 0
    SourceTree.prototype.consumed = function (dependencies) {
      if (!blocked++) {
        rmSync(path.join(fixture.root, marker))
        mkdirSync(path.join(fixture.root, marker))
      }
      return consumed.call(this, dependencies)
    }
    const counting = { ...reader, staticAnswer: (route: string, options?: { readonly portable?: boolean }) => (answered.push(route), reader.staticAnswer(route, options)) }
    await assert.rejects(buildSiteFrom(counting, out), (error: unknown) => {
      assert.ok(error instanceof InstallationUnsettledError, String(error))
      return true
    })
    assert.equal(answered.filter((route) => route === page).length, 1, 'nothing was written again')
    assert.equal(readFileSync(path.join(out, 'typebook-build.json'), 'utf8'), written, 'the site built before is left as it was')
    assert.equal(existsSync(`${out}.partial-${process.pid}`), false, 'and nothing of the failed one is left')
  } finally {
    SourceTree.prototype.consumed = consumed
    await reader.site.close()
    for (const reader of freshReaders.splice(0)) await reader.site.close()
    rmSync(out, { recursive: true, force: true })
    rmSync(`${out}-fresh`, { recursive: true, force: true })
  }
})

const freshReaders: Awaited<ReturnType<typeof openReader>>[] = []

/** A reader opened now, closed when the test that asked for it ends. */
async function openedReader(root: string) {
  const reader = await openReader({ root })
  freshReaders.push(reader)
  return reader
}
