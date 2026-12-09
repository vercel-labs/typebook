// Which view a Markdown file in Files shows for a navigation entry, as a reader moves through it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseMarkdownView, markdownView } from '../src/reader/markdown-view.ts'

const page = 'http://127.0.0.1/files/documentation/advanced/usage.md.html'

test('an entry without a choice follows its address: a source line opens the source', () => {
  assert.equal(markdownView(null, ''), 'rendered')
  assert.equal(markdownView(null, '#L40'), 'source')
  assert.equal(markdownView(null, '#running-docs'), 'rendered', 'a heading is in the rendered view')
})

test("choosing Rendered at a line's address keeps that choice through reload, and a line followed later opens the source", () => {
  // Arrive at a line: the source.
  let entry = { state: null as unknown, url: `${page}#L40` }
  assert.equal(markdownView(entry.state, new URL(entry.url).hash), 'source')
  // Choose Rendered: the line leaves the address; the other entry state stays.
  entry = chooseMarkdownView({ reader: { focus: 'x' } }, new URL(entry.url), 'rendered')
  assert.equal(entry.url, page)
  assert.deepEqual(entry.state, { reader: { focus: 'x' }, markdownView: 'rendered' })
  // Reload or a page update reads the same entry: still Rendered.
  assert.equal(markdownView(entry.state, new URL(entry.url).hash), 'rendered')
  // Following a line link is a new entry, with no choice yet: the source again.
  assert.equal(markdownView(null, '#L12'), 'source')
})

test('choosing Source keeps the address, so the line stays the place; Back returns each entry to its own view', () => {
  const source = chooseMarkdownView(null, new URL(`${page}#L40`), 'source')
  assert.equal(source.url, `${page}#L40`)
  assert.equal(markdownView(source.state, '#L40'), 'source')
  const rendered = chooseMarkdownView(null, new URL(page), 'rendered')
  assert.equal(markdownView(rendered.state, ''), 'rendered')
  assert.equal(markdownView(source.state, '#L40'), 'source', 'entries are independent')
  assert.equal(markdownView(chooseMarkdownView(null, new URL(`${page}#intro`), 'rendered').state, '#intro'), 'rendered')
  assert.equal(chooseMarkdownView(null, new URL(`${page}#intro`), 'rendered').url, `${page}#intro`, 'a heading stays in the address')
})
