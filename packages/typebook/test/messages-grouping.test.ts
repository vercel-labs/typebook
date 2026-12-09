import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

test('the Messages grouping walkthrough keeps its supporting type with its page and sidebar group', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-messages-grouping-'))
  cpSync(path.resolve(import.meta.dirname, '../../../examples/messages'), root, { recursive: true })
  execFileSync('git', ['init', '-q', root])
  const configure = (file: string, updates: Record<string, unknown>) => {
    const full = path.join(root, file)
    writeFileSync(full, JSON.stringify({ ...JSON.parse(readFileSync(full, 'utf8')), ...updates }))
  }
  configure('documentation/typedoc.json', { entryPoints: ['../src/reference.ts'] })
  configure('documentation/typebook.json', { apiCategories: 'categories.json' })
  const site = new DocumentationSite(new SourceTree(root), await CodeHighlighter.create())
  try {
    const page = (await site.page('modules/reference.Introducing_messages.html')).value
    assert.ok(page?.kind === 'page')
    assert.match(page.main, /id="message"/)
    assert.match(page.main, /id="introduce"/)
    assert.match(page.main, /id="supporting-Author"/)
    assert.match(page.main, /href="#supporting-Author"/)
    assert.match(page.navigation, /Writing messages/)
    assert.match(page.navigation, /Introducing messages/)
    assert.doesNotMatch(page.navigation, /reference.Author.html/)
    const redirect = (await site.page('interfaces/reference.Author.html')).value
    assert.ok(redirect?.kind === 'redirect')
    assert.equal(redirect.to, '../modules/reference.Introducing_messages.html#supporting-Author')
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
  }
})
