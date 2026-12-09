import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderSourcePage } from '../src/render/pages.ts'

test('a source page is one row per line, ending with its newline, with nothing between rows', () => {
  const lines = ['export const a = 1', '', '    indented()', '']
  const markup = renderSourcePage('src/a.ts', lines, true).text
  const code = /<pre class="highlighted"><code>([\s\S]*)<\/code><\/pre>/.exec(markup)![1]!
  const rows = [...code.matchAll(/<span class="source-line" id="L(\d+)"><a class="line-number" href="#L\1" aria-label="Line \1">\1<\/a><span class="line-text">(.*?)<\/span>\n<\/span>/g)]
  assert.deepEqual(rows.map((row) => row[2]), lines, 'each line, empty and indented ones included, as its own row')
  assert.equal(rows.map((row) => row[0]).join(''), code, 'no text between rows, which white-space: pre would show as another line')
})


test('source folding retains every original line address exactly once and excludes its summary from source rows', () => {
  const lines = ['// license', 'import {', '  value', '} from "./values.js"', '', 'export { value }']
  const markup = renderSourcePage('src/a.ts', lines, true, { crumbs: [] }, {
    lines: { start: 1, end: 3, count: 1, collapsed: 'import { … }' }, summary: '<span>import { … }</span>',
  }).text
  assert.match(markup, /has-import-fold/)
  assert.deepEqual([...markup.matchAll(/class="source-line" id="L(\d+)"/g)].map((m) => Number(m[1])), [1, 2, 3, 4, 5, 6])
  assert.ok(markup.indexOf('id="L1"') < markup.indexOf('class="import-fold"'))
  assert.ok(markup.indexOf('id="L2"') > markup.indexOf('class="import-fold-content"'))
  assert.deepEqual([...markup.matchAll(/class="line-text">(.*?)<\/span>/g)].map((m) => m[1]), lines)
})
