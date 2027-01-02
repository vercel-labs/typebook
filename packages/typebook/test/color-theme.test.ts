import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readerColorStylesheet } from '../src/color-theme.ts'
import { bundleAssets, cascadeLayerOrder, extractAtPropertyRules } from '../src/development-reader.ts'
import { renderShell } from '../src/render/shell.ts'
import { raw } from '../src/html.ts'

/** Returns the brace nesting depth at `offset` in CSS (ignoring strings and comments). */
function braceDepthAt(css: string, offset: number): number {
  let depth = 0
  for (let i = 0; i < offset; i++) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? offset : end + 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      while (i < offset && css[i] !== quote) {
        if (css[i] === '\\') i++
        i++
      }
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') depth--
  }
  return depth
}

test('readerColorStylesheet generates layered @design-axioms/color tokens and bridges secondary surface and chromatic link', () => {
  const css = readerColorStylesheet()
  assert.match(css, /@layer axm\.tokens \{/)
  assert.match(css, /@layer axm\.surfaces \{/)
  assert.match(css, /@layer axm\.typebook\.base \{[\s\S]*?\.surface-page \{/)
  assert.match(css, /@layer axm\.regimes \{/)
  assert.match(css, /--axm-surface:\s*light-dark\(oklch\(/)
  assert.match(css, /--axm-key-accent-hue:/)
  assert.match(css, /--axm-key-accent-chroma:/)
  assert.match(css, /--reader-surface-secondary:\s*light-dark\(oklch\(/)
  assert.match(css, /--reader-link-accent:\s*light-dark\(oklch\(/)
  assert.match(css, /@media \(prefers-contrast: more\), \(prefers-contrast: custom\)/)
  assert.match(css, /@media \(forced-colors: active\)/)
  assert.match(css, /--axm-text-link:\s*LinkText;/)
})

test('extractAtPropertyRules hoists single-line and multi-line @property rules while ignoring comments', () => {
  const input = [
    '/* mentions @property --fake { syntax: "*"; } inside a comment */',
    '@property --a { syntax: "<length>"; inherits: false; initial-value: 0px; }',
    '.box { color: red; }',
    '@property --b {',
    '  syntax: "<number>";',
    '  inherits: true;',
    '  initial-value: 1;',
    '}',
  ].join('\n')
  const { properties, body } = extractAtPropertyRules(input)
  assert.match(properties, /@property --a \{/)
  assert.match(properties, /@property --b \{/)
  assert.doesNotMatch(properties, /--fake/)
  assert.doesNotMatch(body, /@property --[ab]/)
  assert.match(body, /\.box \{ color: red; \}/)
})

test('bundled reader.css declares unified @layer order, hoists @property, scopes layout via @scope, and scopes Shell for alpha.10', async () => {
  const assets = await bundleAssets({ sourcemap: false })
  const readerCss = assets.get('reader.css')?.body
  assert.equal(typeof readerCss, 'string')
  const css = readerCss as string

  // Balanced braces across the entire assembled stylesheet.
  assert.equal(braceDepthAt(css, css.length), 0, 'assembled reader.css has balanced braces')

  // (d) Unified @layer order is declared first and places axm.regimes last.
  assert.ok(css.startsWith(cascadeLayerOrder), 'unified @layer declaration appears at the very top of reader.css')
  const layerOrderMatch = /^@layer\s+([\s\S]*?);/.exec(css)
  assert.ok(layerOrderMatch, 'starts with @layer statement')
  const declaredLayers = layerOrderMatch[1]!.split(',').map((name) => name.trim())
  assert.deepEqual(declaredLayers, [
    'axm.tokens',
    'axm.surfaces',
    'axm.states',
    'axm.utilities',
    'axm.layout',
    'axm.typebook.reset',
    'axm.typebook.base',
    'axm.typebook.components',
    'axm.instruments',
    'axm.site.editorial',
    'axm.site.instruments',
    'axm.site.page',
    'axm.site.stage',
    'axm.sim',
    'axm.regimes',
  ])
  assert.ok(
    declaredLayers.every((layer) => layer.startsWith('axm.')),
    'all layers share the axm root so axm.regimes genuinely outranks consumer layers per CSS Cascade 5 §6.4.1',
  )
  assert.equal(declaredLayers.at(-1), 'axm.regimes', 'axm.regimes is the highest-priority layer')

  // (a) Every @property rule (including --axm-divider-gap and --axm-divider-inset) sits at stylesheet top level (depth 0).
  for (const name of ['--axm-hue', '--axm-chroma', '--axm-divider-gap', '--axm-divider-inset']) {
    const at = css.indexOf(`@property ${name}`)
    assert.ok(at >= 0, `includes @property ${name}`)
    assert.equal(braceDepthAt(css, at), 0, `@property ${name} is top-level (not nested inside @scope or a style rule)`)
  }

  // (b) Layout stylesheets use @layer axm.layout + @scope (...) to (.axm-specimen), never :where(...) CSS Nesting wrappers.
  assert.doesNotMatch(css, /:where\(axiomatic-layout\)\s*\{/, 'does not nest axiomatic-layout stylesheet inside :where(axiomatic-layout)')
  assert.doesNotMatch(css, /:where\(\[data-source-explorer\]\)\s*\{/, 'does not nest source-explorer stylesheet inside :where(...)')
  assert.doesNotMatch(css, /:where\(\.code-block\)\s*\{/, 'does not nest inline layout stylesheet inside :where(...)')
  assert.match(css, /@layer axm\.layout \{\n@scope \(axiomatic-layout\) to \(\.axm-specimen\) \{/)
  assert.match(css, /:scope, axiomatic-layout \{\n\s*display: block;\n\s*container-type: inline-size;/)
  assert.match(css, /@layer axm\.layout \{\n@scope \(\[data-source-explorer\]\) to \(\.axm-specimen\) \{/)
  assert.match(css, /@layer axm\.layout \{\n@scope \(\.code-block, \.source-listing\) to \(\.axm-specimen\) \{/)
  assert.match(css, /@layer axm\.layout \{\n@scope \(:root\) to \(\.axm-specimen\) \{[\s\S]*?:where\(axiomatic-scroll\)/)

  // (c) Standalone shell.css [data-axm=Shell i] is scoped to :where(.page-layout)[data-axm="Shell" i].
  assert.match(css, /:where\(\.page-layout\)\[data-axm="Shell" i\] \{/)
  assert.match(css, /:where\(\.page-layout\) > \[data-axm-mechanical\]/)
  const shellSection = css.slice(css.indexOf('/* internal/shell.css */', css.indexOf('@scope (axiomatic-layout)') + 1))
  // The second /* internal/shell.css */ belongs to standalone shell.css, after the @scope(axiomatic-layout) block.
  const standaloneShellStart = css.lastIndexOf('/* internal/shell.css */')
  assert.ok(standaloneShellStart > css.indexOf('@scope (axiomatic-layout)'), 'standalone shell.css follows core layout')
  const standaloneShell = css.slice(standaloneShellStart, css.indexOf('/* shell.css */', standaloneShellStart))
  assert.ok(shellSection.length > 0)
  assert.doesNotMatch(standaloneShell, /(?<!\.page-layout\))\[data-axm=Shell\b/i, 'every standalone Shell selector is scoped to .page-layout')

  // System light-dark color-scheme in typebook.base beats axm.tokens' color-scheme: light.
  const generatedColorScheme = css.indexOf('color-scheme: light;')
  const readerColorScheme = css.indexOf('color-scheme: light dark;')
  assert.ok(generatedColorScheme >= 0, 'includes generated @design-axioms/color root block')
  assert.ok(readerColorScheme > generatedColorScheme, 'reader.css restores color-scheme: light dark after @design-axioms/color')

  const source = readFileSync(new URL('../src/reader/reader.css', import.meta.url), 'utf8')
  assert.match(source, /--color-background:\s*var\(--axm-surface\);/)
  assert.match(source, /--color-background-secondary:\s*var\(--reader-surface-secondary\);/)
  assert.match(source, /--color-accent:\s*var\(--axm-border-decorative\);/)
  assert.match(source, /--color-text:\s*var\(--axm-text-strong\);/)
  assert.match(source, /--color-text-aside:\s*var\(--axm-text-subtlest\);/)
  assert.match(source, /--color-link:\s*var\(--axm-text-link,\s*var\(--reader-link-accent\)\);/)
})

test('renderShell applies surface-page to html, unwraps unlabeled aside landmarks, and uses native radio theme controls', () => {
  const document = renderShell({
    url: 'index.html',
    section: 'api',
    branding: { name: 'Example', logo: undefined, favicon: undefined },
    parts: { title: 'Home', main: raw('<p>Body</p>'), navigation: raw('<nav aria-label="Documentation"></nav>'), outline: raw('<nav aria-label="This page"><ul><li><a href="#a">A</a></li></ul></nav>') },
    context: 'ctx',
  })
  assert.match(document, /<html lang="en" class="surface-page">/)
  assert.doesNotMatch(document, /<aside\b[^>]*id="(site-menu|page-menu)"/)
  assert.match(document, /<div class="site-menu" id="site-menu" popover="auto" data-axm-shell-region="primary">/)
  assert.match(document, /<div class="page-menu" id="page-menu" popover="auto" data-axm-shell-region="secondary">/)
  assert.match(document, /<fieldset class="theme-choices"><legend class="visually-hidden">Theme<\/legend>/)
  assert.match(document, /<input type="radio" name="reader-theme" value="light">/)
  assert.match(document, /<input type="radio" name="reader-theme" value="dark">/)
  assert.match(document, /<input type="radio" name="reader-theme" value="os" checked>/)
  assert.doesNotMatch(document, /data-theme-choice/)
})
