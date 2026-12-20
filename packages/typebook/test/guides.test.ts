// The document owns its visible title; a navigation label supplies one when there is no opening H1.
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { documentImports } from '../src/document-imports.ts'
import { renderMarkdown, type LinkContext } from '../src/guides.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { renderGuide } from '../src/render/pages.ts'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'

let context: LinkContext

before(async () => {
  context = {
    page: 'documents/Hosting.README.html',
    file: 'src/hosting/README.md',
    index: { modules: [], declarations: {}, names: {} },
    homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    guides: {},
    exists: () => false,
    source: () => undefined,
    highlighter: await CodeHighlighter.create(),
  }
})

const related = [{ href: '../modules/Hosting.html', label: 'Hosting', qualifiedName: 'Hosting' }]
const headings = (markup: string) => [...markup.matchAll(/<h1[^>]*>[^<]*<\/h1>/g)].map((match) => match[0])

test('source references preserve mixed inline labels beside the icon', () => {
  const result = renderMarkdown('[`run_tests` implementation](source:examples/testing.ts) and [ordinary link](https://example.com)', { ...context, exists: () => true, source: () => '' }).html
  assert.match(result, /<span class="reference-label"><code>run_tests<\/code> implementation<\/span><\/a>/)
  assert.match(result, />ordinary link<\/a>/)
})

test('raw HTML links to published permalinks and passthrough routes resolve as site links', () => {
  const ctx: LinkContext = {
    ...context,
    page: 'why/index.html',
    file: '.assembled/pages/why.md',
    publishedUrls: new Set(['manifesto/index.html', 'layout/index.html']),
    passthroughPrefixes: ['layout/playground'],
  }
  const result = renderMarkdown(
    '<a href="../manifesto/index.html">Manifesto</a> <a href="../layout/playground/index.html#demo">Playground</a> <a href="../missing.html">Missing</a>',
    ctx,
  ).html
  assert.match(result, /href="\.\.\/manifesto\/index\.html" data-destination="site"/)
  assert.match(result, /href="\.\.\/layout\/playground\/index\.html#demo" data-destination="site"/)
  assert.match(result, /href="\.\.\/missing\.html" data-destination="unresolved"/)
})

test('source-backed JSON selections stay linked and reject missing or ambiguous fields', () => {
  const ctx = { ...context, source: () => '{"name":"testing-guidance","scripts":{"test":"node --test"},"exports":"./plugin.ts"}' }
  const result = renderMarkdown('```json source=examples/package.json pick=name,exports\n```', ctx).html
  assert.match(result, /data-destination="source"/)
  assert.match(result, /testing-guidance/)
  assert.doesNotMatch(result, /node --test/)
  assert.throws(() => renderMarkdown('```json source=examples/package.json pick=missing\n```', ctx), /the file has no field missing; it has name, scripts, exports/)
  assert.throws(() => renderMarkdown('```json source=examples/package.json pick=name,name\n```', ctx), /pick=name is selected twice/)
  assert.throws(() => renderMarkdown('```json pick=name\n{}\n```', ctx), /source-backed JSON/)
})

test('commands and test results show authored facts, escape markup and retain note asides', () => {
  const rendered = renderMarkdown(':command[Chat: Install Plugin from Source]\n\n::: test-result\ncommand: npm test <unsafe>\npassed: 3\nfailed: 0\n\nObserved in the **native trial**.\n:::\n\n> [!NOTE]\n> A separate observation.', context).html
  assert.match(rendered, /class="application-command"><svg[^>]*aria-hidden="true">.*?<\/svg>Chat: Install Plugin from Source/)
  assert.match(rendered, /npm test &lt;unsafe&gt;/)
  assert.match(rendered, /3 passed, 0 failed/)
  assert.match(rendered, /<strong>native trial<\/strong>/)
  assert.match(rendered, /<aside class="alert alert-note"/)
  assert.throws(() => renderMarkdown('::: test-result\ncommand: test\npassed: -1\nfailed: 0\n:::', context), /nonnegative integer/)
  assert.throws(() => renderMarkdown('::: test-result\ncommand: test\npassed: 1\npassed: 2\nfailed: 0\n:::', context), /once each/)
})

test('captions resolve reference links defined before or after their container', () => {
  const containers = [
    '::: screenshot media/example.png\nalt: Example',
    '::: video media/example.mp4\nposter: media/example.png\ncaptions: media/example.vtt',
    '::: recording media/example.cast\ntitle: Example',
    '::: test-result\ncommand: node --test\npassed: 1\nfailed: 0',
  ]
  const definition = '[guide]: https://example.com/guide'
  for (const container of containers) {
    const caption = `${container}\n\nRead [the guide][guide].\n:::`
    for (const source of [`${definition}\n\n${caption}`, `${caption}\n\n${definition}`]) {
      const html = renderMarkdown(source, { ...context, exists: () => true }).html
      assert.match(html, /<figcaption><p>Read <a href="https:\/\/example.com\/guide"[^>]*>the guide<\/a>\.<\/p>/, source)
    }
  }
})

test('prose diffs preserve exact fenced text and require an explicit ordered pair', () => {
  const source = '::: diff\n```md before\nOriginal.\n::: inside the fenced text\n```\n```md after\nRevised <script>.\n\n```\n:::'
  const rendered = renderMarkdown(source, context).html
  assert.match(rendered, /typebook-prose/)
  assert.match(rendered, /data-before="&quot;Original\.\\n::: inside the fenced text\\n&quot;"/)
  assert.match(rendered, /data-after="&quot;Revised &lt;script&gt;\.\\n\\n&quot;"/)
  assert.match(rendered, /<summary><svg[^>]*>.*?<\/svg><span data-source-mode="before">Markdown before<\/span><span data-source-mode="changes">Markdown diff<\/span><span data-source-mode="after">Markdown after<\/span><\/summary>/)
  assert.doesNotMatch(rendered, /<script>/)
  assert.throws(() => renderMarkdown('::: diff\n```md after\nWrong order\n```\n:::', context), /two fences/)
})

test('Markdown comparison distinguishes unchanged, removed and added source, retaining exact versions', () => {
  const rendered = renderMarkdown('::: diff\n```md before\n# Tests\nRun `npm test`.\n```\n```md after\n# Tests\nRun `pnpm test`.\n\nReport <result>.\n```\n:::', context).html
  assert.match(rendered, /<pre class="diff-source" data-source-mode="changes" aria-label="Markdown diff">/)
  assert.match(rendered, /data-change="same"[^>]*>.*?# Tests\n/)
  assert.match(rendered, /data-change="removed"[^>]*>.*?Run `npm test`\.\n/)
  assert.match(rendered, /data-change="added"[^>]*>.*?Run `pnpm test`\.\n/)
  assert.match(rendered, /data-source-mode="before"[^>]*># Tests\nRun `npm test`\.\n<\/pre>/)
  assert.match(rendered, /data-source-mode="after"[^>]*># Tests\nRun `pnpm test`\.\n\nReport &lt;result&gt;\.\n<\/pre>/)
  assert.doesNotMatch(rendered, /<result>/)
})

test('bare symbols link only through the page imports, without nesting authored links', () => {
  const declaration = { qualifiedName: 'Plugins.defineInstruction', module: 'Plugins', name: 'defineInstruction', kind: 'function' as const, url: 'functions/Plugins.defineInstruction.html' }
  const imported = (local: string, from: string, name = local) => documentImports([{ local, imported: name, from }])
  const ctx: LinkContext = { ...context, imports: imported('defineInstruction', './Plugins.ts'), index: {
    names: { 'Plugins.defineInstruction': declaration.qualifiedName }, declarations: { [declaration.qualifiedName]: declaration },
    modules: [{ name: 'Plugins', title: 'Plugins', file: 'src/hosting/Plugins.ts', url: 'modules/Plugins.html', category: undefined, prose: '', introduction: undefined, documents: [], pages: [], exports: [{ name: 'defineInstruction' }] }],
  } }
  assert.match(renderMarkdown('Use `defineInstruction`.', ctx).html, /data-destination="api"/)
  assert.doesNotMatch(renderMarkdown('Use `defineInstruction`.', { ...ctx, imports: documentImports([]) }).html, /data-destination="api"/)
  const linked = renderMarkdown('[`defineInstruction`](https://example.com)', ctx).html
  assert.equal((linked.match(/<a /g) ?? []).length, 1)
  assert.doesNotMatch(renderMarkdown('Use `defineInstruction`.', { ...ctx, imports: imported('defineInstruction', 'other-package') }).html, /data-destination="api"/)
  // The document's own name is the label; the link is found by the name the module exports.
  assert.match(
    renderMarkdown('Use `instruct`.', { ...ctx, imports: imported('instruct', './Plugins.ts', 'defineInstruction') }).html,
    /href="[^"]*functions\/Plugins\.defineInstruction\.html"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<code>instruct<\/code>/,
  )
  assert.match(
    renderMarkdown('Use `defineInstruction`.', { ...ctx, imports: imported('defineInstruction', './Plugins.ts', 'somethingElse') }).html,
    /data-destination="unresolved">defineInstruction</,
    'a name that renames another export does not link to the export spelled like it',
  )
})

test('a document opening with its title reads it once, as the page title, keeping its anchor', () => {
  const body = renderMarkdown('# Implementing a host\n\nWhen you bring a durable conversation…\n\n## Restore what a worker needs\n', context)
  const page = renderGuide(context.page, 'Implementing a host', related, body).text
  assert.deepEqual(headings(page), ['<h1 id="implementing-a-host">Implementing a host</h1>'])
  assert.match(page, /^<div class="page-title"><h1 id="implementing-a-host">Implementing a host<\/h1>\s*<nav class="related"/)
  assert.match(page, /<div class="prose"><p>When you bring/, 'the prose continues after the heading')
  assert.match(page, /<h2 id="restore-what-a-worker-needs" tabindex="-1">/)
  assert.deepEqual(body.outline.map((entry) => entry.id), ['restore-what-a-worker-needs'])
})

test('a frontmatter title matching the opening heading also reads once', () => {
  const body = renderMarkdown('# Integration architecture\n\nThe runtime records work in a durable log.\n', context)
  const page = renderGuide(context.page, 'Integration architecture', [], body).text
  assert.deepEqual(headings(page), ['<h1 id="integration-architecture">Integration architecture</h1>'])
})

test('an authored opening H1 owns the page title when the navigation label differs', () => {
  const body = renderMarkdown('# Session lifecycle and recovery\n\nWhen someone asks your assistant…\n\n## Resume a session\n\nA later section.\n', context)
  const page = renderGuide(context.page, 'Lifecycle and recovery', related, body).text
  assert.deepEqual(headings(page), ['<h1 id="session-lifecycle-and-recovery">Session lifecycle and recovery</h1>'])
  assert.match(page, /^<div class="page-title"><h1 id="session-lifecycle-and-recovery">Session lifecycle and recovery<\/h1>\s*<nav class="related"/)
  assert.match(page, /<div class="prose"><p>When someone asks your assistant…<\/p>/)
  assert.match(page, /<h2 id="resume-a-session" tabindex="-1">Resume a session<\/h2>/)
  assert.deepEqual(body.outline.map((entry) => entry.id), ['resume-a-session'])
})

test('a guide without an opening H1 uses its navigation label as the page title', () => {
  const body = renderMarkdown('Introductory text.\n\n## Resume a session\n\nThe details.\n', context)
  const page = renderGuide(context.page, 'Lifecycle and recovery', [], body).text
  assert.deepEqual(headings(page), ['<h1>Lifecycle and recovery</h1>'])
  assert.match(page, /<div class="prose"><p>Introductory text.<\/p>/)
  assert.match(page, /<h2 id="resume-a-session" tabindex="-1">Resume a session<\/h2>/)
})

test('using the opening H1 as a title preserves subsequent H1s and their distinct anchors', () => {
  const body = renderMarkdown('# Recovery\n\nFirst section.\n\n# Recovery\n\nSecond section.\n', context)
  const page = renderGuide(context.page, 'Lifecycle and recovery', [], body).text
  assert.deepEqual(headings(page), ['<h1 id="recovery">Recovery</h1>', '<h1 id="recovery-1">Recovery</h1>'])
  assert.match(page, /<div class="prose"><p>First section.<\/p>\s*<h1 id="recovery-1">Recovery<\/h1>/)
})

test('a title heading later in the document is not the opening heading', () => {
  const body = renderMarkdown('Introductory text.\n\n# Implementing a host\n', context)
  assert.equal(body.opening, undefined)
  const page = renderGuide(context.page, 'Implementing a host', [], body).text
  assert.equal(headings(page).length, 2)
})

test('the opening heading and the rest together are the whole document, with one set of anchors', () => {
  const body = renderMarkdown('# Overview\n\nText.\n\n# Overview\n', context)
  assert.ok(body.opening)
  assert.equal(body.html, body.opening.html + body.opening.rest)
  assert.match(body.opening.rest, /<h1 id="overview-1">Overview<\/h1>/, 'a repeated heading still gets its own anchor')
})


test('source file lists use Files destinations and reject missing or escaping entries', () => {
  const ctx = { ...context, source: (file: string) => ['examples/plugin/input.ts', 'examples/plugin/skill/SKILL.md'].includes(file) ? 'contents' : undefined }
  const rendered = renderMarkdown('```tree source=examples/plugin\ninput.ts\nskill/SKILL.md\n```', ctx).html
  assert.match(rendered, /href="..\/files\/examples\/plugin\/input.ts.html"/)
  assert.match(rendered, /href="..\/files\/examples\/plugin\/skill\/SKILL.md.html"/)
  assert.match(rendered, /file-tree-file/)
  assert.throws(() => renderMarkdown('```tree source=examples/plugin\nabsent.ts\n```', ctx), /unavailable/)
  assert.throws(() => renderMarkdown('```tree source=examples/plugin\n..\/outside.ts\n```', ctx), /unavailable/)
})

test('file previews retain real source, inspection offsets, and distinct panel identities', () => {
  const source = 'export const answer = 42\n'
  const ctx = { ...context, source: (file: string) => file.endsWith('input.ts') ? source : '<unsafe>' }
  const fence = '```tree source=examples/plugin preview\ninput.ts\nskill/SKILL.md\n```'
  const rendered = renderMarkdown(`${fence}\n\n${fence}`, ctx).html
  assert.match(rendered, /id="source-explorer-0-tab-0" data-file-link data-file-path="input\.ts"[^>]+ aria-current="true"/)
  assert.match(rendered, /id="source-explorer-0-panel-1"[^>]+ hidden/)
  assert.match(rendered, /id="source-explorer-1-panel-0"/)
  assert.match(rendered, /<harness-source-tabs><nav class="source-file-row" data-source-row aria-label="Files in examples\/plugin" tabindex="-1">/)
  assert.equal((rendered.match(/class="source-file-tab" data-tab-member/g) ?? []).length, 4)
  assert.doesNotMatch(rendered, /role="tablist"|role="tab"|role="tabpanel"|data-axm(?!-inline|-indent)/)
  assert.match(rendered, /data-source-panel popover="auto"/)
  assert.doesNotMatch(rendered, /data-source-parking|data-file-picker/)
  assert.match(rendered, /data-inspection-file="examples\/plugin\/input.ts"/)
  assert.match(rendered, /data-at="13"/)
  assert.match(rendered, /aria-label="Open input.ts in Files"/)
  assert.match(rendered, /&lt;unsafe&gt;/)
  assert.doesNotMatch(rendered, /<unsafe>/)
})

test('a single-file preview links directory and file in its header and retains source inspection', () => {
  const rendered = renderMarkdown('```tree source=examples/plugin preview\ninput.ts\n```', {
    ...context, source: () => 'export const answer = 42\n',
  }).html
  assert.match(rendered, /href="..\/files\/examples\/plugin\/index.html"/)
  assert.match(rendered, /href="..\/files\/examples\/plugin\/input.ts.html" aria-label="Open input.ts in Files"/)
  assert.match(rendered, /data-inspection-file="examples\/plugin\/input.ts"/)
  assert.match(rendered, /data-at="13"/)
  assert.match(rendered, /data-copy-code aria-label="Copy code"/)
  assert.doesNotMatch(rendered, /role="tab|data-source-explorer|data-axm(?!-inline|-indent)|harness-source-tabs|>Open file</)
})

test('named highlights follow nested source regions without changing copied text or inspection offsets', () => {
  const source = '// A line inserted above the example\n// #region example\nconst before = 1\n// #region addition\nconst added = 2\n// #endregion addition\n// #endregion example\nconst outside = 3\n'
  const ctx = { ...context, source: () => source }
  const rendered = renderMarkdown('```ts source=example.ts#example highlight=addition\n```', ctx).html
  assert.equal((rendered.match(/class="code-emphasis"/g) ?? []).length, 1)
  assert.match(rendered, new RegExp(`data-at="${source.indexOf('added')}"`))
  assert.doesNotMatch(rendered, /#region|#endregion/)
  assert.throws(() => renderMarkdown('```ts source=example.ts#addition highlight=example\n```', ctx), /inside the excerpt/)
  assert.throws(() => renderMarkdown('```ts source=example.ts highlight=missing\n```', ctx), /missing region/)
})

test('source excerpts offer inspection only for names the reader can inspect', () => {
  const sources: Record<string, string> = {
    'examples/testing-plugin/testing.md': '# Testing\nRun `npm test`.\n',
    'examples/testing-plugin/package.json': '{"scripts":{"test":"node --test"}}\n',
    'examples/testing-plugin/plugin.ts': 'export const plugin = 42\n',
    'examples/testing-plugin/empty.ts': '// No inspectable names\n',
  }
  const ctx = { ...context, source: (file: string) => sources[file] }
  for (const [language, file] of [
    ['md', 'examples/testing-plugin/testing.md'],
    ['json', 'examples/testing-plugin/package.json'],
    ['ts', 'examples/testing-plugin/empty.ts'],
  ]) {
    const rendered = renderMarkdown(`\`\`\`${language} source=${file}\n\`\`\``, ctx).html
    assert.match(rendered, /class="source-excerpt"/)
    assert.match(rendered, /data-destination="source"/, 'the excerpt still links to its complete source')
    assert.doesNotMatch(rendered, /data-inspection-file=|data-at=/, file)
  }
  const rendered = renderMarkdown('```ts source=examples/testing-plugin/plugin.ts\n```', ctx).html
  assert.match(rendered, /data-inspection-file="examples\/testing-plugin\/plugin.ts"/)
  assert.match(rendered, /data-at="13"/, 'TypeScript names retain their source offsets')
})


test('file previews offer inspection only for names the reader can inspect', () => {
  const sources: Record<string, string> = {
    'examples/plugin/input.ts': 'export const answer = 42\n',
    'examples/plugin/testing.md': '# Tests\nRun `npm test`.\n',
    'examples/plugin/package.json': '{"name":"testing"}\n',
    'examples/plugin/empty.ts': '// No inspectable names\n',
  }
  const rendered = renderMarkdown('```tree source=examples/plugin preview\ninput.ts\ntesting.md\npackage.json\nempty.ts\n```', { ...context, source: (file: string) => sources[file] }).html
  assert.deepEqual([...rendered.matchAll(/data-inspection-file="([^"]+)"/g)].map((match) => match[1]), ['examples/plugin/input.ts'])
  assert.match(rendered, /data-at="13"/, 'TypeScript names retain their source offsets')
  for (const file of ['testing.md', 'package.json', 'empty.ts']) {
    assert.ok(rendered.includes(`<span class="tab-file">${file}</span></code></a>`), file)
    assert.ok(rendered.includes(`href="../files/examples/plugin/${file}.html"`), file)
  }
  assert.match(rendered, /# Tests/)
  assert.match(rendered, /testing/)
})

// A download is served as bytes, rather than sent to a nonexistent Files page.
test('relative archive links lead to published media from a nested guide', () => {
  const result = renderMarkdown('[Download](../../docs/media/starter.zip)', context).html
  assert.match(result, /href="..\/_media\/docs\/media\/starter.zip"/)
  assert.doesNotMatch(result, /files\/.*zip.html/)
})


test('relative media images reserve their intrinsic size and retain fragments', () => {
  const queried: string[] = []
  const ctx = { ...context, imageSize: (file: string) => {
    queried.push(file)
    return { width: 800, height: 450 }
  } }
  const result = renderMarkdown('![Diagram](../../docs/media/diagram.svg#overview)\n\n![Screenshot](../../docs/media/screen.png)\n\n![Remote](https://example.com/image.png)', ctx).html
  assert.deepEqual(queried, ['docs/media/diagram.svg', 'docs/media/screen.png'])
  assert.match(result, /src="..\/_media\/docs\/media\/diagram.svg#overview"[^>]*width="800" height="450"/)
  assert.match(result, /src="..\/_media\/docs\/media\/screen.png"[^>]*width="800" height="450"/)
  assert.match(result, /src="https:\/\/example.com\/image.png" alt="Remote" loading="lazy"/)
})

// Grammar integration must work in literal authoring examples as well as tree fences.
test('tree highlighting preserves paths and distinguishes structure in both themes', () => {
  const paths = 'src/index.ts\n├── docs/\n│   └── guide.md\n+-- package.json\n<unsafe>.md'
  const markup = context.highlighter.html(paths, 'tree')
  const style = (text: string) => markup.split('\n').flatMap((line) => [...line.matchAll(/<span style="([^"]+)">([^<]*)<\/span>/g)])
    .find((match) => match[2] === text)?.[1]
  assert.ok(style('src'))
  assert.notEqual(style('src'), style('index.ts'))
  assert.notEqual(style('├──'), style('guide.md'))
  assert.match(style('index.ts')!, /--shiki-light:.*;--shiki-dark:/)
  assert.match(markup, /&lt;unsafe&gt;.md/)
  assert.equal(markup.replace(/<[^>]*>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>'), paths)
  const rendered = renderMarkdown('```tree\n' + paths + '\n```', context).html
  assert.match(rendered, /File tree/)
  assert.doesNotMatch(rendered, /inspectable|source-file-list/)
})

test('Markdown authoring examples highlight tree options and delegate their file paths', () => {
  for (const fence of ['```', '~~~~']) {
    const body = 'src/index.ts\ndocumentation/typebook.json'
    const source = `${fence}tree source=examples/messages preview\n${body}\n${fence}\n\nAfter the tree.`
    const lines = context.highlighter.lines(source, 'markdown')
    assert.deepEqual(lines.slice(1, 3), context.highlighter.lines(body, 'tree'))
    assert.match(lines[0]!, /<span[^>]+>tree<\/span>/)
    assert.match(lines[0]!, /<span[^>]+>source<\/span>/)
    assert.match(lines[0]!, /<span[^>]+>preview<\/span>/)
    assert.equal(lines.at(-1), context.highlighter.html('After the tree.', 'markdown'), 'the closing fence restores Markdown')
  }
  const tsBody = 'const answer = 42'
  const markdown = context.highlighter.lines('```ts\n' + tsBody + '\n```', 'markdown')
  assert.equal(markdown[1], context.highlighter.html(tsBody, 'typescript'), 'other embedded languages still work')
})


test('a longer matching fence closes tree highlighting; shorter and mixed fences do not', () => {
  for (const marker of ['`', '~']) {
    const source = marker.repeat(4) + 'tree\nfile.ts\n' + marker.repeat(3) + '\n' + (marker === '`' ? '~' : '`').repeat(4) + '\nstill.ts\n' + marker.repeat(5) + '\n# Back to Markdown'
    const lines = context.highlighter.lines(source, 'markdown')
    assert.equal(lines[4], context.highlighter.html('still.ts', 'tree'))
    assert.equal(lines.at(-1), context.highlighter.html('# Back to Markdown', 'markdown'))
  }
})

test('guide screenshot pairs resolve relative to the authored document and require published files', () => {
  const source = '::: screenshot media/light.jpg\nalt: Menu\ndark: media/dark.jpg\n\nChoose.\n:::'
  const html = renderMarkdown(source, { ...context, file: 'docs/nested/guide.md', exists: () => true }).html
  assert.match(html, /srcset="..\/_media\/docs\/nested\/media\/dark.jpg"/)
  assert.match(html, /src="..\/_media\/docs\/nested\/media\/light.jpg"/)
  assert.throws(() => renderMarkdown(source, context), /Figure asset is not published/)
})

test('screenshots discover published dark siblings, while an explicit path takes precedence', () => {
  const checked: string[] = []
  const files = new Set(['docs/media/menu.png', 'docs/media/menu-dark.png', 'docs/media/custom.png'])
  const ctx = { ...context, file: 'docs/guide.md', exists: (file: string) => { checked.push(file); return files.has(file) } }
  const source = '::: screenshot media/menu.png\nalt: Menu\n\nChoose a journey.\n:::'
  assert.match(renderMarkdown(source, ctx).html, /srcset="..\/_media\/docs\/media\/menu-dark.png"/)
  assert.ok(checked.includes('docs/media/menu-dark.png'))
  const explicit = source.replace('alt: Menu', 'alt: Menu\ndark: media/custom.png')
  assert.match(renderMarkdown(explicit, ctx).html, /srcset="..\/_media\/docs\/media\/custom.png"/)
  files.delete('docs/media/menu-dark.png')
  assert.doesNotMatch(renderMarkdown(source, ctx).html, /<picture/)
  assert.match(renderMarkdown(source, ctx).html, /src="..\/_media\/docs\/media\/menu.png"/)
  assert.throws(() => renderMarkdown(source.replace('alt: Menu', 'alt: Menu\ndark: media/missing.png'), ctx), /not published/)
})

test('dark screenshot URLs encode srcset separators without double-encoding existing escapes', () => {
  const source = '::: screenshot media/my%20shot.png\nalt: Menu\n\nChoose.\n:::'
  const html = renderMarkdown(source, { ...context, file: 'docs/guide.md', exists: () => true }).html
  assert.match(html, /srcset="..\/_media\/docs\/media\/my%20shot-dark.png"/)
  const captured = renderMarkdown(source, { ...context, media: Object.assign(
    (name: string) => ({ url: `/capture/${name}?a=1&b=2` }), { has: () => true },
  ) }).html
  assert.match(captured, /srcset="\/capture\/my%20shot-dark.png\?a=1&amp;b=2"/)
  const comma = renderMarkdown(source.replace('my%20shot', 'my,shot'), { ...context, file: 'docs/guide.md', exists: () => true }).html
  assert.match(comma, /srcset="..\/_media\/docs\/media\/my%2Cshot-dark.png"/)
})

const calloutSource = [
  'const earlier = 0',
  '// #region introduction',
  'export function introduce(message: Message): string {',
  '  // #region author-name',
  '  const name = message.author.name',
  '  // #endregion author-name',
  '  return name',
  '}',
  '// #endregion introduction',
].join('\n')

test('code callouts number named regions and link prose to both marker boundaries', () => {
  const html = renderMarkdown(':callout[regions/introduction:markers] The outer pair.\n\n<<< example.ts#introduction markers id=regions callouts=introduction:markers,author-name:markers\n\n:callout[regions/author-name:markers] The inner pair.\n\n:callout[regions/author-name:markers] Refer again.', { ...context, source: () => calloutSource }).html
  assert.equal((html.match(/class="code-callout-badge"/g) ?? []).length, 4)
  assert.match(html, /id="code-callout-regions\/introduction:markers"/)
  assert.match(html, /href="#code-callout-regions%2Fintroduction%3Amarkers"/)
  assert.match(html, /id="code-callout-ref-regions\/author-name:markers\/2"/)
  assert.match(html, /href="#code-callout-ref-regions%2Fauthor-name%3Amarkers%2F1"/)
  assert.match(html, /aria-label="Callout 2: author-name markers — show in code"><span>2<\/span><\/a>/)
  assert.match(html, /data-uncopied/)
  assert.equal((html.match(/<p class="code-callout-explanation">/g) ?? []).length, 3)
  const expected = calloutSource.indexOf('message.author')
  assert.match(html, new RegExp(`data-at="${expected}"`))
})

test('a callout inside a sentence does not turn its paragraph into a labeled explanation', () => {
  const html = renderMarkdown('<<< example.ts markers id=example callouts=introduction:markers\n\nSee :callout[example/introduction:markers] for the boundaries.', { ...context, source: () => calloutSource }).html
  assert.match(html, /<p>See <a class="code-callout-reference"/)
  assert.doesNotMatch(html, /class="code-callout-explanation"/)
})

test('showing marker comments preserves the contents target and original inspection offsets', () => {
  for (const separator of ['\n', '\r\n']) {
    const source = calloutSource.replaceAll('\n', separator)
    for (const markers of ['', 'markers']) {
      const html = renderMarkdown(`<<< example.ts#introduction ${markers} id=example callouts=author-name`, { ...context, source: () => source }).html
      assert.equal((html.match(/code-callout-marked/g) ?? []).length, 1)
      assert.equal((html.match(/class="code-callout-badge"/g) ?? []).length, 1)
      assert.match(html, new RegExp(`data-at="${source.indexOf('message.author')}"`))
      assert.match(html, /<span class="code-callout-badge"/, 'an unreferenced target has no dead backlink')
      assert.doesNotMatch(html, /href="#code-callout-ref-/)
    }
  }
})

test('indented callouts preserve spaces and tabs without adding either to copied source', () => {
  for (const indent of ['  ', '\t', ' \t  ']) {
    const source = calloutSource.replaceAll('\n  ', `\n${indent}`)
    const html = renderMarkdown('<<< example.ts markers id=example callouts=introduction:markers,author-name:markers', { ...context, source: () => source }).html
    const document = parseFragment(html)
    const copiedText = (node: DefaultTreeAdapterMap['node']): string => {
      if ('attrs' in node && node.attrs.some((attr) => attr.name === 'data-uncopied')) return ''
      if ('value' in node) return node.value
      return 'childNodes' in node ? node.childNodes.map(copiedText).join('') : ''
    }
    const elements = function* (node: DefaultTreeAdapterMap['node']): Generator<DefaultTreeAdapterMap['element']> {
      if ('tagName' in node) yield node
      if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
    }
    const all = [...elements(document)]
    assert.equal(copiedText(all.find((node) => node.tagName === 'pre')!), source)
    const indents = all.filter((node) => node.attrs.some((attr) => attr.name === 'class' && attr.value === 'code-callout-indent'))
    assert.deepEqual(indents.map(copiedText), ['', indent, indent, ''])
    assert.match(html, new RegExp(`data-at="${source.indexOf('message.author')}"`))
  }
})

test('code callouts work inside a rendered Markdown example and ignore literal syntax', () => {
  const html = renderMarkdown(':::: markdown-example\n<<< example.ts#introduction id=example callouts=author-name\n\n:callout[example/author-name] Read the name.\n::::\n\n```md\n:callout[missing/target]\n```', { ...context, source: () => calloutSource }).html
  assert.equal((html.match(/class="code-callout-reference"/g) ?? []).length, 1)
  assert.equal((html.match(/id="code-callout-example\/author-name"/g) ?? []).length, 1)
})

test('invalid callouts fail with author-facing diagnostics', () => {
  const ctx = { ...context, source: () => calloutSource }
  const cases: [string, RegExp][] = [
    ['<<< example.ts id=example', /both id= and callouts=/],
    ['<<< example.ts callouts=author-name', /both id= and callouts=/],
    ['<<< example.ts id=example callouts=author-name,author-name', /Duplicate code callout target/],
    ['<<< example.ts id=example callouts=author-name\n\n<<< example.ts id=example callouts=author-name', /Duplicate code callout excerpt/],
    [':callout[missing/target]', /Unknown code callout/],
    ['<<< example.ts id=example callouts=missing', /missing callout region/],
    ['<<< example.ts id=example callouts=author-name:markers', /use markers/],
    ['<<< example.ts#author-name id=example callouts=introduction', /visible inside the excerpt/],
    ['<<< example.ts id=example callouts=author-name\n\n[:callout[example/author-name]](https://example.com)', /inside another link/],
    ['<<< package.json pick=name id=example callouts=author-name', /JSON pick=/],
  ]
  for (const [markdown, error] of cases) assert.throws(() => renderMarkdown(markdown, ctx), error, markdown)
  assert.throws(() => renderMarkdown('<<< example.ts id=example callouts=author-name', context), /Callout source unavailable/)
  assert.throws(() => renderMarkdown('<<< example.ts id=example callouts=empty', { ...context, source: () => '// #region empty\n// #endregion empty\nconst outside = 1' }), /empty callout target/)
})

test('an empty region still has two separately marked boundaries', () => {
  const html = renderMarkdown('<<< example.ts markers id=example callouts=empty:markers', { ...context, source: () => '// #region empty\n// #endregion empty' }).html
  assert.equal((html.match(/class="code-callout-badge"/g) ?? []).length, 2)
})

test('figure and test-result captions reject callouts with a clear scope diagnostic', () => {
  const ctx = { ...context, exists: () => true, source: () => calloutSource }
  const excerpt = '<<< example.ts id=example callouts=author-name'
  const reference = ':callout[example/author-name] Read the name.'
  const captions = [
    (body: string) => `::: screenshot media/a.png\nalt: A\n\n${body}\n:::`,
    (body: string) => `::: test-result\ncommand: test\npassed: 1\nfailed: 0\n\n${body}\n:::`,
  ]
  for (const caption of captions) {
    for (const source of [
      `${excerpt}\n\n${caption(reference)}`,
      `${caption(reference)}\n\n${excerpt}`,
      `${reference}\n\n${caption(excerpt)}`,
    ]) assert.throws(() => renderMarkdown(source, ctx), /Code callouts are not supported in .* captions/)
    assert.doesNotThrow(() => renderMarkdown(caption('Use `:callout[example/author-name]`.\n\n```md\n<<< example.ts id=example callouts=author-name\n```'), ctx))
  }
  const legend = `::: screenshot media/a.png\nalt: A\n\n1. (10%, 10%) ${reference}\n:::`
  assert.throws(() => renderMarkdown(`${legend}\n\n${excerpt}`, ctx), /Code callouts are not supported in screenshot captions/)
})

test('valid JSON fences and whole-file JSON excerpts render with <typebook-json> and keep JSONC on code blocks', () => {
  const valid = renderMarkdown('```json\n{"name": "typebook", "ok": true}\n```\n', context).html
  assert.match(valid, /<div class="json-block"[^>]*data-json-block[^>]*data-json-view/)
  assert.match(valid, /<typebook-json>/)
  assert.match(valid, /data-json-mode="rendered"[^>]*aria-pressed="true"/)
  assert.match(valid, /data-json-panel="source" hidden/)

  const commented = renderMarkdown('```json\n{\n  // comment\n  "ok": true\n}\n```\n', context).html
  assert.doesNotMatch(commented, /data-json-block/)
  assert.match(commented, /<div class="code-block">/)

  const sourceCtx = { ...context, exists: () => true, source: () => '{"title":"Example","count":2}\n' }
  const whole = renderMarkdown('```json source=examples/data.json\n```\n', sourceCtx).html
  assert.match(whole, /<figure class="source-excerpt"><div class="json-block"[^>]*data-json-block/)
  assert.match(whole, /data-destination="source"/)
  assert.match(whole, /data\.json/)
})
