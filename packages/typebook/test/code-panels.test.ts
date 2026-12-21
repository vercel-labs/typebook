// Code panels as the original presented them, and package-manager commands as each
// package manager runs them (see the original onboarding/markdown/package-manager.ts).
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { renderMarkdown, type LinkContext } from '../src/guides.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { scriptVariants } from '../src/package-manager.ts'

let context: LinkContext
const harness = "export const webPlatform = defineInstructions([\n  { id: 'WEB_PLATFORM' },\n])\n"

before(async () => {
  context = {
    page: 'getting-started/assemble.html',
    file: 'documentation/onboarding/assemble.md',
    index: { modules: [], declarations: {}, names: {} },
    homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    guides: {},
    exists: () => false,
    source: (file) => (file === 'examples/website-assistant/harness.ts' ? harness : undefined),
    highlighter: await CodeHighlighter.create(),
  }
})

const text = (markup: string) => markup.replace(/<[^>]+>/g, '').replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&quot;', '"')

test('pnpm runs the authored script with its arguments; the -- separator is npm’s alone', () => {
  // pnpm passes a `--` on to the script, where node:util parseArgs reads every later option as positional.
  assert.deepEqual(scriptVariants('npm start -- \\\n  --workspace /path/to/saved-demo/workspace \\\n  --credential-file /c.env'), {
    npm: 'npm start -- \\\n  --workspace /path/to/saved-demo/workspace \\\n  --credential-file /c.env',
    pnpm: 'pnpm start \\\n  --workspace /path/to/saved-demo/workspace \\\n  --credential-file /c.env',
  })
  assert.equal(scriptVariants('npm start -- --session /path/to/session --ui tui').pnpm, 'pnpm start --session /path/to/session --ui tui')
  assert.equal(scriptVariants('npm run example -- --help').pnpm, 'pnpm example --help')
  assert.equal(scriptVariants("npm run example -- a --session 'a path/npm run x --literal'").pnpm, "pnpm example a --session 'a path/npm run x --literal'")
  assert.equal(scriptVariants('npm run setup:harness').pnpm, 'pnpm setup:harness')
  assert.equal(scriptVariants('npm start').pnpm, 'pnpm start')
  for (const command of ['npm install', 'node run.ts', 'npm run example --silent', 'npm start --workspace /w'])
    assert.throws(() => scriptVariants(command), /Package-manager commands must use/, command)
})

test('a command panel holds the pnpm/npm choice and Copy in its header; each variant shows its own command', () => {
  const { html } = renderMarkdown('```sh package-manager\nnpm start -- --session /path/to/session --ui tui\n```\n', context)
  const variants = [...html.matchAll(/<div data-package-manager-variant="(\w+)"><div class="code-block"><div class="code-actions">([\s\S]*?)<\/div><pre[^>]*>([\s\S]*?)<\/pre>/g)]
  assert.deepEqual(variants.map(([, manager]) => manager), ['pnpm', 'npm'])
  for (const [, , header] of variants) {
    assert.match(header!, /^<span class="package-manager-tabs" role="group" aria-label="Package manager"><button type="button" data-package-manager-choice="pnpm" aria-pressed="true">pnpm<\/button><button type="button" data-package-manager-choice="npm" aria-pressed="false">npm<\/button><\/span>/)
    assert.match(header!, /<span class="code-tools"><button type="button" class="copy-code" data-copy-code aria-label="Copy code"><span>Copy<\/span><\/button><\/span>$/)
  }
  assert.deepEqual(variants.map(([, , , code]) => text(code!)), ['pnpm start --session /path/to/session --ui tui', 'npm start -- --session /path/to/session --ui tui'])
  assert.throws(() => renderMarkdown('```sh package-manager\nnpm install\n```\n', context), /Package-manager commands must use/)
})

test('inline script references follow the same preference', () => {
  const { html } = renderMarkdown('Run `npm run setup-env`, then open `harness.ts`.\n', context)
  assert.match(html, /<span data-package-manager-variant="pnpm"><code>pnpm setup-env<\/code><\/span><span data-package-manager-variant="npm"><code>npm run setup-env<\/code><\/span>/)
  assert.match(html, /then open <code>harness.ts<\/code>/)
})

test("an excerpt's header links its file, icon first, beside Copy; the page says once how to inspect names", () => {
  const fence = '```ts twoslash source=examples/website-assistant/harness.ts\n```\n'
  const { html } = renderMarkdown(`${fence}\nAgain:\n\n${fence}`, context)
  const header = /<figure class="source-excerpt" data-inspection-file="examples\/website-assistant\/harness.ts"><div class="code-block"><div class="code-actions">(<a [^>]*>[\s\S]*?<\/a>)<span class="code-tools"><button[^>]*data-copy-code/.exec(html)
  assert.ok(header, 'the file link is in the panel header')
  assert.match(header[1]!, /^<a class="reference code-source" data-destination="source" href="\.\.\/files\/examples\/website-assistant\/harness\.ts\.html#L1" title="Open harness.ts in Files" aria-label="Open examples\/website-assistant\/harness.ts in Files, line 1"><span class="tree-icon" data-glyph="file" aria-hidden="true"><\/span><code>harness.ts<\/code><svg[^>]*>[\s\S]*<\/svg><\/a>$/)
  assert.equal(html.match(/class="code-type-help"/g)?.length, 1, 'the hint appears under the first inspectable code only')
  assert.match(html, /<\/pre><\/div>\n?<div class="code-type-help">Hover, focus, or tap a name in the code to inspect its type.<\/div><\/figure>/)
  assert.doesNotMatch(html, /<figcaption/)
})

test('an ordinary fence names its language in the header', () => {
  const { html } = renderMarkdown('```sh\npnpm docs:build\n```\n\n```\nplain\n```\n', context)
  assert.deepEqual([...html.matchAll(/<div class="code-actions"><span class="code-language">([^<]*)<\/span>/g)].map(([, name]) => name), ['Terminal', 'Text'])
})

test('markdown tables wrap in <axiomatic-scroll> and headerless JSON source blocks omit static tabindex', () => {
  const { html } = renderMarkdown(
    '| Col A | Col B |\n| --- | --- |\n| one | two |\n\n```json\n{"a": 1}\n```\n',
    context,
  )
  assert.match(html, /<axiomatic-scroll class="prose-table-wrap"><table>[\s\S]*?<\/table>\s*<\/axiomatic-scroll>/)
  assert.doesNotMatch(html, /<pre class="highlighted[^"]*"[^>]*tabindex=/)
})
