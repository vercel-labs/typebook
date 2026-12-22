import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Reads } from '../src/answers.ts'
import { buildSite, readBuildManifest, sourcesSinceBuild } from '../src/build.ts'
import { readConfiguration } from '../src/configuration.ts'
import { bundleAssets, openReader, startDevelopmentReader } from '../src/development-reader.ts'
import { guideCatalog } from '../src/guide-catalog.ts'
import { raw } from '../src/html.ts'
import { rewriteHtmlFragmentUrls } from '../src/html-fragment.ts'
import { answerQuery } from '../src/reader-answers.ts'
import { parseUpdateAnswer, parseUpdateRequest } from '../src/reader-protocol.ts'
import { renderShell } from '../src/render/shell.ts'
import { SourceTree } from '../src/sources.ts'
import { writeVercelOutput, type VercelRedirect } from '../src/vercel-output.ts'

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

test('stage layout renders full-bleed stage-content with masthead and zero prose/sidebar chrome', async () => {
  const document = renderShell({
    url: 'index.html',
    section: 'home',
    sections: [
      { id: 'home', label: 'Home', href: 'index.html' },
      { id: 'api', label: 'API reference', href: 'api/index.html', icon: 'api', match: ['api/', 'modules/'] },
    ],
    layout: 'stage',
    scripts: ['_client/site/hero.js'],
    stylesheets: ['_client/site/hero.css'],
    branding: { name: 'Cut Studio', logo: undefined, favicon: undefined },
    parts: {
      title: 'Cut Studio',
      documentTitle: 'Cut Studio — Reproducible Demos',
      description: 'Interactive showcase',
      main: raw('<section class="hero" data-reader-ignore-shortcuts><canvas id="stage"></canvas></section>'),
      navigation: raw(''),
      outline: raw(''),
    },
    context: JSON.stringify({ page: 'index.html', visible: 'v1', inspection: 'none', client: 'c1' }),
  })
  assert.match(document, /<header class="site-header">/)
  assert.match(document, /<nav class="site-sections"/)
  assert.match(document, /id="theme-menu"/)
  assert.match(document, /data-reader-search/)
  assert.match(document, /<div class="page-layout" data-layout="stage" data-section="home">/)
  assert.match(document, /<main class="stage-content" id="content" tabindex="-1" data-reader-part="main">/)
  assert.doesNotMatch(document, /data-axm="Shell"/)
  assert.doesNotMatch(document, /id="site-menu"/)
  assert.doesNotMatch(document, /id="page-menu"/)
  assert.doesNotMatch(document, /class="prose"/)
  assert.doesNotMatch(document, /class="page-title"/)
  assert.match(document, /<link rel="stylesheet" href="_client\/site\/hero\.css">/)
  assert.match(document, /<script type="module" src="_client\/site\/hero\.js"><\/script>/)

  const assets = await bundleAssets({ sourcemap: false })
  const css = assets.get('reader.css')?.body as string
  assert.match(css, /\.page-layout\[data-layout='stage'\]/)
  assert.match(css, /\.stage-content\s*\{/)
})

test('rewriteHtmlFragmentUrls rewrites root-relative, source-relative, srcset, poster, and template URLs subpath-safely', () => {
  const input = [
    '<section>',
    '  <a href="/api/?tab=types#top">API</a>',
    '  <a href="/demo/">Demo</a>',
    '  <a href="https://example.com/docs">Ext</a>',
    '  <a href="#local">Hash</a>',
    '  <img src="./hero.png" srcset="./hero-1x.png 1x, /data/hero-2x.png 2x">',
    '  <video poster="./poster.jpg" src="../media/clip.mp4"></video>',
    '  <div data-environment-control="_client/site/env.js"></div>',
    '  <template><a href="/data/trace.jsonl">Trace</a><img src="./nested.svg"></template>',
    '</section>',
  ].join('\n')

  const rewritten = rewriteHtmlFragmentUrls(input, {
    pageUrl: 'demo/index.html',
    sourceFile: 'site/pages/demo.html',
    passthroughPrefixes: ['data'],
    publishedUrls: new Set(['index.html', 'api/index.html', 'demo/index.html']),
  })
  assert.match(rewritten, /href="\.\.\/api\/index\.html\?tab=types#top"/)
  assert.match(rewritten, /href="index\.html"/)
  assert.match(rewritten, /href="https:\/\/example\.com\/docs"/)
  assert.match(rewritten, /href="#local"/)
  assert.match(rewritten, /src="\.\.\/_media\/site\/pages\/hero\.png"/)
  assert.match(rewritten, /srcset="\.\.\/_media\/site\/pages\/hero-1x\.png 1x, \.\.\/data\/hero-2x\.png 2x"/)
  assert.match(rewritten, /poster="\.\.\/_media\/site\/pages\/poster\.jpg"/)
  assert.match(rewritten, /src="\.\.\/_media\/site\/media\/clip\.mp4"/)
  assert.match(rewritten, /data-environment-control="\.\.\/_client\/site\/env\.js"/)
  assert.match(rewritten, /<template><a href="\.\.\/data\/trace\.jsonl">Trace<\/a><img src="\.\.\/_media\/site\/pages\/nested\.svg"><\/template>/)
})

test('pages[] supports custom HTML and Markdown pages, relocates API home to /api/index.html, bundles _client/* with ?raw/?url/CSS, invalidates on edit with reload, and isolates query.func', async (t) => {
  const repo = createRepo('typebook-interactive-')
  const out = path.join(repo.base, 'site')
  const vercelOut = path.join(repo.base, 'vercel-output')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'interactive-fixture', type: 'module' }))
  repo.write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', noEmit: true, types: [] },
      include: ['src'],
    }),
  )
  repo.write('src/index.ts', '/** Documented API function. */\nexport function renderCut(id: string): string { return id }\n')
  repo.write('README.md', '# API Overview\n\nWelcome to the API reference.\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Interactive Studio',
    typedoc: 'typedoc.json',
    onboarding: 'onboarding.json',
    passthrough: [{ from: 'public-data', to: 'data' }],
    client: { splitting: true },
    pages: [
      {
        route: '/',
        source: 'site/landing.html',
        documentTitle: 'Interactive Studio — Live Stage',
        description: 'Custom interactive landing page',
        scripts: ['site/hero.ts'],
        stylesheets: ['site/landing.css'],
      },
      {
        route: '/playground/',
        source: 'site/playground.md',
        layout: 'stage',
        title: 'Playground',
        scripts: ['site/playground.ts'],
      },
    ],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))
  repo.write('documentation/onboarding.json', JSON.stringify({
    pages: [{ id: 'index', title: 'Quick Start' }],
    returnLabel: 'API reference',
  }))
  repo.write('onboarding/index.md', '# Quick Start\n\nFirst chapter.\n')
  repo.write(
    'site/landing.html',
    [
      '<section class="landing-stage" data-reader-ignore-shortcuts>',
      '  <h1>Interactive Studio</h1>',
      '  <a href="/api/">Read API</a>',
      '  <a href="/playground/">Try Playground</a>',
      '  <a href="/data/events.jsonl">Events</a>',
      '  <img src="./badge.svg" alt="Badge">',
      '</section>',
    ].join('\n'),
  )
  repo.write('site/badge.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>\n')
  repo.write('site/playground.md', '# Playground\n\nRun interactive scenes.\n')
  repo.write('site/shared.ts', 'export const sharedBanner = "SHARED_TOKEN_V1"\nexport function formatBanner(name: string): string { return `${sharedBanner}:${name}` }\n')
  repo.write('site/note.txt', 'RAW_TEXT_PAYLOAD_123\n')
  repo.write('site/icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>\n')
  repo.write('.gitignore', '.generated/\n')
  repo.write('.generated/client-only.ts', 'export const generatedTag = "CLIENT_ONLY_V1"\n')
  repo.write('site/hero-companion.css', '@layer axm.site.stage { .landing-stage { display: grid; } }\n')
  repo.write('site/landing.css', '@layer axm.site.page { .landing-stage h1 { letter-spacing: -0.02em; } }\n')
  repo.write(
    'site/hero.ts',
    [
      "import './hero-companion.css'",
      "import rawNote from './note.txt?raw'",
      "import iconUrl from './icon.svg?url'",
      "import { formatBanner } from './shared.ts'",
      "import { generatedTag } from '../.generated/client-only.ts'",
      'console.log(formatBanner("hero"), rawNote, iconUrl, generatedTag)',
    ].join('\n'),
  )
  repo.write(
    'site/playground.ts',
    [
      "import { formatBanner } from './shared.ts'",
      'console.log(formatBanner("playground"))',
    ].join('\n'),
  )
  repo.write('public-data/events.jsonl', '{"step":1}\n{"step":2}\n')

  const reader = await openReader({ root: repo.root })
  t.after(() => reader.site.close())

  // 1. Custom `/` claims index.html; API overview relocates to api/index.html.
  const landing = await reader.site.document('index.html')
  assert.equal(landing?.status, 200)
  assert.match(landing!.html, /<title>Interactive Studio — Live Stage<\/title>/)
  assert.match(landing!.html, /data-layout="stage"/)
  assert.match(landing!.html, /href="api\/index\.html">Read API<\/a>/)
  assert.match(landing!.html, /href="playground\/index\.html">Try Playground<\/a>/)
  assert.match(landing!.html, /href="data\/events\.jsonl">Events<\/a>/)
  assert.match(landing!.html, /src="_media\/site\/badge\.svg"/)
  assert.match(landing!.html, /<script type="module" src="_client\/site\/hero\.js"><\/script>/)
  assert.match(landing!.html, /<link rel="stylesheet" href="_client\/site\/landing\.css">/)
  assert.match(landing!.html, /<link rel="stylesheet" href="_client\/site\/hero\.bundle\.css">/, 'auto-injects companion CSS emitted from TS import')
  // Default nav points API section at api/index.html.
  assert.match(landing!.html, /data-doc-section="api" href="api\/index\.html"/)

  const apiHome = await reader.site.document('api/index.html')
  assert.equal(apiHome?.status, 200)
  assert.match(apiHome!.html, /Welcome to the API reference\./)
  assert.match(apiHome!.html, /data-doc-section="api" href="index\.html" aria-current="page" data-current/)

  const searchPage = await reader.site.document('search.html')
  assert.equal(searchPage?.status, 200)
  assert.match(searchPage!.html, /Browse the <a href="api\/index\.html">API reference<\/a>/)

  const chapter = await reader.site.document('getting-started/index.html')
  assert.equal(chapter?.status, 200)
  assert.match(chapter!.html, /href="\.\.\/api\/index\.html"/)

  // 2. Dev staticAnswer serves bundled JS, companion CSS, standalone CSS, ?url asset, and .jsonl MIME type.
  const heroJs = await reader.staticAnswer('_client/site/hero.js')
  assert.ok(heroJs && heroJs.status === 200 && 'body' in heroJs)
  assert.equal(heroJs.type, 'text/javascript; charset=utf-8')
  const heroText = Buffer.from(heroJs.body).toString('utf8')
  assert.match(heroText, /SHARED_TOKEN_V1/)
  assert.match(heroText, /RAW_TEXT_PAYLOAD_123/)
  assert.match(heroText, /_assets\/icon-[a-f0-9]{10}\.svg/)
  assert.match(heroText, /sourceMappingURL=data:application\/json;base64,/, 'dev bundles include inline sourcemaps')

  const assetMatch = /(_assets\/icon-[a-f0-9]{10}\.svg)/.exec(heroText)
  assert.ok(assetMatch, 'emits hashed ?url asset route')
  const iconAsset = await reader.staticAnswer(`_client/${assetMatch[1]}`)
  assert.ok(iconAsset && iconAsset.status === 200 && 'body' in iconAsset)
  assert.equal(iconAsset.type, 'image/svg+xml')
  assert.match(Buffer.from(iconAsset.body).toString('utf8'), /<rect width="8" height="8"/)

  const companionCss = await reader.staticAnswer('_client/site/hero.bundle.css')
  assert.ok(companionCss && companionCss.status === 200 && 'body' in companionCss)
  assert.equal(companionCss.type, 'text/css; charset=utf-8')
  assert.match(Buffer.from(companionCss.body).toString('utf8'), /\.landing-stage\s*\{\s*display:\s*grid;/)

  const jsonl = await reader.staticAnswer('data/events.jsonl')
  assert.ok(jsonl && jsonl.status === 200 && 'file' in jsonl)
  assert.equal(jsonl.type, 'application/x-ndjson; charset=utf-8')

  // 3. Editing a transitive TS dependency invalidates the bundle and returns { status: 'reload' }.
  const contextMatch = /<meta name="reader-context" content="([^"]+)">/.exec(landing!.html)
  assert.ok(contextMatch)
  const initialContext = JSON.parse(contextMatch[1]!.replaceAll('&quot;', '"')) as {
    page: string
    visible: string
    inspection: string
    client?: string
  }
  assert.ok(typeof initialContext.client === 'string' && initialContext.client.length > 0)

  const currentUpdate = await answerQuery(
    reader.site,
    reader.tree,
    'update',
    new URL('http://reader/_reader/update'),
    'POST',
    async () => JSON.stringify({ ...initialContext, declarations: [] }),
  )
  assert.equal(currentUpdate.status, 200)
  assert.deepEqual(currentUpdate.value, { status: 'current' })

  repo.write('site/shared.ts', 'export const sharedBanner = "SHARED_TOKEN_V2"\nexport function formatBanner(name: string): string { return `${sharedBanner}:${name}` }\n')
  reader.tree.refresh([path.join(repo.root, 'site/shared.ts')])

  const updatedJs = await reader.staticAnswer('_client/site/hero.js')
  assert.ok(updatedJs && updatedJs.status === 200 && 'body' in updatedJs)
  assert.match(Buffer.from(updatedJs.body).toString('utf8'), /SHARED_TOKEN_V2/)

  const reloadUpdate = await answerQuery(
    reader.site,
    reader.tree,
    'update',
    new URL('http://reader/_reader/update'),
    'POST',
    async () => JSON.stringify({ ...initialContext, declarations: [] }),
  )
  assert.equal(reloadUpdate.status, 200)
  assert.deepEqual(parseUpdateAnswer(reloadUpdate.value), { status: 'reload' })

  // 4. Static build with client.splitting: true emits shared chunks, minified bundles without inline sourcemaps, and zero missing links.
  const report = await buildSite({ root: repo.root, out, fixedSources: true })
  assert.deepEqual(report.missing, [])
  assert.equal(existsSync(path.join(out, 'index.html')), true)
  assert.equal(existsSync(path.join(out, 'api/index.html')), true)
  assert.equal(existsSync(path.join(out, 'playground/index.html')), true)
  assert.equal(existsSync(path.join(out, '_client/site/hero.js')), true)
  assert.equal(existsSync(path.join(out, '_client/site/hero.bundle.css')), true)
  assert.equal(existsSync(path.join(out, '_client/site/landing.css')), true)
  assert.equal(existsSync(path.join(out, '_client/site/playground.js')), true)
  assert.equal(existsSync(path.join(out, `_client/${assetMatch[1]}`)), true)

  const chunkFiles = Object.keys(report.manifest.files).filter((route) => route.startsWith('_client/chunks/'))
  assert.ok(chunkFiles.length >= 1, 'client.splitting emits shared ESM chunks under _client/chunks/')
  const builtHeroJs = readFileSync(path.join(out, '_client/site/hero.js'), 'utf8')
  assert.doesNotMatch(builtHeroJs, /sourceMappingURL=data:/, 'production build omits inline sourcemaps')

  // 5. Manifest tracks clientFiles separately from files, so serve detects edits while query.func excludes client-only files & esbuild.
  const manifest = await readBuildManifest(out)
  assert.ok(manifest.sources.clientFiles && Object.hasOwn(manifest.sources.clientFiles, 'site/shared.ts'))
  assert.ok(Object.hasOwn(manifest.sources.clientFiles, '.generated/client-only.ts'))
  assert.equal(Object.hasOwn(manifest.sources.files, '.generated/client-only.ts'), false, 'client-only files stay out of manifest.sources.files')
  assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(repo.root)), [])
  repo.write('.generated/client-only.ts', 'export const generatedTag = "CLIENT_ONLY_V2"\n')
  assert.ok(sourcesSinceBuild(manifest, new SourceTree(repo.root)).includes('.generated/client-only.ts'))

  // Restore and verify Vercel static-only output + manifest isolation (query.func reads only manifest.sources.files, published, and compiler closure).
  repo.write('.generated/client-only.ts', 'export const generatedTag = "CLIENT_ONLY_V1"\n')
  assert.equal(manifest.sources.published.includes('.generated/client-only.ts'), false, 'client-only file is not in published inventory')
  const vercelReport = await writeVercelOutput({ site: out, out: vercelOut, staticOnly: true })
  assert.ok(vercelReport.staticFiles > 0)
  assert.equal(existsSync(path.join(vercelOut, 'static/_client/site/hero.js')), true)
  assert.equal(existsSync(path.join(vercelOut, 'static/_client/site/hero.bundle.css')), true)
  assert.equal(existsSync(path.join(vercelOut, 'static/api/index.html')), true)
})

test('pages[] rejects route collisions with API modules, passthrough, and guide permalinks', () => {
  const repo = createRepo('typebook-pages-collisions-')
  try {
    repo.write('documentation/typedoc.json', JSON.stringify({ readme: '../README.md', entryPoints: ['../src/index.ts'] }))
    repo.write('README.md', '# Readme\n')
    repo.write('src/index.ts', 'export const x = 1\n')
    repo.write('site/a.html', '<div>A</div>')

    // Collision with passthrough.
    repo.write('documentation/typebook.json', JSON.stringify({
      passthrough: [{ from: 'rig', to: 'labs/rig' }],
      pages: [{ route: '/labs/rig/index.html', source: 'site/a.html' }],
    }))
    assert.throws(() => readConfiguration(new SourceTree(repo.root), new Reads()), /collides with passthrough/)

    // Duplicate routes in pages[].
    repo.write('documentation/typebook.json', JSON.stringify({
      pages: [
        { route: '/demo/', source: 'site/a.html' },
        { route: '/demo/index.html', source: 'site/a.html' },
      ],
    }))
    assert.throws(() => readConfiguration(new SourceTree(repo.root), new Reads()), /duplicate page route/)

    // Collision with API module route.
    repo.write('documentation/typebook.json', JSON.stringify({
      pages: [{ route: '/modules/index.html', source: 'site/a.html' }],
    }))
    const tree = new SourceTree(repo.root)
    assert.throws(
      () => guideCatalog(tree, readConfiguration(tree, new Reads()), new Reads()),
      /Duplicate published page URL "modules\/index\.html" claimed by API module index/,
    )
  } finally {
    repo.cleanup()
  }
})

test('startDevelopmentReader honors vercel.json-style redirects before static routes and serves .jsonl with ndjson MIME', async (t) => {
  const repo = createRepo('typebook-dev-redirects-')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'redirect-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export const ok = true\n')
  repo.write('README.md', '# Redirects\n')
  repo.write('data/stream.jsonl', '{"ok":true}\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Redirects',
    passthrough: [{ from: 'data', to: 'data' }],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))

  const redirects: readonly VercelRedirect[] = [
    { source: '/old/:slug', destination: '/new/:slug', permanent: true },
    { source: '/docs/:path*', destination: '/guide/:path*', statusCode: 302 },
    {
      source: '/beta',
      destination: '/beta-preview',
      permanent: false,
      has: [{ type: 'query', key: 'preview', value: '1' }],
    },
  ]

  const dev = await startDevelopmentReader({ root: repo.root, host: '127.0.0.1', port: 0, redirects })
  t.after(() => dev.close())
  const address = dev.server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`

  const r1 = await fetch(`${base}/old/alpha?ref=1`, { redirect: 'manual' })
  assert.equal(r1.status, 308)
  assert.equal(r1.headers.get('location'), '/new/alpha?ref=1')

  const r2 = await fetch(`${base}/docs/a/b`, { redirect: 'manual' })
  assert.equal(r2.status, 302)
  assert.equal(r2.headers.get('location'), '/guide/a/b')

  const r3Match = await fetch(`${base}/beta?preview=1`, { redirect: 'manual' })
  assert.equal(r3Match.status, 307)
  assert.equal(r3Match.headers.get('location'), '/beta-preview?preview=1')

  const r3Miss = await fetch(`${base}/beta?preview=0`, { redirect: 'manual' })
  assert.equal(r3Miss.status, 404)

  const jsonlRes = await fetch(`${base}/data/stream.jsonl`)
  assert.equal(jsonlRes.status, 200)
  assert.equal(jsonlRes.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(await jsonlRes.text(), '{"ok":true}\n')
})

test('reader protocol parses client context field and reload answer, and bundled reader.js exposes window.typebook and yields on data-reader-ignore-shortcuts', async () => {
  const req = parseUpdateRequest({ page: 'index.html', visible: 'v1', inspection: 'none', client: 'c1', declarations: [] })
  assert.equal(req.client, 'c1')
  assert.deepEqual(parseUpdateAnswer({ status: 'reload' }), { status: 'reload' })

  const assets = await bundleAssets({ sourcemap: false })
  const readerJs = assets.get('reader.js')?.body as string
  assert.match(readerJs, /window\.typebook\s*=/)
  assert.match(readerJs, /data-reader-ignore-shortcuts/)
  assert.match(readerJs, /defaultPrevented/)

  const liveUpdateJs = assets.get('live-update.js')?.body as string
  assert.match(liveUpdateJs, /status\s*===\s*["']reload["']/)
})

test('client bundler resolves ?inline CSS @imports, preserves root URLs, and tracks imported partials for invalidation', async (t) => {
  const repo = createRepo('typebook-inline-css-')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'inline-css-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export const ok = true\n')
  repo.write('README.md', '# Inline CSS\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Inline CSS',
    pages: [
      { route: '/', source: 'site/app.html', title: 'App', layout: 'stage', scripts: ['site/app.ts'] },
    ],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))
  repo.write('site/app.html', '<div id="host"></div>')
  repo.write('site/tokens.css', ':host { --ink: #ededed; }\n')
  repo.write('site/base.css', "@font-face { font-family: Geist; src: url('/geist.woff2') format('woff2'); }\n:host { color: var(--ink); }\n")
  repo.write('site/shadow.css', "@layer tokens, base;\n@import './tokens.css' layer(tokens);\n@import './base.css' layer(base);\n")
  repo.write('site/app.ts', "import shadowCss from './shadow.css?inline'\nconsole.log(shadowCss)\n")

  const outBase = mkdtempSync(path.join(tmpdir(), 'typebook-inline-out-'))
  t.after(() => rmSync(outBase, { recursive: true, force: true }))
  const out = path.join(outBase, 'site')
  const report = await buildSite({ root: repo.root, out })
  const builtJs = readFileSync(path.join(out, '_client/site/app.js'), 'utf8')
  assert.match(builtJs, /--ink:\s*#ededed/)
  assert.match(builtJs, /@layer tokens,base/)
  assert.match(builtJs, /url\(\/geist\.woff2\)|url\(['"]\/geist\.woff2['"]\)/)
  assert.equal(existsSync(path.join(out, '_client/site/app.bundle.css')), false, '?inline does not emit a document-level companion CSS file')

  const manifest = await readBuildManifest(out)
  assert.ok(manifest.sources.clientFiles && Object.hasOwn(manifest.sources.clientFiles, 'site/tokens.css'))
  assert.ok(Object.hasOwn(manifest.sources.clientFiles, 'site/base.css'))
  assert.ok(Object.hasOwn(manifest.sources.clientFiles, 'site/shadow.css'))
  assert.deepEqual(sourcesSinceBuild(manifest, new SourceTree(repo.root)), [])

  repo.write('site/tokens.css', ':host { --ink: #ffffff; }\n')
  assert.ok(sourcesSinceBuild(manifest, new SourceTree(repo.root)).includes('site/tokens.css'))
  assert.ok(report.pages > 0)
})

test('on-demand _client routes reject undeclared/ignored/hidden files and allow trusted frontmatter entries', async (t) => {
  const repo = createRepo('typebook-client-boundary-')
  t.after(() => repo.cleanup())

  repo.write('.gitignore', 'ignored/\n')
  repo.write('package.json', JSON.stringify({ name: 'boundary-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export const boundary = true\n')
  repo.write('README.md', '# Boundary\n')
  repo.write('docs/guide.md', '---\nscripts:\n  - ./frontmatter-widget.ts\n---\n# Guide\n\nBody.\n')
  repo.write('docs/frontmatter-widget.ts', 'export const fromFrontmatter = "trusted-frontmatter-script"\nconsole.log(fromFrontmatter)\n')
  repo.write('ignored/secret-config.ts', 'export const apiKey = "TOP_SECRET_IGNORED_TOKEN"\n')
  repo.write('ignored/secret.css', '.secret { content: "IGNORED_CSS_SECRET"; }\n')
  repo.write('.hidden-config.ts', 'export const hiddenSecret = "TOP_SECRET_HIDDEN_TOKEN"\n')
  repo.write('src/undeclared.ts', 'export const undeclared = "UNDECLARED_SOURCE_FILE"\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Boundary',
    pages: [
      { route: '/', source: 'site/home.html', title: 'Home', scripts: ['site/home.ts'] },
    ],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
    projectDocuments: ['../docs/guide.md'],
  }))
  repo.write('site/home.html', '<div id="home"></div>')
  repo.write('site/home.ts', 'console.log("declared-home-entry")\n')

  const started = await startDevelopmentReader({ root: repo.root, port: 0, host: '127.0.0.1' })
  t.after(() => started.close())
  const address = started.server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`

  // Declared page entry and guide frontmatter entry are served.
  const homeRes = await fetch(`${base}/_client/site/home.js`)
  assert.equal(homeRes.status, 200)
  assert.match(await homeRes.text(), /declared-home-entry/)

  const fmRes = await fetch(`${base}/_client/docs/frontmatter-widget.js`)
  assert.equal(fmRes.status, 200)
  assert.match(await fmRes.text(), /trusted-frontmatter-script/)

  // Undeclared, gitignored, and hidden JS/TS/CSS files must never be bundled or disclosed.
  for (const probe of [
    '/_client/ignored/secret-config.js',
    '/_client/ignored/secret.css',
    '/_client/.hidden-config.js',
    '/_client/src/undeclared.js',
  ]) {
    const res = await fetch(`${base}${probe}`)
    assert.equal(res.status, 404, `Expected 404 for undeclared client route ${probe}`)
    const body = await res.text()
    assert.doesNotMatch(body, /TOP_SECRET|IGNORED_CSS_SECRET|UNDECLARED_SOURCE_FILE/)
  }

  // Removing a frontmatter script withdraws its `_client/` route on the next revision.
  repo.write('docs/guide.md', '# Guide\n\nScript removed.\n')
  started.tree.refreshAll()
  const removedRes = await fetch(`${base}/_client/docs/frontmatter-widget.js`)
  assert.equal(removedRes.status, 404)
})

test('site-wide TypeScript script keeps API, search, and Files page updates current instead of reload-looping', async (t) => {
  const repo = createRepo('typebook-global-script-')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'global-script-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export function greet(name: string): string { return name }\n')
  repo.write('README.md', '# Global Script\n')
  repo.write('site/global.ts', 'console.log("global-v1")\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Global Script',
    scripts: ['../site/global.ts'],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))

  const started = await startDevelopmentReader({ root: repo.root, port: 0, host: '127.0.0.1' })
  t.after(() => started.close())
  const address = started.server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`

  const extractMeta = (html: string) => {
    const match = html.match(/<meta name="reader-context" content="([^"]+)"/)
    assert.ok(match?.[1], 'expected reader-context meta tag')
    return JSON.parse(match[1].replaceAll('&quot;', '"')) as {
      page: string
      visible: string
      inspection: string
      client?: string
    }
  }

  for (const route of ['modules/index.html', 'search.html', 'files/index.html']) {
    const docRes = await fetch(`${base}/${route}`)
    assert.equal(docRes.status, 200)
    const meta = extractMeta(await docRes.text())
    assert.ok(meta.client, `expected client fingerprint in meta for ${route}`)

    const updateRes = await fetch(`${base}/_reader/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...meta, declarations: [] }),
    })
    assert.equal(updateRes.status, 200)
    assert.deepEqual(await updateRes.json(), { status: 'current' }, `${route} must stay current without reload looping`)
  }

  // Editing the site-wide script invalidates the client fingerprint and requests a reload.
  const modMeta = extractMeta(await (await fetch(`${base}/modules/index.html`)).text())
  repo.write('site/global.ts', 'console.log("global-v2")\n')
  started.tree.refreshAll()
  const reloadRes = await fetch(`${base}/_reader/update`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...modMeta, declarations: [] }),
  })
  assert.equal(reloadRes.status, 200)
  assert.deepEqual(await reloadRes.json(), { status: 'reload' })
})

test('sourcesSinceBuild skips client-only files when includeClientFiles is false (query.func startup)', async (t) => {
  const repo = createRepo('typebook-query-func-client-')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'qf-client-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export const answer = 42\n')
  repo.write('README.md', '# Query Func Client\n')
  repo.write('site/app.html', '<div id="app"></div>')
  repo.write('site/app.ts', 'import "./app.css"\nimport logoUrl from "./logo.png?url"\nconsole.log("client-only", logoUrl)\n')
  repo.write('site/app.css', '.app { display: grid; }\n')
  repo.write('site/logo.png', 'fake-png-bytes')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Query Func Client',
    pages: [
      { route: '/', source: 'site/app.html', title: 'App', scripts: ['site/app.ts'] },
    ],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))

  const outBase = mkdtempSync(path.join(tmpdir(), 'typebook-qf-out-'))
  t.after(() => rmSync(outBase, { recursive: true, force: true }))
  const out = path.join(outBase, 'site')
  await buildSite({ root: repo.root, out, fixedSources: true })
  const manifest = await readBuildManifest(out)
  assert.ok(manifest.sources.clientFiles && Object.hasOwn(manifest.sources.clientFiles, 'site/logo.png'))
  assert.equal(Object.hasOwn(manifest.sources.files, 'site/logo.png'), false, 'client-only ?url asset is not in manifest.sources.files')

  // Simulate `query.func/project`, which packages `manifest.sources.files` without `manifest.sources.clientFiles`.
  const packagedProject = path.join(outBase, 'func-project')
  mkdirSync(packagedProject, { recursive: true })
  for (const file of Object.keys(manifest.sources.files)) {
    const src = path.join(repo.root, file)
    if (!existsSync(src)) continue
    const dest = path.join(packagedProject, file)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, readFileSync(src))
  }
  const funcTree = new SourceTree(packagedProject, {
    recordedInventory: manifest.sources.published,
    settingsFile: manifest.settings.settingsFile,
  })
  t.after(() => funcTree.close())

  assert.ok(sourcesSinceBuild(manifest, funcTree).length > 0, 'default check still catches missing client files')
  assert.deepEqual(
    sourcesSinceBuild(manifest, funcTree, { includeClientFiles: false }),
    [],
    'query.func startup check passes when client-only inputs are omitted from the function package',
  )
})

test('coexisting app.ts (importing CSS) and app.css preserve both standalone and companion CSS in dev, build, and splitting', async (t) => {
  const repo = createRepo('typebook-companion-collision-')
  t.after(() => repo.cleanup())

  repo.write('package.json', JSON.stringify({ name: 'collision-fixture', type: 'module' }))
  repo.write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }))
  repo.write('src/index.ts', 'export const ok = true\n')
  repo.write('README.md', '# Collision\n')
  repo.write('site/app.html', '<div class="app widget"></div>')
  repo.write('site/app.css', '.app { color: rgb(1, 2, 3); }\n')
  repo.write('site/widget.css', '.widget { background: rgb(4, 5, 6); }\n')
  repo.write('site/app.ts', 'import "./widget.css"\nconsole.log("app-with-widget-css")\n')
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Collision',
    pages: [
      { route: '/', source: 'site/app.html', title: 'App', scripts: ['site/app.ts'], stylesheets: ['site/app.css'] },
    ],
  }))
  repo.write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    readme: '../README.md',
    entryPoints: ['../src/index.ts'],
  }))

  // Dev server serves both standalone `_client/site/app.css` and companion `_client/site/app.bundle.css`.
  const started = await startDevelopmentReader({ root: repo.root, port: 0, host: '127.0.0.1' })
  t.after(() => started.close())
  const address = started.server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`

  const docHtml = await (await fetch(`${base}/index.html`)).text()
  assert.match(docHtml, /<link rel="stylesheet" href="_client\/site\/app\.css">/)
  assert.match(docHtml, /<link rel="stylesheet" href="_client\/site\/app\.bundle\.css">/)

  const standaloneDev = await (await fetch(`${base}/_client/site/app.css`)).text()
  const companionDev = await (await fetch(`${base}/_client/site/app.bundle.css`)).text()
  assert.match(standaloneDev, /rgb\(1,\s*2,\s*3\)/)
  assert.match(companionDev, /rgb\(4,\s*5,\s*6\)/)

  // Non-splitting build preserves both files without clobbering.
  const outBase = mkdtempSync(path.join(tmpdir(), 'typebook-collision-out-'))
  t.after(() => rmSync(outBase, { recursive: true, force: true }))
  const outSingle = path.join(outBase, 'single')
  await buildSite({ root: repo.root, out: outSingle })
  assert.match(readFileSync(path.join(outSingle, '_client/site/app.css'), 'utf8'), /\.app\{color:#010203\}/)
  assert.match(readFileSync(path.join(outSingle, '_client/site/app.bundle.css'), 'utf8'), /\.widget\{background:#040506\}/)

  // Splitting build also preserves both files without clobbering.
  repo.write('documentation/typebook.json', JSON.stringify({
    name: 'Collision',
    client: { splitting: true },
    pages: [
      { route: '/', source: 'site/app.html', title: 'App', scripts: ['site/app.ts'], stylesheets: ['site/app.css'] },
    ],
  }))
  const outSplit = path.join(outBase, 'split')
  await buildSite({ root: repo.root, out: outSplit })
  assert.match(readFileSync(path.join(outSplit, '_client/site/app.css'), 'utf8'), /\.app\{color:#010203\}/)
  assert.match(readFileSync(path.join(outSplit, '_client/site/app.bundle.css'), 'utf8'), /\.widget\{background:#040506\}/)
})
