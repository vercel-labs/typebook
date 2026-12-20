// The Files tree's rows, as the original's: a chevron and folder for a directory, a file glyph for
// a file, names leading to their pages, and the current path open and marked.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { treeIcon } from '../src/icons.ts'
import { renderFileTree } from '../src/render/shell.ts'
import { fileTree } from '../src/source-files.ts'

const tree = fileTree([
  'examples/website-assistant/harness.ts',
  'examples/website-assistant/__tests__/harness.test.ts',
  'examples/hosting/host.ts',
  'src/session/runtime.ts',
  'package.json',
])
const rows = (markup: string) =>
  [...markup.matchAll(/<li class="file-tree-branch">([\s\S]*?)<details( open)?><summary[^>]*>([\s\S]*?)<\/summary>|<div class="file-tree-file">([\s\S]*?)<\/div>/g)].map(([, branchLink, open, summary, fileRow]) => {
    const row = fileRow ?? `${summary ?? ''}${branchLink ?? ''}`
    return {
      open: open !== undefined,
      chevron: row.includes('class="file-tree-chevron"'),
      glyph: /<span class="tree-icon" data-glyph="(\w+)" aria-hidden="true"><\/span>/.exec(row)?.[1],
      link: /<a href="([^"]+)"( aria-current="page")?><code>([^<]+)<\/code><\/a>/.exec(row)?.slice(1),
    }
  })

test('a file page: its path is open, its row is current, every other directory is closed', () => {
  const markup = renderFileTree(tree, 'files/examples/website-assistant/harness.ts.html', { current: 'examples/website-assistant/harness.ts', tested: () => false, destination: () => undefined }).text
  assert.match(markup, /^<nav class="file-tree" aria-label="Files"><a class="file-tree-root" href="\.\.\/\.\.\/index.html">All files<\/a><ul>/)
  assert.deepEqual(rows(markup), [
    { open: true, chevron: true, glyph: 'folder', link: ['../index.html', undefined, 'examples'] },
    { open: false, chevron: true, glyph: 'folder', link: ['../hosting/index.html', undefined, 'hosting'] },
    { open: false, chevron: false, glyph: 'file', link: ['../hosting/host.ts.html', undefined, 'host.ts'] },
    { open: true, chevron: true, glyph: 'folder', link: ['index.html', undefined, 'website-assistant'] },
    { open: false, chevron: true, glyph: 'tests', link: ['__tests__/index.html', undefined, '__tests__'] },
    { open: false, chevron: false, glyph: 'file', link: ['__tests__/harness.test.ts.html', undefined, 'harness.test.ts'] },
    { open: false, chevron: false, glyph: 'file', link: ['harness.ts.html', ' aria-current="page"', 'harness.ts'] },
    { open: false, chevron: true, glyph: 'folder', link: ['../../src/index.html', undefined, 'src'] },
    { open: false, chevron: true, glyph: 'folder', link: ['../../src/session/index.html', undefined, 'session'] },
    { open: false, chevron: false, glyph: 'file', link: ['../../src/session/runtime.ts.html', undefined, 'runtime.ts'] },
    { open: false, chevron: false, glyph: 'file', link: ['../../package.json.html', undefined, 'package.json'] },
  ])
})

test("a directory page marks the directory's own row and keeps it open", () => {
  const markup = renderFileTree(tree, 'files/examples/index.html', { current: 'examples', tested: () => false, destination: () => undefined }).text
  const [examples, hosting] = rows(markup)
  assert.deepEqual(examples, { open: true, chevron: true, glyph: 'folder', link: ['index.html', ' aria-current="page"', 'examples'] })
  assert.equal(hosting?.open, false)
  assert.match(renderFileTree(tree, 'files/index.html', { current: '', tested: () => false, destination: () => undefined }).text, /<a class="file-tree-root" href="index.html" aria-current="page">All files<\/a>/)
})

test("the row glyphs are the original tree shapes, drawn once by the stylesheet", () => {
  assert.equal(treeIcon({ name: 'src', directory: true }), '<span class="tree-icon" data-glyph="folder" aria-hidden="true"></span>')
  assert.match(treeIcon({ name: '__tests__', directory: true }), /data-glyph="tests"/)
  assert.match(treeIcon({ name: '__tests__', directory: false }), /data-glyph="file"/, 'only a directory is a tests folder')
  // The path data of the original reader's site/file-tree.ts treeIcons, and the pinned chevron-right.
  const css = readFileSync(new URL('../src/reader/reader.css', import.meta.url), 'utf8')
  for (const path of [
    'M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z',
    'M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2',
    'M6.453 15h11.094M8.5 2h7',
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z',
    'M14 2v6h6',
    'm9 18 6-6-6-6',
  ])
    assert.ok(css.includes(`<path d='${path}'/>`), path)
})

test("a documentation root's name leads to its documentation; its chevron still opens its files", () => {
  const destination = (directory: string) =>
    directory === 'examples' ? { page: 'documents/Guides.Examples.html', section: 'api' as const, label: 'API reference' } : undefined
  const markup = renderFileTree(tree, 'files/examples/hosting/host.ts.html', { current: 'examples/hosting/host.ts', tested: () => false, destination }).text
  assert.match(
    markup,
    /<li class="file-tree-branch"><a class="file-tree-doc-link" href="\.\.\/\.\.\/\.\.\/documents\/Guides\.Examples\.html" title="Open API reference" aria-label="examples: open API reference"><code>examples<\/code>[\s\S]*?<\/a><details open><summary title="Expand to browse source files" aria-label="Toggle examples"><span class="file-tree-chevron" aria-hidden="true"><\/span><span class="tree-icon" data-glyph="api" aria-hidden="true"><\/span><\/summary>/,
  )
  assert.doesNotMatch(markup, /<summary[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/, 'file-tree summaries never nest interactive links')
  assert.equal(rows(markup).find((row) => row.link?.[2] === 'host.ts')?.link?.[1], ' aria-current="page"', 'the files under it are unchanged')
})
