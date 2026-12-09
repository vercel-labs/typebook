// A package installed as a link is held where the link leads, and its own
// imports resolve from there. These projects are written by hand: a consumer
// that imports a sibling package through a link, a twin of that package with
// the same bytes in another place, and a package named `shape` that each of
// them finds in a different installation. What a reader answers says which
// package the link led to; the bytes of the linked source never do.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { API } from 'typescript/async'
import { InputsUnsettledError } from '../src/answers.ts'
import { buildSite, buildSiteFrom, readBuildManifest, sourcesSinceBuild } from '../src/build.ts'
import { openReader } from '../src/development-reader.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { LspConnection } from '../src/lsp-connection.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { writeVercelOutput } from '../src/vercel-output.ts'

const consumer = 'reader/index.ts'
const linked = 'reader/node_modules/@fixture/detail'
const detail = "import type { Shape } from 'shape'\nexport interface Detail { shape: Shape }\nexport declare const major: Shape['major']\n"
const packageOf = (name: string, version: string, entry: string | object) => JSON.stringify({ name, version, type: 'module', exports: { '.': entry } })

let highlighter: CodeHighlighter
const projects: Project[] = []

before(async () => {
  highlighter = await CodeHighlighter.create()
})

after(async () => {
  for (const project of projects) await project.close()
})

class Project {
  readonly root = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-links-')))
  readonly #readers: { readonly tree: SourceTree; readonly site: DocumentationSite }[] = []

  constructor() {
    projects.push(this)
    execFileSync('git', ['init', '-q', this.root])
    this.write('.gitignore', 'node_modules/\nvendor/\n')
    this.write('documentation/README.md', '# Linked packages\n')
    this.write('documentation/typebook.json', JSON.stringify({ name: 'Linked packages', packageRoot: '../reader' }))
    this.write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../reader/tsconfig.json', entryPoints: ['../reader/index.ts'], readme: 'README.md' }))
    this.write('reader/package.json', JSON.stringify({ name: 'consumer', version: '1.0.0', type: 'module' }))
    this.write('reader/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [], allowImportingTsExtensions: true, noEmit: true }, files: ['index.ts'] }))
    this.write(consumer, [
      "import { major as linkedMajor, type Detail } from '@fixture/detail'",
      "import type { Shape } from 'shape'",
      'export type Result = { detail: Detail; own: Shape }',
      'export const major = linkedMajor',
      '',
    ].join('\n'))
    // The consumer's own `shape`, the one the repository's packages find, and the twin's own.
    this.shape('reader/node_modules/shape', 1)
    this.shape('node_modules/shape', 2)
    this.shape('packages/twin/node_modules/shape', 3)
    for (const sibling of ['detail', 'twin']) {
      this.write(`packages/${sibling}/package.json`, packageOf('@fixture/detail', '1.2.3', './types.ts'))
      this.write(`packages/${sibling}/types.ts`, detail)
    }
    this.link(linked, 'packages/detail')
  }

  write(file: string, text: string): void {
    mkdirSync(path.dirname(path.join(this.root, file)), { recursive: true })
    writeFileSync(path.join(this.root, file), text)
  }

  shape(directory: string, major: number): void {
    this.write(`${directory}/package.json`, packageOf('shape', `${major}.0.0`, { types: './index.d.ts' }))
    this.write(`${directory}/index.d.ts`, `export interface Shape { major: ${major} }\n`)
  }

  /** Makes `place` a link to `target`, both from the root, in place of whatever it was. */
  link(place: string, target: string): void {
    const link = path.join(this.root, place)
    mkdirSync(path.dirname(link), { recursive: true })
    rmSync(link, { recursive: true, force: true })
    symlinkSync(path.relative(path.dirname(link), path.join(this.root, target)), link, 'dir')
  }

  reader(): { readonly tree: SourceTree; readonly site: DocumentationSite } {
    const tree = new SourceTree(this.root)
    const reader = { tree, site: new DocumentationSite(tree, highlighter) }
    this.#readers.push(reader)
    return reader
  }

  async close(): Promise<void> {
    for (const { site } of this.#readers.splice(0)) await site.close()
    rmSync(this.root, { recursive: true, force: true })
  }
}

/** The package links a reader's programs resolve through, each with where it leads. */
async function heldLinks(site: DocumentationSite): Promise<Record<string, string>> {
  const links = await (await site.compiler()).use(async (state) => state.links)
  return Object.fromEntries(links.map((link) => [link.place, link.target]))
}

/** What a reader says of the project: its identity, the consumer's type unfolded, where `Detail` is declared, and the links its programs resolve through. */
async function answers({ tree, site }: { readonly tree: SourceTree; readonly site: DocumentationSite }) {
  const expansion = await site.expansion('index.Result', 2)
  const inspection = await site.inspectName(consumer, readFileSync(path.join(tree.root, consumer), 'utf8').indexOf('Detail'), 0)
  return {
    identity: await site.inspection(),
    unfolded: expansion?.views.at(-1)?.text,
    definition: inspection?.definition,
    links: await heldLinks(site),
  }
}

const unfolded = (linkedMajor: number) => `type Result = {\n  detail: {\n    shape: {\n      major: ${linkedMajor}\n    }\n  }\n  own: {\n    major: 1\n  }\n}`

test('a link that leads to equal bytes elsewhere is another project, answered from where it leads', async () => {
  const project = new Project()
  const reader = project.reader()
  const before = await answers(reader)
  assert.deepEqual(before, { ...before, unfolded: unfolded(2), definition: 'files/packages/detail/types.ts.html#L2', links: { [linked]: 'packages/detail' } })
  // A page no compiler answer is in, and what the compiler's answers have cost so far.
  const page = 'files/documentation/README.md.html'
  await reader.site.page(page)
  const work = () => ({ pages: reader.site.caches.page.work.computed, declarations: reader.site.caches.declaration.work.computed })
  const settled = work()

  // The twin's source and manifest are the same bytes. Only the link changes, as a watcher would report it.
  project.link(linked, 'packages/twin')
  assert.deepEqual(reader.tree.refresh([path.join(project.root, linked)])?.inputs, [`link:${linked}`])
  const after = await answers(reader)
  assert.deepEqual(after, { ...after, unfolded: unfolded(3), definition: 'files/packages/twin/types.ts.html#L2', links: { [linked]: 'packages/twin' } })
  assert.notEqual(after.identity, before.identity, 'the same bytes through another link are another identity')
  assert.deepEqual(after, await answers(project.reader()), 'as a reader opened afterwards answers')

  await reader.site.page(page)
  assert.equal(work().pages, settled.pages, 'a page the compiler did not answer is not rendered again')
  assert.ok(work().declarations > settled.declarations, "the consumer's declarations are read again")
})

test('a link no program holds anything through changes no identity and no answer', async () => {
  const project = new Project()
  project.write('packages/spare/package.json', packageOf('spare', '1.0.0', './types.ts'))
  project.write('packages/spare/types.ts', 'export interface Spare { spare: true }\n')
  project.link('reader/node_modules/spare', 'packages/spare')
  const reader = project.reader()
  const before = await answers(reader)
  assert.deepEqual(before.links, { [linked]: 'packages/detail' }, 'only the link a held file is reached through is one of them')
  const compiler = await reader.site.compiler()
  const computed = reader.site.caches.declaration.work.computed
  const resolutions = compiler.work.linkResolutions

  project.link('reader/node_modules/spare', 'documentation')
  // Nothing reports a link no program resolves through. A file that can join a program makes the compiler read again.
  project.write('reader/unused.ts', 'export {}\n')
  assert.ok(reader.tree.refresh([path.join(project.root, 'reader/unused.ts')]))
  assert.deepEqual(await answers(reader), before)
  assert.equal(compiler.work.linkResolutions, resolutions + 1, "the server resolved again: its installation's links are not what they were")
  assert.equal(reader.site.caches.declaration.work.computed, computed, 'and every answer is reused, as the project it resolved is the same')
})

/** Runs `replace` once the server has built its programs, the next `times` times the reader takes a snapshot of them. */
function whileTheServerReads(times: number, replace: (reading: number) => void): () => void {
  const api = API.prototype as unknown as { getCurrentLanguageServerSnapshot: (...args: unknown[]) => Promise<unknown> }
  const original = api.getCurrentLanguageServerSnapshot
  let readings = 0
  api.getCurrentLanguageServerSnapshot = async function (this: unknown, ...args) {
    const snapshot = await original.apply(this, args)
    if (readings < times) replace(readings++)
    return snapshot
  }
  return () => {
    api.getCurrentLanguageServerSnapshot = original
  }
}

/** Runs `replace` as the reader opens its first document: it has looked at the project, and the server has read nothing of it. */
function beforeTheServerReads(replace: () => void): () => void {
  const original = LspConnection.prototype.notify
  let opened = false
  LspConnection.prototype.notify = function (method, params) {
    if (!opened && method === 'textDocument/didOpen') {
      opened = true
      replace()
    }
    return original.call(this, method, params)
  }
  return () => {
    LspConnection.prototype.notify = original
  }
}

// What changes under the reader, and the answer it must not give: the one from what was there before.
const replacements: readonly (readonly [string, (project: Project) => void, (project: Project) => void, string])[] = [
  ['the link the consumer imports through', () => {}, (project) => project.link(linked, 'packages/twin'), unfolded(2)],
  [
    'a later link on the way',
    (project) => {
      project.link('links/current', 'packages/detail')
      project.link(linked, 'links/current')
    },
    (project) => project.link('links/current', 'packages/twin'),
    unfolded(2),
  ],
  [
    "a link in the linked package's own installation",
    (project) => {
      project.shape('registry/shape-4', 4)
      project.shape('registry/shape-5', 5)
      project.link('packages/detail/node_modules/shape', 'registry/shape-4')
    },
    (project) => project.link('packages/detail/node_modules/shape', 'registry/shape-5'),
    unfolded(4),
  ],
  // What it held is gone: nothing there now says a program was resolved through it.
  [
    "the linked package's own installation, removed",
    (project) => project.shape('packages/detail/node_modules/shape', 4),
    (project) => rmSync(path.join(project.root, 'packages/detail/node_modules'), { recursive: true }),
    unfolded(4),
  ],
  [
    'the manifest the link leads to',
    (project) => project.write('packages/detail/other.ts', 'export interface Detail { shape: { major: 7 } }\nexport declare const major: 7\n'),
    (project) => project.write('packages/detail/package.json', packageOf('@fixture/detail', '1.2.3', './other.ts')),
    unfolded(2),
  ],
]

for (const [when, during] of [['before the server first reads', (replace: () => void) => beforeTheServerReads(replace)], ['while the server first reads', (replace: () => void) => whileTheServerReads(1, replace)]] as const)
  for (const [name, arrange, replace, stale] of replacements)
    test(`replaced ${when}, ${name} is not paired with a program read from what was there before`, async () => {
      const project = new Project()
      arrange(project)
      const reader = project.reader()
      const restore = during(() => replace(project))
      try {
        const first = await answers(reader)
        assert.notEqual(first.unfolded, stale, 'the first answer is not from what was there before')
        assert.deepEqual(first, await answers(project.reader()), 'it is the one a reader opened after the replacement gives')
      } finally {
        restore()
      }
    })

test('a link replaced during each reading in a row is unsettled, and answered once it holds still', async () => {
  const project = new Project()
  const reader = project.reader()
  await answers(reader)
  // An edit makes the compiler read again; each reading finds the link elsewhere than the one before.
  project.write(consumer, `${readFileSync(path.join(project.root, consumer), 'utf8')}export type Edited = true\n`)
  reader.tree.refresh([path.join(project.root, consumer)])
  const restore = whileTheServerReads(Infinity, (reading) => project.link(linked, reading % 2 ? 'packages/detail' : 'packages/twin'))
  try {
    await assert.rejects(answers(reader), InputsUnsettledError)
    // Asking again reads again: no answer comes from the state that was held before the edit.
    await assert.rejects(answers(reader), InputsUnsettledError)
  } finally {
    restore()
  }
  project.link(linked, 'packages/twin')
  assert.deepEqual(await answers(reader), await answers(project.reader()))
})

test('a build records the links its programs resolved through, and stands only on the ones it ended with', async () => {
  const project = new Project()
  const out = path.join(project.root, '..', `${path.basename(project.root)}-site`)
  const page = 'variables/index.major.html'
  const shown = () => /const major: (\d)/.exec(readFileSync(path.join(out, page), 'utf8').replace(/<[^>]+>/g, ''))?.[1]
  try {
    // The link is replaced once the page that shows what it leads to has been rendered.
    const document = DocumentationSite.prototype.document
    let replaced = false
    DocumentationSite.prototype.document = async function (...args) {
      const result = await document.apply(this, args)
      if (!replaced && args[0] === page) {
        replaced = true
        project.link(linked, 'packages/twin')
      }
      return result
    }
    let report
    try {
      report = await buildSite({ root: project.root, out, fixedSources: true })
    } finally {
      DocumentationSite.prototype.document = document
    }
    assert.equal(replaced, true)
    assert.equal(report.attempts, 2, 'the site written through the first link was not published')
    assert.equal(shown(), '3', 'the published page is answered through the link as the build ended with it')
    assert.deepEqual(report.manifest.sources.links, { [linked]: 'packages/twin' })
    const carried = /<meta name="reader-context" content="([^"]+)"/.exec(readFileSync(path.join(out, 'types/index.Result.html'), 'utf8'))![1]!.replaceAll('&quot;', '"')
    assert.equal(JSON.parse(carried).inspection, await project.reader().site.inspection(), 'and its pages carry the identity of the project as it ended')

    const manifest = await readBuildManifest(out)
    const changed = () => sourcesSinceBuild(manifest, new SourceTree(project.root, { recordedInventory: manifest.sources.published }))
    assert.deepEqual(changed(), [])
    // The same bytes, where the build did not find them.
    project.link(linked, 'packages/detail')
    assert.deepEqual(changed(), [`the package link ${linked}`])
    await assert.rejects(writeVercelOutput({ site: out, out: `${out}-output` }), new RegExp(`The sources changed since .* was built: the package link ${linked}`))
    project.link(linked, 'packages/twin')
    assert.deepEqual(changed(), [])
  } finally {
    rmSync(out, { recursive: true, force: true })
    rmSync(`${out}-output`, { recursive: true, force: true })
  }
})

test('a build that ends without an import it began with stands on the links it ended with, and no others', async () => {
  const project = new Project()
  const out = path.join(project.root, '..', `${path.basename(project.root)}-site`)
  const page = 'types/index.Result.html'
  try {
    // Once the consumer's page has been rendered, an edit takes the linked package out of the consumer.
    const document = DocumentationSite.prototype.document
    let edited = false
    DocumentationSite.prototype.document = async function (...args) {
      const result = await document.apply(this, args)
      if (!edited && args[0] === page) {
        edited = true
        project.write(consumer, "import type { Shape } from 'shape'\nexport type Result = { own: Shape }\n")
      }
      return result
    }
    let report
    try {
      report = await buildSite({ root: project.root, out, fixedSources: true })
    } finally {
      DocumentationSite.prototype.document = document
    }
    assert.equal(edited, true)
    assert.equal(report.attempts, 2, 'the site written with the import was not published')
    assert.equal(report.manifest.sources.links, undefined, 'the published site was answered through no link')
    const manifest = await readBuildManifest(out)
    const changed = () => sourcesSinceBuild(manifest, new SourceTree(project.root, { recordedInventory: manifest.sources.published }))
    assert.deepEqual(changed(), [])
    // The link the discarded attempt read through is none of the site's: where it leads now is no change to it.
    project.link(linked, 'packages/twin')
    assert.deepEqual(changed(), [])
    assert.equal(JSON.parse(/<meta name="reader-context" content="([^"]+)"/.exec(readFileSync(path.join(out, page), 'utf8'))![1]!.replaceAll('&quot;', '"')).inspection, await project.reader().site.inspection())
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('a private input from a discarded build is not a requirement of the published site', async (t) => {
  const project = new Project()
  const privateFile = 'vendor/detail/src/types.ts'
  project.write('vendor/detail/package.json', packageOf('@fixture/detail', '1.2.3', './src/types.ts'))
  project.write(privateFile, 'export interface Detail { discardedPrivateInput: true }\nexport declare const major: 9\n')
  project.link(linked, 'vendor/detail')
  const out = path.join(project.root, '..', `${path.basename(project.root)}-private-retry`)
  const freshOut = `${out}-fresh`
  const page = 'types/index.Result.html'
  const document = DocumentationSite.prototype.document
  let removed = false
  DocumentationSite.prototype.document = async function (...args) {
    const answer = await document.apply(this, args)
    if (!removed && this.tree.root === project.root && args[0] === page) {
      removed = true
      project.write(consumer, "import type { Shape } from 'shape'\nexport type Result = { own: Shape }\n")
    }
    return answer
  }
  try {
    const report = await buildSite({ root: project.root, out, fixedSources: true })
    DocumentationSite.prototype.document = document
    assert.deepEqual([removed, report.attempts], [true, 2], 'the build discarded the page that required the private import')
    assert.equal(report.manifest.sources.links, undefined, 'the accepted program no longer uses the private package link')
    const manifest = await readBuildManifest(out)
    const privateInputs = Object.keys(manifest.sources.files).filter((file) => file.startsWith('vendor/detail/'))
    const changed = () => sourcesSinceBuild(manifest, new SourceTree(project.root, { recordedInventory: manifest.sources.published }))
    assert.deepEqual(changed(), [], 'the published site initially matches its sources')

    project.write(privateFile, 'export interface Detail { changedAfterDiscard: true }\n')
    const afterEdit = changed()
    rmSync(path.join(project.root, privateFile))
    const afterDelete = changed()
    const fresh = await buildSite({ root: project.root, out: freshOut, fixedSources: true })
    assert.deepEqual(report.manifest.files, fresh.manifest.files, 'the retained retry publishes what a fresh build publishes without the unused private file')
    t.diagnostic(JSON.stringify({ attempts: report.attempts, privateInputs, afterEdit, afterDelete }))
    assert.deepEqual(privateInputs, [], 'discarded private observations are not published requirements')
    assert.deepEqual(afterEdit, [], 'editing the discarded input does not invalidate the site for packaging')
    assert.deepEqual(afterDelete, [], 'deleting the discarded input does not invalidate the site for packaging')
  } finally {
    DocumentationSite.prototype.document = document
    rmSync(out, { recursive: true, force: true })
    rmSync(freshOut, { recursive: true, force: true })
  }
})

test('a private package reached through a link is read where it is and published nowhere', async () => {
  const project = new Project()
  // Git ignores `vendor/`. A published package of the same name, file and declaration is beside it.
  project.write('vendor/detail/package.json', packageOf('@fixture/detail', '1.2.3', './src/types.ts'))
  project.write('vendor/detail/src/types.ts', 'export interface Detail { shape: { major: 9 } }\n')
  project.link(linked, 'vendor/detail')
  const out = path.join(project.root, '..', `${path.basename(project.root)}-site`)
  try {
    const { manifest } = await buildSite({ root: project.root, out, fixedSources: true })
    assert.deepEqual(manifest.sources.links, { [linked]: 'vendor/detail' })
    // Its manifests, present and absent, are inputs of the build: the function will hold them, where they are.
    for (const scope of ['vendor/detail/package.json', 'vendor/detail/src/package.json']) assert.ok(scope in manifest.sources.files, scope)
    assert.deepEqual([...manifest.sources.published, ...Object.keys(manifest.files)].filter((file) => file.includes('vendor')), [])
    // One that appears between the package and the file held through it changes what kind of module the file is.
    const changed = () => sourcesSinceBuild(manifest, new SourceTree(project.root, { recordedInventory: manifest.sources.published }))
    assert.deepEqual(changed(), [])
    project.write('vendor/detail/src/package.json', JSON.stringify({ type: 'commonjs' }))
    assert.deepEqual(changed(), ['vendor/detail/src/package.json'])
    rmSync(path.join(project.root, 'vendor/detail/src/package.json'))
    const reader = project.reader()
    const { definition, unfolded: type } = await answers(reader)
    assert.match(type ?? '', /major: 9/)
    assert.equal(definition, undefined, 'no page leads to it, and none to the published package of its name')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('a checked example that alone imports a linked package holds the link its imports lead through', async () => {
  const project = new Project()
  // The consumer's own program imports nothing through the link. Only an example in a guide does.
  project.write(consumer, 'export type Own = { own: true }\n')
  // An example finds a package by its directory, in the documented package's installation; so do the files it leads to.
  project.write('reader/package.json', JSON.stringify({ name: 'consumer', version: '1.0.0', exports: { '.': './index.ts' } }))
  project.write('packages/detail/package.json', JSON.stringify({ name: '@fixture/detail', version: '1.2.3', types: './types.ts' }))
  const example = "import type { Detail } from '@fixture/detail'\nexport const sample: Detail = { shape: { major: 1 } }\n"
  project.write('documentation/guide.md', `# Guide\n\n\`\`\`ts twoslash\n${example}\`\`\`\n`)
  const reader = project.reader()
  await reader.site.inspection()
  assert.deepEqual(await heldLinks(reader.site), {}, "the consumer's own program reads through no link")
  const inspection = await reader.site.inspectName('documentation/guide.md#example-0', example.indexOf('Detail'), 2)
  assert.equal(inspection?.views.at(-1)?.text, 'interface Detail {\n  shape: {\n    major: 1\n  }\n}')
  assert.equal(inspection?.definition, 'files/packages/detail/types.ts.html#L2')
  assert.deepEqual(await heldLinks(reader.site), { [linked]: 'packages/detail' }, "the example's program resolves through the link, though no file of the example's is in the sources")
})

test('a discarded checked example leaves no warmed private program inputs in the published site', async () => {
  const project = new Project()
  const privateFile = 'vendor/detail/src/types.ts'
  project.write(consumer, 'export type Own = { own: true }\n')
  project.write('reader/package.json', JSON.stringify({ name: 'consumer', version: '1.0.0', exports: { '.': './index.ts' } }))
  project.write('vendor/detail/package.json', JSON.stringify({ name: '@fixture/detail', version: '1.2.3', types: './src/types.ts' }))
  project.write(privateFile, 'export interface Detail { privateExample: true }\n')
  project.link(linked, 'vendor/detail')
  const guide = 'documentation/guide.md'
  project.write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../reader/tsconfig.json', entryPoints: ['../reader/index.ts'], readme: 'README.md', projectDocuments: ['guide.md'] }))
  const example = "import type { Detail } from '@fixture/detail'\nexport const sample: Detail = { privateExample: true }\n"
  project.write(guide, `# Guide\n\n\`\`\`ts twoslash\n${example}\`\`\`\n`)
  const out = path.join(project.root, '..', `${path.basename(project.root)}-example-retry`)
  const freshOut = `${out}-fresh`
  const reader = await openReader({ root: project.root, fixedSources: true })
  const document = DocumentationSite.prototype.document
  let removed = false
  DocumentationSite.prototype.document = async function (...args) {
    const answer = await document.apply(this, args)
    if (!removed && this.tree.root === project.root && args[0] === 'documents/guide.html') {
      removed = true
      project.write(guide, '# Guide\n\nThe checked example was removed.\n')
    }
    return answer
  }
  try {
    const inspected = await reader.site.inspectName(`${guide}#example-0`, example.indexOf('Detail'), 1)
    assert.match(inspected?.views.at(-1)?.text ?? '', /privateExample: true/)
    assert.deepEqual(await heldLinks(reader.site), { [linked]: 'vendor/detail' }, 'a prior inspection demanded the example program through the private link')
    const report = await buildSiteFrom(reader, out)
    DocumentationSite.prototype.document = document
    assert.deepEqual([removed, report.attempts], [true, 2])
    assert.deepEqual(Object.keys(report.manifest.sources.files).filter((file) => file.startsWith('vendor/')), [], 'the old example program does not contribute private requirements')
    assert.equal(report.manifest.sources.links, undefined)
    rmSync(path.join(project.root, privateFile))
    assert.deepEqual(sourcesSinceBuild(report.manifest, new SourceTree(project.root, { recordedInventory: report.manifest.sources.published })), [], 'the discarded example no longer needs its private source')
    const fresh = await buildSite({ root: project.root, out: freshOut, fixedSources: true })
    assert.deepEqual(report.manifest.files, fresh.manifest.files)
    assert.deepEqual(report.manifest.sources, fresh.manifest.sources, 'the retained reader requires exactly what a fresh reader requires')
  } finally {
    DocumentationSite.prototype.document = document
    await reader.site.close()
    rmSync(out, { recursive: true, force: true })
    rmSync(freshOut, { recursive: true, force: true })
  }
})

test('two programs that hold files through one link each depend on the manifests that scope their own', async () => {
  const project = new Project()
  // The consumer and an example beside it reach the sibling through the same link, and hold different files of it.
  project.write('packages/detail/package.json', packageOf('@fixture/detail', '1.2.3', './types.ts').replace('}}', `,"./kept":"./kept/kept.ts","./shown":"./shown/shown.ts"}}`))
  project.write('packages/detail/kept/kept.ts', 'export interface Kept { kept: true }\n')
  project.write('packages/detail/shown/shown.ts', 'export interface Shown { shown: true }\n')
  project.write(consumer, "import type { Kept } from '@fixture/detail/kept'\nexport type Result = { kept: Kept }\n")
  const example = 'reader/examples/demo/use.ts'
  project.write('reader/examples/demo/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [], allowImportingTsExtensions: true, noEmit: true }, include: ['*.ts'] }))
  project.write(example, "import type { Shown } from '@fixture/detail/shown'\nexport type Uses = Shown\n")
  const { tree, site } = project.reader()
  const identities = async () => ({ consumer: await site.inspection(), example: await site.sourceIdentity(example) })
  const before = await identities()
  const [link] = await (await site.compiler()).use(async (state) => state.links)
  assert.deepEqual(link, {
    place: linked,
    target: 'packages/detail',
    manifests: ['packages/detail/kept/package.json', 'packages/detail/package.json', 'packages/detail/shown/package.json'],
  })
  // A manifest appears above the file only the example holds: the example is another program, and the consumer is not.
  project.write('packages/detail/shown/package.json', JSON.stringify({ type: 'commonjs' }))
  assert.deepEqual(tree.refresh([path.join(project.root, 'packages/detail/shown/package.json')])?.inputs, ['packages/detail/shown/package.json'])
  const after = await identities()
  assert.equal(after.consumer, before.consumer)
  assert.notEqual(after.example, before.example)
  // And above the file only the consumer holds.
  project.write('packages/detail/kept/package.json', JSON.stringify({ type: 'commonjs' }))
  tree.refresh([path.join(project.root, 'packages/detail/kept/package.json')])
  const last = await identities()
  assert.notEqual(last.consumer, after.consumer)
  assert.equal(last.example, after.example)
})

test("an installation that cannot be looked at fails the question; it is not taken to hold nothing", { skip: process.getuid?.() === 0 && 'the superuser can look anywhere' }, async () => {
  const project = new Project()
  project.shape('packages/detail/node_modules/shape', 4)
  const reader = project.reader()
  assert.equal((await answers(reader)).unfolded, unfolded(4))
  const installation = path.join(project.root, 'packages/detail/node_modules')
  project.write(consumer, `${readFileSync(path.join(project.root, consumer), 'utf8')}export type Edited = true\n`)
  reader.tree.refresh([path.join(project.root, consumer)])
  chmodSync(installation, 0o000)
  try {
    await assert.rejects(answers(reader), { code: 'EACCES' })
    // Asking again looks again: nothing is answered from the state held before the edit.
    await assert.rejects(answers(reader), { code: 'EACCES' })
  } finally {
    chmodSync(installation, 0o755)
  }
  assert.deepEqual(await answers(reader), await answers(project.reader()))
})

test('a link that leads elsewhere is answered from where it leads once the project can be looked at again, and not before', { skip: process.getuid?.() === 0 && 'the superuser can look anywhere' }, async () => {
  const project = new Project()
  const reader = project.reader()
  assert.equal((await answers(reader)).unfolded, unfolded(2))
  // The reader is told the link leads elsewhere, and then cannot look at a directory its program resolved from.
  // No installation is followed there: nothing but the link says the state it holds is no longer the project's.
  project.link(linked, 'packages/twin')
  assert.deepEqual(reader.tree.refresh([path.join(project.root, linked)])?.inputs, [`link:${linked}`])
  const unreadable = path.join(project.root, 'packages/detail/node_modules')
  mkdirSync(unreadable)
  chmodSync(unreadable, 0o000)
  try {
    // Each question fails: none is answered from the program read through the link as it was.
    await assert.rejects(answers(reader), { code: 'EACCES' })
    await assert.rejects(answers(reader), { code: 'EACCES' })
  } finally {
    chmodSync(unreadable, 0o755)
  }
  const after = await answers(reader)
  assert.equal(after.unfolded, unfolded(3))
  assert.deepEqual(after, await answers(project.reader()))
})

test('a link to an installed package is its installation\'s: it names no project, and the compiler still resolves through it', async () => {
  // The consumer's own `shape`, placed as a real directory, and as pnpm links a package it keeps in a store.
  const placed = new Project()
  const stored = new Project()
  rmSync(path.join(stored.root, 'reader/node_modules/shape'), { recursive: true })
  stored.shape('reader/node_modules/.pnpm/shape@1.0.0/node_modules/shape', 1)
  stored.link('reader/node_modules/shape', 'reader/node_modules/.pnpm/shape@1.0.0/node_modules/shape')
  const [a, b] = [await answers(placed.reader()), await answers(stored.reader())]
  assert.equal(b.identity, a.identity, 'the same sources and package versions are the same project in either layout')
  assert.equal(b.unfolded, a.unfolded)
  assert.deepEqual(a.links, { [linked]: 'packages/detail' })
  assert.deepEqual(b.links, { [linked]: 'packages/detail', 'reader/node_modules/shape': 'reader/node_modules/.pnpm/shape@1.0.0/node_modules/shape' }, 'and a copy of the project has to keep the link')
})

test("an installed package's link that leads to another copy of it between a build and packaging is refused", async () => {
  const project = new Project()
  // The consumer's own `shape` as pnpm links it from a store, which also keeps a second copy of that package and version.
  const store = 'reader/node_modules/.pnpm'
  rmSync(path.join(project.root, 'reader/node_modules/shape'), { recursive: true })
  for (const copy of ['shape@1.0.0', 'shape@1.0.0_peer']) project.shape(`${store}/${copy}/node_modules/shape`, 1)
  project.link('reader/node_modules/shape', `${store}/shape@1.0.0/node_modules/shape`)
  const out = path.join(project.root, '..', `${path.basename(project.root)}-site`)
  try {
    const { manifest } = await buildSite({ root: project.root, out, fixedSources: true })
    assert.deepEqual(manifest.sources.links, { [linked]: 'packages/detail', 'reader/node_modules/shape': `${store}/shape@1.0.0/node_modules/shape` })
    const changed = () => sourcesSinceBuild(manifest, new SourceTree(project.root, { recordedInventory: manifest.sources.published }))
    assert.deepEqual(changed(), [])
    const identity = await project.reader().site.inspection()

    // The same package, version and bytes: no file the compiler holds is named or reads differently, so the
    // project's identity is the same. Where the link leads is not what the build read through.
    project.link('reader/node_modules/shape', `${store}/shape@1.0.0_peer/node_modules/shape`)
    assert.equal(await project.reader().site.inspection(), identity)
    assert.deepEqual(changed(), ['the package link reader/node_modules/shape'])
    await assert.rejects(writeVercelOutput({ site: out, out: `${out}-output` }), /The sources changed since .* was built: the package link reader\/node_modules\/shape/)
  } finally {
    rmSync(out, { recursive: true, force: true })
    rmSync(`${out}-output`, { recursive: true, force: true })
  }
})

test("the compiler's own libraries are not held through a project's links, wherever the compiler is installed", async () => {
  // This repository's reader is a project whose installation holds the compiler it runs. Installed as pnpm links
  // it, the compiler's package is reached through links; a function holds the compiler outside its project.
  const repository = path.resolve(import.meta.dirname, '../../..')
  const site = new DocumentationSite(new SourceTree(repository), highlighter)
  try {
    const compiler = await site.compiler()
    const { links, libraries } = await compiler.use(async (state) => ({
      links: state.links,
      libraries: state.files.filter((file) => /[\\/]@typescript[\\/]typescript-[^\\/]+[\\/]lib[\\/]/.test(file)).length,
    }))
    assert.ok(libraries > 0, 'the program holds the libraries of the compiler that built it')
    assert.deepEqual(links.filter((link) => /(^|\/)@typescript\/typescript-[^/]+$/.test(link.target)), [], 'and none of its links is one to that compiler')
  } finally {
    await site.close()
  }
})
