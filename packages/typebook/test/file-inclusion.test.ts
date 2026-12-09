// What a project adds to the files it publishes: `files.include` in documentation/typebook.json.
// A small Git checkout holds a license under a name the reader does not know, beside the
// backups, drafts and private files that share its spelling. The setting publishes the files it
// names as text and nothing else: a link to one leads to its page, Files lists it, and every
// name it does not match stays unpublished and unread. It cannot publish an ignored untracked file or a
// name the reader never publishes; a medium it matches stays a medium. It is an input: editing it
// publishes or withdraws a file, and a build records what it chose.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { buildSite } from '../src/build.ts'
import { startDevelopmentReader } from '../src/development-reader.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { publishedFiles, publishedInventory } from '../src/source-files.ts'
import { SourceTree } from '../src/sources.ts'

let base: string
let root: string
let highlighter: CodeHighlighter
const opened: DocumentationSite[] = []

const settingsFile = 'documentation/typebook.json'
const scoped = ['**/LICENSE.private']

/** What a published license says, and what a file that must stay unpublished says, so a test can see either sent. */
const terms = 'These terms are private to the fixture.'
const withheld = 'fixture-withheld-text'

/**
 * Names beside a license that the scoped pattern does not match, by whether Git tracks them: each
 * backup spelling both ways, further variants, and private files that are not licenses.
 */
const outsiders = {
  tracked: ['packages/plugins/LICENSE.bak', 'packages/plugins/LICENSE.private.bak', 'packages/plugins/settings.private'],
  untracked: [
    'packages/drafts/LICENSE.bak',
    'packages/drafts/LICENSE.private.bak',
    'packages/plugins/LICENSE.orig',
    'packages/plugins/LICENSE.private.orig',
    'packages/plugins/LICENSE.private~',
    'packages/plugins/credentials.private',
  ],
}

/**
 * Files named `LICENSE.private`, or tracked like one, that no setting may publish: Git ignores
 * the first; the rest are tracked, and are a link, an environment file, or under a name the
 * reader never publishes.
 */
const forbidden = [
  'scratch/LICENSE.private',
  'packages/linked/LICENSE.private',
  'packages/linked/outside.private',
  '.env.private',
  '.env.shared/LICENSE.private',
  '.cache/LICENSE.private',
  'node_modules/pkg/LICENSE.private',
  'dist/LICENSE.private',
]

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

function settings(files?: unknown): string {
  return JSON.stringify({ name: 'Fixture', ...(files === undefined ? {} : { files }) })
}

function git(...args: readonly string[]): void {
  execFileSync('git', ['-C', root, ...args])
}

before(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'typebook-inclusion-'))
  root = path.join(base, 'project')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  highlighter = await CodeHighlighter.create()
  writeFileSync(path.join(base, 'outside.private'), `${withheld}\n`)
  write('.gitignore', 'scratch/\nkept/\n')
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['src'] }))
  write(settingsFile, settings({ include: scoped }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n\nPublished under the [root license](LICENSE.private).\n')
  write('src/index.ts', 'export const value = 1\n')
  write('LICENSE.private', `The repository. ${terms}\n`)
  write(
    'packages/plugins/README.md',
    '# Plugins\n\nRead [LICENSE.private](LICENSE.private), not its [backup](LICENSE.private.bak) or the [settings](settings.private).\n',
  )
  write('packages/plugins/LICENSE.private', `The plugins. ${terms}\n`)
  write('packages/plugins/logo.png', 'not really an image\n')
  for (const file of outsiders.tracked) write(file, `${withheld}\n`)
  // Tracked although an ignore rule names its directory: an ignore rule withdraws only what Git does not track.
  write('kept/LICENSE.private', `Kept. ${terms}\n`)
  for (const file of forbidden.filter((file) => !file.startsWith('packages/linked/'))) write(file, `${withheld}\n`)
  mkdirSync(path.join(root, 'packages/linked'))
  symlinkSync('../plugins/LICENSE.bak', path.join(root, 'packages/linked/LICENSE.private'))
  symlinkSync(path.join(base, 'outside.private'), path.join(root, 'packages/linked/outside.private'))
  git('add', '--all')
  git('add', '--force', 'kept/LICENSE.private')
  // Written after the index was taken, so Git does not track them.
  for (const file of outsiders.untracked) write(file, `${withheld}\n`)
  write('packages/drafts/LICENSE.private', `A draft. ${terms}\n`)
})

after(async () => {
  await Promise.all(opened.map((site) => site.close()))
  rmSync(base, { recursive: true, force: true })
})

function open(): { readonly site: DocumentationSite; readonly tree: SourceTree } {
  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter)
  opened.push(site)
  return { site, tree }
}

async function page(site: DocumentationSite, url: string) {
  const answer = (await site.page(url)).value
  assert.ok(answer?.kind === 'page' && answer.found, `${url} has a page`)
  return answer
}

async function found(site: DocumentationSite, url: string): Promise<boolean> {
  const answer = (await site.page(url)).value
  return answer?.kind === 'page' && answer.found
}

/**
 * A Markdown link as a page renders it, by the text a reader sees: where it leads, and what kind
 * of place the reader found there. A link into Files shows an icon before its text.
 */
function link(html: string, label: string): { readonly href: string; readonly destination: string } {
  const anchors = [...html.matchAll(/<a href="([^"]+)" data-destination="([\w-]+)"[^>]*>([\s\S]*?)<\/a>/g)]
  const anchor = anchors.find(([, , , content]) => content!.replace(/<[^>]*>/g, '').trim() === label)
  assert.ok(anchor, `the page links ${label}`)
  return { href: anchor[1]!, destination: anchor[2]! }
}

/** `text` as a pattern that matches exactly it. */
function exactly(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

/** The address a browser reaches by following `href` on the page at `from`. */
function follow(from: string, href: string): string {
  return decodeURIComponent(new URL(href, `http://site/${from}`).pathname.slice(1))
}

/** The names the Files tree gives rows to. */
function rows(navigation: string): readonly string[] {
  return [...navigation.matchAll(/<a href="[^"]+"(?: aria-current="(?:page|true)")?><code>([^<]+)<\/code>/g)].map(([, name]) => name!)
}

/** The inputs read so far that no reader may be sent. */
function readWithheld(tree: SourceTree): readonly string[] {
  const names = new Set([...outsiders.tracked, ...outsiders.untracked, ...forbidden])
  return [...tree.inputs().files.keys()].filter((file) => names.has(file) || file.includes('outside'))
}

test("a directory README's link to an included file leads to its text, and Files lists it", async () => {
  const { site, tree } = open()
  const directory = 'files/packages/plugins/index.html'
  const readme = await page(site, directory)
  const license = link(readme.main, 'LICENSE.private')
  assert.equal(license.destination, 'source', 'the link resolves to a file in Files')
  // The address the page gives, followed as a browser follows it.
  const shown = await page(site, follow(directory, license.href))
  assert.equal(shown.url, 'files/packages/plugins/LICENSE.private.html')
  assert.match(shown.main, /<h1 class="file-title">packages\/plugins\/LICENSE\.private<\/h1>/)
  assert.match(shown.main, exactly(`The plugins. ${terms}`), 'the file reads as written')
  assert.ok(rows(shown.navigation).includes('LICENSE.private'), 'the Files tree has its row')

  // `**/` reaches the project root as well as any directory.
  const home = await page(site, 'files/README.md.html')
  const repository = await page(site, follow('files/README.md.html', link(home.main, 'root license').href))
  assert.equal(repository.url, 'files/LICENSE.private.html')
  assert.match(repository.main, exactly(`The repository. ${terms}`))
  assert.ok(rows((await page(site, 'files/index.html')).navigation).includes('LICENSE.private'))

  assert.equal(site.caches.index.work.computed, 0, 'nothing here asked the compiler')
  assert.deepEqual(readWithheld(tree), [])
})

test('the pattern publishes what it names: tracked or not, and tracked even where an ignore rule names it', () => {
  const { tree } = open()
  const published = publishedFiles(tree, new Reads())
  assert.deepEqual(
    published.filter((file) => file.endsWith('.private')),
    ['LICENSE.private', 'kept/LICENSE.private', 'packages/drafts/LICENSE.private', 'packages/plugins/LICENSE.private'],
  )
  // Listing decides by name: of the project's files, only its settings were read.
  assert.deepEqual([...tree.inputs().files.keys()], [settingsFile])
})

test('names the pattern does not match stay unpublished and unread: backups, drafts and other private files', async () => {
  const { site, tree } = open()
  const published = new Set(publishedInventory(tree, new Reads()))
  const readme = await page(site, 'files/packages/plugins/index.html')
  // A link to one keeps its authored address and is marked, as every unresolved link is.
  assert.deepEqual(link(readme.main, 'backup'), { href: 'LICENSE.private.bak', destination: 'unresolved' })
  assert.deepEqual(link(readme.main, 'settings'), { href: 'settings.private', destination: 'unresolved' })
  const names = rows(readme.navigation)
  for (const file of [...outsiders.tracked, ...outsiders.untracked]) {
    assert.equal(published.has(file), false, file)
    assert.equal(await found(site, `files/${file}.html`), false, file)
    assert.equal(names.includes(path.basename(file)), false, `${file} has no row`)
  }
  assert.equal(site.caches.index.work.computed, 0, 'refusing them never asked the compiler')
  assert.deepEqual(readWithheld(tree), [])
})

test('no pattern publishes ignored untracked files, links, environment files or hidden/build directories; media stays media', async () => {
  // Every name Git lists, as wide as a pattern can be.
  write(settingsFile, settings({ include: ['**'] }))
  try {
    const { site, tree } = open()
    const inventory = new Set(publishedInventory(tree, new Reads()))
    assert.ok(inventory.has('packages/plugins/LICENSE.bak'), 'the pattern does reach names of any format')
    for (const file of forbidden) {
      assert.equal(inventory.has(file), false, file)
      assert.equal(await found(site, `files/${file}.html`), false, file)
    }
    assert.ok(inventory.has('packages/plugins/logo.png'), 'a medium is published as it was')
    assert.equal(publishedFiles(tree, new Reads()).includes('packages/plugins/logo.png'), false, 'and has no page in Files')
    assert.equal(await found(site, 'files/packages/plugins/logo.png.html'), false)
    assert.deepEqual(
      [...tree.inputs().files.keys()].filter((file) => forbidden.includes(file) || file.includes('outside')),
      [],
    )
  } finally {
    write(settingsFile, settings({ include: scoped }))
  }
})

test('the setting is an input: editing it publishes or withdraws a file and the links to it; an edit that changes no membership reuses every answer', async () => {
  const { site, tree } = open()
  const directory = 'files/packages/plugins/index.html'
  const license = 'files/packages/plugins/LICENSE.private.html'
  try {
    assert.equal(link((await page(site, directory)).main, 'LICENSE.private').destination, 'source')
    const source = await site.page('files/src/index.ts.html')
    const listed = site.caches.files.work.computed
    const rendered = site.caches.page.work.computed

    // A pattern that matches nothing is an edit to the settings and not to what is published.
    write(settingsFile, settings({ include: [...scoped, 'packages/*/NOTICE.private'] }))
    const other = tree.refresh([settingsFile])
    assert.ok(other)
    assert.ok(other.inputs.includes(settingsFile))
    assert.equal(other.inputs.includes('listing:published'), false, 'the same files are published')
    assert.equal(link((await page(site, directory)).main, 'LICENSE.private').destination, 'source')
    assert.equal((await site.page('files/src/index.ts.html')).fingerprint, source.fingerprint)
    assert.equal(site.caches.files.work.computed, listed, 'the list of files was not made again')
    assert.equal(site.caches.page.work.computed, rendered, 'no page was rendered again')

    // Withdrawn.
    write(settingsFile, settings({ include: [] }))
    assert.ok(tree.refresh([settingsFile])?.inputs.includes('listing:published'), 'the published files changed')
    assert.deepEqual(link((await page(site, directory)).main, 'LICENSE.private'), { href: 'LICENSE.private', destination: 'unresolved' })
    assert.equal(await found(site, license), false)
    assert.equal(rows((await page(site, directory)).navigation).includes('LICENSE.private'), false)

    // Without the setting at all, the reader's defaults.
    write(settingsFile, settings())
    assert.equal(tree.refresh([settingsFile])?.inputs.includes('listing:published') ?? false, false)
    assert.equal(await found(site, license), false)

    // Published again.
    write(settingsFile, settings({ include: scoped }))
    assert.ok(tree.refresh([settingsFile])?.inputs.includes('listing:published'))
    assert.equal(follow(directory, link((await page(site, directory)).main, 'LICENSE.private').href), license)
    assert.equal(await found(site, license), true)

    // An edit to a file nothing has read changes nothing.
    write('packages/plugins/LICENSE.bak', `${withheld}, edited\n`)
    assert.equal(tree.refresh(['packages/plugins/LICENSE.bak']), undefined)
  } finally {
    write(settingsFile, settings({ include: scoped }))
    write('packages/plugins/LICENSE.bak', `${withheld}\n`)
  }
})

test('a setting the reader cannot follow is reported where the files are asked for, until it is corrected', async () => {
  const { site, tree } = open()
  await page(site, 'files/index.html')
  const malformed: readonly (readonly [files: unknown, problem: RegExp])[] = [
    [['**/LICENSE.private'], /documentation\/typebook\.json: files is an object/],
    [{ include: '**/LICENSE.private' }, /documentation\/typebook\.json: files\.include is a list of path patterns/],
    [{ include: [7] }, /files\.include\[0\] is a path pattern from the project root.*got 7/],
    [{ include: ['**/LICENSE.private', '/etc/LICENSE.private'] }, /files\.include\[1\] is a path pattern from the project root.*got "\/etc\/LICENSE\.private"/],
    [{ include: ['../LICENSE.private'] }, /files\.include\[0\]/],
    [{ include: ['packages//LICENSE.private'] }, /files\.include\[0\]/],
    [{ include: ['packages\\LICENSE.private'] }, /files\.include\[0\]/],
    [{ include: ['LICENSE.private\0'] }, /files\.include\[0\]/],
    [{ include: [''] }, /files\.include\[0\]/],
    // Withholding is not something the setting does; saying nothing would leave an author believing it had.
    [{ include: scoped, exclude: ['**/*.bak'] }, /files\.exclude is not a setting/],
  ]
  try {
    for (const [files, problem] of malformed) {
      write(settingsFile, settings(files))
      assert.ok(tree.refresh([settingsFile])?.inputs.includes('listing:published'), `${JSON.stringify(files)} is a change to what is published`)
      assert.throws(() => publishedFiles(tree, new Reads()), problem)
      await assert.rejects(site.page('files/index.html'), problem)
      await assert.rejects(site.page('files/packages/plugins/LICENSE.private.html'), problem)
    }
    // A build says so too, and writes nothing.
    await assert.rejects(
      buildSite({ root, out: path.join(base, 'malformed-site') }),
      (error: unknown) => error instanceof Error && /files\.exclude is not a setting/.test(`${error.message} ${error.cause instanceof Error ? error.cause.message : ''}`),
    )

    write(settingsFile, '{ "name": "Fixture", "files": ')
    tree.refresh([settingsFile])
    assert.throws(() => publishedFiles(tree, new Reads()), /documentation\/typebook\.json is not valid JSON/)

    write(settingsFile, settings({ include: scoped }))
    assert.ok(tree.refresh([settingsFile])?.inputs.includes('listing:published'))
    assert.equal(await found(site, 'files/packages/plugins/LICENSE.private.html'), true, 'corrected, the file is published again')
  } finally {
    write(settingsFile, settings({ include: scoped }))
  }
})

test('a project without settings publishes the defaults', () => {
  const bare = mkdtempSync(path.join(tmpdir(), 'typebook-inclusion-bare-'))
  try {
    execFileSync('git', ['init', '-q', bare])
    writeFileSync(path.join(bare, 'README.md'), '# Bare\n')
    writeFileSync(path.join(bare, 'LICENSE.private'), `${withheld}\n`)
    const tree = new SourceTree(bare)
    assert.deepEqual(publishedFiles(tree, new Reads()), ['README.md'])
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
})

test('an inventory first requested with invalid settings recovers when the author repairs them', async () => {
  try {
    for (const text of ['{', 'null', '[]', '"settings"']) {
      write(settingsFile, text)
      const { site, tree } = open()
      assert.throws(() => publishedFiles(tree, new Reads()), /documentation\/typebook\.json.*(?:not valid JSON|must be a JSON object)/)
      write(settingsFile, settings({ include: scoped }))
      tree.refresh([settingsFile])
      const directory = 'files/packages/plugins/index.html'
      const readme = await page(site, directory)
      const license = await page(site, follow(directory, link(readme.main, 'LICENSE.private').href))
      assert.match(license.main, exactly(`The plugins. ${terms}`))
    }
  } finally {
    write(settingsFile, settings({ include: scoped }))
  }
})

test('recorded selection keeps unknown formats and absent media, but cannot list or serve forbidden path names', async () => {
  const selected = ['README.md', 'packages/plugins/README.md', 'packages/plugins/LICENSE.private', 'unpackaged.png']
  const excluded = ['.env.private', '.cache/LICENSE.private', 'node_modules/pkg/LICENSE.private', 'dist/LICENSE.private', '../outside.private', 'packages//plugins/LICENSE.private']
  const reader = await startDevelopmentReader({ root, published: [...selected, ...excluded], port: 0, host: '127.0.0.1', fixedSources: true })
  try {
    // Hosted query functions need not contain every file named in the recorded inventory.
    assert.deepEqual(publishedInventory(reader.tree, new Reads()), selected)
    assert.deepEqual([...reader.tree.inputs().files.keys()], [], 'recorded selection needs no settings or file contents')
    const address = reader.server.address()
    assert.ok(address && typeof address === 'object')
    const get = (route: string) => fetch(`http://127.0.0.1:${address.port}/${route}`)
    const directory = 'files/packages/plugins/index.html'
    const readme = await (await get(directory)).text()
    const license = await get(follow(directory, link(readme, 'LICENSE.private').href))
    assert.equal(license.status, 200)
    assert.match(await license.text(), exactly(`The plugins. ${terms}`))
    assert.equal(await (await get('_media/packages/plugins/LICENSE.private')).text(), `The plugins. ${terms}\n`)
    for (const file of excluded) {
      for (const route of [`files/${file}.html`, `_media/${file}`]) {
        const response = await get(route)
        assert.equal(response.status, 404, route)
        assert.doesNotMatch(await response.text(), exactly(withheld), route)
      }
    }
    const navigation = await (await get('files/index.html')).text()
    assert.doesNotMatch(navigation, /(?:\.cache|node_modules|dist)\/LICENSE\.private/)
  } finally {
    await reader.close()
  }
})

test('a built site, served from a copy without Git, publishes the included files its build recorded and nothing beside them', async () => {
  const built = path.join(base, 'site')
  const report = await buildSite({ root, out: built })
  const recorded = report.manifest.sources.published
  assert.deepEqual(
    recorded.filter((file) => file.endsWith('.private')),
    ['LICENSE.private', 'kept/LICENSE.private', 'packages/drafts/LICENSE.private', 'packages/plugins/LICENSE.private'],
  )
  assert.ok('files/packages/plugins/LICENSE.private.html' in report.manifest.files, 'the page is part of the static site')

  // Moved together, without Git metadata. Every file comes along, published or not.
  const moved = path.join(base, 'moved')
  cpSync(root, path.join(moved, 'project'), { recursive: true, verbatimSymlinks: true, filter: (file) => !file.split(path.sep).includes('.git') })
  cpSync(built, path.join(moved, 'site'), { recursive: true })
  const reader = await startDevelopmentReader({ root: path.join(moved, 'project'), built: path.join(moved, 'site'), port: 0, host: '127.0.0.1' })
  try {
    const address = reader.server.address()
    assert.ok(address && typeof address === 'object')
    const get = async (route: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/${route}`)
      return { status: response.status, text: await response.text() }
    }
    const directory = 'files/packages/plugins/index.html'
    const readme = await get(directory)
    assert.equal(readme.status, 200)
    const license = await get(follow(directory, link(readme.text, 'LICENSE.private').href))
    assert.equal(license.status, 200, 'the link the page gives is answered')
    assert.match(license.text, exactly(`The plugins. ${terms}`))
    assert.match((await get('files/index.html')).text, /packages\/plugins\/LICENSE\.private\.html/, 'Files lists it')

    for (const file of [...outsiders.tracked, ...outsiders.untracked, ...forbidden]) {
      for (const route of [`files/${file}.html`, `_media/${file}`]) {
        const answer = await get(route)
        assert.equal(answer.status, 404, route)
        assert.doesNotMatch(answer.text, exactly(withheld), route)
      }
    }

    // An edit moves the reader from the pages its build wrote to the current sources. There it has
    // no Git and no format to go by: the recorded list alone admits the file, to its page and as it is.
    const amended = `The plugins, amended. ${terms}\n`
    writeFileSync(path.join(moved, 'project/packages/plugins/LICENSE.private'), amended)
    assert.ok(reader.tree.refresh(['packages/plugins/LICENSE.private']))
    assert.match((await get('files/packages/plugins/LICENSE.private.html')).text, /The plugins, amended\./)
    assert.deepEqual(await get('_media/packages/plugins/LICENSE.private'), { status: 200, text: amended }, 'its bytes, as written')
    const again = await get(directory)
    assert.equal(follow(directory, link(again.text, 'LICENSE.private').href), 'files/packages/plugins/LICENSE.private.html', 'the README, rendered now, still leads to it')
    for (const file of [...outsiders.tracked, ...outsiders.untracked, ...forbidden]) {
      for (const route of [`files/${file}.html`, `_media/${file}`]) {
        const answer = await get(route)
        assert.equal(answer.status, 404, `${route}, from the current sources`)
        assert.doesNotMatch(answer.text, exactly(withheld), route)
      }
    }
    assert.deepEqual(readWithheld(reader.tree), [])
  } finally {
    await reader.close()
  }
})
