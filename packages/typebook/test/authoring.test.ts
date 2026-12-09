// What an author writes in a guide and what their reader gets: an example beside its
// preview, a file imported with `<<<`, fields picked from JSON, file patterns, a prose
// edit written as a diff, and a terminal session.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { before, test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { listDirectory, matchingFiles } from '../src/file-patterns.ts'
import { checkedExamples, renderMarkdown, type LinkContext } from '../src/guides.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { selectJson } from '../src/json-selection.ts'
import { markdownDiff } from '../src/onboarding/documentation-components.ts'
import { leadingImportLines } from '../src/import-lines.ts'

const library = [
  '// #region introduction',
  'export function introduce(message: Message): string {',
  '  // #region author-name',
  '  const name = message.author.name',
  '  // #endregion author-name',
  '  return `${name}: ${message.text}`',
  '}',
  '// #endregion introduction',
  '',
].join('\n')
const manifest = '{\n  "name": "messages",\n  "private": true,\n  "type": "module",\n  "scripts": {\n    "docs": "dev .",\n    "docs:build": "build .",\n    "docs:serve": "serve ."\n  }\n}\n'
const sources: Readonly<Record<string, string>> = {
  'examples/messages/src/index.ts': library,
  'examples/messages/src/reference.ts': 'export {}\n',
  'examples/messages/package.json': manifest,
  'index.ts': 'export {}\n',
  'other.ts': 'export {}\n',
}

let context: LinkContext

before(async () => {
  context = {
    page: 'documents/write-a-guide.html',
    file: 'docs/write-a-guide.md',
    index: { modules: [], declarations: {}, names: {} },
    homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    guides: {},
    exists: () => false,
    source: (file) => sources[file],
    published: () => Object.keys(sources),
    highlighter: await CodeHighlighter.create(),
  }
})

const render = (markdown: string) => renderMarkdown(markdown, context).html
const text = (markup: string) => markup.replace(/<[^>]+>/g, '').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&gt;', '>')
/** What Copy takes from the first panel in `markup`, as the reader's `codeText` does: its text without the rows marked as not part of the code. */
function copied(markup: string): string {
  type Node = DefaultTreeAdapterMap['node']
  const find = (node: Node): Node | undefined => (node.nodeName === 'pre' ? node : 'childNodes' in node ? node.childNodes.map(find).find(Boolean) : undefined)
  const read = (node: Node): string => {
    if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value
    if (!('childNodes' in node) || ('attrs' in node && node.attrs.some(({ name }) => name === 'data-uncopied'))) return ''
    return node.childNodes.map(read).join('')
  }
  return read(find(parseFragment(markup))!)
}

test('<<< shows the same excerpt as a source= fence, from the same offsets in the file', () => {
  const imported = render('<<< examples/messages/src/index.ts#introduction highlight=author-name')
  const fenced = render('```ts source=examples/messages/src/index.ts#introduction highlight=author-name\n```')
  assert.equal(imported, fenced)
  assert.match(imported, /<figure class="source-excerpt" data-inspection-file="examples\/messages\/src\/index.ts">/)
  // `message` in the excerpt's first line is asked about where it is in the file, after the region marker.
  const at = library.indexOf('message: Message')
  assert.match(imported, new RegExp(`<span class="inspectable" tabindex="0" role="button" data-at="${at}">`))
  assert.doesNotMatch(imported, /#region/)
  assert.match(imported, /<span class="code-emphasis">[\s\S]*?message[\s\S]*?author[\s\S]*?name/)
  assert.match(imported, /href="\.\.\/files\/examples\/messages\/src\/index\.ts\.html#L2"/)
})

test('<<< takes its language from the file, and reports what it cannot use', () => {
  assert.match(render('<<< examples/messages/package.json'), /<figure class="source-excerpt"><div class="code-block">/)
  assert.match(render('<<< examples/messages/absent.ts'), /Source excerpt unavailable: <code>examples\/messages\/absent.ts<\/code>/)
  assert.throws(() => render('<<< examples/messages/src/index.ts lines=1-3'), /expected .* once each, not lines=1-3/)
  assert.throws(() => render('<<< examples/messages/src/index.ts#introduction highlight=absent'), /missing region absent/)
  assert.throws(() => render('<<< examples/messages/src/index.ts pick=name'), /pick= requires a source-backed JSON fence/)
  // Prose that merely mentions the marker, and code, are left as written.
  assert.match(render('Write <<< before a path.'), /<p>Write &lt;&lt;&lt; before a path.<\/p>/)
  assert.equal(copied(render('```sh\n<<< examples/messages/src/index.ts\n```')), '<<< examples/messages/src/index.ts')
})

test('picked JSON keeps its nesting and file order, and says where fields were left out', () => {
  const html = render('<<< examples/messages/package.json pick=scripts.docs:build,name')
  assert.equal(text(/<pre class="highlighted"><code>([\s\S]*?)<\/code><\/pre>/.exec(html)![1]!), [
    '{',
    '  "name": "messages",',
    '  … 2 fields omitted',
    '  "scripts": {',
    '    … 1 field omitted',
    '    "docs:build": "build ."',
    '    … 1 field omitted',
    '  }',
    '}',
  ].join('\n'))
  assert.match(html, /<span class="code-omission" data-uncopied>  <span aria-hidden="true">… <\/span>2 fields omitted\n<\/span>/)
  // Copy takes the selection alone: JSON holding exactly the picked fields.
  assert.deepEqual(JSON.parse(copied(html)), { name: 'messages', scripts: { 'docs:build': 'build .' } })
})

test('a JSON selection is valid JSON whatever the fields are named', () => {
  const file = '{"a.b": 1, "a": {"b": 2, "c": [1, {"d": null}], "__proto__": {"x": 1}}, "constructor": "own", "10": true, "2": 1.50, "e,f": "\\u00e9"}'
  const selected = (pick: string) => JSON.parse(selectJson(file, pick, 'data.json').lines.join('\n')) as unknown
  // A dot separates; `\` names a field with a dot or comma in it.
  assert.deepEqual(selected('a.b'), { a: { b: 2 } })
  assert.deepEqual(selected('a\\.b'), { 'a.b': 1 })
  assert.deepEqual(selected('e\\,f'), { 'e,f': 'é' })
  // Fields named like an object's built-in members are fields; nothing is inherited or assigned.
  assert.equal(selectJson(file, 'a.__proto__.x,constructor', 'data.json').lines.join('\n'), '{\n  "a": {\n    "__proto__": {\n      "x": 1\n    }\n  },\n  "constructor": "own"\n}')
  assert.throws(() => selected('toString'), /the file has no field toString/)
  assert.throws(() => selected('a.hasOwnProperty'), /a has no field hasOwnProperty; it has b, c, __proto__/)
  // File order and spelling, including names a JavaScript object would reorder.
  assert.deepEqual(selectJson(file, '2,10,a.c', 'data.json').lines, ['{', '  "a": {', '    "c": [', '      1,', '      {', '        "d": null', '      }', '    ]', '  },', '  "10": true,', '  "2": 1.50', '}'])
  assert.deepEqual(selectJson(file, '2,10,a.c', 'data.json').omissions, [
    { before: 1, indent: 2, count: 1 },
    { before: 2, indent: 4, count: 1 },
    { before: 8, indent: 4, count: 1 },
    { before: 9, indent: 2, count: 1 },
    { before: 11, indent: 2, count: 1 },
  ])
})

test('a JSON selection that cannot be shown truthfully is refused, naming the path', () => {
  const file = '{"name": "x", "exports": {".": "./index.js"}, "files": ["dist"], "a.b": 1, "a": {"c": 1}}'
  const pick = (selection: string) => () => selectJson(file, selection, 'package.json')
  assert.deepEqual(JSON.parse(pick('exports.\\.')().lines.join('\n')), { exports: { '.': './index.js' } })
  assert.throws(pick('exports.types'), /package\.json: pick=exports\.types: exports has no field types; it has \./)
  assert.throws(pick('a.b'), /pick=a\.b: a has no field b; it has c/)
  assert.throws(pick('name.length'), /name is not an object, so it has no field length/)
  assert.throws(pick('files.0'), /files is not an object, so it has no field 0/)
  assert.throws(pick('exports,exports.\\.'), /pick=exports\.\\\. is already included by exports/)
  assert.throws(pick('exports.\\.,exports'), /pick=exports includes fields that are also selected inside it/)
  assert.throws(pick('name,,files'), /has an empty field name/)
  assert.throws(pick('name.'), /has an empty field name/)
  assert.throws(() => selectJson('[1]', 'a', 'list.json'), /pick= selects the fields of an object/)
  assert.throws(() => selectJson('{', 'a', 'broken.json'), /broken\.json is not valid JSON/)
  assert.throws(() => render('<<< examples/messages/package.json#region pick=name'), /whole file, not a region/)
})

test('a file pattern chooses among published files, in a stable order, after the files listed above it', () => {
  const published = ['examples/messages/src/reference.ts', 'examples/messages/src/index.ts', 'examples/messages/src/deep/a.ts', 'examples/messages/package.json', 'examples/other/src/index.ts']
  const match = (pattern: string) => matchingFiles(pattern, 'examples/messages', published)
  assert.deepEqual(match('src/*.ts'), ['examples/messages/src/index.ts', 'examples/messages/src/reference.ts'])
  assert.deepEqual(match('**/*.ts'), ['examples/messages/src/deep/a.ts', 'examples/messages/src/index.ts', 'examples/messages/src/reference.ts'])
  assert.deepEqual(match('src/**'), ['examples/messages/src/deep/a.ts', 'examples/messages/src/index.ts', 'examples/messages/src/reference.ts'])
  assert.deepEqual(match('*.json'), ['examples/messages/package.json'])
  assert.deepEqual(match('src/*.js'), [])
  // A pattern stays inside its directory, and other characters are themselves.
  assert.throws(() => match('../other/**'), /relative path inside examples\/messages/)
  for (const pattern of ['src\\*.ts', 'src/*\0.ts'])
    assert.throws(() => match(pattern), /relative path inside examples\/messages/)
  assert.deepEqual(matchingFiles('src/index.t?', 'examples/messages', published), [])

  const listed = (fence: string) => [...render(fence).matchAll(/<a href="[^"]+"><code>([^<]+)<\/code>/g)].map(([, name]) => name)
  assert.deepEqual(listed('```tree source=examples/messages\nsrc/reference.ts\nsrc/*.ts\npackage.json\n```'), ['examples/messages/', 'src/reference.ts', 'src/index.ts', 'package.json'])
  assert.throws(() => render('```tree source=examples/messages\n**/*.md\n```'), /File list pattern matches no published file: examples\/messages\/\*\*\/\*\.md/)
  // A file the project does not publish is never offered, whatever the pattern.
  const unpublished = { ...context, published: () => ['examples/messages/src/index.ts', 'examples/messages/.env'], source: (file: string) => (file.endsWith('.env') ? undefined : sources[file]) }
  assert.doesNotMatch(renderMarkdown('```tree source=examples/messages\n**\n```', unpublished).html, /\.env/)
})

test('a file list of the project root matches root files and leads to Files', () => {
  assert.equal(listDirectory('.'), '')
  assert.equal(listDirectory('./examples/messages/'), 'examples/messages')
  assert.throws(() => listDirectory('../outside'), /a path inside the project/)
  assert.deepEqual(matchingFiles('*.ts', listDirectory('.'), ['index.ts', 'other.ts', 'src/test.ts']), ['index.ts', 'other.ts'])
  const html = render('```tree source=.\n*.ts\n```')
  assert.match(html, /<figcaption><a href="\.\.\/files\/index\.html"><code>\.\/<\/code><\/a><\/figcaption>/)
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)"><code>([^<]+)<\/code>/g)].map(([, href, name]) => [href, name]), [
    ['../files/index.html', './'],
    ['../files/index.ts.html', 'index.ts'],
    ['../files/other.ts.html', 'other.ts'],
  ])
  assert.throws(() => render('```tree source=examples/messages\n../../index.ts\n```'), /File list entry unavailable: index.ts/)
})

test('one matched file previews with the single-file header', () => {
  const html = render('```tree source=examples/messages preview\n*.json\n```')
  assert.match(html, /<figure class="source-file-list source-explorer source-explorer-single"/)
  assert.doesNotMatch(html, /role="tablist"/)
})

test('file previews omit region markers, retain original inspection positions, and copy folded imports', () => {
  const source = '// #region imports\r\nimport {\r\n  value as input,\r\n} from "./values.js"\r\n// #endregion imports\r\n\r\n// #region answer\r\nexport const answer = input + 1\r\n// #endregion answer\r\n'
  const ctx = { ...context, source: () => source }
  for (const entries of ['example.ts', 'example.ts\nsecond.ts']) {
    const html = renderMarkdown(`\`\`\`tree source=examples preview\n${entries}\n\`\`\``, ctx).html
    assert.doesNotMatch(html, /#region|#endregion/)
    assert.match(html, /class="import-fold-content"/)
    assert.match(html, new RegExp(`data-at="${source.indexOf('answer =')}"`))
    assert.match(html, new RegExp(`data-at="${source.indexOf('input,')}"`))
    assert.equal(copied(html), 'import {\n  value as input,\n} from "./values.js"\n\nexport const answer = input + 1')
  }
})

test('whole-file previews accept editor regions without requiring guide targets', () => {
  for (const source of [
    '// #region\r\nexport const answer = 42\r\n// #endregion\r\n',
    '// #region example\n// #region example\nexport const answer = 42\n',
    '// #endregion\nexport const answer = 42\n',
    '// #region\n// #endregion\n',
  ]) {
    for (const entries of ['example.ts', 'example.ts\nsecond.ts']) {
      const html = renderMarkdown(`\`\`\`tree source=examples preview\n${entries}\n\`\`\``, { ...context, source: () => source }).html
      assert.doesNotMatch(html, /#region|#endregion/)
      assert.equal(copied(html), source.includes('answer') ? 'export const answer = 42' : '')
      if (source.includes('answer')) assert.match(html, new RegExp(`data-at="${source.indexOf('answer')}"`))
    }
  }
})

test('import folding keeps body statements, dynamic imports, comments, and non-code previews readable', () => {
  assert.deepEqual(leadingImportLines('// license\nimport type {\n  Value as V,\n} from "./value"\nimport "./side-effect";\n\nexport const n = 1'), { start: 1, end: 4, count: 2, collapsed: 'import { … }' })
  assert.deepEqual(leadingImportLines('import data from "./data.json" with { type: "json" };\nimport legacy = require("legacy");\nexport { data }'), { start: 0, end: 1, count: 2, collapsed: 'import …' })
  assert.deepEqual(leadingImportLines('import { "strange name" as name } from "./value"\nname()'), { start: 0, end: 0, count: 1, collapsed: 'import { … }' })
  for (const source of ['import("dynamic")', 'import.meta.url', 'const text = "import x from y"', 'import x from "x"; run(x)', '/* license */ import x from "x"\nx()', 'import { unfinished'])
    assert.equal(leadingImportLines(source), undefined, source)
  const markdown = '// #region example\nimport is an ordinary word\n// #endregion example\n'
  const html = renderMarkdown('```tree source=examples preview\nREADME.md\n```', { ...context, source: () => markdown }).html
  assert.equal(copied(html), markdown.trimEnd())
  assert.doesNotMatch(html, /import-fold/)
})

test('a highlighted region and its callout share a line without changing the copied source', () => {
  const html = render('<<< examples/messages/src/index.ts#introduction highlight=introduction id=intro callouts=author-name\n\n:callout[intro/author-name] Read the author.')
  assert.match(html, /class="code-callout-line code-emphasis code-callout-marked"/)
  assert.doesNotMatch(html, /<span class="code-emphasis">/)
  assert.equal(copied(html), 'export function introduce(message: Message): string {\n  const name = message.author.name\n  return `${name}: ${message.text}`\n}')
})

test('an example shows its Markdown once and renders the same content as its preview', () => {
  const html = render(':::: markdown-example\n<<< examples/messages/src/index.ts#introduction\n\n::: test-result\ncommand: node --test\npassed: 2\nfailed: 0\n:::\n::::\n\nAfter.')
  const [source, preview] = html.split('<div class="markdown-example-preview">') as [string, string]
  assert.match(source, /^<figure class="markdown-example"><div class="markdown-example-source"><div class="code-block code-prose"><div class="code-actions"><span class="code-language">Markdown<\/span>/)
  assert.equal(copied(source), '<<< examples/messages/src/index.ts#introduction\n\n::: test-result\ncommand: node --test\npassed: 2\nfailed: 0\n:::')
  assert.match(preview, /^<div class="markdown-example-label">Preview<\/div><figure class="source-excerpt" data-inspection-file=/)
  assert.match(preview, /<figure class="test-result test-result-passed"/)
  assert.match(preview, /<\/div><\/figure>\n<p>After\.<\/p>/)
  assert.throws(() => render(':::: markdown-example\ntext\n:::'), /Unclosed markdown-example on line 1: close it with a line of ::::/)
})

test('an example’s headings are its own, and its checked examples are the page’s', () => {
  const page = '# Guide\n\n```ts twoslash\nconst first = 1\n```\n\n:::: markdown-example\n## Example title\n\n```ts twoslash\nconst second = 2\n```\n::::\n\n## Next step\n\n```ts twoslash\nconst third = 3\n```\n'
  const rendered = renderMarkdown(page, context)
  assert.deepEqual(rendered.outline.map((entry) => entry.text), ['Next step'])
  assert.match(rendered.html, /<h2 id="example-title">Example title<\/h2>/)
  // The compiler reads each checked example by its position in the page, inside an example or not.
  assert.deepEqual(checkedExamples(page), ['const first = 1\n', 'const second = 2\n', 'const third = 3\n'])
  assert.deepEqual([...rendered.html.matchAll(/data-inspection-file="docs\/write-a-guide\.md#example-(\d)"/g)].map(([, index]) => index), ['0', '1', '2'])
})

test('an example follows Markdown fences inside lists, including checked code', () => {
  const content = '- ```ts twoslash\n  const answer = 42\n  ```\n'
  const page = `:::: markdown-example\n${content}::::\n\nAfter.`
  const html = render(page)
  assert.equal(copied(html), content.trimEnd())
  assert.match(html, /<ul>\n<li>\n<figure class="checked-example" data-inspection-file="docs\/write-a-guide\.md#example-0">/)
  assert.deepEqual(checkedExamples(page), ['const answer = 42\n'])
  assert.match(html, /<\/div><\/figure>\n<p>After\.<\/p>/)
})

test('code and HTML keep apparent example boundaries as literal text', () => {
  for (const content of [
    // An indented block can show an opening fence without closing it.
    '    ```ts\n    ::::\n    const answer = 42\n',
    '```md\n::::\n```\n',
    '<pre>\n::::\n```ts\n</pre>\n',
    '<div>\n::::\n</div>\n',
    '<!--\n::::\n-->\n',
  ]) {
    const html = render(`:::: markdown-example\n${content}\nAfter literal text.\n::::\n\nAfter example.`)
    assert.equal(copied(html), `${content}\nAfter literal text.`, content)
    assert.match(html, /<p>After literal text\.<\/p>\n<\/div><\/figure>\n<p>After example\.<\/p>/, content)
  }
})

test('nested examples preserve literal boundaries and their surrounding list and quote', () => {
  const nested = '::::: markdown-example\n:::: markdown-example\n- ```md\n  ::::\n  ```\n::::\n:::::\n'
  const html = render(nested)
  assert.equal((html.match(/<figure class="markdown-example">/g) ?? []).length, 2)
  assert.equal(copied(html), ':::: markdown-example\n- ```md\n  ::::\n  ```\n::::')
  for (const page of [
    '- Item\n\n  :::: markdown-example\n  Body.\n  :::: \n\n- Next item\n',
    '> :::: markdown-example\n> Body.\n> :::: \n\nAfter.\n',
    ':::: markdown-example\n> :::: \n\nBody.\n::::\n',
  ]) {
    assert.match(render(page), /<p>Body\.<\/p>/)
  }
  assert.throws(() => render(':::: markdown-example\n```md\n::::\n```\n'), /Unclosed markdown-example on line 1/)
})

test('an example can contain diff and test-result containers with literal boundary lines', () => {
  const page = [
    ':::: markdown-example',
    '::: diff', '```md before', '::::', '```', '```md after', 'Revised.', '```', ':::',
    '',
    '::: test-result', 'command: node --test', 'passed: 1', 'failed: 0', '',
    '<pre>', ':::', '::::', '</pre>', '', 'A recorded run.', ':::',
    '::::', '', 'After example.',
  ].join('\n')
  const html = render(page)
  assert.match(html, /<figure class="prose-diff"[^>]*data-before="&quot;::::\\n&quot;"/)
  assert.match(html, /<figure class="test-result test-result-passed"/)
  assert.match(html, /<pre>\n:::\n::::\n<\/pre>\n<p>A recorded run\.<\/p>/)
  assert.match(html, /<\/div><\/figure>\n<p>After example\.<\/p>/)
})

test('a diff md fence writes an edit once: the text before and after, whole', () => {
  assert.deepEqual(markdownDiff(' ## Check\n\n-Run the tests.\n+Run them from the root.\n+\n+```sh\n+pnpm test\n+```\n'), {
    before: '## Check\n\nRun the tests.\n',
    after: '## Check\n\nRun them from the root.\n\n```sh\npnpm test\n```\n',
  })
  // The fence and the older pair of fences are one component with the same texts.
  const fence = render('```diff md\n Keep.\n-Old.\n+New.\n```')
  const pair = render('::: diff\n```md before\nKeep.\nOld.\n```\n```md after\nKeep.\nNew.\n```\n:::')
  assert.equal(fence, pair)
  assert.match(fence, /data-before="&quot;Keep\.\\nOld\.\\n&quot;" data-after="&quot;Keep\.\\nNew\.\\n&quot;"/)
  assert.deepEqual([...fence.matchAll(/<button type="button" data-diff-mode="(\w+)" aria-pressed="(\w+)">(\w+)<\/button>/g)].map(([, mode, pressed, label]) => [mode, pressed, label]), [
    ['before', 'false', 'Before'],
    ['changes', 'true', 'Changes'],
    ['after', 'false', 'After'],
  ])
  assert.throws(() => markdownDiff('Keep.\n+New.\n'), /diff md, line 1: each line begins with a space \(unchanged\), - \(removed\) or \+ \(added\), not "K"/)
  assert.throws(() => markdownDiff('@@ -1 +1 @@\n-a\n+b\n'), /not a patch with file headers or @@ hunks/)
  assert.throws(() => markdownDiff('--- a/guide.md\n+++ b/guide.md\n-a\n+b\n'), /line 1: write the whole text/)
  // A code diff stays a code diff.
  assert.match(render('```diff\n-const a = 1\n+const a = 2\n```'), /<div class="code-block">/)
})

test('a console session marks commands with a prompt that is drawn, and copies the commands alone', () => {
  const html = render('```console\n$ pnpm test \\\n>   --watch\nok 1 - greets\n\n$ echo done\ndone\n```')
  assert.match(html, /<span class="code-language">Terminal<\/span>/)
  assert.equal((html.match(/class="shell-command"/g) ?? []).length, 2)
  assert.equal((html.match(/class="shell-continuation"/g) ?? []).length, 1)
  // No prompt is in the text; the stylesheet draws it.
  assert.doesNotMatch(text(html), /\$ /)
  assert.equal(copied(html), 'pnpm test \\\n  --watch\necho done')
  assert.match(html, /<span class="shell-output" data-uncopied>\nok 1 - greets\n<\/span>/)
  // A printed line may begin with `>`; only a command ending in a backslash continues.
  const banner = render('```console\n$ pnpm docs\n> messages@ docs /messages\n> typebook dev .\n```')
  assert.doesNotMatch(banner, /shell-continuation/)
  assert.equal(copied(banner), 'pnpm docs')
  // A session without marked commands, and a shell script, are shown as written.
  assert.doesNotMatch(render('```console\nok 1\n```'), /shell-/)
  const script = render('```sh\nif [ -f a ]; then\n  echo yes\nfi\n```')
  assert.doesNotMatch(script, /shell-command/)
  assert.equal(copied(script), 'if [ -f a ]; then\n  echo yes\nfi')
})

test('a console test result keeps console copying and shows the recorded counts', () => {
  const html = render('```console test-result passed=2 failed=0\n$ node --test \\\n>   src/index.test.ts\nok 1 - greets\nok 2 - says goodbye\n```')
  assert.match(html, /test-counts-passed/)
  assert.match(html, /2 passed/)
  assert.match(html, /0 failed/)
  assert.equal(copied(html), 'node --test \\\n  src/index.test.ts')
  assert.match(html, /shell-output.*data-uncopied/)
  assert.match(render('```console test-result failed=1 passed=2\n$ node --test\n```'), /test-counts-failed/)
  assert.match(render('```console test-result passed=0 failed=0\n$ node --test\n```'), /test-counts-empty/)
  const paired = render(':::: markdown-example\n```console test-result passed=2 failed=0\n$ node --test\n```\n::::')
  assert.equal(copied(paired), '```console test-result passed=2 failed=0\n$ node --test\n```')
  assert.match(paired, /test-counts-passed/)
})

test('a console test result requires explicit counts and one unambiguous command', () => {
  for (const flags of ['passed=2', 'passed=-1 failed=0', 'passed=1.5 failed=0', 'passed=9007199254740992 failed=0']) {
    assert.throws(() => render('```console test-result ' + flags + '\n$ node --test\n```'), /nonnegative integer/)
  }
  for (const flags of ['passed=2 passed=3 failed=0', 'passed=2 failed=0 skipped=1', 'passed=2 failed=0 test-result', 'passed=2 failed=0 package-manager']) {
    assert.throws(() => render('```console test-result ' + flags + '\n$ node --test\n```'), /once each/)
  }
  for (const body of ['node --test', '$ ', '$ node --test\n$ echo done', 'output first\n$ node --test']) {
    assert.throws(() => render('```console test-result passed=2 failed=0\n' + body + '\n```'), /one command/)
  }
})

test('a test result is green only when tests ran and none failed', () => {
  const result = (passed: number, failed: number) => /test-result-(\w+)/.exec(render(`::: test-result\ncommand: node --test\npassed: ${passed}\nfailed: ${failed}\n:::`))![1]
  assert.equal(result(3, 0), 'passed')
  assert.equal(result(3, 1), 'failed')
  assert.equal(result(0, 0), 'empty')
  assert.match(render('::: test-result\nfailed: 0\ncommand: node --test  \npassed: 3\n:::'), /<code class="shell-command">node --test<\/code>/)
  assert.throws(() => render('::: test-result\ncommand: node --test\npassed: 3\nfailed: 0\nskipped: 1\n:::'), /command, passed and failed once each/)
  assert.throws(() => render('::: test-result\ncommand: node --test\npassed: 3\n:::'), /failed must be a nonnegative integer/)
})

test('source: links lead to a directory in Files, and to Files itself', () => {
  const html = render('[Files](source:.), [the example](source:examples/messages) and [nothing](source:examples/absent).')
  assert.match(html, /<a href="\.\.\/files\/index\.html" data-destination="source" aria-label="Files" class="reference"><svg/)
  assert.match(html, /<a href="\.\.\/files\/examples\/messages\/index\.html" data-destination="source" aria-label="Directory: examples\/messages" class="reference">/)
  assert.match(html, /<a href="source:examples\/absent" data-destination="unresolved">nothing<\/a>/)
})


test('folding is shared by fences, checked examples, excerpts and previews, with highlighted summaries', () => {
  const source = '// license\nimport { value } from "./values.js"\n\nexport const answer = value + 1'
  const ctx = { ...context, source: () => source }
  for (const markdown of [
    `\`\`\`ts\n${source}\n\`\`\``,
    `\`\`\`ts twoslash\n${source}\n\`\`\``,
    '<<< examples/a.ts',
    '\`\`\`tree source=examples preview\na.ts\n\`\`\`',
  ]) {
    const html = renderMarkdown(markdown, ctx).html
    assert.match(html, /<pre class="highlighted has-import-fold">/)
    assert.match(html, /class="import-fold-summary" data-uncopied hidden><span style=/)
    assert.equal(copied(html), source)
    assert.ok(html.indexOf('// license') < html.indexOf('<span class="import-fold"'))
    assert.match(html, /aria-label="Collapse 1 import declaration"/)
    assert.doesNotMatch(html, /import-fold-count/)
  }
})

test('a callout into imports starts open and has only one badge and inspection position', () => {
  const source = '// #region imports\nimport { value } from "./values.js"\n// #endregion imports\n\nexport const answer = value + 1'
  const html = renderMarkdown('<<< examples/a.ts id=sample callouts=imports highlight=imports\n\n:callout[sample/imports] The input.', { ...context, source: () => source }).html
  assert.match(html, /class="import-fold"[^>]* data-import-expanded/)
  assert.match(html, /class="code-callout-line code-emphasis code-callout-marked"/)
  assert.equal([...html.matchAll(/class="code-callout-badge"/g)].length, 1)
  assert.match(html, new RegExp(`data-at="${source.indexOf('value }')}"`))
  assert.equal(copied(html), 'import { value } from "./values.js"\n\nexport const answer = value + 1')
})


test('fold detection preserves visible region boundaries and handles namespace aliases', () => {
  assert.equal(leadingImportLines('import "first"\n// #region second\nimport "second"\n// #endregion second'), undefined)
  assert.deepEqual(leadingImportLines('import Alias = Namespace.Value\nexport { Alias }'), { start: 0, end: 0, count: 1, collapsed: 'import …' })
  for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029'])
    assert.deepEqual(leadingImportLines(['// header', 'import type { A } from "a"', 'import "b"', 'const value = 1'].join(newline)), { start: 1, end: 2, count: 2, collapsed: 'import { … }' })
})


test('import folding accepts contextual binding names and keeps following assertions visible', () => {
  assert.deepEqual(leadingImportLines('import assert from "node:assert/strict"\nimport * as module from "node:module"\n\nassert.ok(module)'), { start: 0, end: 1, count: 2, collapsed: 'import …' })
  for (const name of ['from', 'get', 'set', 'async', 'type', 'as'])
    assert.deepEqual(leadingImportLines(`import ${name} from "package"\n${name}()`), { start: 0, end: 0, count: 1, collapsed: 'import …' })
  assert.deepEqual(leadingImportLines('import { value } from "a"\nassert(value)'), { start: 0, end: 0, count: 1, collapsed: 'import { … }' })
  assert.deepEqual(leadingImportLines('import data from "./data.json" assert { type: "json" }\nassert(data)'), { start: 0, end: 0, count: 1, collapsed: 'import …' })
})

test('import detection finishes on template bodies and malformed tokens', () => {
  const imports = new URL('../src/import-lines.ts', import.meta.url).href
  const source = 'import "a"\nconst t = `${a}# heading`'
  const script = `import { leadingImportLines } from ${JSON.stringify(imports)};
    const result = leadingImportLines(${JSON.stringify(source)});
    if (result?.count !== 1 || result.end !== 0) throw new Error(JSON.stringify(result));
    if (leadingImportLines('import { # } from "invalid"') !== undefined) throw new Error('Malformed import folded');`
  const child = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', script], { timeout: 5000, encoding: 'utf8' })
  assert.equal(child.status, 0, child.error?.message ?? child.stderr)
})
