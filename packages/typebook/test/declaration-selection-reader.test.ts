import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { declarationRequests } from '../src/guides.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'
import { selectionKey } from '../src/declaration-selection.ts'

const messages = readFileSync(new URL('../../../examples/messages/src/index.ts', import.meta.url), 'utf8').replace(/^.*#(?:end)?region.*\n/gm, '')
const guide = `# Select the function

[Open introduce](source:src/index.ts#declaration=introduce).

<<< src/index.ts#declaration=introduce highlight=name id=introduction callouts=name

:callout[introduction/name] Read the author's name before formatting the message.
`

async function fixture(extraFiles: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-selection-reader-'))
  const files: Record<string, string> = {
    'package.json': '{"name":"selection-example","type":"module"}',
    'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"NodeNext","types":[]},"include":["src"]}',
    'documentation/typebook.json': '{}',
    'documentation/typedoc.json': JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md', projectDocuments: ['../docs/select.md'] }),
    'README.md': '# Messages',
    'src/index.ts': messages,
    'src/target.ts': 'export const value = 1;\n',
    'docs/select.md': guide,
    ...extraFiles,
  }
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  for (const [file, text] of Object.entries(files)) write(file, text)
  const tree = new SourceTree(root, { recordedInventory: Object.keys(files) })
  const site = new DocumentationSite(tree, await CodeHighlighter.create())
  return { site, tree, write, async close() { await site.close(); rmSync(root, { recursive: true, force: true }) } }
}

function textLine(text: string, at: number) { return text.slice(0, at).split('\n').length }

test('one Messages selection drives the link, excerpt, highlight, callout and real type inspection through edits', async () => {
  const f = await fixture()
  try {
    let source = messages
    for (const edit of [
      (text: string) => text,
      (text: string) => `// 😀 A new heading\n\n${text}`,
      (text: string) => text.replace('const name = message.author.name', 'const name = 42'),
      (text: string) => text.replace(/\n/g, '\r\n'),
    ]) {
      source = edit(source)
      f.write('src/index.ts', source)
      f.tree.refresh(['src/index.ts'])
      const page = (await f.site.page('documents/select.html')).value
      assert.ok(page?.kind === 'page')
      const at = source.indexOf('name =')
      const functionAt = source.indexOf('introduce(')
      assert.match(page.main, new RegExp(`href="../files/src/index.ts.html#L${textLine(source, functionAt)}"`))
      assert.match(page.main, /class="[^"\n]*\bcode-emphasis\b/)
      assert.match(page.main, /id="code-callout-introduction\/name"/)
      assert.match(page.main, /href="#code-callout-ref-introduction%2Fname%2F1"/)
      assert.match(page.main, new RegExp(`data-at="${at}"`))
      assert.doesNotMatch(page.main, /readonly profile/)
      const display = await f.site.caches.nameDisplay.get(JSON.stringify(['src/index.ts', at, 0, 'preview']))
      assert.ok(display.value)
      assert.match(display.value.text, source.includes('const name = 42') ? /name: 42/ : /name: string/)
    }
    // An edit outside the selected declaration does not change its selected value.
    const key = selectionKey('src/index.ts', 'introduce.name')
    const before = await f.site.caches.sourceSelection.get(key)
    f.write('src/index.ts', source + '\n// An unrelated footer\n')
    f.tree.refresh(['src/index.ts'])
    const after = await f.site.caches.sourceSelection.get(key)
    assert.equal(after.fingerprint, before.fingerprint)
    assert.ok(f.site.caches.sourceSelection.work.unchanged > 0)
    // Static publication builds search as well as the page. Search must render
    // the same authored guide, including its prepared declaration requests.
    const search = await f.site.caches.searchGuide.get('documents/select.html')
    assert.ok(search.value.length > 0)
  } finally { await f.close() }
})

test('selection requests preserve quoted names and private names without treating literal Markdown as imports', () => {
  assert.deepEqual(declarationRequests(`<<< src/index.ts#declaration=Labels["hello world"] highlight=["x,y"]

[Private](source:src/index.ts#declaration=Counter.%23count)

\`\`\`md
<<< hidden.ts#declaration=Secret
\`\`\`
`), [
    { file: 'src/index.ts', selector: 'Labels["hello world"]' },
    { file: 'src/index.ts', selector: 'Labels["hello world"]["x,y"]' },
    { file: 'src/index.ts', selector: 'Counter.#count' },
  ])
})

test('raw HTML declaration links are prepared in inline prose, blocks and rendered examples', async () => {
  const f = await fixture({ 'docs/select.md': `# HTML source links

Open <a href="source:src/index.ts#declaration=introduce">the function</a>.

<div>
<a href="source:src/index.ts#declaration=introduce.name">the local</a>
</div>

:::: markdown-example
Open <a href="source:src/index.ts#declaration=introduce.name">the local</a>.
::::

\`\`\`html
<a href="source:hidden.ts#declaration=Secret">Illustrative only</a>
\`\`\`
` })
  try {
    const page = (await f.site.page('documents/select.html')).value
    assert.ok(page?.kind === 'page')
    const local = textLine(messages, messages.indexOf('name ='))
    assert.equal(page.main.match(new RegExp(`href="../files/src/index.ts.html#L${local}"`, 'g'))?.length, 2)
    assert.match(page.main, new RegExp(`href="../files/src/index.ts.html#L${textLine(messages, messages.indexOf('introduce('))}"`))
    assert.equal(f.site.caches.sourceSelection.work.computed, 2)
    assert.equal(f.tree.inputs().files.has('hidden.ts'), false)
    assert.ok((await f.site.caches.searchGuide.get('documents/select.html')).value.length > 0)
  } finally { await f.close() }
})

test('selection stays demand-driven and refuses unpublished files before reading them', async () => {
  const f = await fixture()
  try {
    f.write('docs/select.md', '# Ordinary prose\n')
    f.tree.refresh(['docs/select.md'])
    await f.site.page('documents/select.html')
    assert.equal(f.site.caches.sourceDeclarations.work.computed, 0)
    f.write('secret.ts', 'export const secret = 1')
    f.write('docs/select.md', '<<< secret.ts#declaration=secret\n')
    f.tree.refresh(['docs/select.md'])
    await assert.rejects(f.site.page('documents/select.html'), /not published: secret.ts/)
    assert.equal(f.tree.inputs().files.has('secret.ts'), false)
    f.write('docs/select.md', '<<< src/index.ts#declaration=missing\n')
    f.tree.refresh(['docs/select.md'])
    await assert.rejects(f.site.page('documents/select.html'), /missing/i)
  } finally { await f.close() }
})

test('the earlier source fence spelling prepares the same quoted declaration and highlight as an import', async () => {
  const f = await fixture()
  try {
    f.write('src/index.ts', 'export const labels = { "hello world": { "x,y": 2 } };\n')
    const address = 'src/index.ts#declaration=labels["hello world"] highlight=["x,y"]'
    f.write('docs/select.md', `<<< ${address}\n\n\`\`\`ts source=${address}\n\`\`\`\n`)
    f.tree.refresh(['src/index.ts', 'docs/select.md'])
    const page = (await f.site.page('documents/select.html')).value
    assert.ok(page?.kind === 'page')
    const excerpts = page.main.match(/<figure class="source-excerpt"[\s\S]*?<\/figure>/g)
    assert.equal(excerpts?.length, 2)
    assert.equal(excerpts![0], excerpts![1])
    assert.match(excerpts![0]!, /class="[^"\n]*\bcode-emphasis\b/)
    assert.equal(f.site.caches.sourceSelection.work.computed, 2)
  } finally { await f.close() }
})

test('declaration selection admits TS and JS syntax, not other published file languages', async () => {
  const files = Object.fromEntries(['py', 'md', 'txt', 'json', 'js', 'jsx', 'tsx', 'cts', 'cjs', 'mts', 'mjs']
    .map((extension) => [`src/example.${extension}`, 'export const target = 1']))
  const f = await fixture(files)
  try {
    for (const file of Object.keys(files)) {
      f.write('docs/select.md', `<<< ${file}#declaration=target\n`)
      f.tree.refresh(['docs/select.md'])
      if (/\.(py|md|txt|json)$/.test(file)) {
        await assert.rejects(f.site.page('documents/select.html'), /requires a TypeScript or JavaScript file/)
        assert.equal(f.tree.inputs().files.has(file), false)
      } else {
        const page = (await f.site.page('documents/select.html')).value
        assert.ok(page?.kind === 'page')
        assert.match(page.main, /target/)
        if (/\.(cts|cjs)$/.test(file)) {
          const at = files[file]!.indexOf('target')
          assert.match(page.main, new RegExp(`data-at="${at}"`))
          const display = await f.site.caches.nameDisplay.get(JSON.stringify([file, at, 0, 'preview']))
          assert.match(display.value?.text ?? '', /target/, `native hover for ${file}`)
        }
      }
    }
  } finally { await f.close() }
})

test('every TypeScript line terminator keeps highlights, callouts and inspection at the original offsets', async () => {
  const f = await fixture()
  try {
    f.write('docs/select.md', '[Local](source:src/index.ts#declaration=f.x)\n\n<<< src/index.ts#declaration=f highlight=x id=f callouts=x\n\n:callout[f/x] A local.\n')
    for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
      const source = ['export function f() {', '  const x = 1;', '  return x;', '}'].join(newline)
      f.write('src/index.ts', source)
      f.tree.refresh(['src/index.ts', 'docs/select.md'])
      const page = (await f.site.page('documents/select.html')).value
      assert.ok(page?.kind === 'page')
      const at = source.indexOf('x =')
      assert.match(page.main, new RegExp(`data-at="${at}"`))
      assert.match(page.main, /id="code-callout-f\/x"/)
      assert.match(page.main, /class="[^"\n]*\bcode-emphasis\b/)
      assert.match(page.main, /href="..\/files\/src\/index.ts.html#L2"/)
      const answer = await f.site.caches.nameDisplay.get(JSON.stringify(['src/index.ts', at, 0, 'preview']))
      assert.match(answer.value?.text ?? '', /x: 1/, `line terminator ${JSON.stringify(newline)}`)
      const definition = await f.site.caches.nameDefinition.get(JSON.stringify(['src/index.ts', source.lastIndexOf('x;')]))
      assert.deepEqual(definition.value, { file: 'src/index.ts', line: 2 }, `definition for ${JSON.stringify(newline)}`)
      const files = (await f.site.page('files/src/index.ts.html')).value
      assert.ok(files?.kind === 'page')
      assert.match(files.main, new RegExp(`<span class="source-line" id="L2">[^\n]*data-at="${at}"`))
      assert.match(files.main, new RegExp(`<span class="source-line" id="L3">[^\n]*data-at="${source.lastIndexOf('x;')}"`))
      assert.match(files.main, /--shiki-light:/)
    }
  } finally { await f.close() }
})

test('cross-file Definition uses the target source lines and offsets', async () => {
  const f = await fixture()
  try {
    const source = 'import { value } from "./target.js";\nexport const local = value;\n'
    f.write('src/index.ts', source)
    f.write('docs/select.md', '[Value](source:src/target.ts#declaration=value)\n')
    for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
      const target = ['// heading', 'export const value = 1;'].join(newline) + newline
      f.write('src/target.ts', target)
      f.tree.refresh(['src/index.ts', 'src/target.ts', 'docs/select.md'])
      const guide = (await f.site.page('documents/select.html')).value
      assert.ok(guide?.kind === 'page')
      assert.match(guide.main, /href="..\/files\/src\/target.ts.html#L2"/)
      const definition = await f.site.caches.nameDefinition.get(JSON.stringify(['src/index.ts', source.lastIndexOf('value')]))
      assert.deepEqual(definition.value, { file: 'src/target.ts', line: 2 }, `definition for ${JSON.stringify(newline)}`)
      const files = (await f.site.page('files/src/target.ts.html')).value
      assert.ok(files?.kind === 'page')
      assert.match(files.main, new RegExp(`<span class="source-line" id="L2">[^\n]*data-at="${target.indexOf('value')}"`))
      assert.doesNotMatch(files.main, /class="source-line" id="L3"/, `no empty trailing line for ${JSON.stringify(newline)}`)
    }
  } finally { await f.close() }
})

test('quoted and private names render and link, including an excerpt beginning midway through a line', async () => {
  const f = await fixture()
  try {
    const source = 'export class Counter { #count = 1; }\r\nexport const labels = { "hello world": { "x,y": 2 } };\r\n'
    f.write('src/index.ts', source)
    f.write('docs/select.md', `# Members

[Private](source:src/index.ts#declaration=Counter.%23count)

<<< src/index.ts#declaration=Counter.#count

<<< src/index.ts#declaration=labels["hello world"] highlight=["x,y"] id=labels callouts=["x,y"]

:callout[labels/["x,y"]] The quoted child.
`)
    f.tree.refresh(['src/index.ts', 'docs/select.md'])
    const page = (await f.site.page('documents/select.html')).value
    assert.ok(page?.kind === 'page')
    assert.match(page.main, /href="..\/files\/src\/index.ts.html#L1"/)
    assert.match(page.main, /code-callout-labels\/\[&quot;x,y&quot;\]/)
    assert.match(page.main, /class="[^"\n]*\bcode-emphasis\b/)
    // Mid-line excerpts must not mistake their first column for the file's first column.
    const at = source.indexOf('#count')
    assert.match(page.main, new RegExp(`data-at="${at + 1}"`))
  } finally { await f.close() }
})

test('declaration targets report ambiguity and out-of-excerpt selections, and do not parse region comments', async () => {
  const f = await fixture()
  try {
    // Region syntax elsewhere in the file does not govern declaration selection.
    f.write('src/index.ts', 'export function f() { const n = 1; }\nexport const other = 2\n// #endregion unmatched\n')
    f.write('docs/select.md', '<<< src/index.ts#declaration=f id=f callouts=n\n\n:callout[f/n] Local.\n')
    f.tree.refresh(['src/index.ts', 'docs/select.md'])
    assert.ok((await f.site.page('documents/select.html')).value)
    f.write('docs/select.md', '<<< src/index.ts#declaration=f highlight=declaration=other\n')
    f.tree.refresh(['docs/select.md'])
    await assert.rejects(f.site.page('documents/select.html'), /must be inside the excerpt/)
    f.write('src/index.ts', 'export function f(x: string): void;\nexport function f(x: number): void;\nexport function f(x: unknown) {}\n')
    f.write('docs/select.md', '<<< src/index.ts#declaration=f\n')
    f.tree.refresh(['src/index.ts', 'docs/select.md'])
    await assert.rejects(f.site.page('documents/select.html'), /names 3 declarations/)
  } finally { await f.close() }
})
