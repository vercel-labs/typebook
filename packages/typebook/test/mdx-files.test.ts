import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { parseFragment } from 'parse5'
import { buildSite } from '../src/build.ts'
import { startDevelopmentReader } from '../src/development-reader.ts'
import { all, attribute, hasClass, text, writeProject } from './support/rendered-pages.ts'
import { excludedMdxFiles, markdownFile, mdxFile, mdxFiles, mdxSource } from './fixtures/mdx-files.ts'

/** Follow the authored link, rather than constructing the destination the reader ought to emit. */
function migrationLink(html: string, from: string): URL {
  const link = all(parseFragment(html), (node) => node.tagName === 'a' && text(node) === 'migration guide')[0]
  assert.ok(link, 'the authored migration link is present')
  return new URL(attribute(link, 'href')!, from)
}

function assertMdxSource(html: string): void {
  const document = parseFragment(html)
  const code = all(document, (node) => node.tagName === 'pre')[0]
  assert.ok(code, 'MDX has a source listing')
  assert.deepEqual(all(code, (node) => hasClass(node, 'line-text')).map(text), mdxSource.trimEnd().split('\n'), 'all authored text remains visible, including imports, JSX and expressions')
  assert.equal(all(document, (node) => node.tagName === 'callout').length, 0, 'JSX is text, not an element')
}

test('an ordinary Markdown link opens MDX source without evaluating it or asking for the API', async () => {
  const project = await writeProject('mdx-files', ['src/index.ts'], { 'src/index.ts': 'export const version = 2\n', ...mdxFiles })
  try {
    const from = `http://reader.test/files/${markdownFile}.html`
    const page = (await project.site.page(new URL(from).pathname.slice(1))).value
    assert.ok(page?.kind === 'page' && page.found)
    const destination = migrationLink(page.main, from)
    const target = (await project.site.page(destination.pathname.slice(1))).value
    assert.ok(target?.kind === 'page' && target.found, 'the link reaches a published file')
    assert.equal(target.title, 'migration.mdx')
    assertMdxSource(target.main)
    assert.equal(project.site.caches.index.work.computed, 0, 'opening Markdown and MDX needs no compiler index')
    for (const file of excludedMdxFiles) {
      const excluded = (await project.site.page(`files/${file}.html`)).value
      assert.ok(excluded?.kind === 'page' && !excluded.found, `${file} has no page`)
      assert.equal(project.tree.inputs().files.has(file), false, `${file} was not read`)
    }
  } finally {
    await project.close()
  }
})

test('a built site without Git follows the same MDX link and keeps backups and ignored files unpublished', async () => {
  const project = await writeProject('built-mdx-files', ['src/index.ts'], { 'src/index.ts': 'export const version = 2\n', ...mdxFiles })
  const directory = mkdtempSync(path.join(tmpdir(), 'typebook-built-mdx-'))
  const built = path.join(directory, 'site')
  const moved = path.join(directory, 'project')
  let reader: Awaited<ReturnType<typeof startDevelopmentReader>> | undefined
  try {
    const report = await buildSite({ root: project.tree.root, out: built, fixedSources: true })
    assert.ok(report.manifest.sources.published.includes(mdxFile), 'the build records the MDX file')
    assert.ok(`files/${mdxFile}.html` in report.manifest.files, 'the build emits its source page')
    cpSync(project.tree.root, moved, { recursive: true, filter: (file) => !file.split(path.sep).includes('.git') })
    reader = await startDevelopmentReader({ root: moved, built, port: 0, host: '127.0.0.1', fixedSources: true })
    const address = reader.server.address()
    assert.ok(address && typeof address === 'object')
    const origin = `http://127.0.0.1:${address.port}/`
    const from = new URL(`files/${markdownFile}.html`, origin)
    const page = await fetch(from)
    assert.equal(page.status, 200)
    const target = await fetch(migrationLink(await page.text(), from.href))
    assert.equal(target.status, 200, 'the authored link reaches the built MDX page')
    assertMdxSource(await target.text())
    for (const file of excludedMdxFiles) {
      assert.ok(!report.manifest.sources.published.includes(file))
      for (const route of [`files/${file}.html`, `_media/${file}`])
        assert.equal((await fetch(new URL(route, origin))).status, 404, `${file} is not served`)
    }
  } finally {
    await reader?.close()
    await project.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
