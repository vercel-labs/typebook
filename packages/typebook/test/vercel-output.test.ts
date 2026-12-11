import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { manifestFile } from '../src/build.ts'
import { offers, queryRoute } from '../src/reader-answers.ts'
import { buildOutputRoutes, compileVercelRedirect, outputRoutes, readVercelRedirects, writeVercelOutput, type VercelOutputRoute } from '../src/vercel-output.ts'

test('the output routes send exactly the three questions to the query function', () => {
  const destination = (pathname: string) => {
    for (const route of outputRoutes) {
      if (!('src' in route)) continue
      const match = new RegExp(route.src).exec(pathname)
      if (match && route.dest) return route.dest.replace('$1', match[1]!)
    }
    return undefined
  }
  assert.equal(destination('/_reader/inspection'), '/_reader/query?route=inspection')
  assert.equal(destination('/_reader/expansion'), '/_reader/query?route=expansion')
  assert.equal(destination('/_reader/update'), '/_reader/query?route=update')
  for (const pathname of ['/_reader/events', '/_reader/work', '/_reader/inspection/x', '/docs/_reader/inspection', '/_reader/search-catalog', '/index.html'])
    assert.equal(destination(pathname), undefined, pathname)
  assert.equal(queryRoute('_reader/query'), undefined, 'the function names its route by query')
})

test('output routes are indexable by default and gate X-Robots-Tag behind noindex', () => {
  const hasNoindex = (routes: readonly VercelOutputRoute[]) =>
    routes.some((route) => 'headers' in route && route.headers?.['X-Robots-Tag'] === 'noindex, nofollow')

  assert.equal(hasNoindex(outputRoutes), false, 'default outputRoutes omit X-Robots-Tag')
  assert.equal(hasNoindex(buildOutputRoutes()), false, 'buildOutputRoutes() omits X-Robots-Tag by default')
  assert.equal(hasNoindex(buildOutputRoutes({ noindex: false })), false)
  assert.equal(hasNoindex(buildOutputRoutes({ noindex: true })), true, 'noindex: true emits X-Robots-Tag')
})

test('vercel.json-style redirects compile cleanly and run before filesystem/static routes', () => {
  const expand = (route: Exclude<VercelOutputRoute, { readonly handle: 'filesystem' }>, pathname: string) => {
    const match = new RegExp(route.src).exec(pathname)
    if (!match) return undefined
    const location = route.headers!['Location']!.replace(/\$([A-Za-z_][A-Za-z0-9_]*|\d+)/g, (_full, key: string) =>
      /^\d+$/.test(key) ? (match[Number(key)] ?? '') : (match.groups?.[key] ?? ''),
    )
    return { status: route.status, location }
  }

  const concepts = compileVercelRedirect({
    source: '/:path(concepts(?:/.*)?)',
    destination: 'https://www.axioms.design/:path*',
    permanent: false,
  })
  assert.equal(concepts.status, 307)
  assert.deepEqual(expand(concepts, '/concepts'), { status: 307, location: 'https://www.axioms.design/concepts' })
  assert.deepEqual(expand(concepts, '/concepts/'), { status: 307, location: 'https://www.axioms.design/concepts/' })
  assert.deepEqual(expand(concepts, '/concepts/surfaces'), { status: 307, location: 'https://www.axioms.design/concepts/surfaces' })
  assert.equal(expand(concepts, '/concepts-other'), undefined)
  assert.equal(expand(concepts, '/api/concepts'), undefined)

  const llms = compileVercelRedirect({
    source: '/:path(llms\\.txt)',
    destination: 'https://www.axioms.design/:path*',
    permanent: false,
  })
  assert.deepEqual(expand(llms, '/llms.txt'), { status: 307, location: 'https://www.axioms.design/llms.txt' })
  assert.equal(expand(llms, '/llmsXtxt'), undefined)

  const permanent = compileVercelRedirect({ source: '/old/:slug', destination: '/new/:slug', permanent: true })
  assert.equal(permanent.status, 308)
  assert.deepEqual(expand(permanent, '/old/intro'), { status: 308, location: '/new/intro' })
  assert.equal(expand(permanent, '/old/a/b'), undefined)

  const wildcard = compileVercelRedirect({ source: '/docs/:path*', destination: 'https://example.com/v2/:path*', statusCode: 301 })
  assert.equal(wildcard.status, 301)
  assert.deepEqual(expand(wildcard, '/docs/a/b'), { status: 301, location: 'https://example.com/v2/a/b' })
  assert.deepEqual(expand(wildcard, '/docs'), { status: 301, location: 'https://example.com/v2/' })

  const withQuery = compileVercelRedirect({ source: '/old/:slug', destination: '/new/:slug?ref=legacy', permanent: true })
  assert.equal(withQuery.headers?.['Location'], '/new/$slug?ref=legacy')
  assert.deepEqual(expand(withQuery, '/old/intro'), { status: 308, location: '/new/intro?ref=legacy' })

  const withSplatAndQuery = compileVercelRedirect({ source: '/old/:path*', destination: '/new/:path*?ref=legacy', permanent: true })
  assert.equal(withSplatAndQuery.headers?.['Location'], '/new/$path?ref=legacy')
  assert.deepEqual(expand(withSplatAndQuery, '/old/a/b'), { status: 308, location: '/new/a/b?ref=legacy' })

  const withHasKey = compileVercelRedirect({
    source: '/guide/:slug',
    has: [{ type: 'query', key: 'lang' }],
    destination: '/:lang/guide/:slug?from=query',
    permanent: false,
  })
  assert.equal(withHasKey.headers?.['Location'], '/$lang/guide/$slug?from=query')
  assert.deepEqual(withHasKey.has, [{ type: 'query', key: 'lang' }])

  const withHasNamedCapture = compileVercelRedirect({
    source: '/:path*',
    has: [{ type: 'host', value: '(?<sub>[^.]+)\\.old\\.design' }],
    destination: 'https://axioms.design/:sub/:path*',
    permanent: true,
  })
  assert.equal(withHasNamedCapture.headers?.['Location'], 'https://axioms.design/$sub/$path')

  const repeatedCustom = compileVercelRedirect({
    source: '/old/:path([a-z]+)+',
    destination: '/new/:path+',
    permanent: true,
  })
  assert.deepEqual(expand(repeatedCustom, '/old/a/b'), { status: 308, location: '/new/a/b' })
  assert.deepEqual(expand(repeatedCustom, '/old/solo'), { status: 308, location: '/new/solo' })
  assert.equal(expand(repeatedCustom, '/old'), undefined)
  assert.equal(expand(repeatedCustom, '/old/123'), undefined)

  const routes = buildOutputRoutes({
    redirects: [
      { source: '/:path(concepts(?:/.*)?)', destination: 'https://www.axioms.design/:path*', permanent: false },
      { source: '/legacy', destination: '/modern', permanent: true },
    ],
  })
  const filesystemIndex = routes.findIndex((route) => 'handle' in route && route.handle === 'filesystem')
  assert.ok(filesystemIndex >= 2, 'filesystem handler follows redirects')
  assert.ok('status' in routes[0]! && routes[0]!.status === 307, 'first redirect precedes filesystem')
  assert.ok('status' in routes[1]! && routes[1]!.status === 308, 'second redirect precedes filesystem')
  const queryIndex = routes.findIndex((route) => 'dest' in route && route.dest === '/_reader/query?route=$1')
  assert.ok(queryIndex > filesystemIndex, 'query rewrite follows filesystem')

  assert.throws(() => compileVercelRedirect({ source: 'no-leading-slash', destination: '/x' }), /must start with "\/"/)
  assert.throws(() => compileVercelRedirect({ source: '/a', destination: '/b', statusCode: 200 }), /statusCode/)
})

test('readVercelRedirects reads both vercel.json objects and bare arrays', async () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-redirects-')))
  try {
    const vercelJson = path.join(dir, 'vercel.json')
    writeFileSync(
      vercelJson,
      JSON.stringify({
        framework: null,
        redirects: [{ source: '/:path(concepts(?:/.*)?)', destination: 'https://www.axioms.design/:path*', permanent: false }],
      }),
    )
    const fromVercelJson = await readVercelRedirects(vercelJson)
    assert.equal(fromVercelJson.length, 1)
    assert.equal(fromVercelJson[0]!.source, '/:path(concepts(?:/.*)?)')

    const arrayFile = path.join(dir, 'redirects.json')
    writeFileSync(arrayFile, JSON.stringify([{ source: '/a', destination: '/b', permanent: true }]))
    const fromArray = await readVercelRedirects(arrayFile)
    assert.equal(fromArray.length, 1)
    assert.equal(fromArray[0]!.permanent, true)

    const badFile = path.join(dir, 'bad.json')
    writeFileSync(badFile, JSON.stringify({ framework: null }))
    await assert.rejects(readVercelRedirects(badFile), /must be a JSON array/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('writeVercelOutput --static-only emits static files + config.json with redirects and no query.func', async () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-static-only-')))
  try {
    const site = path.join(dir, 'site')
    mkdirSync(path.join(site, '_reader'), { recursive: true })
    writeFileSync(path.join(site, 'index.html'), '<!doctype html><html><body>Hello</body></html>\n')
    writeFileSync(path.join(site, '_reader/search-catalog'), '[]\n')
    writeFileSync(
      path.join(site, manifestFile),
      JSON.stringify({
        format: 1,
        reader: { name: 'typebook-docs', version: '0.1.0-alpha.0' },
        compiler: 'unused-in-static-only',
        root: '.',
        settings: { sources: 'fixed', packageSources: {} },
        files: {
          'index.html': { sha256: 'a', bytes: 46 },
          '_reader/search-catalog': { sha256: 'b', bytes: 3 },
        },
        sources: { files: {}, published: [] },
      }),
    )
    const redirectsFile = path.join(dir, 'vercel.json')
    writeFileSync(
      redirectsFile,
      JSON.stringify({
        redirects: [
          { source: '/:path(concepts(?:/.*)?)', destination: 'https://www.axioms.design/:path*', permanent: false },
          { source: '/old', destination: '/new', permanent: true },
        ],
      }),
    )

    const out = path.join(dir, 'output')
    const report = await writeVercelOutput({
      site,
      out,
      staticOnly: true,
      redirects: await readVercelRedirects(redirectsFile),
    })
    assert.equal(report.staticFiles, 2)
    assert.equal(report.functionFiles, 0)
    assert.equal(report.functionBytes, 0)
    assert.equal(report.deployable, true)
    assert.equal(report.platform, 'static')
    assert.equal(existsSync(path.join(out, 'static/index.html')), true)
    assert.equal(existsSync(path.join(out, 'static/_reader/search-catalog')), true)
    assert.equal(existsSync(path.join(out, 'functions')), false, 'no functions directory emitted')

    const config = JSON.parse(readFileSync(path.join(out, 'config.json'), 'utf8')) as {
      version: number
      routes: VercelOutputRoute[]
    }
    assert.equal(config.version, 3)
    assert.equal(
      config.routes.some((route) => 'headers' in route && route.headers?.['X-Robots-Tag'] !== undefined),
      false,
      'indexable by default',
    )
    assert.equal(
      config.routes.some((route) => 'dest' in route && route.dest === '/_reader/query?route=$1'),
      false,
      'static-only omits query function route',
    )
    assert.equal(
      config.routes.filter((route) => 'status' in route && (route.status === 307 || route.status === 308)).length,
      2,
      'both redirects merged into config.json',
    )

    // Verify CLI flags (--static-only, --redirects, --noindex) end-to-end.
    const cliOut = path.join(dir, 'cli-output')
    const mainTs = path.resolve(import.meta.dirname, '../src/main.ts')
    execFileSync(process.execPath, [mainTs, 'vercel-output', site, '--out', cliOut, '--static-only', '--noindex', '--redirects', redirectsFile], {
      stdio: 'pipe',
    })
    const cliConfig = JSON.parse(readFileSync(path.join(cliOut, 'config.json'), 'utf8')) as {
      version: number
      routes: VercelOutputRoute[]
    }
    assert.equal(existsSync(path.join(cliOut, 'functions')), false)
    assert.equal(
      cliConfig.routes.some((route) => 'headers' in route && route.headers?.['X-Robots-Tag'] === 'noindex, nofollow'),
      true,
      '--noindex adds X-Robots-Tag header',
    )
    assert.equal(
      cliConfig.routes.some((route) => 'headers' in route && route.headers?.['Location'] === 'https://www.axioms.design/$path'),
      true,
      '--redirects merges compiled redirect route',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a name is asked about only where the page offers it', () => {
  const main =
    '<div class="source-listing" data-inspection-file="src/a.ts"><span data-at="12">a</span></div>' +
    '<figure class="checked-example" data-inspection-file="docs/g.md#example-0"><span data-at="3">b</span></figure>'
  assert.equal(offers(main, 'src/a.ts', 12), true)
  assert.equal(offers(main, 'docs/g.md#example-0', 3), true)
  assert.equal(offers(main, 'src/a.ts', 3), false, 'an offset of another file')
  assert.equal(offers(main, 'docs/g.md#example-0', 12), false)
  assert.equal(offers(main, '../typebook-build.json#example-0', 3), false)
  assert.equal(offers(main, 'src/b.ts', 12), false)
})

test('an installed file is named by package, version and path, in any layout or directory', async () => {
  const { installedMemberName } = await import('../src/compiler.ts')
  const versions: Record<string, string> = {
    '/a/consumer/node_modules/.pnpm/zod@4.3.6/node_modules/zod': '4.3.6',
    '/b/func/project/node_modules/zod': '4.3.6',
    '/b/func/project/node_modules/x/node_modules/zod': '3.25.0',
    '/a/consumer/node_modules/@types/node': '24.10.4',
    '/b/func/node_modules/@typescript/typescript-linux-x64': '7.1.0-beta',
  }
  const name = (file: string) => installedMemberName(file, (directory) => versions[directory])
  assert.equal(name('/a/consumer/node_modules/.pnpm/zod@4.3.6/node_modules/zod/index.d.ts'), 'zod@4.3.6/index.d.ts')
  assert.equal(name('/b/func/project/node_modules/zod/index.d.ts'), 'zod@4.3.6/index.d.ts', 'the same file, hoisted elsewhere')
  assert.equal(name('/b/func/project/node_modules/x/node_modules/zod/index.d.ts'), 'zod@3.25.0/index.d.ts', 'another version is another member')
  assert.equal(name('/a/consumer/node_modules/@types/node/fs.d.ts'), '@types/node@24.10.4/fs.d.ts')
  assert.equal(name('/b/func/node_modules/@typescript/typescript-linux-x64/lib/lib.dom.d.ts'), '@typescript/typescript-linux-x64@7.1.0-beta/lib/lib.dom.d.ts')
  assert.equal(name('/a/consumer/src/index.ts'), undefined)
})

test("a function's files are compared with its inventory: changed, missing and added files are named", async () => {
  const { inventoryDifferences } = await import('../src/vercel-output.ts')
  const inventory = { format: 2 as const, files: { 'handler.mjs': 'a', 'project/node_modules/zod/index.d.ts': 'b', 'project/src/a.ts': 'c' }, links: {} }
  const files = (entries: readonly (readonly [string, string])[]) => ({ files: new Map(entries), links: new Map<string, string>() })
  assert.deepEqual(inventoryDifferences(inventory, files(Object.entries(inventory.files))), [])
  assert.deepEqual(
    inventoryDifferences(inventory, files([['handler.mjs', 'a'], ['project/node_modules/zod/index.d.ts', 'B'], ['project/node_modules/zod/extra.d.ts', 'd']])),
    ['project/node_modules/zod/extra.d.ts (added)', 'project/node_modules/zod/index.d.ts (changed)', 'project/src/a.ts (missing)'],
  )
  // The host's own files beside ours are not checked; files added where the compiler reads are.
  const held = files([...Object.entries(inventory.files), ['___vc/launcher.js', 'x'], ['captures/extra.mp4', 'y'], ['node_modules/@typescript/x/lib/extra.d.ts', 'z']])
  assert.deepEqual(inventoryDifferences(inventory, held), ['captures/extra.mp4 (added)', 'node_modules/@typescript/x/lib/extra.d.ts (added)'])
})

test("a function's links are compared as links: one that leads elsewhere, became files, or was added is named", async () => {
  const { inventoryDifferences } = await import('../src/vercel-output.ts')
  const link = 'project/reader/node_modules/@fixture/detail'
  const inventory = { format: 2 as const, files: { 'project/packages/detail/types.ts': 'a', 'project/packages/twin/types.ts': 'a' }, links: { [link]: '../../../packages/detail' } }
  const files = Object.entries(inventory.files)
  const held = (entries: readonly (readonly [string, string])[], links: readonly (readonly [string, string])[]) => ({ files: new Map(entries), links: new Map(links) })
  assert.deepEqual(inventoryDifferences(inventory, held(files, Object.entries(inventory.links))), [])
  // The twin's file has the same digest. Where the link leads is what differs.
  assert.deepEqual(inventoryDifferences(inventory, held(files, [[link, '../../../packages/twin']])), [`${link} (link changed)`])
  assert.deepEqual(inventoryDifferences(inventory, held([...files, [`${link}/types.ts`, 'a']], [])), [`${link} (link missing)`, `${link}/types.ts (added)`])
  assert.deepEqual(inventoryDifferences(inventory, held([['project/packages/twin/types.ts', 'a']], [[link, '../../../packages/detail'], ['project/packages/detail', '../twin']])), [
    'project/packages/detail (link added)',
    'project/packages/detail/types.ts (missing)',
  ])
  // An inventory is not trusted to name a link that leaves the project, whatever the function holds there.
  for (const target of ['../../../../handler.mjs', '/etc', '../../../../../elsewhere'])
    assert.deepEqual(inventoryDifferences({ ...inventory, links: { [link]: target } }, held(files, [[link, target]])), [`${link} (a link out of the project)`])
})

/** A function directory with two owned directories and the host's own files beside them, and its inventory. */
async function writtenFunction() {
  const { heldFunction, inventoryDifferences } = await import('../src/vercel-output.ts')
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-function-')))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), text)
  }
  write('handler.mjs', 'export default () => {}\n')
  write('project/packages/detail/types.ts', 'export interface Detail {}\n')
  write('project/reader/index.ts', "import '@fixture/detail'\n")
  write('node_modules/typescript/package.json', '{}\n')
  write('___vc/launcher.js', '// the host\'s\n')
  mkdirSync(path.join(directory, 'project/reader/node_modules/@fixture'), { recursive: true })
  symlinkSync('../../../packages/detail', path.join(directory, 'project/reader/node_modules/@fixture/detail'), 'dir')
  const packaged = await heldFunction(directory, { format: 2, files: { 'handler.mjs': '' }, links: {} })
  const inventory = { format: 2 as const, files: Object.fromEntries(packaged.files), links: Object.fromEntries(packaged.links) }
  const differences = async () => inventoryDifferences(inventory, await heldFunction(directory, inventory))
  return { directory, inventory, differences, close: () => rmSync(directory, { recursive: true, force: true }) }
}

test('a function is enumerated without following a link: a linked package is held once, and the host\'s files are not ours', async () => {
  const { inventory, differences, close } = await writtenFunction()
  try {
    assert.deepEqual(Object.keys(inventory.files).sort(), ['handler.mjs', 'node_modules/typescript/package.json', 'project/packages/detail/types.ts', 'project/reader/index.ts'])
    assert.deepEqual(inventory.links, { 'project/reader/node_modules/@fixture/detail': '../../../packages/detail' })
    assert.deepEqual(await differences(), [])
  } finally {
    close()
  }
})

test('an owned directory that is itself a link to the same files elsewhere is not the directory that was packaged', async () => {
  const { directory, differences, close } = await writtenFunction()
  try {
    // Every file is still reachable by its path, with the bytes it was packaged with.
    for (const owned of ['project', 'node_modules']) {
      renameSync(path.join(directory, owned), path.join(directory, `${owned}-elsewhere`))
      symlinkSync(`${owned}-elsewhere`, path.join(directory, owned), 'dir')
    }
    assert.deepEqual(await differences(), [
      'node_modules (link added)',
      'node_modules/typescript/package.json (missing)',
      'project (link added)',
      'project/packages/detail/types.ts (missing)',
      'project/reader/index.ts (missing)',
      'project/reader/node_modules/@fixture/detail (link missing)',
    ])
  } finally {
    close()
  }
})

test('an owned directory that cannot be looked at fails the check; it is not taken to hold nothing', { skip: process.getuid?.() === 0 && 'the superuser can look anywhere' }, async () => {
  const { directory, differences, close } = await writtenFunction()
  const unreadable = path.join(directory, 'project/packages')
  chmodSync(unreadable, 0o000)
  try {
    await assert.rejects(differences(), { code: 'EACCES' })
  } finally {
    chmodSync(unreadable, 0o755)
    close()
  }
})

test('a link is named in an inventory as its files are: below project/, with no step out of it', async () => {
  const { leadsWithinProject } = await import('../src/vercel-output.ts')
  assert.equal(leadsWithinProject('project/reader/node_modules/detail', '../../packages/detail'), true)
  assert.equal(leadsWithinProject('project/reader/node_modules/workspace', '../..'), true, 'a link to the project itself')
  for (const [link, target] of [
    ['project/../node_modules/detail', '../project/packages/detail'],
    ['project', 'elsewhere'],
    ['node_modules/detail', '../project/packages/detail'],
    ['project/reader/node_modules/detail', '../../../elsewhere'],
    ['project/reader/node_modules/detail', '/project/packages/detail'],
  ] as const)
    assert.equal(leadsWithinProject(link, target), false, `${link} -> ${target}`)
})

test('queryCacheHeaders separates fingerprinted immutable answers from deployment-scoped initial inspections and keeps errors/private uncached', async () => {
  const { queryCacheControl, queryCacheHeaders } = await import('../src/query-function.ts')
  const immutable = 'public, max-age=3600, s-maxage=31536000, immutable'
  const revalidate = 'public, max-age=0, must-revalidate'
  const vercelCdn = 'public, s-maxage=31536000'
  const noStore = 'private, no-store'

  for (const method of ['GET', 'HEAD']) {
    // Expansions carry the build inspection fingerprint and are immutable everywhere.
    assert.deepEqual(queryCacheHeaders('expansion', method, 200), { 'cache-control': immutable }, `${method} expansion 200`)
    assert.equal(queryCacheControl('expansion', method, 200), immutable)
    // Fingerprinted inspections (with `identity`) are immutable everywhere.
    assert.deepEqual(queryCacheHeaders('inspection', method, 200, { fingerprinted: true }), { 'cache-control': immutable }, `${method} inspection fingerprinted 200`)
    // Initial inspections without `identity` revalidate in browsers and cache only at Vercel's deployment-isolated edge.
    assert.deepEqual(
      queryCacheHeaders('inspection', method, 200),
      { 'cache-control': revalidate, 'vercel-cdn-cache-control': vercelCdn },
      `${method} inspection initial 200`,
    )
    for (const route of ['inspection', 'expansion'] as const) {
      assert.deepEqual(queryCacheHeaders(route, method, 200, { private: true, fingerprinted: true }), { 'cache-control': noStore }, `${method} ${route} private`)
      for (const status of [400, 404, 405, 409, 500, 503])
        assert.deepEqual(queryCacheHeaders(route, method, status, { fingerprinted: true }), { 'cache-control': noStore }, `${method} ${route} ${status}`)
    }
  }
  assert.deepEqual(queryCacheHeaders('update', 'POST', 200), { 'cache-control': noStore })
  assert.deepEqual(queryCacheHeaders('update', 'GET', 200), { 'cache-control': noStore })
  assert.deepEqual(queryCacheHeaders('inspection', 'POST', 200, { fingerprinted: true }), { 'cache-control': noStore })
  assert.deepEqual(queryCacheHeaders(undefined, 'GET', 404), { 'cache-control': noStore })
})

test('functionSettings omits memory by default for Fluid Compute Standard and honors explicit overrides', async () => {
  const { functionSettings } = await import('../src/vercel-output.ts')
  const standard = functionSettings('arm64')
  assert.equal('memory' in standard, false, 'Fluid Compute Standard omits memory')
  assert.equal(standard.maxDuration, 30)
  assert.equal(standard.architecture, 'arm64')
  assert.equal(standard.handler, 'handler.mjs')

  const custom = functionSettings('x86_64', { memory: 4096, maxDuration: 60 })
  assert.equal(custom.memory, 4096)
  assert.equal(custom.maxDuration, 60)
  assert.equal(custom.architecture, 'x86_64')
})

test('inspection manifest validates offered positions in O(1) without calling publishedPage', async () => {
  const { createInspectionLookup, extractPageInspection } = await import('../src/inspection-manifest.ts')
  const { answerQuery } = await import('../src/reader-answers.ts')
  const context = JSON.stringify({ page: 'files/src/a.ts.html', visible: 'fp-current', inspection: 'fp-current' }).replaceAll('"', '&quot;')
  const html = [
    '<!doctype html><html><head>',
    `<meta name="reader-context" content="${context}">`,
    '</head><body><main data-reader-part="main">',
    '<div class="source-listing" data-inspection-file="src/a.ts"><span data-at="10">a</span><span data-at="12">b</span><span data-at="25">c</span></div>',
    '<figure class="checked-example" data-inspection-file="docs/g.md#example-0"><span data-at="3">x</span><span data-at="19">y</span></figure>',
    '</main></body></html>',
  ].join('')
  const extracted = extractPageInspection(html)
  assert.ok(extracted, 'extracts reader-context and offered offsets')
  assert.equal(extracted.page, 'files/src/a.ts.html')
  assert.equal(extracted.entry.visible, 'fp-current')
  assert.equal(extracted.entry.inspection, 'fp-current')
  assert.deepEqual(extracted.entry.offers, { 'docs/g.md#example-0': [3, 16], 'src/a.ts': [10, 2, 13] })

  const lookup = createInspectionLookup({
    format: 1,
    pages: { [extracted.page]: extracted.entry },
  })
  assert.equal(lookup.offers('files/src/a.ts.html', 'src/a.ts', 12), true)
  assert.equal(lookup.offers('files/src/a.ts.html', 'src/a.ts', 25), true)
  assert.equal(lookup.offers('files/src/a.ts.html', 'src/a.ts', 13), false)
  assert.equal(lookup.offers('files/src/a.ts.html', 'docs/g.md#example-0', 19), true)
  assert.equal(lookup.offers('files/src/a.ts.html', 'docs/g.md#example-0', 12), false)

  const stubTree = { revision: 1 } as unknown as Parameters<typeof answerQuery>[1]
  const stubSite = {
    publishedPage() {
      assert.fail('inspection manifest path must not call site.publishedPage()')
    },
    async isInspectable(file: string) {
      return file === 'src/a.ts' || file === 'docs/g.md#example-0'
    },
    async sourceFreshness() {
      return 'fp-current'
    },
    async inspectName() {
      return { name: 'b', views: ['<p>ok</p>'], next: false, limit: undefined, multiple: false, documentation: undefined, definition: undefined }
    },
  } as unknown as Parameters<typeof answerQuery>[0]
  const ask = (params: Record<string, string>) => {
    const url = new URL('http://local/_reader/inspection')
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    return answerQuery(stubSite, stubTree, 'inspection', url, 'GET', async () => '', { inspectionManifest: lookup })
  }

  const ok = await ask({ page: 'files/src/a.ts.html', visible: 'fp-current', file: 'src/a.ts', at: '12' })
  assert.equal(ok.status, 200)

  const stale = await ask({ page: 'files/src/a.ts.html', visible: 'fp-old', file: 'src/a.ts', at: '12' })
  assert.equal(stale.status, 409)

  const unoffered = await ask({ page: 'files/src/a.ts.html', visible: 'fp-current', file: 'src/a.ts', at: '999' })
  assert.equal(unoffered.status, 404)

  const missingPage = await ask({ page: 'files/missing.html', visible: 'fp-current', file: 'src/a.ts', at: '12' })
  assert.equal(missingPage.status, 409)
})

test('createQueryHighlighter produces identical TypeScript, TSX, and JavaScript tokens as CodeHighlighter', async () => {
  const { CodeHighlighter } = await import('../src/highlight.ts')
  const { createQueryHighlighter } = await import('../src/highlight-query.ts')
  const [full, query] = await Promise.all([CodeHighlighter.create(), createQueryHighlighter()])
  const samples: readonly (readonly [string, string])[] = [
    ['ts', 'export interface Entry<T extends string = "a"> { readonly value: T; run(count?: number): Promise<void> }'],
    ['tsx', 'export const Badge = ({ label }: { label: string }) => <span className="pill">{label}</span>'],
    ['js', 'const total = items.reduce((sum, item) => sum + item.count, 0) // sum'],
  ]
  for (const [language, code] of samples) {
    assert.deepEqual(query.lines(code, language), full.lines(code, language), `token parity for ${language}`)
  }
})

test('NativeCompiler readOnlySources matches default mode fingerprints, hovers, and checked guide examples without didOpen storm', async () => {
  const { NativeCompiler } = await import('../src/compiler.ts')
  const { SourceTree } = await import('../src/sources.ts')
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-readonly-compiler-')))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'ReadOnly Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n')
  write('src/a.ts', 'export interface Alpha { readonly id: number }\n')
  write('src/b.ts', 'export interface Beta { readonly label: string }\n')
  write('src/c.ts', 'export interface Gamma { readonly active: boolean }\n')
  write('src/d.ts', 'export interface Delta { readonly score: number }\n')
  write(
    'src/index.ts',
    [
      "export type { Alpha } from './a.ts'",
      "export type { Beta } from './b.ts'",
      "export type { Gamma } from './c.ts'",
      "export type { Delta } from './d.ts'",
      'export function greet(alpha: Alpha): string { return String(alpha.id) }',
      '',
    ].join('\n'),
  )
  write('docs/guide.md', ['---', 'title: Guide', '---', '', '```ts check', "import { greet } from '../src/index.ts'", 'const message = greet({ id: 42 })', '```', ''].join('\n'))

  const full = await NativeCompiler.start(new SourceTree(dir), 'tsconfig.json', ['src/index.ts'])
  const readonly = await NativeCompiler.start(new SourceTree(dir), 'tsconfig.json', ['src/index.ts'], undefined, {}, '.', {
    readOnlySources: true,
    knownIdentity: full.identity,
  })
  try {
    const indexText =
      "export type { Alpha } from './a.ts'\nexport type { Beta } from './b.ts'\nexport type { Gamma } from './c.ts'\nexport type { Delta } from './d.ts'\nexport function greet(alpha: Alpha): string { return String(alpha.id) }\n"
    const hoverAt = indexText.indexOf('greet') + 2

    const queryHover = (compiler: typeof full) =>
      compiler.use(async (state) => ({
        fingerprint: state.fingerprint,
        hover: await compiler.hover(state, 'src/index.ts', hoverAt, 0),
      }))
    const [fullHover, readonlyHover] = await Promise.all([queryHover(full), queryHover(readonly)])
    assert.equal(readonlyHover.fingerprint, fullHover.fingerprint, 'readOnlySources preserves canonical fingerprint')
    assert.deepEqual(readonlyHover.hover, fullHover.hover, 'readOnlySources preserves hover text')

    // Check that virtual checked-example overlays still open and type-check identically in readOnlySources mode.
    const exampleCode = "import { greet } from '../src/index.ts'\nconst message = greet({ id: 42 })\n"
    const checked = {
      source: 'docs/guide.md',
      index: 0,
      text: () => exampleCode,
    }
    const exampleFile = 'docs/guide.md#example-0'
    const exampleAt = exampleCode.indexOf('message') + 2
    const queryExample = (compiler: typeof full) => {
      compiler.projectOf(exampleFile, checked)
      return compiler.use(async (state) => ({
        fingerprint: state.fingerprint,
        hover: await compiler.hover(state, exampleFile, exampleAt, 0),
      }))
    }
    const [fullExampleHover, readonlyExampleHover] = await Promise.all([queryExample(full), queryExample(readonly)])
    assert.equal(readonlyExampleHover.fingerprint, fullExampleHover.fingerprint, 'checked example fingerprint matches')
    assert.deepEqual(readonlyExampleHover.hover, fullExampleHover.hover, 'checked example hover matches')

    assert.equal(readonly.work.installStats, 0, 'skips installation stat sweeps')
    assert.equal(readonly.work.linkResolutions, 0, 'skips symlink admission sweeps')
    assert.ok(readonly.work.documentsOpened < full.work.documentsOpened, `opens fewer documents (${readonly.work.documentsOpened} < ${full.work.documentsOpened})`)
  } finally {
    await Promise.all([full.close(), readonly.close()])
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bundleAssets minifies and code-splits reader.js without top-level static imports', async () => {
  const { bundleAssets } = await import('../src/development-reader.ts')
  const assets = await bundleAssets({ sourcemap: false })
  const reader = assets.get('reader.js')
  const worker = assets.get('search-worker.js')
  assert.ok(reader, 'emits reader.js')
  assert.ok(worker, 'emits search-worker.js')
  const readerSource = typeof reader.body === 'string' ? reader.body : reader.body.toString('utf8')
  const workerBytes = Buffer.byteLength(worker.body)
  assert.ok(Buffer.byteLength(reader.body) < 15_000, `reader.js stays compact (${Buffer.byteLength(reader.body)} bytes)`)
  assert.ok(workerBytes < 70_000, `search-worker.js stays minified (${workerBytes} bytes)`)
  assert.equal(/^\s*import(?:\s|["'])/m.test(readerSource), false, 'reader.js has zero top-level static imports')
  for (const feature of ['shell.js', 'declaration.js', 'inspection.js', 'search.js', 'live-update.js', 'prose-diff.js', 'json-view.js'])
    assert.ok(assets.has(feature), `emits lazy feature bundle ${feature}`)
  const chunks = [...assets.keys()].filter((name) => name.startsWith('chunks/'))
  assert.ok(chunks.length > 0, 'emits shared code-split chunks')
})

test('createQueryHandler answers inspection, expansion, and update with scoped caching and default input verification', async () => {
  const { Readable } = await import('node:stream')
  const { cpSync, readFileSync } = await import('node:fs')
  const { buildSite, manifestFile } = await import('../src/build.ts')
  const { extractPageInspection, inspectionManifestFile } = await import('../src/inspection-manifest.ts')
  const { createQueryHandler } = await import('../src/query-function.ts')
  const { heldFunction, inventoryFile } = await import('../src/vercel-output.ts')

  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-query-handler-')))
  const root = path.join(work, 'repo')
  const siteDir = path.join(work, 'site')
  const funcDir = path.join(work, 'query.func')
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const files = ['tsconfig.json', 'documentation/typebook.json', 'documentation/typedoc.json', 'README.md', 'src/index.ts']
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Handler Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Handler Fixture\n')
  write(
    'src/index.ts',
    '/** A named widget. */\nexport interface Widget { readonly id: string; readonly count: number }\nexport type WidgetBundle = { readonly widget: Widget; readonly tags: readonly string[] }\nexport function makeWidget(id: string): WidgetBundle { return { widget: { id, count: 1 }, tags: [] } }\n',
  )

  try {
    const report = await buildSite({ root, out: siteDir, fixedSources: true, published: files })
    mkdirSync(funcDir, { recursive: true })
    writeFileSync(path.join(funcDir, 'handler.mjs'), 'export default () => {}\n')
    cpSync(path.join(siteDir, manifestFile), path.join(funcDir, manifestFile))
    cpSync(root, path.join(funcDir, 'project'), { recursive: true })

    // Build inspection-manifest.json from the built fixed-source HTML pages, as vercel-output does.
    const pages: Record<string, NonNullable<ReturnType<typeof extractPageInspection>>['entry']> = {}
    let sampleInspection: { page: string; visible: string; inspection: string; file: string; at: number } | undefined
    let sampleExpansion: { declaration: string; inspection: string } | undefined
    for (const route of Object.keys(report.manifest.files)) {
      if (!route.endsWith('.html')) continue
      const html = readFileSync(path.join(siteDir, route), 'utf8')
      const extracted = extractPageInspection(html)
      if (!extracted) continue
      pages[extracted.page] = extracted.entry
      if (!sampleInspection && extracted.entry.offers) {
        const firstFile = Object.keys(extracted.entry.offers)[0]
        const firstAt = firstFile ? extracted.entry.offers[firstFile]?.[0] : undefined
        if (firstFile && firstAt !== undefined)
          sampleInspection = { page: extracted.page, visible: extracted.entry.visible, inspection: extracted.entry.inspection, file: firstFile, at: firstAt }
      }
      if (!sampleExpansion) {
        const decl = /data-declaration="([^"]+)"/.exec(html)?.[1]
        if (decl) sampleExpansion = { declaration: decl, inspection: extracted.entry.inspection }
      }
    }
    assert.ok(sampleInspection, 'built site has an inspectable source position')
    writeFileSync(path.join(funcDir, inspectionManifestFile), JSON.stringify({ format: 1, pages }))

    const packaged = await heldFunction(funcDir, { format: 2, files: { 'handler.mjs': '', [manifestFile]: '', [inspectionManifestFile]: '' }, links: {} })
    const inventory = { format: 2 as const, files: Object.fromEntries(packaged.files), links: Object.fromEntries(packaged.links) }
    writeFileSync(path.join(funcDir, inventoryFile), JSON.stringify(inventory, null, 2))

    const invoke = async (
      fn: ReturnType<typeof createQueryHandler>,
      method: string,
      url: string,
      body?: string,
    ): Promise<{ status: number; headers: Record<string, string>; body: string }> => {
      const request = Object.assign(Readable.from(body !== undefined ? [Buffer.from(body)] : []), { method, url, headers: {} })
      let status = 0
      const headers: Record<string, string> = {}
      let responseBody = ''
      const response = {
        writeHead(code: number, incoming: Record<string, string | number>) {
          status = code
          for (const [k, v] of Object.entries(incoming)) headers[k.toLowerCase()] = String(v)
          return response
        },
        end(chunk?: string | Buffer) {
          if (chunk) responseBody += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        },
      }
      await fn(request as never, response as never)
      return { status, headers, body: responseBody }
    }

    const inspectionUrl =
      `/_reader/query?route=inspection&page=${encodeURIComponent(sampleInspection.page)}` +
      `&visible=${encodeURIComponent(sampleInspection.visible)}` +
      `&file=${encodeURIComponent(sampleInspection.file)}&at=${sampleInspection.at}`

    // Default hosted mode verifies packaged inputs on startup, scopes initial inspections to the deployment edge,
    // and marks fingerprinted follow-ups & expansions immutable.
    const hosted = createQueryHandler(funcDir, { env: {} })
    try {
      const hit = await invoke(hosted, 'GET', inspectionUrl)
      assert.equal(hit.status, 200)
      assert.equal(hit.headers['cache-control'], 'public, max-age=0, must-revalidate')
      assert.equal(hit.headers['vercel-cdn-cache-control'], 'public, s-maxage=31536000')

      const parsedHit = JSON.parse(hit.body) as { readonly identity: string }
      const fingerprintedHit = await invoke(hosted, 'GET', `${inspectionUrl}&identity=${encodeURIComponent(parsedHit.identity)}`)
      assert.equal(fingerprintedHit.status, 200)
      assert.equal(fingerprintedHit.headers['cache-control'], 'public, max-age=3600, s-maxage=31536000, immutable')
      assert.equal(fingerprintedHit.headers['vercel-cdn-cache-control'], undefined)

      const stale = await invoke(hosted, 'GET', inspectionUrl.replace(sampleInspection.visible, 'stale-fp'))
      assert.equal(stale.status, 409)
      assert.equal(stale.headers['cache-control'], 'private, no-store')
      assert.equal(stale.headers['vercel-cdn-cache-control'], undefined)

      const currentUpdate = await invoke(
        hosted,
        'POST',
        '/_reader/query?route=update',
        JSON.stringify({ page: sampleInspection.page, visible: sampleInspection.visible, inspection: sampleInspection.inspection, declarations: [] }),
      )
      assert.equal(currentUpdate.status, 200)
      assert.equal(currentUpdate.headers['cache-control'], 'private, no-store')
      assert.deepEqual(JSON.parse(currentUpdate.body), { status: 'current' })

      const staleUpdate = await invoke(
        hosted,
        'POST',
        '/_reader/query?route=update',
        JSON.stringify({ page: sampleInspection.page, visible: 'stale-fp', inspection: sampleInspection.inspection, declarations: [] }),
      )
      assert.equal(staleUpdate.status, 409)
      assert.equal(staleUpdate.headers['cache-control'], 'private, no-store')

      if (sampleExpansion) {
        const expUrl = `/_reader/query?route=expansion&declaration=${encodeURIComponent(sampleExpansion.declaration)}&level=1&inspection=${encodeURIComponent(sampleExpansion.inspection)}`
        const exp = await invoke(hosted, 'GET', expUrl)
        assert.equal(exp.status, 200)
        assert.equal(exp.headers['cache-control'], 'public, max-age=3600, s-maxage=31536000, immutable')
      }
    } finally {
      await hosted.close()
    }

    // Private deployment disables shared CDN caching.
    const privateHandler = createQueryHandler(funcDir, { env: { TYPEBOOK_PRIVATE: '1' } })
    try {
      const hit = await invoke(privateHandler, 'GET', inspectionUrl)
      assert.equal(hit.status, 200)
      assert.equal(hit.headers['cache-control'], 'private, no-store')
      assert.equal(hit.headers['vercel-cdn-cache-control'], undefined)
    } finally {
      await privateHandler.close()
    }

    // Startup verification is enabled by default and rejects (503) if packaged inputs are modified.
    writeFileSync(path.join(funcDir, 'project/src/index.ts'), '// tampered\n')
    const tampered = createQueryHandler(funcDir, { env: {} })
    try {
      const denied = await invoke(tampered, 'GET', inspectionUrl)
      assert.equal(denied.status, 503)
      assert.equal(denied.headers['cache-control'], 'private, no-store')
    } finally {
      await tampered.close()
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
