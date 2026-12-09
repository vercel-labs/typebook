import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readerColorStylesheet } from '../src/color-theme.ts'
import { bundleAssets } from '../src/development-reader.ts'
import { renderShell } from '../src/render/shell.ts'
import { raw } from '../src/html.ts'

test('readerColorStylesheet generates @design-axioms/color tokens and bridges secondary surface and chromatic link', () => {
  const css = readerColorStylesheet()
  assert.match(css, /\.surface-page \{/)
  assert.match(css, /--axm-surface:\s*light-dark\(oklch\(/)
  assert.match(css, /--axm-key-accent-hue:/)
  assert.match(css, /--axm-key-accent-chroma:/)
  assert.match(css, /--reader-surface-secondary:\s*light-dark\(oklch\(/)
  assert.match(css, /--reader-link-accent:\s*light-dark\(oklch\(/)
  assert.match(css, /@media \(prefers-contrast: more\), \(prefers-contrast: custom\)/)
  assert.match(css, /@media \(forced-colors: active\)/)
  assert.match(css, /--axm-text-link:\s*LinkText;/)
})

test('bundled reader.css keeps System light-dark color-scheme after @design-axioms/color and binds core tokens', async () => {
  const assets = await bundleAssets({ sourcemap: false })
  const readerCss = assets.get('reader.css')?.body
  assert.equal(typeof readerCss, 'string')
  const css = readerCss as string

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

test('renderShell applies surface-page to html so solved tokens inherit into shadow roots', () => {
  const document = renderShell({
    url: 'index.html',
    section: 'api',
    branding: { name: 'Example', logo: undefined, favicon: undefined },
    parts: { title: 'Home', main: raw('<p>Body</p>'), navigation: raw(''), outline: raw('') },
    context: 'ctx',
  })
  assert.match(document, /<html lang="en" class="surface-page">/)
})
