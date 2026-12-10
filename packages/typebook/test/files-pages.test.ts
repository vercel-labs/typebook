// Files as the original connected it to the rest of the documentation: a directory reads as its
// README and leads to the documentation it is the source of; a Markdown file reads rendered, with
// its source a toggle away; a test is a view of its source. A small project, so each relationship
// can be changed and the pages seen to follow.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

let root: string
let highlighter: CodeHighlighter
const sites: DocumentationSite[] = []

const readme = `---
children:
  Detailed usage: ./usage.md
---

# Further reading

- [Detailed usage](./usage.md) covers the launchers.
- The [viewer targets](../../project/viewer-targets.ts) are checked by their tests.
`

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

function settings(roots: readonly object[]): string {
  return JSON.stringify({ name: 'Fixture', documentationRoots: roots })
}

before(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'typebook-files-'))
  // Git's inventory decides what Files publishes: tracked, or untracked and not ignored.
  execFileSync('git', ['init', '-q', root])
  highlighter = await CodeHighlighter.create()
  write('README.md', '# Fixture\n\nThe repository.\n')
  write('documentation/typedoc.json', JSON.stringify({ readme: 'README.md', projectDocuments: ['api/Guides.md'], entryPoints: [] }))
  write('documentation/typebook.json', settings([{ path: 'documentation/advanced', section: 'api', label: 'API reference', page: 'index.html' }]))
  write('documentation/README.md', '# Home\n')
  write('documentation/api/Guides.md', '---\nchildren:\n  Advanced: ../advanced/README.md\n---\n\n# Guides\n')
  write('documentation/advanced/README.md', readme)
  write('documentation/advanced/usage.md', '# Running the harness\n\nStart it.\n')
  write('project/viewer-targets.ts', 'export const targets = []\n')
  write('project/viewer-targets.test.mjs', "import './viewer-targets.ts'\n")
  write('project/branding.test.mjs', 'export {}\n')
  write('notes/README.md', '# Notes\n')
  write('notes/plan.md', '# Plan\n')
  // A package's generated declarations: outside the published listing. Without an API declared in them they have no page
  // (test/source-boundary.test.ts gives them one).
  write('dist/vendor/harness-world/types.d.ts', 'export interface World {}\n')
})

after(async () => {
  await Promise.all(sites.map((site) => site.close()))
  rmSync(root, { recursive: true, force: true })
})

function open(): { readonly site: DocumentationSite; readonly tree: SourceTree } {
  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter)
  sites.push(site)
  return { site, tree }
}

async function page(site: DocumentationSite, url: string) {
  const answer = (await site.page(url)).value
  assert.ok(answer?.kind === 'page' && answer.found, `${url} has a page`)
  return answer
}

/** The rows of the Files tree, and their state: which is current, which says it has tests. */
function treeRows(navigation: string) {
  return [...navigation.matchAll(/<a href="([^"]+)"( aria-current="(page|true)")?><code>([^<]+)<\/code>(<span class="tree-test-hint")?/g)].map(
    ([, href, , current, name, hint]) => ({ name, href, current, tested: Boolean(hint) }),
  )
}

const action = (main: string) => /<a class="file-document" data-axm-atom="wrap" data-doc-section="(\w[\w-]*)" href="([^"]+)">([^<]+)</.exec(main)?.slice(1)

test('a directory with a README reads as it, linking into the documentation, and leads to what it is the source of', async () => {
  const { site } = open()
  const advanced = await page(site, 'files/documentation/advanced/index.html')
  assert.match(advanced.main, /<h1 id="further-reading">Further reading<\/h1>/, 'the README, rendered')
  assert.match(advanced.main, /<a href="\.\.\/\.\.\/\.\.\/documents\/Guides\.Advanced\.Detailed_usage\.html" data-destination="guide">Detailed usage<\/a>/, 'a document it links is read on its page')
  assert.match(advanced.main, /href="\.\.\/\.\.\/project\/viewer-targets\.ts\.html"/, 'a source file it links is read in Files')
  assert.doesNotMatch(advanced.main, /directory-files/, 'the README stands in for the listing; the tree holds the entries')
  assert.deepEqual(action(advanced.main), ['api', '../../../index.html', 'API reference'], 'the configured root leads to its page')
  assert.match(
    advanced.navigation,
    /<a class="file-tree-doc-link" href="\.\.\/\.\.\/\.\.\/index\.html" title="Open API reference" aria-label="advanced: open API reference" aria-current="true"><code>advanced<\/code>/,
    "in the tree, the root's name leads to its documentation too",
  )
  assert.equal(site.caches.index.work.computed, 0, 'a README without API references never asks the compiler')

  const usage = await page(site, 'files/documentation/advanced/usage.md.html')
  assert.match(usage.main, /<article class="prose file-rendered" id="file-rendered"><h1 id="running-the-harness">Running the harness<\/h1>/, 'a Markdown file reads rendered')
  assert.match(usage.main, /<div class="file-source" id="file-source" hidden>[\s\S]*id="L1"/, 'and keeps its source, with line addresses, a toggle away')
  assert.deepEqual(action(usage.main), ['api', '../../../documents/Guides.Advanced.Detailed_usage.html', 'API reference'])
  // The tree's name for a root leads to the documentation, so its own page is reached from the files below it.
  assert.match(usage.main, /<ol class="breadcrumb" aria-label="Breadcrumb" data-axm-atom="wrap"><li><a href="\.\.\/\.\.\/index\.html">Files<\/a><\/li><li><a href="\.\.\/index\.html">documentation<\/a><\/li><li><a href="index\.html">advanced<\/a><\/li><li aria-current="page"><span>usage\.md<\/span><\/li><\/ol>/)
})

test('a directory without a README lists its entries; a paired test is a view of its source, an unpaired one its own file', async () => {
  const { site } = open()
  const project = await page(site, 'files/project/index.html')
  assert.match(project.main, /<nav class="file-tree directory-files" aria-label="Files in this directory">/)
  assert.deepEqual(
    treeRows(project.main).map(({ name, tested }) => [name, tested]),
    [['branding.test.mjs', false], ['viewer-targets.ts', true]],
    'the paired test has no row of its own; its source says it has tests',
  )
  assert.equal(action(project.main), undefined, 'no documentation is made of it')

  const views = (main: string) => [...main.matchAll(/<a href="([^"]+)" title="[^"]+"( aria-current="page")?>(Source|Tests)<\/a>/g)].map(([, href, current, label]) => [label, href, Boolean(current)])
  const source = await page(site, 'files/project/viewer-targets.ts.html')
  assert.deepEqual(views(source.main), [['Source', 'viewer-targets.ts.html', true], ['Tests', 'viewer-targets.test.mjs.html', false]])
  const tests = await page(site, 'files/project/viewer-targets.test.mjs.html')
  assert.deepEqual(views(tests.main), [['Source', 'viewer-targets.ts.html', false], ['Tests', 'viewer-targets.test.mjs.html', true]])
  const row = treeRows(tests.navigation).find((candidate) => candidate.name === 'viewer-targets.ts')
  assert.deepEqual(row, { name: 'viewer-targets.ts', href: 'viewer-targets.ts.html', current: 'true', tested: true }, "on the tests' page, the source's row stands for them")
  assert.ok(!treeRows(tests.navigation).some((candidate) => candidate.name === 'viewer-targets.test.mjs'))

  const lone = await page(site, 'files/project/branding.test.mjs.html')
  assert.equal(views(lone.main).length, 0, 'a test without an implementation has no tabs')
  assert.equal(treeRows(lone.navigation).find((candidate) => candidate.name === 'branding.test.mjs')?.current, 'page')
})

test('the pages follow their inputs: the README, the configured root, a new implementation', async () => {
  const { site, tree } = open()
  const url = 'files/documentation/advanced/index.html'
  const before = await site.page(url)

  write('documentation/advanced/README.md', readme.replace('# Further reading', '# Advanced'))
  assert.ok(tree.refresh(['documentation/advanced/README.md']))
  const edited = await site.page(url)
  assert.notEqual(edited.fingerprint, before.fingerprint)
  assert.match((await page(site, url)).main, /<h1 id="advanced">Advanced<\/h1>/)

  // A root naming a page this reader does not publish leads nowhere; the README's own page remains.
  write('documentation/typebook.json', settings([{ path: 'documentation/advanced', section: 'api', label: 'Reference', page: 'modules/Nowhere.html' }]))
  assert.ok(tree.refresh(['documentation/typebook.json']))
  assert.deepEqual(action((await page(site, url)).main), ['api', '../../../documents/Guides.Advanced.html', 'API reference'])
  write('documentation/typebook.json', settings([{ path: 'documentation/advanced', section: 'api', label: 'API reference', document: 'documentation/advanced/README.md' }]))
  assert.ok(tree.refresh(['documentation/typebook.json']))
  assert.deepEqual(action((await page(site, url)).main), ['api', '../../../documents/Guides.Advanced.html', 'API reference'], 'a root naming a document leads to its page')

  // The branding test gains an implementation: it becomes a view of it.
  write('project/branding.ts', 'export const brand = 1\n')
  assert.ok(tree.refresh(['project/branding.ts']))
  const project = await page(site, 'files/project/index.html')
  assert.deepEqual(treeRows(project.main).map(({ name, tested }) => [name, tested]), [['branding.ts', true], ['viewer-targets.ts', true]])
  unlinkSync(path.join(root, 'project/branding.ts'))
  assert.ok(tree.refresh(['project/branding.ts']))

  // Without its README, a directory lists its files.
  assert.match((await page(site, 'files/notes/index.html')).main, /<h1 id="notes">Notes<\/h1>/)
  unlinkSync(path.join(root, 'notes/README.md'))
  assert.ok(tree.refresh(['notes/README.md']))
  const notes = await page(site, 'files/notes/index.html')
  assert.deepEqual(treeRows(notes.main).map(({ name }) => name), ['plan.md'])
  assert.equal(site.caches.index.work.computed, 0)
})

test("a file outside the published listing that no API is declared in has no page; published directories keep every ancestor link", async () => {
  const { site } = open()
  const crumbs = (main: string) =>
    [...(/<ol class="breadcrumb"[^>]*>([\s\S]*?)<\/ol>/.exec(main)?.[1] ?? '').matchAll(/<li>(?:<a href="([^"]+)">|<span>)([^<]+)</g)].map(([, href, label]) => [label, href])
  const generated = (await site.page('files/dist/vendor/harness-world/types.d.ts.html')).value
  assert.ok(generated?.kind === 'page' && !generated.found, 'an undeclared generated file has no page')
  for (const directory of ['dist', 'dist/vendor', 'dist/vendor/harness-world']) {
    const answer = (await site.page(`files/${directory}/index.html`)).value
    assert.ok(answer?.kind === 'page' && !answer.found, `${directory} has no page, so nothing links it`)
  }
  // Published directories keep every ancestor link.
  assert.deepEqual(crumbs((await page(site, 'files/documentation/advanced/usage.md.html')).main), [
    ['Files', '../../index.html'],
    ['documentation', '../index.html'],
    ['advanced', 'index.html'],
  ])
  assert.deepEqual(crumbs((await page(site, 'files/documentation/advanced/index.html')).main), [['Files', '../../index.html'], ['documentation', '../index.html']])
})

test("with the sources' revision known, a file and a directory lead to it on GitHub", async () => {
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture', githubRepository: 'example/fixture', documentationRoots: [] }))
  try {
    const tree = new SourceTree(root)
    const site = new DocumentationSite(tree, highlighter, { revision: '0123abc' })
    sites.push(site)
    const github = (main: string) => /<a class="file-github" data-axm-atom="wrap" data-doc-section="github" href="([^"]+)">GitHub/.exec(main)?.[1]
    assert.equal(github((await page(site, 'files/project/viewer-targets.ts.html')).main), 'https://github.com/example/fixture/blob/0123abc/project/viewer-targets.ts')
    assert.equal(github((await page(site, 'files/project/index.html')).main), 'https://github.com/example/fixture/tree/0123abc/project')
    // The source frame copies the whole file, as the original's did.
    assert.match((await page(site, 'files/project/viewer-targets.ts.html')).main, /<div class="source-listing"[^>]*><div class="code-actions"><button type="button" class="copy-code" data-copy-source aria-label="Copy complete source">/)
  } finally {
    write('documentation/typebook.json', settings([{ path: 'documentation/advanced', section: 'api', label: 'API reference', page: 'index.html' }]))
  }
})

test('hosted output says its sources never change; a development page does not', async () => {
  const development = open().site
  assert.doesNotMatch((await development.document('files/project/index.html'))!.html, /reader-sources/)
  const hosted = new DocumentationSite(new SourceTree(root), highlighter, { fixedSources: true })
  sites.push(hosted)
  assert.match((await hosted.document('files/project/index.html'))!.html, /<meta name="reader-sources" content="fixed">/)
})

test("Files publishes a repository's text files as the original did: licenses, patches, workflows and ignore files, not its tools' output", async () => {
  write('vendor/media/LICENSE', 'Permission is granted.\n')
  write('patches/world@0.0.0.patch', 'diff --git a/x b/x\n-old\n+new\n')
  write('.github/workflows/publish.yml', 'name: Publish\n')
  write('.gitignore', 'node_modules/\n')
  write('.vercel/output/config.json', '{}\n')
  write('.docs-site/index.html', '<p>built</p>\n')
  write('notes/archive.tgz', 'binary')
  write('notes/linked.md', '[license](../vendor/media/LICENSE), [patch](../patches/world@0.0.0.patch), [workflow](../.github/workflows/publish.yml)\n')
  const { site } = open()
  for (const file of ['vendor/media/LICENSE', 'patches/world@0.0.0.patch', '.github/workflows/publish.yml', '.gitignore']) await page(site, `files/${file}.html`)
  const patch = await page(site, 'files/patches/world@0.0.0.patch.html')
  assert.match(patch.main, /\+new/, 'a patch reads as its text')
  const tree = (await page(site, 'files/index.html')).navigation
  assert.match(tree, /\.github\/index\.html/, 'the workflows are in the tree')
  for (const hidden of ['.vercel', '.docs-site', 'archive.tgz']) assert.doesNotMatch(tree, new RegExp(hidden.replace('.', '\\.')), `${hidden} is not`)
  const linked = await page(site, 'files/notes/linked.md.html')
  for (const target of ['../vendor/media/LICENSE.html', '../patches/world@0.0.0.patch.html', '../.github/workflows/publish.yml.html'])
    assert.match(linked.main, new RegExp(`href="${target.replaceAll('.', '\\.')}"`), `the link to ${target} resolves`)
})

test('valid JSON files in Files render via <typebook-json> with a Source toggle, while JSONC stays plain source', async () => {
  write('data/valid.json', '{\n  "name": "sample",\n  "count": 3\n}\n')
  write('data/commented.json', '{\n  // comment\n  "name": "sample"\n}\n')
  const { site } = open()

  const valid = await page(site, 'files/data/valid.json.html')
  assert.match(valid.main, /class="markdown-views"/)
  assert.match(valid.main, /id="file-rendered"[^>]*data-json-view[^>]*data-json-label="valid\.json"/)
  assert.match(valid.main, /<typebook-json>/)
  assert.match(valid.main, /<div class="file-source" id="file-source" hidden>[\s\S]*id="L1"/)

  const commented = await page(site, 'files/data/commented.json.html')
  assert.doesNotMatch(commented.main, /data-json-view/)
  assert.doesNotMatch(commented.main, /class="markdown-views"/)
  assert.match(commented.main, /class="source-listing"/)
})
