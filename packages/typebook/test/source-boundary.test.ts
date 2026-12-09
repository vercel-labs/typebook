// What a reader may see of a project, on a small Git checkout beside a sibling file: Git's
// inventory decides what Files publishes (an ignored file never is); a path is checked by its
// name and then by publication before anything is read, on every route a caller can name; a
// link is never followed; generated declarations the API is declared in keep their pages; and
// an ignore rule is an input, so editing it changes what is published.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { buildSite } from '../src/build.ts'
import { openReader, startDevelopmentReader } from '../src/development-reader.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { mediaLocation } from '../src/onboarding/chapters.ts'
import { answerQuery } from '../src/reader-answers.ts'
import { DocumentationSite } from '../src/site.ts'
import { publishedFiles } from '../src/source-files.ts'
import { isSourcePath } from '../src/source-paths.ts'
import { Reads } from '../src/answers.ts'
import { SourceTree } from '../src/sources.ts'

let base: string
let root: string
let highlighter: CodeHighlighter
let tree: SourceTree
let site: DocumentationSite
const opened: DocumentationSite[] = []

/** Benign stand-ins for what a project keeps private; the text lets a test see whether it was sent. */
const privateText = 'fixture-private-text'

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

before(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'typebook-boundary-'))
  root = path.join(base, 'project')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  highlighter = await CodeHighlighter.create()
  writeFileSync(path.join(base, 'outside.json'), `{ "sibling": "${privateText}" }\n`)
  writeFileSync(path.join(base, 'outside.ts'), `export const sibling = '${privateText}'\n`)
  write('.gitignore', 'dist/\nprivate/\ncredentials.json\nnotes/\n')
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['src', 'dist'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../dist/vendor/world/index.d.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n\nThe [value](src/index.ts), the [credentials](credentials.json) and the [sibling](../outside.json).\n')
  write('src/index.ts', 'export const value = 1\n')
  write('credentials.json', `{ "token": "${privateText}" }\n`)
  write('private/config.json', `{ "key": "${privateText}" }\n`)
  write('notes/plan.md', '# Plan\n')
  // Generated declarations, ignored as a build's output: the API is declared in index.d.ts and types.d.ts.
  write('dist/vendor/world/index.d.ts', "export * from './types.js'\n")
  write('dist/vendor/world/types.d.ts', '/** A world. */\nexport interface World {\n  readonly name: string\n}\n')
  write('dist/vendor/world/internal.d.ts', `export declare const internal: '${privateText}'\n`)
  // Links, untracked and not ignored: one leaving the project, one staying inside it.
  symlinkSync(path.join(base, 'outside.ts'), path.join(root, 'src/linked.ts'))
  symlinkSync('index.ts', path.join(root, 'src/alias.ts'))
  tree = new SourceTree(root)
  site = open(tree)
})

after(async () => {
  await Promise.all(opened.map((each) => each.close()))
  rmSync(base, { recursive: true, force: true })
})

function open(sources: SourceTree): DocumentationSite {
  const created = new DocumentationSite(sources, highlighter)
  opened.push(created)
  return created
}

/**
 * Whether the reader read a file no reader may see, that the compiler does not hold either. The
 * project's program includes `src/` and `dist/`, so the compiler reads `src/linked.ts` and
 * `internal.d.ts` as its own inputs; their pages are checked to be missing instead.
 */
function readPrivate(sources: SourceTree): readonly string[] {
  return [...sources.inputs().files.keys()].filter((file) => /credentials|private|outside|notes/.test(file))
}

async function found(on: DocumentationSite, url: string): Promise<boolean> {
  const answer = (await on.page(url)).value
  return answer?.kind === 'page' && answer.found
}

test('a name is one file: absolute, empty, dot and parent segments, backslashes and NUL are refused', () => {
  for (const file of ['src/index.ts', 'dist/vendor/world/types.d.ts', '.github/workflows/ci.yml']) assert.equal(isSourcePath(file), true, file)
  for (const file of ['', '/etc/hosts.json', '//x.json', 'src//index.ts', './src/index.ts', 'src/./index.ts', '../outside.json', 'src/../credentials.json', 'src\\index.ts', 'src/index.ts\0.md'])
    assert.equal(isSourcePath(file), false, JSON.stringify(file))
})

test("Files publishes Git's inventory: never an ignored file, a link, or anything outside the project", () => {
  assert.deepEqual(publishedFiles(tree, new Reads()), ['.gitignore', 'README.md', 'documentation/typebook.json', 'documentation/typedoc.json', 'pnpm-lock.yaml', 'src/index.ts', 'tsconfig.json'])
})

test('a page for a file the project does not publish is missing, and the file is never read', async () => {
  const outside = path.join(base, 'outside.json')
  for (const url of [
    `files/${outside}.html`,
    'files/../outside.json.html',
    'files/src/../credentials.json.html',
    'files/credentials.json.html',
    'files/private/config.json.html',
    'files/notes/plan.md.html',
    'files/src/linked.ts.html',
    'files/src/alias.ts.html',
    'files/dist/vendor/world/internal.d.ts.html',
    'files/private/index.html',
    'files/dist/index.html',
  ])
    assert.equal(await found(site, url), false, url)
  assert.deepEqual(readPrivate(tree), [])
  assert.ok((await found(site, 'files/src/index.ts.html')) && (await found(site, 'files/index.html')))
})

test("the files the API is declared in keep their pages, outside the listing; nothing else the compiler reads does", async () => {
  const crumbs = (main: string) =>
    [...(/<ol class="breadcrumb"[^>]*>([\s\S]*?)<\/ol>/.exec(main)?.[1] ?? '').matchAll(/<li>(?:<a href="([^"]+)">|<span>)([^<]+)</g)].map(([, href, label]) => [label, href])
  const generated = (await site.page('files/dist/vendor/world/types.d.ts.html')).value
  assert.ok(generated?.kind === 'page' && generated.found, 'a declaration source has its page')
  assert.match(generated.main, /<h1 class="file-title">dist\/vendor\/world\/types\.d\.ts<\/h1>/)
  assert.deepEqual(crumbs(generated.main), [['Files', '../../../index.html'], ['dist', undefined], ['vendor', undefined], ['world', undefined]], 'its directories have no pages, so nothing links them')
  assert.equal(await found(site, 'files/dist/vendor/world/index.d.ts.html'), true, 'the entry point too')
  assert.equal(await found(site, 'files/dist/vendor/world/internal.d.ts.html'), false, 'a declaration file no API is declared in')
  const world = Object.values((await site.caches.catalog.get('')).value.declarations).find((entry) => entry.name === 'World')
  assert.ok(world, 'the API declares World')
  const declaration = (await site.page(world.url)).value
  assert.ok(declaration?.kind === 'page')
  assert.match(declaration.main, /href="(?:\.\.\/)+files\/dist\/vendor\/world\/types\.d\.ts\.html#L2"/, "the declaration's source leads to it")
  const files = (await site.page('files/index.html')).value
  assert.ok(files?.kind === 'page')
  assert.doesNotMatch(files.navigation, /dist/, 'Files does not list it')
  assert.deepEqual(readPrivate(tree), [])
})

test("a link resolves only to a published file; one to an ignored or outside file is reported, and not read", async () => {
  const readme = (await site.page('files/README.md.html')).value
  assert.ok(readme?.kind === 'page')
  assert.match(readme.main, /href="src\/index\.ts\.html"/)
  // An unresolved link keeps its authored address and is marked, as every unresolved link is; it leads to no page.
  assert.match(readme.main, /href="credentials\.json" data-destination="unresolved"/)
  assert.match(readme.main, /href="\.\.\/outside\.json" data-destination="unresolved"/)
  assert.deepEqual(readPrivate(tree), [])
})

test('inspection and update ask about published files only, before rendering or reading anything', async () => {
  const shown = await site.page('files/src/index.ts.html')
  const at = /data-at="(\d+)"/.exec(shown.value?.kind === 'page' ? shown.value.main : '')?.[1]
  assert.ok(at, 'the published file offers a name')
  const inspect = (file: string, page = 'files/src/index.ts.html') =>
    answerQuery(site, tree, 'inspection', new URL(`http://reader/_reader/inspection?${new URLSearchParams({ page, visible: shown.fingerprint, file, at: at!, level: '0' })}`), 'GET', async () => '')
  // A published file, asked about on a page the project does not publish: the page is checked before
  // it is read, whatever the file asked about, so nothing private is read.
  for (const page of [`files/${path.join(base, 'outside.json')}.html`, 'files/../outside.json.html', 'files/credentials.json.html', 'files/private/config.json.html'])
    assert.notEqual((await inspect('src/index.ts', page)).status, 200, page)
  assert.deepEqual(readPrivate(tree), [], 'a page that is not published is never read')
  const pages = site.caches.page.work.computed
  for (const file of [path.join(base, 'outside.json'), '../outside.json', 'credentials.json', 'private/config.json', 'src/linked.ts', 'dist/vendor/world/internal.d.ts', 'notes/plan.md#example-0']) {
    // A page no one has asked for yet: answering would render it first.
    const answer = await inspect(file, 'files/tsconfig.json.html')
    assert.equal(answer.status, 404, file)
    assert.doesNotMatch(JSON.stringify(answer.value), new RegExp(privateText))
  }
  assert.equal(site.caches.page.work.computed, pages, 'no page was rendered for a file that is not published')
  assert.equal((await inspect('src/index.ts')).status, 200, 'a published file is answered')
  for (const page of ['files/credentials.json.html', `files/${path.join(base, 'outside.json')}.html`]) {
    const update = await answerQuery(site, tree, 'update', new URL('http://reader/_reader/update'), 'POST', async () =>
      JSON.stringify({ page, visible: 'none', inspection: 'none', declarations: [] }),
    )
    assert.doesNotMatch(JSON.stringify(update.value), new RegExp(privateText), page)
  }
  assert.deepEqual(readPrivate(tree), [])
})

test('an ignore rule is an input: editing it publishes or withdraws a file; an unrelated edit reuses every answer', async () => {
  assert.equal(await found(site, 'files/notes/plan.md.html'), false)
  const listed = site.caches.files.work.computed
  write('.gitignore', 'dist/\nprivate/\ncredentials.json\n')
  const change = tree.refresh(['.gitignore'])
  assert.ok(change?.inputs.includes('listing:published'), 'the published files changed')
  assert.equal(await found(site, 'files/notes/plan.md.html'), true, 'no longer ignored, it is published')
  assert.equal(site.caches.files.work.computed, listed + 1)

  const page = await site.page('files/src/index.ts.html')
  assert.equal(tree.refresh(['README.md.unrelated']), undefined, 'an unread, unpublished name changes nothing')
  assert.equal((await site.page('files/src/index.ts.html')).fingerprint, page.fingerprint)

  write('.gitignore', 'dist/\nprivate/\ncredentials.json\nnotes/\n')
  assert.ok(tree.refresh(['.gitignore'])?.inputs.includes('listing:published'))
  assert.equal(await found(site, 'files/notes/plan.md.html'), false, 'ignored again, it is withdrawn')
})

test("a copy without Git metadata publishes the inventory its build recorded; a tree with neither publishes nothing", async () => {
  const hosted = open(new SourceTree(root, { recordedInventory: ['README.md', 'src/index.ts'] }))
  assert.equal(await found(hosted, 'files/src/index.ts.html'), true)
  assert.equal(await found(hosted, 'files/tsconfig.json.html'), false, 'present in the copy, but not recorded as published')

  const loose = mkdtempSync(path.join(tmpdir(), 'typebook-no-git-'))
  try {
    writeFileSync(path.join(loose, 'README.md'), '# Loose\n')
    mkdirSync(path.join(loose, 'documentation'))
    writeFileSync(path.join(loose, 'documentation/typebook.json'), JSON.stringify({ name: 'Loose' }))
    writeFileSync(path.join(loose, 'documentation/typedoc.json'), JSON.stringify({ readme: '../README.md', entryPoints: [] }))
    const sources = new SourceTree(loose)
    assert.deepEqual(publishedFiles(sources, new Reads()), [])
    assert.equal(await found(open(sources), 'files/README.md.html'), false)
    // Reading or building it is refused, rather than showing an empty Files as if complete.
    await assert.rejects(openReader({ root: loose }), /no Git inventory of its own files/)
    await assert.rejects(buildSite({ root: loose, out: path.join(base, 'loose-site') }), /no Git inventory of its own files/)
    // A directory an enclosing repository ignores has no inventory either: the enclosing one is not borrowed.
    await assert.rejects(openReader({ root: path.join(root, 'notes') }), /no Git inventory of its own files/)
  } finally {
    rmSync(loose, { recursive: true, force: true })
  }
})

test('only a regular file has text: a directory read as a source is absent, and is never opened', () => {
  assert.equal(tree.read('src').text, undefined)
  assert.equal(tree.read('src/index.ts').text, 'export const value = 1\n')
})

test('a Getting started media name is a manifest capture or a published text asset; any other name is never read', async () => {
  const media = path.join(base, 'media')
  const project = path.join(media, 'project')
  mkdirSync(project, { recursive: true })
  execFileSync('git', ['init', '-q', project])
  writeFileSync(path.join(media, 'outside.json'), `{ "sibling": "${privateText}" }\n`)
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true })
    writeFileSync(path.join(project, file), text)
  }
  put('.gitignore', 'documentation/onboarding/media-text/private/\n')
  put('documentation/typebook.json', JSON.stringify({ name: 'Media', onboarding: 'onboarding.json', documentationRoots: [{ path: 'documentation/onboarding', section: 'getting-started' }] }))
  put('documentation/typedoc.json', JSON.stringify({ readme: '../README.md', entryPoints: [] }))
  put('documentation/onboarding.json', JSON.stringify({ pages: [] }))
  put('README.md', '# Media\n')
  const asset = { local: 'shot.png', sha256: '0'.repeat(64), bytes: 1 }
  put('documentation/onboarding/media-manifest.json', JSON.stringify({ version: 1, assets: { 'shot.png': asset } }))
  put('documentation/onboarding/media-text/tui/index.html', '<p>player</p>\n')
  put('documentation/onboarding/media-text/private/notes.html', `<p>${privateText}</p>\n`)
  const sources = new SourceTree(project)
  const onboarding = { root: 'documentation/onboarding', returnLabel: '', pages: [], journeys: [] }
  assert.equal(mediaLocation(sources, new Reads(), onboarding, 'shot.png')?.kind, 'capture', 'a manifest asset is a capture')
  assert.deepEqual(mediaLocation(sources, new Reads(), onboarding, 'tui/index.html'), {
    kind: 'text',
    file: 'documentation/onboarding/media-text/tui/index.html',
    url: '_media/documentation/onboarding/media-text/tui/index.html',
  })
  for (const name of ['../../../../outside.json', `${path.join(media, 'outside.json')}`, 'private/notes.html', 'tui/../../media-manifest.json', 'constructor', 'toString'])
    assert.equal(mediaLocation(sources, new Reads(), onboarding, name), undefined, name)
  const read = [...sources.inputs().files.keys()]
  assert.deepEqual(read.filter((file) => /outside|private/.test(file)), [], 'no name outside the published text assets entered the inputs')

  // The reader's routes, as `dev` and `serve` answer them.
  const reader = await openReader({ root: project })
  try {
    for (const route of ['_capture/../../../../outside.json', '_capture/private/notes.html', '_media/../outside.json', `_media/${path.join(media, 'outside.json')}`, '_media/documentation/onboarding/media-text/private/notes.html'])
      assert.equal(await reader.staticAnswer(route), undefined, route)
    const player = await reader.staticAnswer('_media/documentation/onboarding/media-text/tui/index.html')
    assert.ok(player && 'body' in player && String(player.body).includes('player'), 'a published text asset is sent')
    assert.deepEqual([...reader.tree.inputs().files.keys()].filter((file) => /outside|private/.test(file)), [])
  } finally {
    await reader.site.close()
  }
})

test('a built site served from a copy without Git publishes what its build published, and only while its sources match', async () => {
  const built = path.join(base, 'site')
  await buildSite({ root, out: built })
  // Moved elsewhere together, as the manifest's relative root expects, without Git metadata; the ignored files come too.
  const moved = path.join(base, 'moved')
  cpSync(root, path.join(moved, 'project'), { recursive: true, verbatimSymlinks: true, filter: (file) => !file.split(path.sep).includes('.git') })
  cpSync(built, path.join(moved, 'site'), { recursive: true })
  const serve = () => startDevelopmentReader({ root: path.join(moved, 'project'), built: path.join(moved, 'site'), port: 0, host: '127.0.0.1' })
  const reader = await serve()
  try {
    const address = reader.server.address()
    assert.ok(address && typeof address === 'object')
    const get = async (route: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/${route}`)
      return { status: response.status, text: await response.text() }
    }
    assert.equal((await get('files/src/index.ts.html')).status, 200)
    assert.match((await get('files/index.html')).text, /src\/index\.ts\.html/, 'Files lists what the build published')
    for (const route of ['files/credentials.json.html', 'files/notes/plan.md.html', '_media/credentials.json', '_media/private/config.json']) {
      const answer = await get(route)
      assert.equal(answer.status, 404, route)
      assert.doesNotMatch(answer.text, new RegExp(privateText), route)
    }
    // An edit moves the reader to the current sources, which still publish only what the build did.
    writeFileSync(path.join(moved, 'project/notes/plan.md'), '# Plan, edited\n')
    reader.tree.refresh(['notes/plan.md'])
    writeFileSync(path.join(moved, 'project/src/index.ts'), 'export const value = 2\n')
    assert.ok(reader.tree.refresh(['src/index.ts']))
    assert.equal((await get('files/src/index.ts.html')).status, 200)
    assert.equal((await get('files/notes/plan.md.html')).status, 404)
    assert.deepEqual([...reader.tree.inputs().files.keys()].filter((file) => /credentials|private|outside|notes/.test(file)), [])
  } finally {
    await reader.close()
  }
  // Its sources no longer match the build: it is not served as that build.
  await assert.rejects(serve(), /The sources changed since/)
})
