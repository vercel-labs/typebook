import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { buildTsLineDocs } from '../src/code-reflow/ts-groups.ts'
import { renderReflowLines } from '../src/code-reflow/render.ts'
import { renderMarkdown, type LinkContext } from '../src/guides.ts'
import { bundleAssets } from '../src/development-reader.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { renderSourcePage } from '../src/render/pages.ts'
import { writeProject } from './support/rendered-pages.ts'

let highlighter: CodeHighlighter
let context: LinkContext

before(async () => {
  highlighter = await CodeHighlighter.create()
  context = {
    page: 'documents/guide.html',
    file: 'docs/guide.md',
    index: { modules: [], declarations: {}, names: {} },
    homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    guides: {},
    exists: () => false,
    source: () => undefined,
    highlighter,
  }
})

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

function copied(markup: string): string {
  const fragment = parseFragment(markup)
  const text = (node: Node): string => {
    if ('value' in node) return node.value
    const el = node as Element
    if (el.attrs?.some((attr) => attr.name === 'data-uncopied')) return ''
    return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
  }
  return fragment.childNodes.map(text).join('')
}

const FORMAT_DIGEST = `// Long signatures and nested options re-break for narrower screens while Copy keeps this original source.
function formatDigest(
  author: { name: string; role: string },
  messages: readonly { text: string; sentAt: string }[],
  options: { includeTimestamps: boolean; separator: string } = { includeTimestamps: true, separator: ' — ' },
): string {
  return messages
    .map((message) => (options.includeTimestamps ? \`\${message.sentAt}\${options.separator}\${author.name}: \${message.text}\` : \`\${author.name}: \${message.text}\`))
    .join('\\n')
}`

test('Wadler-Lindig TS groups preserve canonical Copy, emit visual-only template breaks, and keep => ( boundary breaks', () => {
  const html = renderMarkdown(`\`\`\`ts\n${FORMAT_DIGEST}\n\`\`\`\n`, context).html
  assert.equal(copied(html.match(/<pre class="highlighted"><code>([\s\S]*?)<\/code><\/pre>/)![1]!), FORMAT_DIGEST)

  const docs = buildTsLineDocs(FORMAT_DIGEST)
  assert.equal(docs[0]!.leadingColumns, 0)
  assert.equal(docs[0]!.continuationColumns, 3, 'comment continuation indents past `// `')

  // Line 8: `.map((message) => (options.includeTimestamps ? ... : ...))`
  const mapLine = docs[7]!
  const lineMarkup = renderReflowLines({
    code: FORMAT_DIGEST,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })[7]!
  assert.ok(mapLine.nodes.some((n) => n.kind === 'group'), 'map line contains Wadler-Lindig groups')
  assert.match(lineMarkup, /data-axm-inline="break" data-axm-indent="10"><\/span>/, 'template literal uses CSS-only break with zero text characters')
  // Verify the outer `(` in `=> (` has its own direct `[data-axm-inline="break"]` break before `options.includeTimestamps`
  assert.match(lineMarkup, /<span data-axm-inline="group"><span style="[^"]*">\(<\/span><span data-axm-inline="break" data-axm-indent="6"><\/span>/, '=> ( emits softline right after `(`')
})

test('twoslash inspectable spans, callouts, highlights, and import folds survive inside Wadler-Lindig groups', () => {
  const source = [
    '// #region demo',
    'import { helper } from "./helper.js"',
    '',
    'export function introduceDigest(',
    "  options: { includeTimestamps: boolean; separator: string } = { includeTimestamps: true, separator: ' — ' },",
    '): string {',
    '  return helper(options.includeTimestamps ? `${options.separator}` : "none")',
    '}',
    '// #endregion demo',
  ].join('\n')

  const html = renderMarkdown(
    '<<< examples/demo.ts#demo id=demo callouts=demo highlight=demo\n\n:callout[demo/demo] Explanation.',
    { ...context, source: () => source },
  ).html

  assert.match(html, /class="import-fold"[^>]* data-import-expanded/)
  assert.match(html, /class="code-callout-line code-emphasis code-callout-marked"/)
  assert.match(html, /class="inspectable"[^>]*data-at="\d+"[^>]*><span style="[^"]*">includeTimestamps<\/span><\/span>/)
  assert.match(html, /data-axm-inline="group"/)
  const expectedCopy = source.split('\n').slice(1, -1).join('\n')
  assert.equal(copied(html.match(/<pre class="highlighted has-import-fold"><code>([\s\S]*?)<\/code><\/pre>/)![1]!), expectedCopy)
})

test('non-TS code blocks get Layer 1 hanging-indent without Wadler-Lindig groups, and Files source pages reflow TS with Layer 2 and non-TS with Layer 1', async () => {
  const jsonHtml = renderMarkdown('```json\n{\n  "scripts": {\n    "build": "node build.mjs"\n  }\n}\n```\n', context).html
  assert.match(jsonHtml, /class="wl-l" style="--wl-lead:4ch;--wl-cont:4ch"><span class="wl-indent">    <\/span>/)
  assert.doesNotMatch(jsonHtml, /data-axm-inline="group"/)
  assert.equal(copied(jsonHtml.match(/<pre class="highlighted"[^>]*><code>([\s\S]*?)<\/code><\/pre>/)![1]!), '{\n  "scripts": {\n    "build": "node build.mjs"\n  }\n}')

  // Low-level renderSourcePage preserves pre-rendered lines verbatim.
  const rawSourcePage = renderSourcePage('src/a.ts', ['export const x = 1', ''], true).text
  assert.doesNotMatch(rawSourcePage, /class="wl-l"|data-axm-inline="group"/)

  // Real Files pages render TS through Layer 1 + Layer 2 and non-TS through Layer 1 only.
  const tsSource = 'export function pair(left: { alpha: string; beta: number }, right: { gamma: boolean }): string {\n  return `${left.alpha}:${right.gamma}`\n}\n'
  const cssSource = '.panel {\n  border-color: var(--accent);\n}\n'
  const project = await writeProject('files-reflow', ['src/index.ts'], {
    'src/index.ts': tsSource,
    'src/theme.css': cssSource,
  })
  try {
    const tsPage = (await project.site.page('files/src/index.ts.html')).value
    assert.ok(tsPage?.kind === 'page' && tsPage.found)
    assert.match(tsPage.main, /class="source-line" id="L1"[\s\S]*?class="wl-l"[\s\S]*?data-axm-inline="group"/)
    assert.match(tsPage.main, /class="inspectable"[^>]*data-at="\d+"/)
    const tsLineTexts = [...parseFragment(tsPage.main).childNodes]
    assert.ok(tsLineTexts.length > 0)
    const tsLines = [...tsPage.main.matchAll(/<span class="line-text">([\s\S]*?)<\/span>\n<\/span>/g)].map((m) => copied(m[1]!))
    assert.deepEqual(tsLines, tsSource.trimEnd().split('\n'))

    const cssPage = (await project.site.page('files/src/theme.css.html')).value
    assert.ok(cssPage?.kind === 'page' && cssPage.found)
    assert.match(cssPage.main, /class="source-line" id="L2"[\s\S]*?class="wl-l" style="--wl-lead:2ch;--wl-cont:2ch"/)
    assert.doesNotMatch(cssPage.main, /data-axm-inline="group"/)
    const cssLines = [...cssPage.main.matchAll(/<span class="line-text">([\s\S]*?)<\/span>\n<\/span>/g)].map((m) => copied(m[1]!))
    assert.deepEqual(cssLines, cssSource.trimEnd().split('\n'))
  } finally {
    await project.close()
  }
})

test('regex literals after return, throw, and expression keywords are not split as groups or delimiters', () => {
  const regexCode = [
    'function match(x: string) {',
    '  if (x) return /[a, b]/',
    '  switch (x) {',
    '    case /foo(1, 2)/: return /ok/',
    '  }',
    '  throw /err(a, b)/',
    '}',
  ].join('\n')
  const docs = buildTsLineDocs(regexCode)
  // Line 1 (`  if (x) return /[a, b]/`), line 3 (`    case /foo(1, 2)/: return /ok/`), line 5 (`  throw /err(a, b)/`)
  // must have zero `[data-axm-inline="group"]` groups inside the regex literal tokens.
  const lineMarkup = renderReflowLines({
    code: regexCode,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })
  assert.doesNotMatch(lineMarkup[1]!, /\[<span data-axm-inline="break"|<span data-axm-inline="group">\[/)
  assert.doesNotMatch(lineMarkup[3]!, /\(<span data-axm-inline="break"|<span data-axm-inline="group">\(/)
  assert.doesNotMatch(lineMarkup[5]!, /\(<span data-axm-inline="break"|<span data-axm-inline="group">\(/)
  assert.equal(docs[1]!.nodes.some((n) => n.kind === 'group'), false)
  assert.equal(docs[5]!.nodes.some((n) => n.kind === 'group'), false)
  assert.equal(lineMarkup[3]!.replace(/<[^>]+>/g, ''), '    case /foo(1, 2)/: return /ok/')
  assert.doesNotMatch(lineMarkup[3]!, /foo\(1, <span data-axm-inline="break"/)
})

test('line-leading ternary continuations avoid out-of-bounds reads and reflow cleanly', () => {
  const ternaryCode = ['const value = enabled', '  ? first : second;', '? third : fourth;'].join('\n')
  const docs = buildTsLineDocs(ternaryCode)
  assert.equal(docs.length, 3)

  const lineMarkup = renderReflowLines({
    code: ternaryCode,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })
  assert.equal(lineMarkup.length, 3)
  assert.equal(lineMarkup[1]!.replace(/<[^>]+>/g, ''), '  ? first : second;')
  assert.equal(lineMarkup[2]!.replace(/<[^>]+>/g, ''), '? third : fourth;')

  const html = renderMarkdown(`\`\`\`ts\n${ternaryCode}\n\`\`\`\n`, context).html
  assert.equal(copied(html.match(/<pre class="highlighted"><code>([\s\S]*?)<\/code><\/pre>/)![1]!), ternaryCode)
})

test('breaks with differing flat/source whitespace emit data-axm-inline="source" and uncopied flat text, and inline.css is scoped to .code-block and .source-listing', async () => {
  const spacedObject = 'const obj = {  alpha: 1,  beta: 2  }'
  const html = renderMarkdown(`\`\`\`ts\n${spacedObject}\n\`\`\`\n`, context).html
  const codeHtml = html.match(/<pre class="highlighted"><code>([\s\S]*?)<\/code><\/pre>/)![1]!
  assert.match(codeHtml, /<span data-axm-inline="source">  <\/span><span data-axm-inline="flat" data-uncopied> <\/span>/)
  assert.equal(copied(codeHtml), spacedObject)

  const assets = await bundleAssets({ sourcemap: false })
  const css = assets.get('reader.css')!.body.toString('utf8')
  assert.match(css, /@layer axm\.layout\s*\{\s*@scope \(\.code-block, \.source-listing\) to \(\.axm-specimen\)\s*\{[\s\S]*\[data-axm-inline=group\][\s\S]*\[data-axm-inline=source\]/)
})

test('multi-line signatures with an unmatched opener break at the opener and commas, and preserve canonical Copy', () => {
  const sig = [
    'function describe<Kind extends string>(author: Author, kind: Kind, options: {',
    '  includeTimestamps: boolean',
    '  separator: string',
    '}): Output<{ _zod: { output: string } }>',
  ].join('\n')
  const lineMarkup = renderReflowLines({
    code: sig,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })
  assert.equal(copied(lineMarkup.join('\n')), sig)
  assert.match(
    lineMarkup[0]!,
    /<span data-axm-inline="group"><span style="[^"]*">\(<\/span><span data-axm-inline="break" data-axm-indent="2"><\/span>[\s\S]*?,<\/span><span data-axm-inline="break" data-axm-indent="2"><span data-axm-inline="flat"> <\/span><\/span>/,
    'unmatched `(` groups the parameter list and emits breaks after `(` and `,`',
  )
})

test('generic `<...>` matching ignores unspaced comparisons, `>=`, JSX, and value ternaries while handling nested `>>` and unmatched `{`', () => {
  const cases = [
    'if (a<b && c>d) {}',
    'if (a<b && c>=d) {}',
    'const ok = isValid<Item>(items) && count<limit && total>0',
    'const x = a<b ? c : d>e ? f : g',
    'const ok = a<b, next = c',
    'return<Foo a={1} b={2}>hi</Foo>',
  ]
  for (const line of cases) {
    const html = renderReflowLines({
      code: line,
      language: 'ts',
      highlighter,
      marks: [],
      syntactic: true,
      wrapLines: true,
    })[0]!
    assert.equal(copied(html), line, `canonical copy preserved for: ${line}`)
    assert.doesNotMatch(
      html,
      /&lt;<\/span><span data-axm-inline="break"/,
      `comparison/JSX must not emit a generic opener break: ${line}`,
    )
  }

  // `>=` must not be split as an assignment `=`
  const gteHtml = renderReflowLines({
    code: 'if (a<b && c>=d) {}',
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })[0]!
  assert.doesNotMatch(gteHtml, /&gt;=<\/span><span data-axm-inline="break"|=<\/span><span data-axm-inline="break"/)

  // Valid nested generics (`>>` / `>>>`) and conditional type inside generic still group cleanly
  const nestedGeneric = 'type T = Promise<Record<string, Map<number, boolean>>>'
  const nestedHtml = renderReflowLines({
    code: nestedGeneric,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })[0]!
  assert.equal(copied(nestedHtml), nestedGeneric)
  assert.match(nestedHtml, /&lt;<\/span><span data-axm-inline="break"/)

  // Unmatched `{` indents its `,` items by +2 instead of 0
  const unclosedBrace = 'const x = { a: 1, b: 2,'
  const unclosedHtml = renderReflowLines({
    code: unclosedBrace,
    language: 'ts',
    highlighter,
    marks: [],
    syntactic: true,
    wrapLines: true,
  })[0]!
  assert.equal(copied(unclosedHtml), unclosedBrace)
  assert.match(unclosedHtml, /\{<\/span><span data-axm-inline="break" data-axm-indent="2"/)
})
