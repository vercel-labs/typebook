import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import posix from 'node:path/posix'
import type { Plugin } from 'esbuild'
import { AnswerCache, Reads } from './answers.ts'
import type { DocumentationConfiguration } from './configuration.ts'
import { fingerprint, fingerprintValue, type Fingerprint } from './fingerprint.ts'
import { Installation, installationDirectory, observeMarker } from './installations.ts'
import { isSourcePath } from './source-paths.ts'
import type { SourceTree } from './sources.ts'

export interface ClientBundleAsset {
  readonly route: string
  readonly type: string
  readonly body: Buffer
}

export interface ClientEntryBundle {
  readonly route: string
  readonly source: string
  readonly fingerprint: Fingerprint
  readonly assets: Readonly<Record<string, ClientBundleAsset>>
  readonly companionStylesheets: readonly string[]
}

export interface ClientSplittingBundle {
  readonly fingerprint: Fingerprint
  readonly assets: Readonly<Record<string, ClientBundleAsset>>
  readonly companionStylesheets: Readonly<Record<string, readonly string[]>>
}

const mimeTypes: Readonly<Record<string, string>> = {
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
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
}

/** Whether `file` is a TypeScript/JSX client entry that always requires bundling. */
export function isTypeScriptClientSource(file: string): boolean {
  return /\.(?:[cm]?ts|tsx|jsx)$/i.test(file)
}

/** Whether `file` is a JS/TS client entry supported on `pages[]` entries. */
export function isClientScriptSource(file: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)
}

/** Whether `file` is a CSS client entry supported on `pages[]` entries. */
export function isClientStylesheetSource(file: string): boolean {
  return /\.css$/i.test(file)
}

/** Canonical `_client/...` route for a project-relative client source file. */
export function clientEntryRoute(sourceFile: string): string {
  const normalized = posix.normalize(sourceFile.replaceAll('\\', '/')).replace(/^\/+/, '')
  if (isClientStylesheetSource(normalized)) return `_client/${normalized}`
  return `_client/${normalized.replace(/\.(?:[cm]?[jt]s|[jt]sx)$/i, '')}.js`
}

function contentTypeFor(route: string): string {
  return mimeTypes[posix.extname(route).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Resolves an explicitly declared `_client/...` entry route to its
 * project-relative source file. Never probes the filesystem for undeclared
 * routes so excluded or hidden project files cannot be disclosed.
 */
export function resolveClientEntrySource(
  configuration: Pick<DocumentationConfiguration, 'clientEntries'>,
  route: string,
): string | undefined {
  if (!route.startsWith('_client/')) return undefined
  const configured = configuration.clientEntries[route]
  if (configured === undefined || !isSourcePath(configured)) return undefined
  return configured
}

function readClientFile(tree: SourceTree, file: string, reads: Reads) {
  const absolute = path.resolve(tree.root, file)
  const read = tree.read(absolute)
  const rel = tree.relative(absolute)
  reads.record(`client-file:${rel}`, read.fingerprint, () => tree.read(absolute).fingerprint)
  return read
}

function binaryFingerprint(absolute: string): Fingerprint {
  try {
    return `sha256:${createHash('sha256').update(readFileSync(absolute)).digest('hex')}` as Fingerprint
  } catch {
    return fingerprint('absent')
  }
}

/**
 * `AnswerCache`-backed client bundler for interactive pages (`_client/*`).
 *
 * Uses lazy `import('esbuild')` so `query-function.mjs` never pulls in esbuild.
 * Tracks project source files under `'client-file:'` dependencies in `Reads` so
 * `SourceTree` invalidation, dev reload, and `sourcesSinceBuild` work while
 * keeping client-only files and `node_modules` out of Vercel's `query.func`.
 */
export class ClientBundler {
  readonly #tree: SourceTree
  readonly #entryCache: AnswerCache<ClientEntryBundle | undefined>
  readonly #splittingCache: AnswerCache<ClientSplittingBundle>
  readonly #installations = new Map<string, { readonly installation: Installation; readonly stop: () => void }>()
  readonly #binaryObservers = new Map<string, { stamp: Fingerprint; readonly stop: () => void }>()
  readonly #knownAssetOwners = new Map<string, string>()
  #knownAssetOwnersRevision = -1
  readonly #registeredEntries = new Map<string, string>()
  #registeredRevision = -1

  constructor(tree: SourceTree) {
    this.#tree = tree
    const revision = () => tree.revision
    this.#entryCache = new AnswerCache<ClientEntryBundle | undefined>('client entry', revision, async (key, reads) => {
      const { mode, route, source } = JSON.parse(key) as { readonly mode: 'dev' | 'build'; readonly route: string; readonly source: string }
      return this.#bundleSingle(mode, route, source, reads)
    })
    this.#splittingCache = new AnswerCache<ClientSplittingBundle>('client splitting', revision, async (key, reads) => {
      const entries = JSON.parse(key) as readonly (readonly [route: string, source: string])[]
      return this.#bundleSplitting(entries, reads)
    })
  }

  /** Checks all client `node_modules` installation markers so `Attempt.lookAgain()` sees installs. */
  observeInstallations(): void {
    for (const { installation } of this.#installations.values()) {
      installation.announce()
    }
  }

  close(): void {
    for (const { stop } of this.#installations.values()) stop()
    this.#installations.clear()
    for (const { stop } of this.#binaryObservers.values()) stop()
    this.#binaryObservers.clear()
    this.#knownAssetOwners.clear()
    this.#registeredEntries.clear()
  }

  /**
   * Registers trusted client entries discovered while rendering authored pages
   * (such as generated chapters). Registrations clear automatically whenever
   * the source tree advances to a new revision.
   */
  registerEntries(entries: Readonly<Record<string, string>>): void {
    if (this.#registeredRevision !== this.#tree.revision) {
      this.#registeredEntries.clear()
      this.#registeredRevision = this.#tree.revision
    }
    for (const [route, source] of Object.entries(entries)) {
      if (route.startsWith('_client/') && isSourcePath(source)) {
        this.#registeredEntries.set(route, source)
      }
    }
  }

  /** Returns trusted page-declared client entries for the current source revision. */
  registeredEntries(): Readonly<Record<string, string>> {
    if (this.#registeredRevision !== this.#tree.revision) {
      this.#registeredEntries.clear()
      this.#registeredRevision = this.#tree.revision
    }
    return Object.fromEntries(this.#registeredEntries)
  }

  async entry(
    route: string,
    configuration: Pick<DocumentationConfiguration, 'clientEntries'>,
    reads: Reads,
    options: { readonly portable?: boolean | undefined } = {},
  ): Promise<ClientEntryBundle | undefined> {
    const source = resolveClientEntrySource(configuration, route)
    if (!source) return undefined
    const mode = options.portable ? 'build' : 'dev'
    const bundle = await this.#entryCache.read(JSON.stringify({ mode, route, source }), reads)
    if (bundle) {
      if (this.#knownAssetOwnersRevision !== this.#tree.revision) {
        this.#knownAssetOwners.clear()
        this.#knownAssetOwnersRevision = this.#tree.revision
      }
      for (const assetRoute of Object.keys(bundle.assets)) {
        if (assetRoute !== route) this.#knownAssetOwners.set(assetRoute, route)
      }
    }
    return bundle
  }

  async splitting(entries: Readonly<Record<string, string>>, reads: Reads): Promise<ClientSplittingBundle> {
    const sorted = Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1))
    return this.#splittingCache.read(JSON.stringify(sorted), reads)
  }

  /**
   * Computes companion CSS routes and an aggregate client fingerprint for all
   * `_client/` routes referenced by a page.
   */
  async pageClientInfo(
    routes: readonly string[],
    configuration: Pick<DocumentationConfiguration, 'clientEntries'>,
    reads: Reads,
    options: { readonly portable?: boolean | undefined } = {},
  ): Promise<{ readonly fingerprint: Fingerprint | undefined; readonly companionStylesheets: readonly string[] }> {
    const clientRoutes = [...new Set(routes.filter((route) => route.startsWith('_client/')))]
    if (!clientRoutes.length) return { fingerprint: undefined, companionStylesheets: [] }
    const fingerprints: Record<string, string> = {}
    const companions: string[] = []
    for (const route of clientRoutes) {
      const bundle = await this.entry(route, configuration, reads, options)
      if (!bundle) continue
      fingerprints[route] = bundle.fingerprint
      for (const cssRoute of bundle.companionStylesheets) {
        if (!companions.includes(cssRoute)) companions.push(cssRoute)
      }
    }
    return {
      fingerprint: Object.keys(fingerprints).length ? fingerprintValue(fingerprints) : undefined,
      companionStylesheets: companions,
    }
  }

  /** Resolves any `_client/*` route (entry JS/CSS, companion CSS, or `_client/_assets/*`). */
  async asset(
    route: string,
    configuration: Pick<DocumentationConfiguration, 'clientEntries'>,
    reads: Reads,
    options: { readonly portable?: boolean | undefined; readonly splittingEntries?: Readonly<Record<string, string>> | undefined } = {},
  ): Promise<ClientBundleAsset | undefined> {
    if (!route.startsWith('_client/')) return undefined
    if (options.splittingEntries && Object.keys(options.splittingEntries).length > 0) {
      const split = await this.splitting(options.splittingEntries, reads)
      return split.assets[route]
    }
    const direct = await this.entry(route, configuration, reads, options)
    if (direct?.assets[route]) return direct.assets[route]

    // Companion CSS emitted from a JS/TS entry (`_client/site/app.bundle.css` from `_client/site/app.js`).
    if (route.endsWith('.bundle.css')) {
      const bundleJsRoute = `${route.slice(0, -'.bundle.css'.length)}.js`
      const bundleOwner = await this.entry(bundleJsRoute, configuration, reads, options)
      if (bundleOwner?.assets[route]) return bundleOwner.assets[route]
    }

    // Emitted `?url` or CSS `url()` asset under `_client/_assets/...`.
    if (this.#knownAssetOwnersRevision !== this.#tree.revision) {
      this.#knownAssetOwners.clear()
      this.#knownAssetOwnersRevision = this.#tree.revision
    }
    const knownOwner = this.#knownAssetOwners.get(route)
    if (knownOwner && Object.hasOwn(configuration.clientEntries, knownOwner)) {
      const owner = await this.entry(knownOwner, configuration, reads, options)
      if (owner?.assets[route]) return owner.assets[route]
    }
    for (const entryRoute of Object.keys(configuration.clientEntries)) {
      const bundle = await this.entry(entryRoute, configuration, reads, options)
      if (bundle?.assets[route]) return bundle.assets[route]
    }
    return undefined
  }

  #trackInstallation(absolute: string, reads: Reads): void {
    const dir = installationDirectory(absolute, this.#tree.root)
    if (!dir) return
    let tracked = this.#installations.get(dir)
    if (!tracked) {
      const installation = new Installation(dir)
      installation.admit(Date.now())
      const stop = this.#tree.observe(installation.marker, `installation:${dir}`, () => installation.announce())
      tracked = { installation, stop }
      this.#installations.set(dir, tracked)
    }
    const stamp = observeMarker(tracked.installation.marker).stamp
    reads.record(`client-installation:${dir}`, stamp as unknown as Fingerprint, () => observeMarker(tracked!.installation.marker).stamp as unknown as Fingerprint)
  }

  #trackBinaryFile(absolute: string, reads: Reads): Buffer {
    const bytes = readFileSync(absolute)
    const fp = `sha256:${createHash('sha256').update(bytes).digest('hex')}` as Fingerprint
    const rel = this.#tree.relative(absolute)
    let tracked = this.#binaryObservers.get(absolute)
    if (!tracked) {
      const entry = {
        stamp: fp,
        stop: () => {},
      }
      const stop = this.#tree.observe(absolute, rel, () => {
        const next = binaryFingerprint(absolute)
        if (next === entry.stamp) return false
        entry.stamp = next
        return true
      })
      tracked = { stamp: fp, stop }
      Object.defineProperty(tracked, 'stamp', {
        get: () => entry.stamp,
        set: (value: Fingerprint) => { entry.stamp = value },
      })
      this.#binaryObservers.set(absolute, tracked)
    } else {
      tracked.stamp = fp
    }
    reads.record(`client-file:${rel}`, fp, () => binaryFingerprint(absolute))
    return bytes
  }

  #createQueryPlugin(
    mode: 'dev' | 'build',
    reads: Reads,
    emittedAssets: Map<string, ClientBundleAsset>,
  ): Plugin {
    const tree = this.#tree
    return {
      name: 'typebook-client-queries',
      setup: (build) => {
        build.onResolve({ filter: /\?(?:raw|url|inline)$/ }, async (args) => {
          const queryIndex = args.path.lastIndexOf('?')
          const clean = args.path.slice(0, queryIndex)
          const query = args.path.slice(queryIndex + 1)
          const resolved = await build.resolve(clean, {
            resolveDir: args.resolveDir,
            kind: args.kind,
          })
          if (resolved.errors.length > 0) return { errors: resolved.errors }
          return {
            path: resolved.path,
            namespace: query === 'raw' ? 'typebook-raw' : query === 'url' ? 'typebook-url' : 'typebook-inline',
          }
        })

        build.onLoad({ filter: /.*/, namespace: 'typebook-raw' }, (args) => {
          const absolute = path.resolve(args.path)
          if (installationDirectory(absolute, tree.root)) {
            this.#trackInstallation(absolute, reads)
            return { contents: readFileSync(absolute, 'utf8'), loader: 'text' }
          }
          const read = readClientFile(tree, absolute, reads)
          if (read.text === undefined) {
            return { errors: [{ text: `Missing ?raw asset: ${tree.relative(absolute)}` }] }
          }
          return { contents: read.text, loader: 'text' }
        })

        build.onLoad({ filter: /.*/, namespace: 'typebook-inline' }, async (args) => {
          const absolute = path.resolve(args.path)
          if (!isClientStylesheetSource(absolute)) {
            return { errors: [{ text: `?inline is only supported for .css files: ${tree.relative(absolute)}` }] }
          }
          const { build: esbuild } = await import('esbuild')
          const nested = await esbuild({
            entryPoints: [absolute],
            bundle: true,
            write: false,
            metafile: true,
            minify: mode === 'build',
            absWorkingDir: tree.root,
            loader: {
              '.png': 'dataurl',
              '.jpg': 'dataurl',
              '.jpeg': 'dataurl',
              '.gif': 'dataurl',
              '.webp': 'dataurl',
              '.svg': 'dataurl',
              '.woff2': 'dataurl',
              '.woff': 'dataurl',
            },
            plugins: [
              {
                name: 'typebook-inline-external-root-urls',
                setup(inlineBuild) {
                  inlineBuild.onResolve({ filter: /^\// }, (resolveArgs) => {
                    if (resolveArgs.kind === 'url-token') return { path: resolveArgs.path, external: true }
                    return undefined
                  })
                },
              },
            ],
            logLevel: 'silent',
          })
          if (nested.metafile) this.#recordMetafileInputs(nested.metafile.inputs, reads)
          const output = nested.outputFiles?.[0]
          if (!output) {
            return { errors: [{ text: `Failed to bundle ?inline stylesheet: ${tree.relative(absolute)}` }] }
          }
          return { contents: output.text, loader: 'text' }
        })

        build.onLoad({ filter: /.*/, namespace: 'typebook-url' }, (args) => {
          const absolute = path.resolve(args.path)
          let bytes: Buffer
          if (installationDirectory(absolute, tree.root)) {
            this.#trackInstallation(absolute, reads)
            bytes = readFileSync(absolute)
          } else {
            bytes = this.#trackBinaryFile(absolute, reads)
          }
          const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10)
          const ext = path.extname(absolute)
          const stem = path.basename(absolute, ext).replace(/[^A-Za-z0-9._-]/g, '_')
          const relAsset = `_assets/${stem}-${hash}${ext}`
          const route = `_client/${relAsset}`
          emittedAssets.set(route, { route, type: contentTypeFor(route), body: bytes })
          const contents = [
            'const _u = import.meta.url;',
            "const _i = _u.lastIndexOf('/_client/');",
            `export default _i >= 0 ? new URL(${JSON.stringify(relAsset)}, _u.slice(0, _i + '/_client/'.length)).href : new URL(${JSON.stringify(`./${relAsset}`)}, _u).href;`,
          ].join('\n')
          return { contents, loader: 'js' }
        })
      },
    }
  }

  #recordMetafileInputs(inputs: Readonly<Record<string, unknown>>, reads: Reads): void {
    for (const inputPath of Object.keys(inputs)) {
      if (
        inputPath.startsWith('typebook-raw:') ||
        inputPath.startsWith('typebook-url:') ||
        inputPath.startsWith('typebook-inline:')
      ) continue
      const absolute = path.resolve(this.#tree.root, inputPath)
      if (installationDirectory(absolute, this.#tree.root)) {
        this.#trackInstallation(absolute, reads)
      } else {
        readClientFile(this.#tree, absolute, reads)
      }
    }
  }

  async #bundleSingle(
    mode: 'dev' | 'build',
    route: string,
    source: string,
    reads: Reads,
  ): Promise<ClientEntryBundle | undefined> {
    const read = readClientFile(this.#tree, source, reads)
    if (read.text === undefined) return undefined
    const { build } = await import('esbuild')
    const virtualOutdir = path.join(this.#tree.root, '__typebook_client_out__')
    const emittedAssets = new Map<string, ClientBundleAsset>()
    const isCss = isClientStylesheetSource(source)
    const entryKey = route.slice('_client/'.length).replace(/\.(?:js|css)$/, '')
    const result = await build({
      entryPoints: { [entryKey]: path.join(this.#tree.root, source) },
      outdir: virtualOutdir,
      bundle: true,
      splitting: false,
      write: false,
      metafile: true,
      format: 'esm',
      target: 'es2022',
      minify: mode === 'build',
      sourcemap: mode === 'dev' ? 'inline' : false,
      assetNames: '_assets/[name]-[hash]',
      loader: {
        '.png': 'file',
        '.jpg': 'file',
        '.jpeg': 'file',
        '.gif': 'file',
        '.webp': 'file',
        '.svg': 'file',
        '.woff2': 'file',
        '.woff': 'file',
        '.wasm': 'file',
      },
      absWorkingDir: this.#tree.root,
      plugins: [this.#createQueryPlugin(mode, reads, emittedAssets)],
      logLevel: 'silent',
    })
    if (result.metafile) this.#recordMetafileInputs(result.metafile.inputs, reads)
    const assets: Record<string, ClientBundleAsset> = {}
    const companionStylesheets: string[] = []
    for (const file of result.outputFiles ?? []) {
      const rel = path.relative(virtualOutdir, file.path).split(path.sep).join('/')
      const rawRoute = `_client/${rel}`
      // Namespace JS/TS companion CSS as `<stem>.bundle.css` so a page can declare both `app.ts` and `app.css`.
      const assetRoute =
        !isCss && rawRoute === `_client/${entryKey}.css` ? `_client/${entryKey}.bundle.css` : rawRoute
      const body = Buffer.from(file.contents)
      assets[assetRoute] = { route: assetRoute, type: contentTypeFor(assetRoute), body }
      if (!isCss && assetRoute.endsWith('.css')) companionStylesheets.push(assetRoute)
    }
    for (const [assetRoute, asset] of emittedAssets) {
      assets[assetRoute] = asset
    }
    const hashes = Object.fromEntries(
      Object.entries(assets)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([assetRoute, asset]) => [assetRoute, createHash('sha256').update(asset.body).digest('hex')]),
    )
    return {
      route,
      source,
      fingerprint: fingerprintValue(hashes),
      assets,
      companionStylesheets,
    }
  }

  async #bundleSplitting(
    entries: readonly (readonly [route: string, source: string])[],
    reads: Reads,
  ): Promise<ClientSplittingBundle> {
    const { build } = await import('esbuild')
    const virtualOutdir = path.join(this.#tree.root, '__typebook_client_out__')
    const emittedAssets = new Map<string, ClientBundleAsset>()
    const jsEntries: Record<string, string> = {}
    const cssEntries: Record<string, string> = {}
    for (const [route, source] of entries) {
      const read = readClientFile(this.#tree, source, reads)
      if (read.text === undefined) continue
      const entryKey = route.slice('_client/'.length).replace(/\.(?:js|css)$/, '')
      if (isClientStylesheetSource(source)) cssEntries[entryKey] = path.join(this.#tree.root, source)
      else jsEntries[entryKey] = path.join(this.#tree.root, source)
    }
    const assets: Record<string, ClientBundleAsset> = {}
    const companionStylesheets: Record<string, readonly string[]> = {}
    const sharedOptions = {
      outdir: virtualOutdir,
      bundle: true,
      write: false as const,
      metafile: true,
      format: 'esm' as const,
      target: 'es2022',
      minify: true,
      sourcemap: false as const,
      assetNames: '_assets/[name]-[hash]',
      loader: {
        '.png': 'file' as const,
        '.jpg': 'file' as const,
        '.jpeg': 'file' as const,
        '.gif': 'file' as const,
        '.webp': 'file' as const,
        '.svg': 'file' as const,
        '.woff2': 'file' as const,
        '.woff': 'file' as const,
        '.wasm': 'file' as const,
      },
      absWorkingDir: this.#tree.root,
      plugins: [this.#createQueryPlugin('build', reads, emittedAssets)],
      logLevel: 'silent' as const,
    }
    if (Object.keys(jsEntries).length > 0) {
      const result = await build({
        ...sharedOptions,
        entryPoints: jsEntries,
        splitting: true,
        chunkNames: 'chunks/[name]-[hash]',
      })
      const companionRoute = (rel: string): string => {
        if (!rel.endsWith('.css')) return `_client/${rel}`
        const stem = rel.slice(0, -'.css'.length)
        return Object.hasOwn(jsEntries, stem) ? `_client/${stem}.bundle.css` : `_client/${rel}`
      }
      if (result.metafile) {
        this.#recordMetafileInputs(result.metafile.inputs, reads)
        for (const [outputPath, meta] of Object.entries(result.metafile.outputs)) {
          if (!meta.cssBundle) continue
          const jsRel = path.relative(virtualOutdir, path.resolve(this.#tree.root, outputPath)).split(path.sep).join('/')
          const cssRel = path.relative(virtualOutdir, path.resolve(this.#tree.root, meta.cssBundle)).split(path.sep).join('/')
          companionStylesheets[`_client/${jsRel}`] = [companionRoute(cssRel)]
        }
      }
      for (const file of result.outputFiles ?? []) {
        const rel = path.relative(virtualOutdir, file.path).split(path.sep).join('/')
        const assetRoute = companionRoute(rel)
        assets[assetRoute] = { route: assetRoute, type: contentTypeFor(assetRoute), body: Buffer.from(file.contents) }
      }
    }
    if (Object.keys(cssEntries).length > 0) {
      const result = await build({
        ...sharedOptions,
        entryPoints: cssEntries,
        splitting: false,
      })
      if (result.metafile) this.#recordMetafileInputs(result.metafile.inputs, reads)
      for (const file of result.outputFiles ?? []) {
        const rel = path.relative(virtualOutdir, file.path).split(path.sep).join('/')
        const assetRoute = `_client/${rel}`
        assets[assetRoute] = { route: assetRoute, type: contentTypeFor(assetRoute), body: Buffer.from(file.contents) }
      }
    }
    for (const [assetRoute, asset] of emittedAssets) {
      assets[assetRoute] = asset
    }
    const hashes = Object.fromEntries(
      Object.entries(assets)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([assetRoute, asset]) => [assetRoute, createHash('sha256').update(asset.body).digest('hex')]),
    )
    return {
      fingerprint: fingerprintValue(hashes),
      assets,
      companionStylesheets,
    }
  }
}
