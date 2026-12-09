// Which addresses the page cache remembers. Readers name addresses without end: through an update,
// an inspection or a served document, any string arrives as a page. Only an address the site
// publishes — a page or a redirect, exactly as the site links to it — is remembered; any other is
// answered for that request alone, before anything per address is rendered or asked of the compiler.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { answerQuery } from '../src/reader-answers.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

let base: string
let root: string
let highlighter: CodeHighlighter
const opened: DocumentationSite[] = []

const alias = 'interfaces/Old.World.html'

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

before(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'typebook-admission-'))
  root = path.join(base, 'project')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  highlighter = await CodeHighlighter.create()
  write('.gitignore', 'dist/\n')
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['src', 'dist'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture', referenceAliases: { [alias]: 'index.d.World' } }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../dist/vendor/world/index.d.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n')
  write('src/index.ts', 'export const value = 1\n')
  write('dist/vendor/world/index.d.ts', "export * from './types.js'\n")
  write('dist/vendor/world/types.d.ts', '/** A world. */\nexport interface World {\n  readonly name: string\n}\n')
})

after(async () => {
  await Promise.all(opened.map((each) => each.close()))
  rmSync(base, { recursive: true, force: true })
})

function open(): { readonly tree: SourceTree; readonly site: DocumentationSite } {
  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter)
  opened.push(site)
  return { tree, site }
}

/** The work every page answer and per-address compiler answer has done, and what the shared indexes computed. */
function work(site: DocumentationSite) {
  const { caches } = site
  return {
    page: { ...caches.page.work },
    declaration: caches.declaration.work.computed,
    display: caches.display.work.computed,
    availability: caches.availability.work.computed,
    nameDisplay: caches.nameDisplay.work.computed,
    nameDefinition: caches.nameDefinition.work.computed,
    index: caches.index.work.computed,
    declarationSources: caches.declarationSources.work.computed,
    homes: caches.homes.work.computed,
    navigation: caches.navigation.work.computed,
  }
}

const source = 'files/src/index.ts.html'

async function offeredAt(site: DocumentationSite): Promise<{ readonly visible: string; readonly at: string }> {
  const shown = await site.page(source)
  const at = /data-at="(\d+)"/.exec(shown.value?.kind === 'page' ? shown.value.main : '')?.[1]
  assert.ok(at, 'the published file offers a name')
  return { visible: shown.fingerprint, at }
}

function inspect(site: DocumentationSite, tree: SourceTree, page: string, offered: { readonly visible: string; readonly at: string }) {
  const query = new URLSearchParams({ page, visible: offered.visible, file: 'src/index.ts', at: offered.at, level: '0' })
  return answerQuery(site, tree, 'inspection', new URL(`http://reader/_reader/inspection?${query}`), 'GET', async () => '')
}

async function update(site: DocumentationSite, tree: SourceTree, page: string, visible = 'none') {
  const answer = await answerQuery(site, tree, 'update', new URL('http://reader/_reader/update'), 'POST', async () =>
    JSON.stringify({ page, visible, inspection: 'none', declarations: [] }),
  )
  assert.equal(answer.status, 200, page)
  return answer.value as { readonly status: string; readonly main?: string; readonly to?: string; readonly visible?: string }
}

/** Distinct names a reader could send, many of each shape; a few are enough to show none is kept. */
const distinct = (shape: (index: number) => string) => Array.from({ length: 24 }, (_, index) => shape(index))

/** Addresses outside every page family, published ones among them written another way. */
const unfamiliar = [
  '',
  '__proto__',
  'constructor',
  ...distinct((index) => `unknown-${index}/page.html`),
  './files/src/index.ts.html',
  '/files/src/index.ts.html',
  'files\\src\\index.ts.html',
  'FILES/src/index.ts.html',
  'files/src/index.ts.html/',
  'search.html?q=world',
  'index.html#top',
  `${source}?view=raw`,
  `${source}#L1`,
  'files/src/index.html?x',
]

/**
 * Addresses in the families whose indexes never wait for the API: missing ones, and published
 * ones written with dot or empty segments, which name the same file but are not its address.
 */
const filesAndChapters = [
  'files/./src/index.ts.html',
  'files/src/../src/index.ts.html',
  'files/src//index.ts.html',
  'files//index.html',
  'files/src//index.html',
  'files/./index.html',
  ...distinct((index) => `files/missing-${index}/index.html`),
  ...distinct((index) => `getting-started/missing-${index}.html`),
]

test('an address the site does not publish is answered without being remembered, and asks the compiler nothing', async () => {
  const { tree, site } = open()
  const offered = await offeredAt(site)
  const before = work(site)
  for (const page of [...unfamiliar, ...filesAndChapters, ...distinct((index) => `documents/Missing_${index}.html`)]) {
    const inspection = await inspect(site, tree, page, offered)
    assert.equal(inspection.status, 409, `${JSON.stringify(page)}: not a page shown in this state`)
  }
  for (const page of unfamiliar) assert.equal((await update(site, tree, page)).status, 'missing', JSON.stringify(page))
  for (const page of filesAndChapters) {
    const answer = await update(site, tree, page)
    assert.equal(answer.status, 'prepared', page)
    assert.match(answer.main!, /Not found/, page)
    // The same not-found page has the same identity, remembered or not, so a reader showing it is current.
    assert.equal((await update(site, tree, page, answer.visible)).status, 'current', page)
  }
  assert.equal((await site.document('files/missing-0/index.html'))?.status, 404)
  assert.equal(await site.document('unknown-0/page.html'), undefined)
  assert.deepEqual(work(site), before, 'no page was remembered or asked again, and nothing was asked of the API')
  assert.equal(site.caches.index.work.computed, 0, 'the compiler was never needed')
  assert.equal((await inspect(site, tree, source, offered)).status, 200, 'the published page is still inspected')
})

test('a published address is remembered once and reused; misses in the API families add no answer to it', async () => {
  const { tree, site } = open()
  const offered = await offeredAt(site)
  const catalog = (await site.caches.catalog.get('')).value
  const world = Object.values(catalog.declarations).find((entry) => entry.name === 'World')
  assert.ok(world && catalog.modules[0], 'the API declares World in a module')
  const module = catalog.modules[0].url
  const declaration = await site.page(world.url)
  assert.ok(declaration.value?.kind === 'page' && declaration.value.found)
  const redirect = (await site.page(alias)).value
  assert.ok(redirect?.kind === 'redirect', 'a configured alias is published, as a redirect')
  assert.equal((await update(site, tree, alias)).status, 'moved')
  assert.match((await site.document(alias))!.html, /location\.replace/)
  await site.page(module)
  // Files waits for the API for a file outside the inventory, as a declaration's generated source is.
  assert.ok((await site.page('files/dist/vendor/world/types.d.ts.html')).value?.kind === 'page')

  const before = work(site)
  const misses = [
    ...distinct((index) => `functions/index.missing${index}.html`),
    ...distinct((index) => `interfaces/index.Missing${index}.html`),
    ...distinct((index) => `modules/missing-${index}.html`),
    ...distinct((index) => `files/src/missing-${index}.ts.html`),
    ...distinct((index) => `documents/Missing_${index}.html`),
    `${world.url}?a=1`,
    `${world.url}#name`,
    `functions/../${world.url}`,
    `${module}?x`,
    `${alias}#member`,
  ]
  for (const page of misses) {
    assert.equal((await inspect(site, tree, page, offered)).status, 409, page)
    const answer = await update(site, tree, page)
    assert.equal(answer.status, 'prepared', `${page}: not moved and not a published page`)
    assert.match(answer.main!, /Not found/, page)
  }
  const after = work(site)
  assert.deepEqual(after, before, 'no page answer was added or asked, and no declaration, display or index was computed')

  // Published addresses are asked as before: each is reused, and nothing is computed again.
  for (const page of [source, world.url, module, alias]) await site.page(page)
  assert.equal((await site.page(world.url)).fingerprint, declaration.fingerprint)
  assert.equal(site.caches.page.work.computed, before.page.computed, 'published pages were reused')
  assert.equal(site.caches.page.work.reused, before.page.reused + 5)
  assert.equal(site.caches.declaration.work.computed, before.declaration)
})

test('editing, adding and removing sources publishes and withdraws pages, and only published ones are remembered', async () => {
  const { tree, site } = open()
  const shown = await site.page(source)
  write('src/index.ts', 'export const value = 2\n')
  assert.ok(tree.refresh(['src/index.ts']))
  const edited = await site.page(source)
  assert.notEqual(edited.fingerprint, shown.fingerprint, 'an edited source is rendered again')

  const added = 'files/src/added.ts.html'
  const pages = { ...site.caches.page.work }
  for (let asked = 0; asked < 3; asked++) {
    const absent = (await site.page(added)).value
    assert.ok(absent?.kind === 'page' && !absent.found, 'a file that does not exist yet has no page')
  }
  assert.deepEqual(site.caches.page.work, pages, 'and is not remembered')
  write('src/added.ts', 'export const added = true\n')
  assert.ok(tree.refresh(['src/added.ts'])?.inputs.includes('listing:published'))
  const published = (await site.page(added)).value
  assert.ok(published?.kind === 'page' && published.found, 'an added source is published')
  assert.equal(site.caches.page.work.computed, pages.computed + 1)

  const offered = await offeredAt(site)
  rmSync(path.join(root, 'src/added.ts'))
  assert.ok(tree.refresh(['src/added.ts'])?.inputs.includes('listing:published'))
  const remembered = { ...site.caches.page.work }
  const removed = await update(site, tree, added, 'visible before removal')
  assert.equal(removed.status, 'prepared', 'a reader on a removed page is shown its not-found page')
  assert.match(removed.main!, /Not found/)
  assert.equal((await inspect(site, tree, added, offered)).status, 409, 'and inspecting it asks for that update')
  assert.equal((await site.document(added))?.status, 404)
  assert.deepEqual(site.caches.page.work, remembered, 'a withdrawn page is answered without its remembered answer')
  write('src/added.ts', 'export const added = 1\n')
  assert.ok(tree.refresh(['src/added.ts']))
  const restored = (await site.page(added)).value
  assert.ok(restored?.kind === 'page' && restored.found && restored.main.includes('added'), 'published again, from the current text')
})
