import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBuildManifest, sourcesSinceBuild } from './build.ts'
import { CodeHighlighter } from './highlight.ts'
import { CaptureMedia } from './onboarding/capture-media.ts'
import { answerQuery, queryRoute } from './reader-answers.ts'
import { DocumentationSite } from './site.ts'
import { SourceTree } from './sources.ts'
import { heldFunction, inventoryDifferences, inventoryFile, type FunctionInventory } from './vercel-output.ts'

/**
 * The hosted reader's query function: a Vercel Node.js function (Build Output
 * API, `launcherType: Nodejs`) that answers `_reader/inspection`,
 * `_reader/expansion` and `_reader/update` for a built site, with the same
 * answers as `serve`. `vercel-output` writes it beside the static pages:
 *
 *     query.func/handler.mjs          this module, bundled
 *     query.func/typebook-build.json   the site's build manifest
 *     query.func/project/             the inputs the build read, the installed
 *                                      declarations the compiler reads, and the
 *                                      package links it resolves through
 *     query.func/captures/            the site's captured media, which its
 *                                      Getting started pages were rendered with
 *     query.func/node_modules/        the native compiler for the host's platform
 *
 * An instance opens the project once. It checks that every file and link the
 * function holds is the one it was packaged with (`inputs.json`), that the
 * packaged inputs, links included, are the ones the site was built from, and
 * that the compiler is the one it was built with; then it answers every
 * request from that state. The function's
 * files are read only; the compiler's example overlays go in the writable
 * temporary directory.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
/** Vercel's Node.js functions answer at most 4.5 MB. */
const maximumResponseBytes = 4_400_000

let opened: Promise<{ readonly site: DocumentationSite; readonly tree: SourceTree }> | undefined

async function open(): Promise<{ readonly site: DocumentationSite; readonly tree: SourceTree }> {
  const started = performance.now()
  const inventory = JSON.parse(await readFile(path.join(here, inventoryFile), 'utf8')) as FunctionInventory
  if (inventory.format !== 2) throw new Error(`${inventoryFile} has format ${String(inventory.format)}; this function reads format 2`)
  const differences = inventoryDifferences(inventory, await heldFunction(here, inventory))
  if (differences.length) throw new Error(`The function's files are not the ones it was packaged with: ${differences.slice(0, 8).join(', ')}`)
  const checked = Math.round(performance.now() - started)
  const manifest = await readBuildManifest(here)
  // The copy has no Git metadata: it publishes the files the build published.
  const tree = new SourceTree(path.join(here, 'project'), { recordedInventory: manifest.sources.published, settingsFile: manifest.settings.settingsFile })
  // The inventory is what was packaged. This is what the build saw: its files, and where its package links led.
  const changed = sourcesSinceBuild(manifest, tree)
  if (changed.length) throw new Error(`The packaged project is not the one the site was built from: ${changed.slice(0, 8).join(', ')}`)
  const copies = Object.entries(manifest.files).filter(([route]) => route.startsWith('_capture/'))
  const captures = CaptureMedia.copies(new Map(copies.map(([route, { sha256 }]) => [sha256, path.join(here, 'captures', route.slice('_capture/'.length))])))
  const site = new DocumentationSite(tree, await CodeHighlighter.create(), { captures, packageSources: manifest.settings.packageSources, ...(manifest.settings.revision ? { revision: manifest.settings.revision } : {}) })
  const compiler = await site.compiler()
  if (compiler.identity !== manifest.compiler) {
    await site.close()
    throw new Error('The packaged TypeScript compiler is not the one the site was built with')
  }
  const links = Object.keys(inventory.links).length
  console.log(`Opened the documentation reader: ${Object.keys(inventory.files).length} packaged files${links ? ` and ${links} package links` : ''} checked in ${checked}ms, ready in ${Math.round(performance.now() - started)}ms`)
  return { site, tree }
}

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'https://reader.invalid')
  // The route is the request's own path; a rewrite that names the function instead passes it as `route`.
  const route = queryRoute(url.pathname.replace(/^.*\/(_reader\/[^/]+)$/, '$1')) ?? queryRoute(`_reader/${url.searchParams.get('route') ?? ''}`)
  url.searchParams.delete('route')
  if (!route) return send(response, 404, { status: 'missing' })
  let reader
  try {
    reader = await (opened ??= open())
  } catch (error) {
    opened = undefined
    console.error('The documentation reader could not be opened', error)
    return send(response, 503, { status: 'unavailable' })
  }
  try {
    const answer = await answerQuery(reader.site, reader.tree, route, url, request.method ?? 'GET', () => body(request))
    return send(response, answer.status, answer.value)
  } catch (error) {
    console.error(`Answering ${url.pathname} failed`, error)
    return send(response, 500, { status: 'failed' })
  }
}

function send(response: ServerResponse, status: number, value: unknown): void {
  let text = JSON.stringify(value)
  if (Buffer.byteLength(text) > maximumResponseBytes) {
    status = 500
    text = JSON.stringify({ status: 'too-large' })
  }
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' })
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
