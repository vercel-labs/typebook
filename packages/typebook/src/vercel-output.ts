import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { manifestFile, readBuildManifest, replaceSite, sourcesSinceBuild, type BuildManifest } from './build.ts'
import { fingerprint } from './fingerprint.ts'
import { splitFrontmatter } from './frontmatter.ts'
import { heldFunction, inventoryDifferences, inventoryFile, isOwned, leadsWithinProject, ownedDirectories, type FunctionInventory, type HeldFunction } from './function-inventory.ts'
import { checkedExamples } from './guides.ts'
import { CodeHighlighter } from './highlight.ts'
import { extractPageInspection, inspectionManifestFile, type InspectionManifest, type PageInspectionEntry } from './inspection-manifest.ts'
import { CaptureMedia } from './onboarding/capture-media.ts'
import { compilerIdentity } from './compiler.ts'
import { DocumentationSite } from './site.ts'
import { SourceTree } from './sources.ts'
import { linksHeldThrough, resolutionContext, resolutionDirectoriesOf } from './package-links.ts'

export { heldFunction, inventoryDifferences, inventoryFile, isOwned, leadsWithinProject, ownedDirectories, type FunctionInventory, type HeldFunction }

/** The function's directory in the output, and the address its routes lead to. */
const functionPath = 'functions/_reader/query.func'
/** Vercel's uncompressed limit for a function (https://vercel.com/docs/functions/limitations). */
const maximumFunctionBytes = 250 * 1024 * 1024

export interface FunctionSettingsOptions {
  /** Explicit non-Fluid memory override in MB; omit to use Vercel Fluid Compute Standard (2 GB / 1 vCPU). */
  readonly memory?: number | undefined
  /** Maximum execution duration in seconds (defaults to 30). */
  readonly maxDuration?: number | undefined
}

/**
 * The function's settings. Omits `memory` by default so deployments run on
 * Vercel Fluid Compute Standard (2 GB / 1 vCPU, available on Hobby, Pro, and
 * Enterprise with multi-request concurrency on one warm `tsc` instance).
 */
export function functionSettings(architecture: 'x86_64' | 'arm64', options: FunctionSettingsOptions = {}) {
  return {
    runtime: 'nodejs24.x' as const,
    handler: 'handler.mjs' as const,
    launcherType: 'Nodejs' as const,
    architecture,
    ...(options.memory !== undefined && { memory: options.memory }),
    maxDuration: options.maxDuration ?? 30,
  }
}

/** A `vercel.json`-style redirect entry compiled into a Build Output API v3 route. */
export interface VercelRedirect {
  readonly source: string
  readonly destination: string
  readonly permanent?: boolean | undefined
  readonly statusCode?: number | undefined
  readonly has?: readonly Record<string, unknown>[] | undefined
  readonly missing?: readonly Record<string, unknown>[] | undefined
}

/** One entry in Build Output API v3 `config.json` `routes`. */
export type VercelOutputRoute =
  | { readonly handle: 'filesystem' }
  | {
      readonly src: string
      readonly dest?: string | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
      readonly status?: number | undefined
      readonly continue?: boolean | undefined
      readonly has?: readonly Record<string, unknown>[] | undefined
      readonly missing?: readonly Record<string, unknown>[] | undefined
    }

export interface OutputRoutesOptions {
  /** Emit `X-Robots-Tag: noindex, nofollow` on every route. Off by default. */
  readonly noindex?: boolean | undefined
  /** Omit the `/_reader/query` rewrite route (for static-only outputs). */
  readonly staticOnly?: boolean | undefined
  /** `vercel.json`-style redirects placed before filesystem/static routes. */
  readonly redirects?: readonly VercelRedirect[] | undefined
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])

function readBalancedParens(text: string, openIndex: number): number {
  let depth = 1
  let i = openIndex + 1
  let inCharClass = false
  while (i < text.length && depth > 0) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[' && !inCharClass) inCharClass = true
    else if (ch === ']' && inCharClass) inCharClass = false
    else if (!inCharClass) {
      if (ch === '(') depth++
      else if (ch === ')') depth--
    }
    i++
  }
  if (depth !== 0) throw new Error(`Unbalanced parentheses in redirect source: ${text}`)
  return i - 1
}

function escapeRegexLiteral(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

/**
 * Compiles one `vercel.json`-style redirect into a Build Output API v3 route
 * (`{ src, headers: { Location }, status }`). Supports literal paths, named
 * parameters (`:slug`, `:path*`, `:path+`, `:slug?`), custom regex parameters
 * (`/:path(concepts(?:/.*)?)`), and unnamed capture groups.
 */
export function compileVercelRedirect(redirect: VercelRedirect): Exclude<VercelOutputRoute, { readonly handle: 'filesystem' }> {
  if (typeof redirect.source !== 'string' || !redirect.source.startsWith('/'))
    throw new Error(`Redirect source must start with "/": got ${JSON.stringify(redirect.source)}`)
  if (typeof redirect.destination !== 'string' || redirect.destination.length === 0)
    throw new Error(`Redirect destination must be a non-empty string for source ${redirect.source}`)
  const status =
    redirect.statusCode !== undefined
      ? redirect.statusCode
      : redirect.permanent === false
        ? 307
        : 308
  if (!redirectStatuses.has(status))
    throw new Error(`Redirect statusCode must be one of 301, 302, 303, 307, 308; got ${String(status)} for source ${redirect.source}`)

  const { source } = redirect
  const paramNames = new Set<string>()
  let pattern = '^'
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    if (ch === '\\' && i + 1 < source.length) {
      pattern += `\\${source[i + 1]!}`
      i += 2
      continue
    }
    const precededBySlash = ch === '/' && source[i + 1] === ':'
    if (ch === ':' || precededBySlash) {
      const colonAt = precededBySlash ? i + 1 : i
      const nameMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(colonAt + 1))
      if (nameMatch) {
        const name = nameMatch[0]
        let cursor = colonAt + 1 + name.length
        let customRegex: string | undefined
        if (source[cursor] === '(') {
          const closeAt = readBalancedParens(source, cursor)
          customRegex = source.slice(cursor + 1, closeAt)
          cursor = closeAt + 1
        }
        const maybeMod = source[cursor]
        const modifier = maybeMod === '*' || maybeMod === '+' || maybeMod === '?' ? maybeMod : undefined
        if (modifier) cursor++
        paramNames.add(name)

        if (precededBySlash && modifier === '*' && customRegex === undefined) {
          pattern += `(?:/(?<${name}>.*))?`
        } else if (precededBySlash && modifier === '?' && customRegex === undefined) {
          pattern += `(?:/(?<${name}>[^/]+))?`
        } else if (precededBySlash && modifier === '?' && customRegex !== undefined) {
          pattern += `(?:/(?<${name}>${customRegex}))?`
        } else if (precededBySlash && modifier === '*' && customRegex !== undefined) {
          pattern += `(?:/(?<${name}>(?:${customRegex})(?:/(?:${customRegex}))*))?`
        } else if (precededBySlash && modifier === '+' && customRegex !== undefined) {
          pattern += `/(?<${name}>(?:${customRegex})(?:/(?:${customRegex}))*)`
        } else {
          if (precededBySlash) pattern += '/'
          if (customRegex !== undefined) {
            if (modifier === '+') pattern += `(?<${name}>(?:${customRegex})+)`
            else if (modifier === '*') pattern += `(?<${name}>(?:${customRegex})*)`
            else if (modifier === '?') pattern += `(?<${name}>${customRegex})?`
            else pattern += `(?<${name}>${customRegex})`
          } else if (modifier === '*') {
            pattern += `(?<${name}>.*)`
          } else if (modifier === '+') {
            pattern += `(?<${name}>.+)`
          } else if (modifier === '?') {
            pattern += `(?<${name}>[^/]+)?`
          } else {
            pattern += `(?<${name}>[^/]+)`
          }
        }
        i = cursor
        continue
      }
    }
    if (ch === '(') {
      const closeAt = readBalancedParens(source, i)
      pattern += source.slice(i, closeAt + 1)
      i = closeAt + 1
      continue
    }
    pattern += escapeRegexLiteral(ch)
    i++
  }
  pattern += '$'
  try {
    new RegExp(pattern)
  } catch (error) {
    throw new Error(`Redirect source ${JSON.stringify(source)} compiled to invalid regex ${JSON.stringify(pattern)}`, { cause: error })
  }

  for (const condition of redirect.has ?? []) {
    if (typeof condition['value'] === 'string') {
      for (const match of condition['value'].matchAll(/\(\?<([A-Za-z_][A-Za-z0-9_]*)>/g))
        if (match[1]) paramNames.add(match[1])
    } else if (typeof condition['key'] === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(condition['key'])) {
      paramNames.add(condition['key'])
    }
  }

  // Only consume `*`/`+` splat suffixes in destinations so `?` stays intact as a query delimiter.
  const location = redirect.destination.replace(/:([A-Za-z_][A-Za-z0-9_]*)(?:([*+])|(?![A-Za-z0-9_]))/g, (full, name: string) =>
    paramNames.has(name) ? `$${name}` : full,
  )
  return {
    src: pattern,
    headers: { Location: location },
    status,
    ...(redirect.has ? { has: redirect.has } : {}),
    ...(redirect.missing ? { missing: redirect.missing } : {}),
  }
}

/**
 * Reads `vercel.json`-style redirects from a JSON file (either a `vercel.json`
 * object containing a `redirects` array, or a top-level JSON array of redirect
 * entries).
 */
export async function readVercelRedirects(file: string): Promise<readonly VercelRedirect[]> {
  const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
  const raw = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && 'redirects' in parsed && Array.isArray((parsed as { redirects: unknown }).redirects)
      ? (parsed as { redirects: unknown[] }).redirects
      : undefined
  if (!raw) throw new Error(`${file} must be a JSON array of redirects or an object with a "redirects" array`)
  return raw.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null)
      throw new Error(`${file}: redirects[${index}] must be an object`)
    const record = entry as Record<string, unknown>
    if (typeof record['source'] !== 'string' || typeof record['destination'] !== 'string')
      throw new Error(`${file}: redirects[${index}] must have string "source" and "destination" fields`)
    if (record['permanent'] !== undefined && typeof record['permanent'] !== 'boolean')
      throw new Error(`${file}: redirects[${index}].permanent must be a boolean`)
    if (record['statusCode'] !== undefined && typeof record['statusCode'] !== 'number')
      throw new Error(`${file}: redirects[${index}].statusCode must be a number`)
    const redirect: VercelRedirect = {
      source: record['source'],
      destination: record['destination'],
      ...(record['permanent'] !== undefined ? { permanent: record['permanent'] } : {}),
      ...(record['statusCode'] !== undefined ? { statusCode: record['statusCode'] } : {}),
      ...(Array.isArray(record['has']) ? { has: record['has'] as readonly Record<string, unknown>[] } : {}),
      ...(Array.isArray(record['missing']) ? { missing: record['missing'] as readonly Record<string, unknown>[] } : {}),
    }
    compileVercelRedirect(redirect)
    return redirect
  })
}

/**
 * Routing (Build Output API v3, `config.json`): optional `noindex` header and
 * user redirects run before `handle: "filesystem"` static assets; the reader's
 * three query endpoints fall through to the query function unless `staticOnly`
 * is set. `_reader/events` (source edits) has no meaning for a deployment and
 * is a 404. Hosted pages declare fixed sources and never subscribe to it.
 */
export function buildOutputRoutes(options: OutputRoutesOptions = {}): readonly VercelOutputRoute[] {
  const routes: VercelOutputRoute[] = []
  if (options.noindex) {
    routes.push({ src: '^/(.*)$', headers: { 'X-Robots-Tag': 'noindex, nofollow' }, continue: true })
  }
  for (const redirect of options.redirects ?? []) {
    routes.push(compileVercelRedirect(redirect))
  }
  // The search catalog is JSON written without an extension.
  routes.push({ src: '^/_reader/search-catalog$', headers: { 'Content-Type': 'application/json; charset=utf-8' }, continue: true })
  routes.push({ handle: 'filesystem' })
  if (!options.staticOnly) {
    routes.push({ src: '^/_reader/(inspection|expansion|update)$', dest: '/_reader/query?route=$1' })
  }
  return routes
}

export const outputRoutes: readonly VercelOutputRoute[] = buildOutputRoutes()

export interface VercelOutputOptions {
  /** A site `build` wrote. */
  readonly site: string
  /** The project it was built from; by default, as its manifest records. */
  readonly root?: string | undefined
  readonly out: string
  /** Emit `X-Robots-Tag: noindex, nofollow` on every route. Off by default. */
  readonly noindex?: boolean | undefined
  /** `vercel.json`-style redirects compiled into `config.json` before filesystem routes. */
  readonly redirects?: readonly VercelRedirect[] | undefined
  /** Emit `.vercel/output/static` and `config.json` without packaging `functions/_reader/query.func`. */
  readonly staticOnly?: boolean | undefined
  /** Explicit non-Fluid function memory override in MB; omit for Fluid Compute defaults. */
  readonly memory?: number | undefined
  /** Maximum function duration in seconds (defaults to 30). */
  readonly maxDuration?: number | undefined
}

export interface VercelOutputReport {
  /** The compiler build the site was made with, which the function holds: `linux-x64` for Vercel. */
  readonly platform: string
  /** Whether Vercel can run it: its functions run Linux. */
  readonly deployable: boolean
  readonly staticFiles: number
  readonly staticBytes: number
  readonly functionFiles: number
  readonly functionBytes: number
  /** The package links the function holds, beside its files (`FunctionInventory.links`). */
  readonly functionLinks: number
  /** The function's bytes by what they are for; the categories are disjoint and add up to `functionBytes`. */
  readonly functionParts: Readonly<Record<FunctionPart, { readonly files: number; readonly bytes: number }>>
  /** SHA-256 of the function's inventory (`inputs.json`), and of every output file with its path. */
  readonly functionDigest: string
  readonly outputDigest: string
  /** Projects the reader can be asked about, and their source, configuration and resolution inputs. */
  readonly projects: number
  readonly compilerFiles: number
}

/** What a function file is for. */
export type FunctionPart = 'compiler' | 'dependencies' | 'project' | 'handler' | 'site' | 'settings'

/**
 * Writes a Vercel prebuilt output (`.vercel/output`) for a built site: the
 * site as static files, and the query function that answers its inspections
 * from the same project, as `serve` does. The function holds the inputs the
 * build read, which must be as they were, and the installed declarations the
 * compiler reads for every project the site offers inspection in, found by
 * opening each of them now. The root's installed packages must be real
 * directories (as `node-linker=hoisted` installs them). An installation below
 * the root may hold links to packages of the project: the function holds each
 * link its programs can resolve through as a link, and what the compiler read
 * through it where it leads, so the compiler finds in the function what it
 * found in the project (`compilerInputs`).
 */
export async function writeVercelOutput(options: VercelOutputOptions): Promise<VercelOutputReport> {
  const staticOnly = options.staticOnly ?? false
  const routes = buildOutputRoutes({ noindex: options.noindex, staticOnly, redirects: options.redirects })
  const site = path.resolve(options.site)
  const manifest = await readBuildManifest(site)
  // Hosted pages must know their sources never change, or each Back would ask the function for an update.
  if (manifest.settings.sources !== 'fixed') throw new Error(`${site} was not built for hosting; build it with --fixed-sources`)
  let root: string | undefined
  let compiler: ReturnType<typeof builtCompiler> | undefined
  if (!staticOnly) {
    root = path.resolve(site, options.root ?? manifest.root)
    // The function holds the compiler build the site was built with, and answers only with it.
    compiler = builtCompiler(manifest.compiler)
    const changed = sourcesSinceBuild(manifest, new SourceTree(root, { settingsFile: manifest.settings.settingsFile }))
    if (changed.length) throw new Error(`The sources changed since ${site} was built: ${changed.slice(0, 8).join(', ')}. Build again.`)
    const modules = path.join(root, 'node_modules')
    const linked = existsSync(modules) && readdirSync(modules).find((entry) => !entry.startsWith('.') && lstatSync(path.join(modules, entry)).isSymbolicLink())
    if (linked)
      throw new Error(`node_modules/${linked} is a link. The root's own packages must be real directories: install the project with node-linker=hoisted (an .npmrc beside its package.json).`)
  }

  const out = path.resolve(options.out)
  if (existsSync(out) && !existsSync(path.join(out, 'config.json')))
    throw new Error(`--out ${out} exists and is not an output this reader wrote; choose another directory or remove it`)
  const partial = `${path.join(path.dirname(out), `.${path.basename(out)}`)}.partial-${process.pid}`
  await rm(partial, { recursive: true, force: true })
  try {
    // Every output file with its SHA-256, by its path in the output; function files also by part.
    const written = new Map<string, { readonly bytes: number; readonly sha256: string; readonly part?: FunctionPart }>()
    const write = async (to: string, bytes: Buffer, part?: FunctionPart) => {
      await mkdir(path.dirname(to), { recursive: true })
      await writeFile(to, bytes)
      written.set(path.relative(partial, to).split(path.sep).join('/'), { bytes: bytes.length, sha256: sha256(bytes), ...(part && { part }) })
    }
    // A copy keeps its file's mode: the compiler's executable must stay executable.
    const place = async (from: string, to: string, part?: FunctionPart) => {
      await write(to, await readFile(from), part)
      await chmod(to, (await stat(from)).mode & 0o777)
    }
    // Every link of the output with its text, by its path in the output.
    const linked = new Map<string, string>()
    const link = async (to: string, target: string) => {
      await mkdir(path.dirname(to), { recursive: true })
      await symlink(target, to, 'dir')
      linked.set(path.relative(partial, to).split(path.sep).join('/'), target)
    }

    // Static: the site, file by file as its manifest lists them (the manifest itself stays private).
    for (const route of Object.keys(manifest.files)) await place(path.join(site, route), path.join(partial, 'static', route))
    const staticEntries = [...written.values()]

    const emptyParts = (): VercelOutputReport['functionParts'] => ({
      compiler: { files: 0, bytes: 0 },
      dependencies: { files: 0, bytes: 0 },
      project: { files: 0, bytes: 0 },
      handler: { files: 0, bytes: 0 },
      site: { files: 0, bytes: 0 },
      settings: { files: 0, bytes: 0 },
    })

    let functionFiles = 0
    let functionBytes = 0
    let parts = emptyParts()
    let functionDigest = ''
    let projects = 0
    let compilerFiles = 0

    if (!staticOnly) {
      // The function.
      const func = path.join(partial, functionPath)
      const handler = path.join(import.meta.dirname, 'query-function.mjs')
      if (!existsSync(handler)) throw new Error(`${handler} is missing: vercel-output runs from the packaged reader (pnpm pack builds it)`)
      await place(handler, path.join(func, 'handler.mjs'), 'handler')
      await place(path.join(site, manifestFile), path.join(func, manifestFile), 'site')
      const inputs = await compilerInputs(root!, site, manifest)
      projects = inputs.projects
      compilerFiles = inputs.compilerFiles
      await write(path.join(func, inspectionManifestFile), Buffer.from(JSON.stringify(inputs.inspectionManifest)), 'site')
      for (const file of inputs.project)
        await place(path.join(root!, file), path.join(func, 'project', file), file.split('/').includes('node_modules') ? 'dependencies' : 'project')
      // A link is written relative to its own directory, so it leads to the same package wherever the function is.
      for (const [at, target] of inputs.links) await link(path.join(func, 'project', at), path.posix.relative(path.posix.dirname(at), target) || '.')
      for (const [from, to] of compiler!.files) await place(from, path.join(func, 'node_modules', to), 'compiler')
      const inFunction = (file: string) => file.startsWith(`${functionPath}/`)
      const inventory: FunctionInventory = {
        format: 2,
        files: Object.fromEntries(
          [...written]
            .filter(([file]) => inFunction(file))
            .map(([file, { sha256 }]): [string, string] => [file.slice(functionPath.length + 1), sha256])
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        ),
        links: Object.fromEntries([...linked].map(([file, target]): [string, string] => [file.slice(functionPath.length + 1), target]).sort(([a], [b]) => (a < b ? -1 : 1))),
      }
      const outside = Object.entries(inventory.links).find(([file, target]) => !leadsWithinProject(file, target))
      if (outside) throw new Error(`The package link ${outside[0].slice('project/'.length)} leads out of the project (${outside[1]}). A function holds only what the project holds.`)
      const inventoryBytes = Buffer.from(`${JSON.stringify(inventory, null, 2)}\n`)
      await write(path.join(func, inventoryFile), inventoryBytes, 'settings')
      const settings = functionSettings(compiler!.platform.endsWith('-arm64') ? 'arm64' : 'x86_64', {
        memory: options.memory,
        maxDuration: options.maxDuration,
      })
      await write(path.join(func, '.vc-config.json'), Buffer.from(`${JSON.stringify(settings, null, 2)}\n`), 'settings')
      const functionEntries = [...written].filter(([file]) => inFunction(file)).map(([, entry]) => entry)
      functionFiles = functionEntries.length
      functionBytes = functionEntries.reduce((total, entry) => total + entry.bytes, 0)
      if (functionBytes > maximumFunctionBytes)
        throw new Error(`The query function is ${(functionBytes / 1048576).toFixed(0)} MB, beyond Vercel's ${maximumFunctionBytes / 1048576} MB`)
      parts = Object.fromEntries((['compiler', 'dependencies', 'project', 'handler', 'site', 'settings'] as const).map((part) => {
        const entries = functionEntries.filter((entry) => entry.part === part)
        return [part, { files: entries.length, bytes: entries.reduce((total, entry) => total + entry.bytes, 0) }]
      })) as VercelOutputReport['functionParts']
      functionDigest = sha256(inventoryBytes)
    }

    await write(path.join(partial, 'config.json'), Buffer.from(`${JSON.stringify({ version: 3, routes }, null, 2)}\n`))
    const entries = [...[...written].map(([file, { sha256 }]): [string, string] => [file, sha256]), ...[...linked].map(([file, target]): [string, string] => [file, `link to ${target}`])]
    const outputDigest = sha256(Buffer.from(entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, content]) => `${content}  ${file}\n`).join('')))
    await replaceSite(partial, out, `${out}.previous-${process.pid}`)
    const platform = staticOnly ? 'static' : compiler!.platform
    const deployable = staticOnly || platform === 'linux-x64' || platform === 'linux-arm64'
    return {
      platform,
      deployable,
      staticFiles: staticEntries.length,
      staticBytes: staticEntries.reduce((total, entry) => total + entry.bytes, 0),
      functionFiles,
      functionBytes,
      functionLinks: linked.size,
      functionParts: parts,
      functionDigest,
      outputDigest,
      projects,
      compilerFiles,
    }
  } catch (error) {
    await rm(partial, { recursive: true, force: true })
    throw error
  }
}

/**
 * What the function's project holds, relative to the root.
 *
 * Its files have three owners: the public inventory, the published answers'
 * dependencies, and the inputs needed to recreate the programs readers can
 * inspect. The compiler records the last group at packaging demand, including
 * metadata that selects or denies resolution, without computing any types.
 * The compiler's own libraries come with its platform package.
 *
 * Its links include the accepted programs' relationships (`CompilerState.links`)
 * and package links beside query inputs that lead to other query inputs.
 * These additional links bring no files with them. The build's relationships
 * (`BuildManifest.sources.links`) must still match the accepted programs before
 * any are added. A link is held as a link, and a file read through one is held
 * where the link leads, once.
 * So the compiler finds each package in the function where it found it in
 * the project: one held file for the names that lead to it, whose own
 * imports resolve from its own place.
 */
async function compilerInputs(root: string, site: string, manifest: BuildManifest) {
  const tree = new SourceTree(root, { recordedInventory: manifest.sources.published, settingsFile: manifest.settings.settingsFile })
  const copies = Object.entries(manifest.files).filter(([route]) => route.startsWith('_capture/'))
  const reader = new DocumentationSite(tree, await CodeHighlighter.create(), {
    captures: CaptureMedia.copies(new Map(copies.map(([route, { sha256 }]) => [sha256, path.join(site, route)]))),
    packageSources: manifest.settings.packageSources,
    ...(manifest.settings.revision ? { revision: manifest.settings.revision } : {}),
  })
  try {
    const inspected = new Set<string>()
    const pages: Record<string, PageInspectionEntry> = {}
    for (const route of Object.keys(manifest.files).filter((route) => route.endsWith('.html'))) {
      const html = await readFile(path.join(site, route), 'utf8')
      const pageInfo = extractPageInspection(html)
      if (pageInfo) {
        pages[pageInfo.page] = pageInfo.entry
        for (const file of pageInfo.files) inspected.add(file)
      } else {
        for (const [, file] of html.matchAll(/data-inspection-file="([^"]+)"/g)) inspected.add(file!.replaceAll('&amp;', '&'))
      }
    }
    const examples: Record<string, string> = {}
    const documentExamples = new Map<string, readonly string[]>()
    for (const file of [...inspected].sort()) {
      const match = /^(.+)#example-(\d+)$/.exec(file)
      if (!match) continue
      const source = match[1]!
      let list = documentExamples.get(source)
      if (!list) {
        const text = tree.read(source).text
        list = text === undefined ? [] : checkedExamples(splitFrontmatter(text, source).body)
        documentExamples.set(source, list)
      }
      const code = list[Number(match[2])]
      if (code !== undefined) examples[file] = code
    }
    const inspectionManifest: InspectionManifest = {
      format: 1,
      pages: Object.fromEntries(Object.entries(pages).sort(([a], [b]) => (a < b ? -1 : 1))),
      ...(Object.keys(examples).length ? { examples } : {}),
    }
    const projects = new Set<string>([await reader.inspection()])
    for (const file of inspected) {
      const identity = await reader.sourceIdentity(file)
      if (identity) projects.add(identity)
    }
    const compiler = await reader.compiler()
    const { held, resolved } = await compiler.use(async (state) => ({ held: await compiler.queryFiles(state), resolved: state.links }))
    // What the compiler holds, where the sources hold it: an example's copy
    // stands for its authored file. A checked example has no place there, and
    // the compiler's own libraries come with its package.
    const closure = new Set<string>()
    for (const file of held) {
      const place = compiler.sourcePlace(file)
      if (
        place !== undefined &&
        existsSync(place) &&
        !/(^|\/)node_modules\/@typescript\/typescript-[^/]+\//.test(tree.relative(place))
      )
        closure.add(place)
    }
    const project = new Set<string>()
    for (const [file, fingerprint] of Object.entries(manifest.sources.files)) if (fingerprint !== absent) project.add(file)
    for (const file of closure) project.add(tree.relative(file))
    // Pages list the published files, which name files no answer reads: they are inputs too.
    for (const file of manifest.sources.published) project.add(file)
    const links = new Map(resolved.map((link) => [link.place, link.target]))
    // The build's links are as it saw them, or packaging was refused. They are the ones its programs stood on, so a
    // program opened now that does not resolve through one of them is not the program the pages were answered from.
    // What the build recorded is compared with what the compiler resolves through now, and never put in its place.
    const unread = Object.entries(manifest.sources.links ?? {}).find(([place, target]) => links.get(place) !== target)
    if (unread) throw new Error(`The site was built through the package link ${unread[0]}, which no program resolves through now. Build again.`)
    // Configuration and resolution metadata can be reached through a package
    // link even when that package contributes no source file. Keep those
    // relationships in the output too, after checking the build's links above.
    // This uses only the packaging closure; the live state's inputs stay intact.
    const holding = resolutionDirectoriesOf(root, closure)
    for (const { place, target } of linksHeldThrough(root, holding, [...holding].map(resolutionContext)))
      if (!links.has(tree.relative(place))) links.set(tree.relative(place), tree.relative(target))
    // A file read through a link is held where the link leads. The compiler
    // names it there, and a copy under the link's name would be another file,
    // whose imports resolve from the importer's installation.
    const places = [...links.keys()]
    const whereHeld = (file: string): string => {
      for (let hops = 0; hops <= places.length; hops++) {
        const place = places.find((place) => file.startsWith(`${place}/`))
        if (place === undefined) return file
        file = path.posix.join(links.get(place)!, file.slice(place.length + 1))
      }
      throw new Error(`The package links above ${file} lead back to themselves`)
    }
    const files = new Set([...project].map(whereHeld))
    return { project: [...files].sort(), links: [...links].sort(([a], [b]) => (a < b ? -1 : 1)), projects: projects.size, compilerFiles: closure.size, inspectionManifest }
  } finally {
    await reader.close()
  }
}

/** How a source tree fingerprints a file that is not there. */
const absent = fingerprint('absent')

/**
 * The native compiler's package and the platform build whose identity is the
 * one the site was built with, as `node_modules/…` paths. When a project's
 * `supportedArchitectures` installs every platform's build, the one that
 * matches decides where the output can run.
 */
function builtCompiler(identity: string): { readonly platform: string; readonly files: readonly (readonly [string, string])[] } {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('typescript/package.json')
  const typescript = path.dirname(manifest)
  const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version
  const resolve = createRequire(manifest)
  const tree = (directory: string, name: string) =>
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return [file, path.join(name, path.relative(directory, file))] as const
      })
  for (const platform of ['linux-x64', 'linux-arm64', `${process.platform}-${process.arch}`]) {
    let native: string
    try {
      native = path.dirname(resolve.resolve(`@typescript/typescript-${platform}/package.json`))
    } catch {
      continue
    }
    const executable = path.join(native, 'lib', 'tsc')
    if (existsSync(executable) && compilerIdentity(executable, version) === identity)
      return { platform, files: [...tree(typescript, 'typescript'), ...tree(native, `@typescript/typescript-${platform}`)] }
  }
  throw new Error(`No installed build of typescript@${version} is the compiler the site was built with. Build the site again with this reader.`)
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
