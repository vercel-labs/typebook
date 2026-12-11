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
