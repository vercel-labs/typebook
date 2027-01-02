import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { Reads } from './answers.ts'
import { readBuildManifest, readerIdentity, sourcesSinceBuild, type BuildManifest } from './build.ts'
import { readerColorStylesheet } from './color-theme.ts'
import { CodeHighlighter } from './highlight.ts'
import type { PackageSources } from './examples.ts'
import { answerQuery, queryRoute } from './reader-answers.ts'
import { CaptureMedia } from './onboarding/capture-media.ts'
import { DocumentationSite } from './site.ts'
import { hasInventory, isContainedFile, isListed } from './source-files.ts'
import { isSourcePath } from './source-paths.ts'
import { SourceTree } from './sources.ts'
import { relativeUrl } from './urls.ts'
import { openRevisionStream } from './revision-stream.ts'
import { settingsFile, settingsPath } from './configuration.ts'
import { compileVercelRedirect, type VercelRedirect } from './vercel-output.ts'

export interface ReaderOptions {
  readonly root: string
  /** Documentation settings relative to root; defaults to documentation/typebook.json. */
  readonly settingsFile?: string | undefined
  /** A local capture collection holding Getting started's captured media. */
  readonly mediaRoot?: string | undefined
  /** Captured media found some other way, as a built site's copies. */
  readonly captures?: CaptureMedia | undefined
  /** Built package directories compiled from sources other than the package's rootDir (`dist/reference-host` → `examples/reference-app`). */
  readonly packageSources?: PackageSources | undefined
  /** The source revision the project is at, for Files' GitHub links; undefined when it is not known. */
  readonly revision?: string | undefined
  /** Write pages for hosting: their sources never change, so they never ask for updates. */
  readonly fixedSources?: boolean | undefined
  /**
   * The files a build published (`BuildManifest.sources.published`). A built
   * site is served with them, wherever it was copied; otherwise Git's inventory
   * decides.
   */
  readonly published?: readonly string[] | undefined
  /** Pre-bundled browser assets directory (used by browser-test runs to avoid re-running esbuild per fixture server). */
  readonly assetsDir?: string | undefined
}

export interface DevelopmentReaderOptions extends ReaderOptions {
  readonly port: number
  readonly host: string
  /**
   * A built site to serve while the sources are as it was built from: its
   * pages and files are sent as written, and inspection, expansion and
   * updates are answered from the sources. After an edit, pages are the
   * current ones, as in development.
   */
  readonly built?: string | undefined
  /** `vercel.json`-style redirects evaluated before static files and pages. */
  readonly redirects?: readonly VercelRedirect[] | undefined
}

/**
 * The answer for a route a static copy of the reader can hold: a page, an
 * asset, the search catalog or a media file. Inspection, expansion, updates
 * and events are answered by a running reader.
 *
 * A `body` is made by the reader from what it has read: a document, the
 * search catalog, an asset, a media page. A `file` is sent as it is on disk
 * when it is sent: a medium of the project, or a capture. The reader holds
 * nothing of its bytes, so whoever keeps a copy looks at the file again
 * before relying on it (`buildSiteFrom`).
 */
export type StaticAnswer =
  | { readonly status: 200 | 404; readonly type: string; readonly body: string | Buffer }
  | { readonly status: 200; readonly type: string; readonly file: string }

/** The sources of one project and the reader over them, without a server. */
export interface Reader {
  readonly tree: SourceTree
  readonly site: DocumentationSite
  /** `portable` asks for a document as a site that is kept holds it (`DocumentationSite.document`). */
  readonly staticAnswer: (route: string, options?: { readonly portable?: boolean; readonly reads?: Reads }) => Promise<StaticAnswer | undefined>
  readonly assetNames: readonly string[]
}

/** A running development reader: its server, and the sources and site it serves. */
export interface DevelopmentReader {
  readonly server: http.Server
  readonly tree: SourceTree
  readonly site: DocumentationSite
  /** Stops serving, then releases the compiler and reports how. */
  readonly close: () => Promise<void>
}

const types: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.cast': 'application/x-asciicast',
}

const implementation = path.resolve(import.meta.dirname, '..')

export async function openReader(options: ReaderOptions): Promise<Reader> {
  const tree = new SourceTree(options.root, {
    ...(options.published ? { recordedInventory: options.published } : {}),
    ...(options.settingsFile !== undefined ? { settingsFile: settingsPath(options.settingsFile) } : {}),
  })
  // What is published comes from Git, or from the build being served; a reader that cannot tell publishes nothing.
  if (!hasInventory(tree))
    throw new Error(
      `${tree.root} has no Git inventory of its own files, so the reader cannot tell which files it may publish. ` +
        'Read a Git work tree whose files are tracked or untracked and not ignored, or serve a site built from one.',
    )
  const [highlighter, assets] = await Promise.all([
    CodeHighlighter.create(),
    options.assetsDir
      ? readerAssets(options.assetsDir)
      : existsSync(path.join(implementation, 'src/reader/main.ts'))
        ? bundleAssets({ sourcemap: true })
        : readerAssets(options.assetsDir),
  ])
  const site = new DocumentationSite(tree, highlighter, {
    ...(options.captures ? { captures: options.captures } : options.mediaRoot ? { captures: new CaptureMedia(options.mediaRoot) } : {}),
    ...(options.packageSources ? { packageSources: options.packageSources } : {}),
    ...(options.revision ? { revision: options.revision } : {}),
    ...(options.fixedSources ? { fixedSources: true } : {}),
  })

  async function staticAnswer(route: string, options: { readonly portable?: boolean; readonly reads?: Reads } = {}): Promise<StaticAnswer | undefined> {
    const reads = options.reads ?? new Reads()
    // Built when a reader first searches, from the current answers; queries run in the reader's worker.
    if (route === '_reader/search-catalog')
      return { status: 200, type: types['.json']!, body: JSON.stringify(await site.caches.search.read('', reads)) }
    if (route.startsWith('_reader/')) {
      const asset = assets.get(route.slice('_reader/'.length))
      return asset && { status: 200, ...asset }
    }
    if (route.startsWith('_client/')) {
      const clientEntries = await site.clientEntries(reads)
      const asset = await site.clientBundler.asset(route, { clientEntries }, reads, { portable: options.portable })
      return asset && { status: 200, type: asset.type, body: asset.body }
    }
    if (route.startsWith('_media/')) {
      const file = route.slice('_media/'.length)
      if (!isPublicFile(tree, file, reads)) return undefined
      const type = types[path.extname(file)] ?? 'application/octet-stream'
      if (file.endsWith('.html')) {
        // A media page names other media as `{{media:name}}`, as the original's media pages do.
        // It is text the reader rewrites, so it is read as the sources' other text is.
        const text = tree.read(file, reads).text
        return text === undefined ? undefined : { status: 200, type, body: await withMediaUrls(route, text, reads) }
      }
      const absolute = path.join(tree.root, file)
      return (await isFile(absolute)) ? { status: 200, type, file: absolute } : undefined
    }
    if (route.startsWith('_capture/')) {
      const media = await site.mediaFile(route.slice('_capture/'.length), reads)
      if (media?.kind !== 'capture') return undefined
      return { status: 200, type: types[path.extname(media.file).toLowerCase()] ?? 'application/octet-stream', file: media.file }
    }
    const configuration = await site.caches.configuration.read('', reads)
    for (const entry of configuration.passthrough) {
      if (!route.startsWith(`${entry.to}/`)) continue
      const relative = route.slice(entry.to.length + 1)
      if (!isSourcePath(relative)) return undefined
      const source = path.posix.join(entry.from, relative)
      if (!isContainedFile(tree.root, source)) return undefined
      return {
        status: 200,
        type: types[path.extname(relative).toLowerCase()] ?? 'application/octet-stream',
        file: path.join(tree.root, source),
      }
    }
    const document = await site.document(route, { ...options, reads })
    return document && { status: document.status, type: types['.html']!, body: document.html }
  }

  async function withMediaUrls(from: string, text: string, reads: Reads): Promise<string> {
    const names = [...new Set([...text.matchAll(/\{\{media:([^}]+)\}\}/g)].map((match) => match[1]!))]
    const urls = new Map<string, string>()
    for (const name of names) {
      const media = await site.mediaFile(name, reads)
      urls.set(name, relativeUrl(from, media?.kind === 'text' ? `_media/${media.file}` : `_capture/${name}`))
    }
    return text.replace(/\{\{media:([^}]+)\}\}/g, (_match, name: string) => urls.get(name)!)
  }

  return { tree, site, staticAnswer, assetNames: [...assets.keys()].map((name) => `_reader/${name}`) }
}

/**
 * Serves the current source state. Each response is computed synchronously from
 * one revision, so a page, its navigation and its inspection answers never mix
 * source states. Only the current state is kept; older pages are either still
 * consistent with it or are offered a coherent update.
 */
export async function startDevelopmentReader(options: DevelopmentReaderOptions): Promise<DevelopmentReader> {
  const manifest = options.built ? await readBuildManifest(options.built) : undefined
  if (manifest && options.settingsFile !== undefined && settingsPath(options.settingsFile) !== (manifest.settings.settingsFile ?? settingsFile))
    throw new Error(`${options.built} was built with --config ${manifest.settings.settingsFile ?? settingsFile}; serve uses the same configuration`)
  // A built site's pages were rendered with its captured media, which it holds.
  const captures = manifest && builtCaptures(options.built!, manifest)
  // A built site publishes what its build published; the manifest's checks below see whether its sources still match.
  const reader = await openReader(manifest ? { ...options, settingsFile: manifest.settings.settingsFile, ...(captures && { captures }), published: manifest.sources.published } : options)
  const { tree, site } = reader
  let built: Awaited<ReturnType<typeof builtSite>> | undefined
  const listeners = new Set<http.ServerResponse>()
  const lifetime = randomUUID()
  tree.onChange((change) => {
    for (const listener of listeners)
      listener.write(`event: revision\ndata: ${JSON.stringify({ revision: change.revision, inputs: change.inputs })}\n\n`)
  })
  const server = http.createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      console.error(error)
      // A response that has already started is terminated rather than given an error body.
      if (response.headersSent) return void response.destroy()
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(error instanceof Error ? error.stack : String(error))
    })
  })

  const compiledRedirects = (options.redirects ?? []).map((redirect) => {
    const compiled = compileVercelRedirect(redirect)
    return {
      regex: new RegExp(compiled.src),
      location: compiled.headers?.['Location'] ?? '',
      status: compiled.status ?? 308,
      has: compiled.has,
      missing: compiled.missing,
    }
  })

  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://reader')
    const redirected = matchRedirect(compiledRedirects, request, url)
    if (redirected) {
      response.writeHead(redirected.status, { location: redirected.location })
      response.end()
      return
    }
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      const indexRoute = `${decodeURIComponent(url.pathname).replace(/^\/+/, '')}index.html`
      const candidate =
        built && tree.revision === built.revision ? await built.answer(indexRoute) : await reader.staticAnswer(indexRoute)
      if (candidate?.status === 200) {
        response.writeHead(302, { location: `${url.pathname}index.html${url.search}` })
        response.end()
        return
      }
    }
    const route = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'

    if (route === '_reader/events') {
      listeners.add(response)
      openRevisionStream(response, { revision: tree.revision, lifetime }, () => listeners.delete(response))
      return
    }
    const query = queryRoute(route)
    if (query) {
      const answer = await answerQuery(site, tree, query, url, request.method ?? 'GET', () => body(request), {
        portable: Boolean(built && tree.revision === built.revision),
      })
      return json(response, answer.status, answer.value)
    }
    if (route === '_reader/work') return json(response, 200, await work(site, tree))
    // The built site is what readers see until the sources change; its captured media are the build's copies.
    const answer = built && (tree.revision === built.revision || route.startsWith('_capture/')) ? await built.answer(route) : await reader.staticAnswer(route)
    if (!answer) return notFound(response)
    if ('file' in answer) return serveFile(request, response, answer.file, answer.type)
    // Revalidated on every use, so an edit is seen at once; unchanged, the browser keeps its copy.
    const etag = `"${createHash('sha256').update(answer.body).digest('base64url').slice(0, 27)}"`
    if (answer.status === 200 && matches(request, etag)) return void response.writeHead(304, { etag, 'cache-control': 'no-cache' }).end()
    response.writeHead(answer.status, { 'content-type': answer.type, 'cache-control': 'no-cache', ...(answer.status === 200 && { etag }) })
    response.end(answer.body)
  }

  try {
    built = manifest ? await builtSite(options.built!, manifest, tree, () => site.compiler()) : undefined
    tree.watch()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(options.port, options.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    tree.close()
    try { await site.close() } catch (release) {
      throw new AggregateError([error, release], 'Starting the reader failed, and its compiler could not be closed cleanly')
    }
    throw error
  }
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= (async () => {
      for (const listener of listeners) listener.end()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
      tree.close()
      await site.close()
    })())
  return { server, tree, site, close }
}

function builtCaptures(directory: string, manifest: BuildManifest): CaptureMedia {
  const copies = Object.entries(manifest.files).filter(([route]) => route.startsWith('_capture/'))
  return CaptureMedia.copies(new Map(copies.map(([route, { sha256 }]) => [sha256, path.join(directory, route)])))
}

/**
 * Whether `_media/` may send a project file. The inventory owns selection and
 * path eligibility; the route does not impose another format restriction.
 */
export function isPublicFile(tree: SourceTree, file: string, reads = new Reads()): boolean {
  return isListed(tree, reads, file)
}

/**
 * A built site served as written, while the sources are as it was built
 * from; anything else would show pages the sources no longer give.
 */
async function builtSite(directory: string, manifest: BuildManifest, tree: SourceTree, compiler: () => Promise<{ readonly identity: string }>) {
  const reader = await readerIdentity()
  if (manifest.reader.name !== reader.name || manifest.reader.version !== reader.version)
    throw new Error(`${directory} was built by ${manifest.reader.name} ${manifest.reader.version}; this is ${reader.name} ${reader.version}. Build it again.`)
  const changed = sourcesSinceBuild(manifest, tree)
  if (changed.length)
    throw new Error(`The sources changed since ${directory} was built: ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? `, and ${changed.length - 8} more` : ''}. Build again, or use \`dev\` to read the current sources.`)
  if ((await compiler()).identity !== manifest.compiler)
    throw new Error(`${directory} was built with another TypeScript compiler (${manifest.compiler.slice(0, 16)}…). Build it again.`)
  return {
    revision: tree.revision,
    async answer(route: string): Promise<StaticAnswer> {
      const entry = manifest.files[route]
      const type = route === '_reader/search-catalog' ? types['.json']! : (types[path.extname(route)] ?? 'application/octet-stream')
      if (!entry) return { status: 404, type: 'text/plain; charset=utf-8', body: 'Not found' }
      return { status: 200, type, file: path.join(directory, route) }
    },
  }
}

interface Asset {
  readonly type: string
  readonly body: string | Buffer
}

/**
 * The reader's browser code, styles and fonts. A development checkout bundles
 * them from its sources; an installed package holds them as its build wrote them.
 * An explicit `assetsDir` (used by browser-test runs that bundle once up front)
 * is read directly like an installed package's `dist/assets`.
 */
export async function readerAssets(assetsDir?: string): Promise<Map<string, Asset>> {
  const assets = new Map<string, Asset>()
  const directory =
    assetsDir ??
    (existsSync(path.join(implementation, 'src/reader/main.ts')) ? undefined : path.join(implementation, 'dist/assets'))
  if (directory) {
    for (const name of await assetFiles(directory))
      assets.set(name, { type: types[path.extname(name)]!, body: await readFile(path.join(directory, name)) })
    return assets
  }
  for (const [name, asset] of await bundleAssets()) assets.set(name, asset)
  return assets
}

async function assetFiles(directory: string): Promise<readonly string[]> {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort()
}

/**
 * Canonical CSS Cascade Layer order emitted at the very top of `reader.css`.
 * Per CSS Cascade Level 5 §6.4.1, dot-separated names form nested sub-layers
 * under a shared parent tree; nesting Typebook and site layers inside `axm.*`
 * between `axm.layout` and `axm.sim`/`axm.regimes` guarantees that
 * `@design-axioms/color`'s `axm.regimes` (`prefers-contrast` and
 * `forced-colors`) genuinely outranks every author and site layer across all
 * browsers.
 */
export const cascadeLayerOrder = `@layer
  axm.tokens,
  axm.surfaces,
  axm.states,
  axm.utilities,
  axm.layout,
  axm.typebook.reset,
  axm.typebook.base,
  axm.typebook.components,
  axm.instruments,
  axm.site.editorial,
  axm.site.instruments,
  axm.site.page,
  axm.site.stage,
  axm.sim,
  axm.regimes;`

/**
 * Extracts `@property` at-rules so they can be emitted at stylesheet top level
 * rather than nested inside `@scope` or a style rule (where CSS parsers drop
 * them per CSS Properties & Values Level 1).
 */
export function extractAtPropertyRules(css: string): { readonly properties: string; readonly body: string } {
  const properties: string[] = []
  let body = ''
  let index = 0
  let copyFrom = 0
  while (index < css.length) {
    if (css[index] === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      index = end < 0 ? css.length : end + 2
      continue
    }
    if (css[index] === '"' || css[index] === "'") {
      const quote = css[index]
      index++
      while (index < css.length && css[index] !== quote) {
        if (css[index] === '\\') index++
        index++
      }
      index++
      continue
    }
    if (css.startsWith('@property', index) && !/[\w-]/.test(css[index + '@property'.length] ?? '')) {
      const open = css.indexOf('{', index)
      if (open < 0) break
      let depth = 1
      let cursor = open + 1
      while (cursor < css.length && depth > 0) {
        const ch = css[cursor]
        if (ch === '/' && css[cursor + 1] === '*') {
          const end = css.indexOf('*/', cursor + 2)
          cursor = end < 0 ? css.length : end + 2
          continue
        }
        if (ch === '"' || ch === "'") {
          const quote = ch
          cursor++
          while (cursor < css.length && css[cursor] !== quote) {
            if (css[cursor] === '\\') cursor++
            cursor++
          }
        } else if (ch === '{') {
          depth++
        } else if (ch === '}') {
          depth--
        }
        cursor++
      }
      body += css.slice(copyFrom, index)
      properties.push(css.slice(index, cursor).trim())
      // Consume a single trailing newline left behind by the extracted rule.
      if (css[cursor] === '\r' && css[cursor + 1] === '\n') cursor += 2
      else if (css[cursor] === '\n') cursor++
      index = cursor
      copyFrom = cursor
      continue
    }
    index++
  }
  body += css.slice(copyFrom)
  return { properties: properties.join('\n'), body: body.replace(/^\n+/, '') }
}

/**
 * Unwraps a top-level `@layer axm.layout { ... }` block emitted by
 * `@design-axioms/layout >= 0.1.0-alpha.19` so Typebook can wrap the inner rules
 * once inside `@layer axm.layout { @scope (...) { ... } }` without creating a
 * nested `axm.layout.axm.layout` sublayer.
 */
function unwrapAxiomaticLayoutLayer(css: string): string {
  const header = /^@layer\s+axm\.layout\s*\{\s*\n?/;
  let out = css;
  let result = '';
  let i = 0;
  while (i < out.length) {
    const slice = out.slice(i);
    const match = header.exec(slice);
    if (!match || (i > 0 && out[i - 1] !== '\n')) {
      const nextNl = out.indexOf('\n', i);
      if (nextNl === -1) {
        result += slice;
        break;
      }
      result += out.slice(i, nextNl + 1);
      i = nextNl + 1;
      continue;
    }
    let depth = 1;
    let cursor = i + match[0].length;
    while (cursor < out.length && depth > 0) {
      if (out[cursor] === '{') depth++;
      else if (out[cursor] === '}') depth--;
      cursor++;
    }
    const inner = out.slice(i + match[0].length, cursor - 1).replace(/^  /gm, '');
    result += inner;
    i = cursor;
  }
  return result;
}

/**
 * Wraps a layout stylesheet in `@layer axm.layout { @scope (<root>) to (.axm-specimen) { ... } }`
 * with any `@property` registrations hoisted to stylesheet top level.
 */
function scopeLayoutStylesheet(css: string, root: string): string {
  const { properties, body } = extractAtPropertyRules(unwrapAxiomaticLayoutLayer(css))
  const scoped = `@layer axm.layout {\n@scope (${root}) to (.axm-specimen) {\n${body}\n}\n}\n`
  return properties ? `${properties}\n${scoped}` : scoped
}

/**
 * The layout package's stylesheet, applying inside a source explorer and nowhere
 * else (stopping at `.axm-specimen` boundaries). `@scope` keeps zero added
 * specificity and `@layer axm.layout` keeps the reader's own layers above it.
 */
async function sourceExplorerLayoutStylesheet(): Promise<string> {
  // Resolved when a checkout bundles: the installed reader holds the result and not the package.
  const published = await readFile(fileURLToPath(import.meta.resolve('@design-axioms/layout/more.css')), 'utf8')
  return scopeLayoutStylesheet(published, '[data-source-explorer]')
}

/**
 * Core Axiomatic layout rules scoped strictly to `<axiomatic-layout>`, plus
 * standalone Shell geometry from `@design-axioms/layout/shell.css` scoped to
 * `.page-layout`, leaving guides, specimens, and unrelated elements carrying
 * `data-axm` or `data-axm-mechanical` untouched.
 */
async function coreLayoutStylesheet(): Promise<string> {
  const [published, shell] = await Promise.all([
    readFile(fileURLToPath(import.meta.resolve('@design-axioms/layout/style.css')), 'utf8'),
    readFile(fileURLToPath(import.meta.resolve('@design-axioms/layout/shell.css')), 'utf8'),
  ])
  // Inside `@scope (axiomatic-layout)`, selectors without `:scope` match only
  // descendants, so root `axiomatic-layout` rules include `:scope` explicitly.
  const rootAwarePublished = unwrapAxiomaticLayoutLayer(published)
    .replace(/^axiomatic-layout(\[hidden\])?\s*\{/gm, ':scope$1, axiomatic-layout$1 {')
    .replace(/:where\(axiomatic-layout,/g, ':where(:scope, axiomatic-layout,')
  const { properties: shellProperties, body: shellBody } = extractAtPropertyRules(unwrapAxiomaticLayoutLayer(shell))
  const scopedShell = shellBody
    .replace(/\[data-axm=(?:"Shell"|'Shell'|Shell)(?:\s+i)?\]/gi, ':where(.page-layout)[data-axm="Shell" i]')
    .replace(/(\[data-axm-mechanical(?:=slot)?\])/g, ':where(.page-layout) > $1')
  const layeredShell = `@layer axm.layout {\n${scopedShell}\n}\n`
  return `${scopeLayoutStylesheet(rootAwarePublished, 'axiomatic-layout')}${shellProperties ? `${shellProperties}\n` : ''}${layeredShell}`
}

/**
 * Inline Switcher layout rules from `@design-axioms/layout/inline.css`, scoped
 * to `.code-block` and `.source-listing` so guide prose and authored examples stay isolated.
 */
async function inlineLayoutStylesheet(): Promise<string> {
  const published = await readFile(fileURLToPath(import.meta.resolve('@design-axioms/layout/inline.css')), 'utf8')
  return scopeLayoutStylesheet(published, '.code-block, .source-listing')
}

/**
 * Scrollport layout rules from `@design-axioms/layout/scroll.css` for
 * `<axiomatic-scroll>` (e.g. wide prose tables), stopping at `.axm-specimen`.
 */
async function scrollLayoutStylesheet(): Promise<string> {
  const published = await readFile(fileURLToPath(import.meta.resolve('@design-axioms/layout/scroll.css')), 'utf8')
  return scopeLayoutStylesheet(published, ':root')
}

/**
 * Bundles the browser code from this checkout's sources. Development keeps
 * inline source maps; a package holds the code without them.
 */
export async function bundleAssets(options: { readonly sourcemap: boolean } = { sourcemap: true }): Promise<Map<string, Asset>> {
  // Only a development checkout has esbuild; an installed reader serves the assets its package holds.
  const { build } = await import('esbuild')
  const [core, worker, features] = await Promise.all([
    // Self-contained core `reader.js` with zero top-level static imports so editorial
    // pages execute in one round-trip and dev/test wrappers can prepend statements cleanly.
    build({
      entryPoints: [path.join(implementation, 'src/reader/main.ts')],
      bundle: true,
      write: false,
      format: 'esm',
      target: 'es2022',
      minify: !options.sourcemap,
      sourcemap: options.sourcemap && 'inline',
      // Source map paths are relative to the checkout, wherever the command runs.
      absWorkingDir: implementation,
      logLevel: 'warning',
    }),
    build({
      entryPoints: [path.join(implementation, 'src/search/worker.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
      minify: !options.sourcemap,
      sourcemap: options.sourcemap && 'inline',
      absWorkingDir: implementation,
      logLevel: 'warning',
    }),
    // Bundle all on-demand reader features and lazy Lit components together with
    // splitting so shared `lit`, layout, `@typebook/json`, and context code loads
    // once and custom elements are never defined twice.
    build({
      entryPoints: {
        shell: path.join(implementation, 'src/reader/shell.ts'),
        declaration: path.join(implementation, 'src/reader/declaration.ts'),
        inspection: path.join(implementation, 'src/reader/inspection.ts'),
        search: path.join(implementation, 'src/reader/search.ts'),
        'live-update': path.join(implementation, 'src/reader/live-update.ts'),
        'entry-restoration': path.join(implementation, 'src/reader/entry-restoration.ts'),
        'orientation-map': path.join(implementation, 'src/reader/orientation-map.ts'),
        'source-explorer': path.join(implementation, 'src/reader/source-explorer.ts'),
        'code-callout-navigation': path.join(implementation, 'src/reader/code-callout-navigation.ts'),
        'code-reflow': path.join(implementation, 'src/reader/code-reflow.ts'),
        scroll: path.join(implementation, 'src/reader/scroll.ts'),
        'prose-diff': path.join(implementation, 'src/reader/prose-component.ts'),
        'json-view': path.join(implementation, 'src/reader/json-component.ts'),
      },
      outdir: implementation,
      bundle: true,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
      write: false,
      format: 'esm',
      target: 'es2022',
      loader: { '.css': 'text' },
      minify: !options.sourcemap,
      sourcemap: options.sourcemap && 'inline',
      absWorkingDir: implementation,
      logLevel: 'warning',
    }),
  ])
  const fonts = (await readFile(path.join(implementation, 'fonts/style.css'), 'utf8')).replaceAll("url('./", "url('fonts/")
  const symbolIconCss = await readFile(path.join(implementation, 'src/shared/symbol-icon/symbol-icon.css'), 'utf8')
  const css = [
    cascadeLayerOrder,
    fonts,
    `@layer axm.typebook.components {\n${symbolIconCss}\n}`,
    readerColorStylesheet(),
    await sourceExplorerLayoutStylesheet(),
    await coreLayoutStylesheet(),
    await inlineLayoutStylesheet(),
    await scrollLayoutStylesheet(),
    await readFile(path.join(implementation, 'src/reader/reader.css'), 'utf8'),
  ].join('\n')
  const assets = new Map<string, Asset>([
    ['reader.js', { type: types['.js']!, body: core.outputFiles[0]!.text }],
    ['reader.css', { type: types['.css']!, body: css }],
    ['search-worker.js', { type: types['.js']!, body: worker.outputFiles[0]!.text }],
  ])
  const featureFiles = [...features.outputFiles]
    .map((file) => ({ name: path.relative(implementation, file.path).split(path.sep).join('/'), body: file.text }))
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const { name, body } of featureFiles) assets.set(name, { type: types[path.extname(name)]!, body })
  for (const font of ['Geist-Variable.woff2', 'GeistMono-Variable.woff2'])
    assets.set(`fonts/${font}`, { type: types['.woff2']!, body: await readFile(path.join(implementation, 'fonts', font)) })
  return assets
}

async function work(site: DocumentationSite, tree: SourceTree) {
  return {
    revision: tree.revision,
    sources: tree.work,
    compiler: (await site.compiler()).work,
    highlighting: site.highlighter.work,
    caches: Object.fromEntries(Object.values(site.caches).map((cache) => [cache.name, cache.work])),
  }
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/**
 * A file sent as it is, with byte ranges so a video can be played from any point.
 *
 * Open before sending headers so an unreadable file returns an error. Keep
 * metadata and streamed bytes on the same file handle, closing it when the
 * transfer finishes or fails.
 */
async function serveFile(request: http.IncomingMessage, response: http.ServerResponse, file: string, type: string): Promise<void> {
  const opened = await open(file)
  try {
    const { size, mtimeMs } = await opened.stat()
    // A file is identified by its size and modification time, as static file servers do.
    const etag = `W/"${size.toString(36)}-${Math.round(mtimeMs).toString(36)}"`
    if (matches(request, etag)) return void response.writeHead(304, { etag, 'cache-control': 'no-cache' }).end()
    const range = byteRange(request.headers.range, size)
    if (range === 'unsatisfiable') return void response.writeHead(416, { 'content-range': `bytes */${size}` }).end()
    if (range) {
      const { start, end } = range
      response.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' })
    } else {
      response.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-cache', etag })
    }
    // The handle is closed below, on every path, so the stream does not close it.
    await pipeline(opened.createReadStream({ ...range, autoClose: false }), response).catch((error: unknown) => {
      // A client that disconnects, as a video player does when it seeks, ends the transfer without a failure.
      if (!clientDisconnected.has((error as NodeJS.ErrnoException).code)) throw error
    })
  } finally {
    await opened.close()
  }
}

/** How `pipeline` reports a response that closed with no error of its own, part way or before the first byte. */
const clientDisconnected: ReadonlySet<string | undefined> = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_UNABLE_TO_PIPE'])

/** Whether the browser already holds this version (`If-None-Match`, RFC 9110 §13.1.2, weak comparison). */
function matches(request: http.IncomingMessage, etag: string): boolean {
  const header = request.headers['if-none-match']
  if (!header) return false
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '')
  return header.split(',').some((tag) => tag.trim() === '*' || opaque(tag) === opaque(etag))
}

/**
 * The bytes a single `Range: bytes=…` asks for (RFC 9110 §14.1.2): `a-b`, `a-`,
 * or the last `n` bytes as `-n`, which is the whole file when `n` is larger.
 * Undefined when there is no single byte range, so the whole file is sent.
 */
export function byteRange(header: string | undefined, size: number): { readonly start: number; readonly end: number } | 'unsatisfiable' | undefined {
  const range = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!range || (!range[1] && !range[2])) return undefined
  if (!range[1]) {
    const suffix = Number(range[2])
    if (suffix === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(range[1])
  const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

function json(response: http.ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': types['.json']!, 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

function notFound(response: http.ServerResponse): void {
  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  response.end('Not found')
}

interface CompiledRedirectRule {
  readonly regex: RegExp
  readonly location: string
  readonly status: number
  readonly has?: readonly Record<string, unknown>[] | undefined
  readonly missing?: readonly Record<string, unknown>[] | undefined
}

function matchRedirect(
  rules: readonly CompiledRedirectRule[],
  request: http.IncomingMessage,
  url: URL,
): { readonly status: number; readonly location: string } | undefined {
  if (!rules.length) return undefined
  const pathname = decodeURIComponent(url.pathname)
  for (const rule of rules) {
    const match = rule.regex.exec(pathname)
    if (!match) continue
    const captures: Record<string, string> = { ...(match.groups ?? {}) }
    if (rule.has && !rule.has.every((cond) => matchesCondition(cond, request, url, captures))) continue
    if (rule.missing && rule.missing.some((cond) => matchesCondition(cond, request, url))) continue
    const location = rule.location.replace(/\$([A-Za-z_][A-Za-z0-9_]*|\d+)/g, (full, name: string) => {
      if (/^\d+$/.test(name)) return match[Number(name)] ?? ''
      return Object.hasOwn(captures, name) ? (captures[name] ?? '') : full
    })
    const withQuery = url.search && !location.includes('?') ? `${location}${url.search}` : location
    return { status: rule.status, location: withQuery }
  }
  return undefined
}

function matchesCondition(
  condition: Record<string, unknown>,
  request: http.IncomingMessage,
  url: URL,
  captures?: Record<string, string>,
): boolean {
  const type = condition['type']
  const key = typeof condition['key'] === 'string' ? condition['key'] : undefined
  const expected = typeof condition['value'] === 'string' ? condition['value'] : undefined
  let actual: string | undefined
  if (type === 'query' && key) {
    actual = url.searchParams.get(key) ?? undefined
  } else if (type === 'header' && key) {
    const raw = request.headers[key.toLowerCase()]
    actual = Array.isArray(raw) ? raw.join(', ') : raw
  } else if (type === 'host') {
    actual = request.headers.host?.split(':')[0]
  } else if (type === 'cookie' && key) {
    const cookieHeader = request.headers.cookie ?? ''
    for (const part of cookieHeader.split(';')) {
      const [name, ...rest] = part.trim().split('=')
      if (name === key) {
        actual = rest.join('=')
        break
      }
    }
  }
  if (actual === undefined) return false
  if (expected === undefined) {
    if (captures && key) captures[key] = actual
    return true
  }
  const regex = new RegExp(`^${expected}$`)
  const matched = regex.exec(actual)
  if (!matched) return false
  if (captures && matched.groups) Object.assign(captures, matched.groups)
  return true
}

async function body(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
