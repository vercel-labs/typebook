import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { buildSite, links } from '../src/build.ts'
import { defaultNavSections, matchSection, readConfiguration, resolveGithubRepository } from '../src/configuration.ts'
import { bundleAssets, openReader } from '../src/development-reader.ts'
import { frontmatterEnvironmentControl, frontmatterLayout, frontmatterPermalink, splitFrontmatter } from '../src/frontmatter.ts'
import { raw } from '../src/html.ts'
import { renderShell } from '../src/render/shell.ts'
import { SourceTree } from '../src/sources.ts'
import { normalizePermalink, normalizeSectionHref, resolveAssetRoute } from '../src/urls.ts'

function createRepo(prefix: string) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  const root = path.join(base, 'project')
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return {
    base,
    root,
    write,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

test('configurable navigation sections default cleanly, support icons/external hrefs, and highlight active sections', () => {
  const sections = [
    { id: 'manifesto', label: 'Manifesto', href: normalizeSectionHref('/manifesto/', 'manifesto') },
    { id: 'field-guide', label: 'Field Guide', href: normalizeSectionHref('/why/index.html', 'why'), match: ['why/'] },
    { id: 'color', label: 'Color', href: normalizeSectionHref('color/index.html', 'color') },
    { id: 'api', label: 'API', href: normalizeSectionHref('/api/index.html', 'api'), icon: 'api' as const, match: ['api/', 'modules/', 'functions/'] },
    { id: 'github', label: 'GitHub', href: normalizeSectionHref('https://github.com/example/site', 'github') },
  ]
  assert.equal(sections[0]!.href, 'manifesto/index.html')
  assert.equal(sections[1]!.href, 'why/index.html')
  assert.equal(matchSection(sections, 'manifesto/index.html'), 'manifesto')
  assert.equal(matchSection(sections, 'color/tokens.html'), 'color')
  assert.equal(matchSection(sections, 'functions/color.solve.html'), 'api')
  assert.equal(matchSection(sections, 'index.html'), undefined)
  assert.equal(matchSection(defaultNavSections, 'index.html'), 'api')
  assert.equal(matchSection(defaultNavSections, 'getting-started/01.html'), 'getting-started')
  assert.equal(matchSection(defaultNavSections, 'files/src/index.ts.html'), 'files')

  const html = renderShell({
    url: 'color/tokens.html',
    section: 'color',
    sections,
    branding: { name: 'Studio', logo: undefined, favicon: undefined },
    parts: { title: 'Tokens', main: raw('<p>Tokens</p>'), navigation: raw(''), outline: raw('') },
    context: '{}',
  })
  assert.match(html, /<a class="section-link" data-doc-section="manifesto" href="\.\.\/manifesto\/index\.html">Manifesto<\/a>/)
  assert.match(html, /<a class="section-link" data-doc-section="color" href="index\.html" aria-current="page" data-current>Color<\/a>/)
  assert.match(html, /<a class="section-link" data-doc-section="api" href="\.\.\/api\/index\.html">API<svg/)
  assert.match(html, /<a class="section-link" data-doc-section="github" href="https:\/\/github\.com\/example\/site">GitHub<\/a>/)
  // Default omission preserves the 3 classic sections.
  const fallback = renderShell({
    url: 'index.html',
    section: 'api',
    branding: { name: 'Classic', logo: undefined, favicon: undefined },
    parts: { title: 'Home', main: raw('<p>Home</p>'), navigation: raw(''), outline: raw('') },
    context: '{}',
  })
  assert.match(fallback, /data-doc-section="getting-started"/)
  assert.match(fallback, /data-doc-section="api" href="index\.html" aria-current="page" data-current/)
  assert.match(fallback, /data-doc-section="files"/)
})

test('frontmatter layout, permalink, asset resolution, and environmentControl validate inputs strictly', () => {
  const valid = splitFrontmatter(
    [
      '---',
      'layout: editorial',
      'permalink: /manifesto/',
      'section: manifesto',
      'scripts:',
      '  - ./demo.js',
      '  - _media/assets/shared.js',
      'stylesheets:',
      '  - assets/editorial.css',
      'environmentControl: ../shared/env.js',
      '---',
      '# Manifesto',
    ].join('\n'),
    'docs/manifesto.md',
  )
  assert.equal(frontmatterLayout(valid, 'docs/manifesto.md'), 'editorial')
  assert.equal(frontmatterPermalink(valid, 'docs/manifesto.md'), 'manifesto/index.html')
  assert.equal(frontmatterEnvironmentControl(valid, 'docs/manifesto.md'), '../shared/env.js')
  assert.equal(normalizePermalink('/why/index.html', 'permalink'), 'why/index.html')
  assert.equal(normalizePermalink('/why', 'permalink'), 'why/index.html')

  assert.equal(resolveAssetRoute('./demo.js', 'docs/color', [], 'script'), '_media/docs/color/demo.js')
  assert.equal(resolveAssetRoute('../shared/env.js', 'docs/color', [], 'env'), '_media/docs/shared/env.js')
  assert.equal(resolveAssetRoute('_media/assets/a.js', 'docs/color', [], 'script'), '_media/assets/a.js')
  assert.equal(resolveAssetRoute('assets/a.css', 'docs/color', [], 'style'), '_media/assets/a.css')
  assert.equal(resolveAssetRoute('labs/rig/app.js', 'docs/color', ['labs/rig'], 'script'), 'labs/rig/app.js')
  assert.equal(resolveAssetRoute('https://cdn.example.com/x.js', 'docs/color', [], 'script'), 'https://cdn.example.com/x.js')

  const disabled = splitFrontmatter('---\nenvironmentControl: false\n---\n# Plain\n', 'docs/plain.md')
  assert.equal(frontmatterEnvironmentControl(disabled, 'docs/plain.md'), null)

  const badLayout = splitFrontmatter('---\nlayout: magazine\n---\n# Bad\n', 'docs/bad.md')
  assert.throws(() => frontmatterLayout(badLayout, 'docs/bad.md'), /front matter layout must be one of reader, editorial, lab, stage, chromeless/)
  assert.throws(() => normalizePermalink('/_reader/hack.html', 'permalink'), /reserved prefix/)
  assert.throws(() => normalizePermalink('/../escape.html', 'permalink'), /must resolve to an \.html path/)
  assert.throws(() => resolveAssetRoute('/_media/abs.js', 'docs', [], 'scripts[0]'), /without a leading "\/"/)
  assert.throws(() => resolveAssetRoute('../../../outside.js', 'docs', [], 'scripts[0]'), /outside the project root/)
})

test('renderShell supports reader, editorial, lab, chromeless layouts, deduplicated subpath assets, and conditional environment slot', () => {
  const baseInput = {
    url: 'why/index.html',
    section: 'why',
    branding: { name: 'Example', logo: undefined, favicon: undefined },
    parts: {
      title: 'Field Guide',
      main: raw('<h1>Field Guide</h1><div class="specimen-wide">Matrix</div>'),
      navigation: raw('<nav class="documentation-tree" aria-label="Documentation"><ul><li><a href="../index.html">Home</a></li></ul></nav>'),
      outline: raw('<nav class="page-outline" aria-label="This page"><ul><li><a href="#s1">S1</a></li></ul></nav>'),
    },
    scripts: ['_media/assets/instrument.js', '_media/assets/instrument.js', 'https://cdn.example.com/ext.js'],
    stylesheets: ['_media/assets/editorial.css', '_media/assets/editorial.css'],
    context: 'ctx',
  }

  const editorial = renderShell({ ...baseInput, layout: 'editorial', environmentControl: '_media/assets/env.js' })
  assert.match(editorial, /<html lang="en" class="surface-page">/)
  assert.match(editorial, /<div class="page-layout" data-layout="editorial" data-section="why">/)
  assert.doesNotMatch(editorial, /data-axm="Shell"/)
  assert.doesNotMatch(editorial, /id="page-menu"/)
  assert.match(editorial, /<div class="site-menu" id="site-menu" popover="auto">/)
  assert.match(editorial, /<footer class="site-footer">/)
  assert.equal(editorial.match(/href="\.\.\/_media\/assets\/editorial\.css"/g)?.length, 1, 'stylesheets are deduplicated and resolved via relativeUrl')
  assert.equal(editorial.match(/src="\.\.\/_media\/assets\/instrument\.js"/g)?.length, 1, 'scripts are deduplicated and resolved via relativeUrl')
  assert.match(editorial, /src="https:\/\/cdn\.example\.com\/ext\.js"/)
  assert.match(editorial, /id="theme-menu" class="theme-menu" popover="auto" data-environment-control="\.\.\/_media\/assets\/env\.js"/)
  assert.match(editorial, /<div class="environment-slot" data-environment-slot hidden><\/div>/)

  const plainReader = renderShell({ ...baseInput, layout: 'reader' })
  assert.match(plainReader, /<div class="page-layout" data-layout="reader" data-section="why" data-axm="Shell">/)
  assert.doesNotMatch(plainReader, /data-environment-control/)
  assert.doesNotMatch(plainReader, /data-environment-slot/)

  const lab = renderShell({ ...baseInput, layout: 'lab' })
  assert.match(lab, /<header class="site-header lab-header">/)
  assert.match(lab, /<div class="page-layout" data-layout="lab" data-section="why">/)
  assert.doesNotMatch(lab, /data-axm="Shell"/)
  assert.doesNotMatch(lab, /id="site-menu"/)
  assert.doesNotMatch(lab, /id="page-menu"/)

  const chromeless = renderShell({ ...baseInput, layout: 'chromeless', environmentControl: '_media/assets/env.js' })
  assert.doesNotMatch(chromeless, /reader\.css/)
  assert.doesNotMatch(chromeless, /reader\.js/)
  assert.doesNotMatch(chromeless, /site-header/)
  assert.doesNotMatch(chromeless, /data-environment-slot/)
  assert.match(chromeless, /href="\.\.\/_media\/assets\/editorial\.css"/)
  assert.match(chromeless, /src="\.\.\/_media\/assets\/instrument\.js"/)
})

test('links() extracts relative ESM imports, CSS @import, and data-environment-control while ignoring JS comments', () => {
  const js = [
    "// import './commented.js'",
    "/* export * from './block-commented.js' */",
    "import { helper } from './helper.js'",
    "import '../shared/tokens.mjs'",
    "export { value } from './reexport.js'",
    "const lazy = () => import('./lazy-chunk.js')",
    "const styleUrl = new URL('./widget.css', import.meta.url)",
    "import external from 'bare-package'",
  ].join('\n')
  assert.deepEqual(new Set(links('_media/assets/app.js', js)), new Set([
    '_media/assets/helper.js',
    '_media/shared/tokens.mjs',
    '_media/assets/reexport.js',
    '_media/assets/lazy-chunk.js',
    '_media/assets/widget.css',
  ]))

  const css = "@import './tokens.css' layer(axm.site.editorial);\n@import url('../fonts/serif.css');\n"
  assert.deepEqual(new Set(links('_media/assets/editorial.css', css)), new Set([
    '_media/assets/tokens.css',
    '_media/fonts/serif.css',
  ]))

  const html = '<div id="theme-menu" data-environment-control="../_media/assets/env.js"></div>'
  assert.deepEqual(links('why/index.html', html), ['_media/assets/env.js'])
})

test('bundled reader.css includes display font token, specimen-wide breakout, editorial/lab rules, and environment-slot inside layers', async () => {
  const assets = await bundleAssets({ sourcemap: false })
  const css = assets.get('reader.css')?.body as string
  assert.match(css, /--font-display:\s*Georgia/)
  assert.match(css, /\.specimen-wide\s*\{[\s\S]*?inline-size:\s*min\(100%, 60rem\);/)
  assert.match(css, /\.page-layout\[data-layout='editorial'\]/)
  assert.match(css, /\.page-layout\[data-layout='lab'\]/)
  assert.match(css, /\.environment-slot\s*\{/)
})

test('buildSite publishes permalinks, crawls _media JS/CSS relative imports, copies passthrough verbatim, and resolves multi-package API modules & per-package GitHub links', async (t) => {
  const repo = createRepo('typebook-unified-')
  const out = path.join(repo.base, 'site')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'multi-pkg-fixture', type: 'module' }))
  repo.write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', noEmit: true },
      include: ['packages'],
    }),
  )
  repo.write(
    'documentation/typebook.json',
    JSON.stringify({
      name: 'Unified Studio',
      typedoc: 'typedoc.json',
      githubRepository: 'org/site',
      githubRepositories: {
        'packages/layout': 'org/layout-kit',
      },
      sections: [
        { id: 'manifesto', label: 'Manifesto', href: '/manifesto/' },
        { id: 'lab', label: 'Lab', href: '/labs/stage/index.html' },
        { id: 'api', label: 'API', href: '/modules/color.html', icon: 'api', match: ['modules/', 'functions/', 'interfaces/', 'classes/', 'types/', 'enums/', 'variables/'] },
        { id: 'files', label: 'Files', href: '/files/index.html', icon: 'source' },
      ],
      stylesheets: ['assets/site.css'],
      scripts: ['assets/site.js'],
      environmentControl: 'assets/site-env.js',
      passthrough: [{ from: 'rig-dist', to: 'labs/rig' }],
      entries: [
        { module: 'color', file: '../packages/color/src/index.ts', title: 'Color Engine', githubRepository: 'org/color-kit' },
        { module: 'layout', file: '../packages/layout/src/index.ts', title: 'Layout Core' },
        { module: 'layout/more', file: '../packages/layout/src/more.ts', title: 'Layout More' },
      ],
    }),
  )
  repo.write(
    'documentation/typedoc.json',
    JSON.stringify({
      tsconfig: '../tsconfig.json',
      readme: '../README.md',
      projectDocuments: ['../docs/manifesto.md', '../docs/lab.md', '../docs/bare.md'],
      entryPoints: [],
    }),
  )
  repo.write('README.md', '# Unified Home\n\nRead the [Manifesto](docs/manifesto.md), visit the [Lab](docs/lab.md), or open the [Hardware Rig](/labs/rig/).\n')
  repo.write(
    'docs/manifesto.md',
    [
      '---',
      'layout: editorial',
      'permalink: /manifesto/index.html',
      'section: manifesto',
      'scripts:',
      '  - ../assets/manifesto.js',
      'stylesheets:',
      '  - ../assets/manifesto.css',
      'environmentControl: ../assets/env-control.js',
      '---',
      '# Founding Manifesto',
      '',
      'Editorial conviction prose with a [Rig link](/labs/rig/index.html) and [Color API](source:packages/color/src/index.ts).',
      '',
      '<div class="specimen-wide">Wide specimen</div>',
    ].join('\n'),
  )
  repo.write(
    'docs/lab.md',
    [
      '---',
      'layout: lab',
      'permalink: /labs/stage/',
      'environmentControl: false',
      '---',
      '# Interactive Stage',
      '',
      'Full-bleed interactive workbench.',
    ].join('\n'),
  )
  repo.write(
    'docs/bare.md',
    [
      '---',
      'layout: chromeless',
      'permalink: /bare/index.html',
      'scripts:',
      '  - ../assets/bare.js',
      '---',
      '# Bare Document',
    ].join('\n'),
  )
  repo.write('assets/site.css', '@import "./site-tokens.css";\n@layer axm.site.editorial { body { --site-loaded: 1; } }\n')
  repo.write('assets/site-tokens.css', '@layer axm.site.editorial { :root { --site-token: 1; } }\n')
  repo.write('assets/site.js', 'export const siteReady = true\n')
  repo.write('assets/site-env.js', 'export default function mount(slot) { slot.textContent = "site-env" }\n')
  repo.write('assets/manifesto.css', '@layer axm.site.editorial { .specimen-wide { outline: 1px solid currentColor; } }\n')
  repo.write('assets/manifesto.js', "import { helperValue } from './manifesto-chunk.js'\nwindow.__manifesto = helperValue\n")
  repo.write('assets/manifesto-chunk.js', 'export const helperValue = 42\n')
  repo.write('assets/env-control.js', "import { label } from './env-label.js'\nexport default function mount(slot) { slot.textContent = label }\n")
  repo.write('assets/env-label.js', 'export const label = "Atmosphere"\n')
  repo.write('assets/bare.js', 'window.__bare = true\n')

  repo.write('rig-dist/index.html', '<!doctype html><html><head><title>Standalone Rig</title><script type="module" src="./rig.js"></script></head><body><main id="rig-root">Isolated Rig</main></body></html>\n')
  repo.write('rig-dist/rig.js', 'document.getElementById("rig-root").dataset.ready = "true"\n')

  repo.write('packages/color/src/index.ts', '/** Solves a color ramp. */\nexport function solve(hue: number): number { return hue }\n')
  repo.write('packages/layout/src/index.ts', '/** Measures a layout container. */\nexport function measure(width: number): number { return width }\n')
  repo.write('packages/layout/src/more.ts', '/** Overflow helper for nested modules. */\nexport function overflow(count: number): boolean { return count > 0 }\n')

  const reader = await openReader({ root: repo.root, revision: 'deadbeef' })
  t.after(() => reader.site.close())

  // 1. Multi-package API modules never collide and preserve titles & nested module paths.
  const colorMod = await reader.site.document('modules/color.html')
  const layoutMod = await reader.site.document('modules/layout.html')
  const moreMod = await reader.site.document('modules/layout/more.html')
  assert.equal(colorMod?.status, 200)
  assert.equal(layoutMod?.status, 200)
  assert.equal(moreMod?.status, 200)
  assert.match(colorMod!.html, /<h1>Color Engine<\/h1>/)
  assert.match(layoutMod!.html, /<h1>Layout Core<\/h1>/)
  assert.match(moreMod!.html, /<h1>Layout More<\/h1>/)
  assert.match(moreMod!.html, /data-doc-section="api"[^>]*aria-current="page" data-current/)

  // Nested module declaration has CSS-safe anchor id and per-package GitHub source link.
  const colorDecl = await reader.site.document('functions/color.solve.html')
  const moreDecl = await reader.site.document('functions/layout/more.overflow.html')
  assert.equal(colorDecl?.status, 200)
  assert.equal(moreDecl?.status, 200)
  assert.match(colorDecl!.html, /href="https:\/\/github\.com\/org\/color-kit\/blob\/deadbeef\/packages\/color\/src\/index\.ts#L2"/)
  assert.match(moreDecl!.html, /id="layout-more-overflow"/)
  assert.match(moreDecl!.html, /href="https:\/\/github\.com\/org\/layout-kit\/blob\/deadbeef\/packages\/layout\/src\/more\.ts#L2"/)

  // Files pages resolve per-package GitHub repositories and fall back to site-wide githubRepository.
  const colorFile = (await reader.site.page('files/packages/color/src/index.ts.html')).value
  const layoutFile = (await reader.site.page('files/packages/layout/src/more.ts.html')).value
  const rootReadme = (await reader.site.page('files/README.md.html')).value
  assert.ok(colorFile?.kind === 'page' && layoutFile?.kind === 'page' && rootReadme?.kind === 'page')
  assert.match(colorFile.main, /https:\/\/github\.com\/org\/color-kit\/blob\/deadbeef\/packages\/color\/src\/index\.ts/)
  assert.match(layoutFile.main, /https:\/\/github\.com\/org\/layout-kit\/blob\/deadbeef\/packages\/layout\/src\/more\.ts/)
  assert.match(rootReadme.main, /https:\/\/github\.com\/org\/site\/blob\/deadbeef\/README\.md/)

  // 2. Permalinked pages are published, linked, and indexed in Search.
  const manifesto = await reader.site.document('manifesto/index.html')
  assert.equal(manifesto?.status, 200)
  assert.match(manifesto!.html, /data-layout="editorial"/)
  assert.match(manifesto!.html, /data-doc-section="manifesto"[^>]*aria-current="page" data-current/)
  assert.match(manifesto!.html, /data-environment-control="\.\.\/_media\/assets\/env-control\.js"/)
  assert.match(manifesto!.html, /src="\.\.\/_media\/assets\/manifesto\.js"/)
  assert.match(manifesto!.html, /href="\.\.\/labs\/rig\/index\.html"/)

  const home = await reader.site.document('index.html')
  assert.equal(home?.status, 200)
  assert.match(home!.html, /href="manifesto\/index\.html"/, 'relative Markdown link resolves to permalink')
  assert.match(home!.html, /href="labs\/stage\/index\.html"/)
  assert.match(home!.html, /data-environment-control="_media\/assets\/site-env\.js"/, 'inherits site-wide environmentControl')

  const lab = await reader.site.document('labs/stage/index.html')
  assert.equal(lab?.status, 200)
  assert.match(lab!.html, /data-layout="lab"/)
  assert.doesNotMatch(lab!.html, /data-environment-control/, 'frontmatter environmentControl: false suppresses site default')

  const bare = await reader.site.document('bare/index.html')
  assert.equal(bare?.status, 200)
  assert.doesNotMatch(bare!.html, /reader\.css/)
  assert.doesNotMatch(bare!.html, /site\.css/, 'chromeless omits site-wide defaults')
  assert.match(bare!.html, /src="\.\.\/_media\/assets\/bare\.js"/)

  // Search catalog indexes permalinked pages at their canonical URL.
  const catalog = await reader.site.caches.search.read('', new Reads())
  assert.ok(catalog.records.some((record) => record.kind === 'guide' && record.destination.url === 'manifesto/index.html'))

  // Dev server staticAnswer serves passthrough files verbatim.
  const rigAnswer = await reader.staticAnswer('labs/rig/index.html')
  assert.ok(rigAnswer && rigAnswer.status === 200 && 'file' in rigAnswer)
  assert.equal(rigAnswer.type, 'text/html; charset=utf-8')

  // 3. Full static build copies passthrough verbatim, crawls _media JS/CSS relative imports, and reports zero missing links.
  const report = await buildSite({ root: repo.root, out, revision: 'deadbeef' })
  assert.deepEqual(report.missing, [])
  assert.equal(existsSync(path.join(out, 'manifesto/index.html')), true)
  assert.equal(existsSync(path.join(out, 'labs/stage/index.html')), true)
  assert.equal(existsSync(path.join(out, 'bare/index.html')), true)
  assert.equal(existsSync(path.join(out, 'modules/color.html')), true)
  assert.equal(existsSync(path.join(out, 'modules/layout/more.html')), true)
  assert.equal(existsSync(path.join(out, 'functions/layout/more.overflow.html')), true)
  assert.equal(existsSync(path.join(out, '_media/assets/site-tokens.css')), true, 'crawled CSS @import from _media')
  assert.equal(existsSync(path.join(out, '_media/assets/manifesto-chunk.js')), true, 'crawled JS relative import from _media')
  assert.equal(existsSync(path.join(out, '_media/assets/env-control.js')), true, 'crawled data-environment-control module')
  assert.equal(existsSync(path.join(out, '_media/assets/env-label.js')), true, 'crawled relative import inside environmentControl module')
  assert.equal(existsSync(path.join(out, 'labs/rig/index.html')), true, 'copied passthrough HTML verbatim')
  assert.equal(existsSync(path.join(out, 'labs/rig/rig.js')), true, 'copied passthrough JS verbatim')
  const builtRig = readFileSync(path.join(out, 'labs/rig/index.html'), 'utf8')
  assert.equal(builtRig, readFileSync(path.join(repo.root, 'rig-dist/index.html'), 'utf8'), 'passthrough file is byte-for-byte identical')
  assert.doesNotMatch(builtRig, /reader\.js|reader\.css|surface-page/)
})

test('typedoc.json object entryPoints work, duplicate API modules throw clearly, and githubRepositories resolves longest prefix', () => {
  const repo = createRepo('typebook-entries-')
  try {
    repo.write('documentation/typebook.json', JSON.stringify({
      name: 'Entries',
      githubRepository: 'org/root',
      githubRepositories: {
        'packages': 'org/mono',
        'packages/color': 'org/color',
      },
    }))
    repo.write('documentation/typedoc.json', JSON.stringify({
      entryPoints: [
        { module: 'color', file: '../packages/color/src/index.ts', title: 'Color' },
        { module: 'layout', file: '../packages/layout/src/index.ts', githubRepository: 'org/layout' },
      ],
    }))
    const config = readConfiguration(new SourceTree(repo.root), new Reads())
    assert.deepEqual(config.entries, [
      { module: 'color', file: 'packages/color/src/index.ts', title: 'Color' },
      { module: 'layout', file: 'packages/layout/src/index.ts', githubRepository: 'org/layout' },
    ])
    assert.equal(resolveGithubRepository(config, 'packages/color/src/index.ts'), 'org/color')
    assert.equal(resolveGithubRepository(config, 'packages/layout/src/index.ts'), 'org/layout')
    assert.equal(resolveGithubRepository(config, 'packages/layout/src/helper.ts'), 'org/layout')
    assert.equal(resolveGithubRepository(config, 'packages/other/src/a.ts'), 'org/mono')
    assert.equal(resolveGithubRepository(config, 'README.md'), 'org/root')

    // Duplicate bare index.ts entryPoints fail with a clear collision error.
    repo.write('documentation/typedoc.json', JSON.stringify({
      entryPoints: ['../packages/color/src/index.ts', '../packages/layout/src/index.ts'],
    }))
    assert.throws(
      () => readConfiguration(new SourceTree(repo.root), new Reads()),
      /duplicate API module "index"/,
    )
  } finally {
    repo.cleanup()
  }
})

test('guide permalinks reject collisions with API modules and publish non-colliding routes under modules/ and declaration prefixes', async (t) => {
  const repo = createRepo('typebook-permalink-families-')
  t.after(repo.cleanup)

  repo.write('package.json', JSON.stringify({ name: 'permalink-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, skipLibCheck: true, types: [] },
    include: ['src/**/*.ts'],
  }))
  repo.write('src/core.ts', 'export interface CoreToken { readonly id: string }\n')
  repo.write('README.md', '# Permalink Fixture\n')
  repo.write('docs/modules-guide.md', '---\ntitle: Modules Overview\npermalink: /modules/overview.html\n---\n\n# Modules Overview\n\nGuide under modules prefix.\n')
  repo.write('docs/types-guide.md', '---\ntitle: Type Conventions\npermalink: /types/conventions.html\n---\n\n# Type Conventions\n\nGuide under types prefix.\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Permalink Fixture',
    sections: [
      { id: 'api', label: 'API reference', href: 'index.html' },
      { id: 'files', label: 'Files', href: 'files/index.html' },
    ],
    entries: [{ module: 'core', file: '../src/core.ts', title: 'Core' }],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    projectDocuments: ['../docs/modules-guide.md', '../docs/types-guide.md'],
  }))

  const out = path.join(repo.root, '.docs-site')
  const report = await buildSite({ root: repo.root, out, fixedSources: true })
  assert.deepEqual(report.missing, [])
  assert.equal(existsSync(path.join(out, 'modules/core.html')), true)
  assert.equal(existsSync(path.join(out, 'modules/overview.html')), true)
  assert.equal(existsSync(path.join(out, 'types/conventions.html')), true)
  assert.match(readFileSync(path.join(out, 'modules/overview.html'), 'utf8'), /Guide under modules prefix/)
  assert.match(readFileSync(path.join(out, 'types/conventions.html'), 'utf8'), /Guide under types prefix/)

  // A guide permalink colliding with a configured API module URL must fail loudly instead of replacing it.
  repo.write('docs/modules-guide.md', '---\ntitle: Hijack Core\npermalink: /modules/core.html\n---\n\n# Hijack\n')
  const tree = new SourceTree(repo.root)
  const { guideCatalog } = await import('../src/guide-catalog.ts')
  assert.throws(
    () => guideCatalog(tree, readConfiguration(tree, new Reads()), new Reads()),
    /Duplicate published page URL "modules\/core\.html" claimed by API module core/,
  )
})

test('frontmatter documentTitle, description, and canonical render in head, and dist build stages under dot-directory without OOM', async (t) => {
  const repo = createRepo('typebook-head-meta-')
  t.after(repo.cleanup)

  repo.write('package.json', JSON.stringify({ name: 'meta-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, skipLibCheck: true, types: [] },
    include: ['src/**/*.ts'],
  }))
  repo.write('src/index.ts', 'export const ok = true\n')
  repo.write(
    'docs/home.md',
    [
      '---',
      'documentTitle: "Axiomatic — Design from relationships"',
      'description: "Relationship-first design primitives."',
      'canonical: "https://axioms.design/"',
      'layout: editorial',
      '---',
      '',
      '# Axiomatic',
      '',
      '<a href="/manifesto/index.html">Manifesto</a>',
    ].join('\n'),
  )
  repo.write(
    'docs/manifesto.md',
    [
      '---',
      'title: Manifesto',
      'permalink: /manifesto/index.html',
      'layout: editorial',
      'description: "Building on portable semantics."',
      'canonical: "https://axioms.design/manifesto/"',
      '---',
      '',
      '# Manifesto',
    ].join('\n'),
  )
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Axiomatic',
    sections: [
      { id: 'manifesto', label: 'Manifesto', href: 'manifesto/index.html' },
      { id: 'api', label: 'API', href: 'modules/core.html' },
    ],
    entries: [{ module: 'core', file: '../src/index.ts', title: 'Core' }],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../docs/home.md',
    projectDocuments: ['../docs/manifesto.md'],
  }))

  // Build directly into an unignored `dist/` directory inside the repo.
  const out = path.join(repo.root, 'dist')
  const report = await buildSite({ root: repo.root, out, fixedSources: true })
  assert.equal(report.attempts, 1)
  assert.deepEqual(report.missing, [])

  const homeHtml = readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.match(homeHtml, /<title>Axiomatic — Design from relationships<\/title>/)
  assert.match(homeHtml, /<meta name="description" content="Relationship-first design primitives\.">/)
  assert.match(homeHtml, /<link rel="canonical" href="https:\/\/axioms\.design\/">/)
  assert.match(homeHtml, /href="manifesto\/index\.html" data-destination="site"/)

  const manifestoHtml = readFileSync(path.join(out, 'manifesto/index.html'), 'utf8')
  assert.match(manifestoHtml, /<title>Manifesto \| Axiomatic<\/title>/)
  assert.match(manifestoHtml, /<meta name="description" content="Building on portable semantics\.">/)
  assert.match(manifestoHtml, /<link rel="canonical" href="https:\/\/axioms\.design\/manifesto\/">/)
})
