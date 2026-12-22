import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBuildManifest, sourcesSinceBuild } from './build-manifest.ts'
import type { Fingerprint } from './fingerprint.ts'
import { heldFunction, inventoryDifferences, inventoryFile, type FunctionInventory } from './function-inventory.ts'
import { createQueryHighlighter } from './highlight-query.ts'
import { createInspectionLookup, readInspectionManifest, type InspectionLookup } from './inspection-manifest.ts'
import { QuerySite } from './query-site.ts'
import { answerQuery, queryRoute, type QueryRoute } from './reader-answers.ts'
import { SourceTree } from './sources.ts'

/**
 * The hosted reader's query function: a Vercel Node.js function (Build Output
 * API, `launcherType: Nodejs`) that answers `_reader/inspection`,
 * `_reader/expansion` and `_reader/update` for a built fixed-source site.
 * `vercel-output` writes it beside the static pages:
 *
 *     query.func/handler.mjs               this module, bundled
 *     query.func/typebook-build.json       the site's build manifest
 *     query.func/inspection-manifest.json  verified page visibility & offered offsets
 *     query.func/project/                  the inputs the build read, the installed
 *                                          declarations the compiler reads, and the
 *                                          package links it resolves through
 *     query.func/node_modules/             the native compiler for the host's platform
 *
 * An instance opens the read-only project once and serves every request from
 * that immutable state. On startup it verifies the packaged files, package
 * links, build inputs, and native compiler identity (set
 * `TYPEBOOK_VERIFY_INPUTS=0` to explicitly opt out).
 */
const here = path.dirname(fileURLToPath(import.meta.url))
/** Vercel's Node.js functions answer at most 4.5 MB. */
const maximumResponseBytes = 4_400_000

const immutableCacheControl = 'public, max-age=3600, s-maxage=31536000, immutable'
const deploymentScopedCacheControl = 'public, max-age=0, must-revalidate'
const deploymentScopedVercelCdnCacheControl = 'public, s-maxage=31536000'
const privateNoStore = 'private, no-store'

export interface QueryCacheOptions {
  readonly private?: boolean | undefined
  /**
   * True when the request URL carries a full source-freshness fingerprint
   * (`inspection` on `_reader/expansion`, or `identity` on `_reader/inspection`)
   * that `answerQuery()` validates with `409` on mismatch.
   */
  readonly fingerprinted?: boolean | undefined
}

/**
 * Cache headers for hosted fixed-source query responses:
 * - Content-fingerprinted `200` GET/HEAD responses (`_reader/expansion`, or
 *   `_reader/inspection` with `identity`) are immutable in both browser and CDN
 *   caches unless `private` mode (`TYPEBOOK_PRIVATE=1`) is enabled.
 * - Initial `_reader/inspection` responses without `identity` depend on
 *   imported types that can change across deploys without changing the page's
 *   `visible` fingerprint, so browsers/external proxies revalidate while
 *   Vercel's deployment-isolated Edge Network caches them for the deployment.
 * - Non-200 responses, `409` skew, errors, and `POST /_reader/update` are never cached.
 */
export function queryCacheHeaders(
  route: QueryRoute | undefined,
  method: string,
  status: number,
  options: QueryCacheOptions = {},
): Readonly<Record<string, string>> {
  if (
    options.private ||
    status !== 200 ||
    (method !== 'GET' && method !== 'HEAD') ||
    (route !== 'inspection' && route !== 'expansion')
  )
    return { 'cache-control': privateNoStore }
  if (route === 'expansion' || options.fingerprinted === true) return { 'cache-control': immutableCacheControl }
  return {
    'cache-control': deploymentScopedCacheControl,
    'vercel-cdn-cache-control': deploymentScopedVercelCdnCacheControl,
  }
}

export function queryCacheControl(
  route: QueryRoute | undefined,
  method: string,
  status: number,
  options: QueryCacheOptions = {},
): string {
  return queryCacheHeaders(route, method, status, options)['cache-control']!
}

interface OpenedReader {
  readonly site: QuerySite
  readonly tree: SourceTree
  readonly inspectionManifest: InspectionLookup
}

export interface QueryHandler {
  (request: IncomingMessage, response: ServerResponse): Promise<void>
  readonly close: () => Promise<void>
}

export function createQueryHandler(
  directory: string,
  options: { readonly env?: Readonly<Record<string, string | undefined>> } = {},
): QueryHandler {
  let opened: Promise<OpenedReader> | undefined
  const env = options.env ?? process.env

  async function open(): Promise<OpenedReader> {
    const started = performance.now()
    const verifyInputs = env['TYPEBOOK_VERIFY_INPUTS'] !== '0'
    const verifyInventory = async (): Promise<string> => {
      if (!verifyInputs) return ''
      const inventory = JSON.parse(await readFile(path.join(directory, inventoryFile), 'utf8')) as FunctionInventory
      if (inventory.format !== 2) throw new Error(`${inventoryFile} has format ${String(inventory.format)}; this function reads format 2`)
      const differences = inventoryDifferences(inventory, await heldFunction(directory, inventory))
      if (differences.length) throw new Error(`The function's files are not the ones it was packaged with: ${differences.slice(0, 8).join(', ')}`)
      const checked = Math.round(performance.now() - started)
      const links = Object.keys(inventory.links).length
      return `${Object.keys(inventory.files).length} packaged files${links ? ` and ${links} package links` : ''} checked in ${checked}ms, `
    }
    const [verifiedSummary, manifest, rawInspectionManifest, highlighter] = await Promise.all([
      verifyInventory(),
      readBuildManifest(directory),
      readInspectionManifest(directory),
      createQueryHighlighter(),
    ])
    // The copy has no Git metadata: it publishes the files the build published.
    const tree = new SourceTree(path.join(directory, 'project'), {
      recordedInventory: manifest.sources.published,
      settingsFile: manifest.settings.settingsFile,
    })
    if (verifyInputs) {
      // The inventory is what was packaged. This is what the build saw: its files, and where its package links led.
      // Client-only bundle inputs are served statically from `.vercel/output/static` and intentionally omitted from `query.func`.
      const changed = sourcesSinceBuild(manifest, tree, { includeClientFiles: false })
      if (changed.length) throw new Error(`The packaged project is not the one the site was built from: ${changed.slice(0, 8).join(', ')}`)
    }
    const inspectionManifest = createInspectionLookup(rawInspectionManifest)
    const site = new QuerySite(tree, highlighter, {
      packageSources: manifest.settings.packageSources,
      ...(manifest.settings.revision ? { revision: manifest.settings.revision } : {}),
      fixedSources: true,
      readOnlySources: true,
      ...(verifyInputs ? {} : { compilerIdentity: manifest.compiler as Fingerprint }),
      ...(rawInspectionManifest.examples ? { checkedExamples: rawInspectionManifest.examples } : {}),
    })
    const compiler = await site.compiler()
    if (verifyInputs && compiler.identity !== manifest.compiler) {
      await site.close()
      throw new Error('The packaged TypeScript compiler is not the one the site was built with')
    }
    console.log(`Opened the documentation reader: ${verifiedSummary}ready in ${Math.round(performance.now() - started)}ms`)
    return { site, tree, inspectionManifest }
  }

  const handle = (async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const privateMode = env['TYPEBOOK_PRIVATE'] === '1'
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'https://reader.invalid')
    // The route is the request's own path; a rewrite that names the function instead passes it as `route`.
    const route = queryRoute(url.pathname.replace(/^.*\/(_reader\/[^/]+)$/, '$1')) ?? queryRoute(`_reader/${url.searchParams.get('route') ?? ''}`)
    url.searchParams.delete('route')
    const cacheOptions: QueryCacheOptions = {
      private: privateMode,
      fingerprinted: route === 'expansion' || url.searchParams.has('identity'),
    }
    if (!route) return send(response, 404, { status: 'missing' }, undefined, method, cacheOptions)
    let reader: OpenedReader
    try {
      reader = await (opened ??= open())
    } catch (error) {
      opened = undefined
      console.error('The documentation reader could not be opened', error)
      return send(response, 503, { status: 'unavailable' }, route, method, cacheOptions)
    }
    try {
      const answer = await answerQuery(reader.site, reader.tree, route, url, method, () => body(request), {
        inspectionManifest: reader.inspectionManifest,
      })
      return send(response, answer.status, answer.value, route, method, cacheOptions)
    } catch (error) {
      console.error(`Answering ${url.pathname} failed`, error)
      return send(response, 500, { status: 'failed' }, route, method, cacheOptions)
    }
  }) as QueryHandler

  Object.defineProperty(handle, 'close', {
    value: async () => {
      const current = opened
      opened = undefined
      if (!current) return
      try {
        const reader = await current
        await reader.site.close()
      } catch {
        // An instance that failed to open has nothing left to close.
      }
    },
  })

  return handle
}

const defaultHandler = createQueryHandler(here)

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  return defaultHandler(request, response)
}

function send(
  response: ServerResponse,
  status: number,
  value: unknown,
  route: QueryRoute | undefined,
  method: string,
  cacheOptions: QueryCacheOptions,
): void {
  let text = JSON.stringify(value)
  if (Buffer.byteLength(text) > maximumResponseBytes) {
    status = 500
    text = JSON.stringify({ status: 'too-large' })
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...queryCacheHeaders(route, method, status, cacheOptions),
  })
  response.end(text)
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    length += (chunk as Buffer).length
    // An update request names a page and its expanded definitions: small.
    if (length > 1_000_000) throw new SyntaxError('The request is too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
