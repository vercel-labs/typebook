/**
 * Site building in the documentation reader.
 *
 * @packageDocumentation
 * @title Site building
 * @category Implementation API
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Reads } from './answers.ts'
import { openReader, type Reader, type ReaderOptions } from './development-reader.ts'
import type { PackageSources } from './examples.ts'
import type { CaptureAccount } from './onboarding/capture-media.ts'
import { inventoryKey, publishedInventory } from './source-files.ts'
import type { SourceTree } from './sources.ts'
import { pagePaths } from './urls.ts'

/** Written beside the pages: what the site was built by and from. */
export const manifestFile = 'typebook-build.json'

/**
 * What a built site was made from. It names no absolute path and no time, so
 * the same reader, compiler and sources build the same site wherever they are.
 */
export interface BuildManifest {
  readonly format: 1
  readonly reader: { readonly name: string; readonly version: string }
  /** The native compiler's identity: its version and the digest of its executable. */
  readonly compiler: string
  /** The project's root, relative to the site. */
  readonly root: string
  /** The host settings the answers depend on; `serve` answers with the same ones. */
  readonly settings: {
    readonly settingsFile?: string | undefined
    readonly packageSources: PackageSources
    readonly revision?: string | undefined
    /** `fixed` for a site written for hosting, whose pages never ask for updates. */
    readonly sources?: 'fixed' | undefined
  }
  /** Inputs of the published answers and their compiler programs, including reused answers. */
  readonly sources: {
    readonly files: Readonly<Record<string, string>>
    readonly listings: Readonly<Record<string, string>>
    /**
     * The package links the programs the site was answered from resolved
     * through, each with where it led from the root (`CompilerState.links`).
     * Absent from a site whose programs read through none.
     *
     * Files and links belong to this attempt's answers. Retaining the reader
     * across retries keeps useful cached work without retaining requirements
     * of the discarded output.
     */
    readonly links?: Readonly<Record<string, string>> | undefined
    /** The files the project published, which a copy of it without Git metadata publishes (`SourceTree.recordedInventory`). */
    readonly published: readonly string[]
  }
  /** Every file of the site, with its size and SHA-256. */
  readonly files: Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>
}

export interface BuildOptions extends ReaderOptions {
  readonly out: string
}

export interface BuildReport {
  readonly manifest: BuildManifest
  /**
   * How many times the site was written before one held: once, unless the
   * project changed while an earlier one was being written (`buildSiteFrom`).
   */
  readonly attempts: number
  readonly pages: number
  readonly bytes: number
  /** Links in the site to pages the reader does not have, by the page that links to them. */
  readonly missing: readonly { readonly from: string; readonly to: string }[]
}

/**
 * Builds a static copy of the reader: every page reachable from its entry
 * pages and old addresses, with the assets, search catalog and media they
 * use, each written as the reader serves it. The pages are the reader's
 * answers for one state of the project; inspection, expansion and updates
 * stay with a running reader (`serve`), which answers them from the same
 * sources.
 *
 * One reader is opened for the build and closed when it ends, however many
 * times the site has to be written (`buildSiteFrom`).
 */
export async function buildSite(options: BuildOptions): Promise<BuildReport> {
  await checkOutput(path.resolve(options.out), path.resolve(options.root))
  const reader = await openReader(options)
  try {
    return await buildSiteFrom(reader, options.out)
  } finally {
    // After publication: a reader that does not close cleanly fails the build, and nothing is built again.
    await reader.site.close()
  }
}

/** How many times a site is written for one build before the build gives up on a project that keeps changing. */
const buildAttempts = 3

/**
 * Builds a site from a reader that is already open, and leaves it open. The
 * site records the settings the reader was opened with.
 *
 * The site is written beside `out` and moved into place when it is complete
 * and still stands: nothing it was made from was seen to change between its
 * first answer and a last look at every input after its last file
 * (`Attempt`). A site that does not stand is discarded and written again from
 * the same reader, whose remembered answers are reused wherever what they
 * consumed is as it was. Each attempt starts from empty staging and finds the
 * reachable routes again, so only what the settled project reaches is
 * published.
 *
 * A change is the only thing that is tried again. Whatever fails while a site
 * is written or looked at fails the build, whether or not the project was
 * changing at the time; so does a project seen to change during each of
 * `buildAttempts` attempts. A failed build leaves the previous site as it was.
 * `out` is only ever a new directory or a site an earlier build wrote.
 */
export async function buildSiteFrom(reader: Reader, out: string): Promise<BuildReport> {
  const { tree, site } = reader
  out = path.resolve(out)
  await checkOutput(out, tree.root)
  const partial = `${out}.partial-${process.pid}`
  const previous = `${out}.previous-${process.pid}`
  const place = {
    root: path.relative(out, tree.root) || '.',
    settings: {
      ...(tree.settingsFile ? { settingsFile: tree.settingsFile } : {}),
      packageSources: site.packageSources,
      ...(site.revision ? { revision: site.revision } : {}),
      ...(site.fixedSources ? { sources: 'fixed' as const } : {}),
    },
  }
  try {
    for (let attempts = 1; ; attempts++) {
      await rm(partial, { recursive: true, force: true })
      const { candidate, changed } = await attemptSite(reader, partial, place)
      if (candidate && !changed.length) {
        await replaceSite(partial, out, previous)
        return { ...candidate, attempts }
      }
      if (attempts === buildAttempts) {
        const named = `${changed.slice(0, 8).join(', ')}${changed.length > 8 ? `, and ${changed.length - 8} more` : ''}`
        throw new Error(`The project kept changing while its site was being built (${named}). Nothing was published. Build again once it has settled.`)
      }
    }
  } catch (error) {
    await rm(partial, { recursive: true, force: true })
    throw error
  }
}

/** A site as one attempt wrote it into staging. */
type Candidate = Omit<BuildReport, 'attempts'>

/**
 * Makes one attempt: writes the site into `directory`, then looks again at
 * what it was made from. Gives the site, if all of it was written, and the
 * inputs seen to change since the attempt began: a site is published only
 * when there are none.
 */
async function attemptSite(
  reader: Reader,
  directory: string,
  place: Pick<BuildManifest, 'root' | 'settings'>,
): Promise<{ readonly candidate: Candidate | undefined; readonly changed: readonly string[] }> {
  const attempt = new Attempt(reader)
  try {
    const candidate = await writeSite(reader, directory, place, attempt)
    return { candidate, changed: await attempt.lookAgain() }
  } finally {
    attempt.end()
  }
}

/**
 * One attempt at a site, and its account of whether the site it wrote still
 * stands: whether anything that site was made from has been seen to change
 * since the attempt first held an answer.
 *
 * The reader has one signal for a changed input, the source tree's change
 * (`SourceTree.onChange`), and no remembered answer spans one. The attempt
 * listens to it across everything it writes. A build is not watched, so the
 * attempt ends by looking for itself (`lookAgain`), and keeps listening until
 * it has finished looking.
 *
 * This is what was observed, not a snapshot of the disk: a change after the
 * last look is not seen, and an installation's marker says that an install
 * replaced it, not that the install has finished.
 */
class Attempt {
  readonly reads = new Reads()
  readonly #reader: Reader
  readonly #changed: string[] = []
  readonly #copies: { readonly route: string; readonly file: string; readonly sha256: string }[] = []
  #listening: (() => void) | undefined
  #captures: CaptureAccount | undefined

  constructor(reader: Reader) {
    this.#reader = reader
  }

  /**
   * The attempt holds its first answer, and its account begins. Until then it
   * holds nothing, so what changed before is no concern of it: an earlier
   * attempt's changes, or a compiler's first reading of an installation that
   * was being replaced, which is discarded and read again before any answer
   * comes of it.
   */
  begin(): void {
    if (this.#listening) return
    const { tree, site } = this.#reader
    this.#captures = site.captures?.account()
    const heard = tree.onChange((change) => this.#changed.push(...change.inputs))
    this.#listening = () => {
      heard()
      this.#captures?.close()
    }
  }

  /** The attempt is over, however it ended: it no longer listens to the reader, which stays open. */
  end(): void {
    this.#listening?.()
  }

  /** Whether an input is already known to have changed: the site being written will not be published. */
  get stale(): boolean {
    return this.#changed.length > 0
  }

  /** Inputs of this attempt's answers; a changed answer discards the output already written. */
  async sources(): Promise<ReturnType<SourceTree['consumed']> | undefined> {
    if (this.stale) return undefined
    const { inputs, changed } = await this.reads.inputs()
    this.#changed.push(...changed)
    return this.stale ? undefined : this.#reader.tree.consumed(inputs)
  }

  /** A file was copied into the site as it was on disk, with these bytes. The reader remembers nothing of them. */
  copied(route: string, file: string, sha256: string): void {
    this.#copies.push({ route, file, sha256 })
  }

  /**
   * Looks again at everything the site was made from, and gives what has
   * changed since the attempt began; nothing, if the site stands. Only inputs
   * are looked at: no compiler state is asked for and no answer is computed.
   * An input that cannot be looked at is a failure, not a change.
   *
   * - The installations the compiler read from, by their markers
   *   (`NativeCompiler.observeInstallations`).
   * - Every file, link and listing the source tree was asked for
   *   (`SourceTree.refreshAll`). The tree is then current for another attempt.
   * - Every file copied as it is: its bytes are still the ones copied.
   * - Every capture a page was told about since the attempt began
   *   (`CaptureMedia.account`).
   */
  async lookAgain(): Promise<readonly string[]> {
    const { tree, site } = this.#reader
    this.begin()
    await site.observeInstallations()
    tree.refreshAll()
    for (const { route, file, sha256 } of this.#copies) if ((await digestOf(file)) !== sha256) this.#changed.push(route)
    for (const file of this.#captures?.changed() ?? []) this.#changed.push(`capture:${file}`)
    return [...new Set(this.#changed)]
  }
}

/** The SHA-256 of a file's bytes; undefined for a file that is gone. Throws when it cannot be read. */
async function digestOf(file: string): Promise<string | undefined> {
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex')
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
    throw error
  }
}

/**
 * Moves a complete site into `out`. The previous site is moved aside first
 * and removed only once the new one is in place; if that move fails, the
 * previous site is moved back. Between the two moves `out` briefly does not
 * exist: this is a replacement, not continuous availability.
 */
export async function replaceSite(
  partial: string,
  out: string,
  previous: string,
  move: (from: string, to: string) => Promise<void> = rename,
): Promise<void> {
  const replacing = existsSync(out)
  if (replacing) await move(out, previous)
  try {
    await move(partial, out)
  } catch (error) {
    if (replacing) {
      try {
        await move(previous, out)
      } catch (restoring) {
        throw new AggregateError([error, restoring], `The new site could not be moved into ${out}, nor the previous one back; it is at ${previous}`)
      }
    }
    throw error
  }
  await rm(previous, { recursive: true, force: true })
}

/** A build replaces only a site an earlier build wrote, and never holds the project or the reader. */
async function checkOutput(out: string, root: string): Promise<void> {
  const inside = (directory: string, within: string) => !path.relative(within, directory).startsWith('..')
  const implementation = path.resolve(import.meta.dirname, '..')
  if (inside(root, out) || inside(implementation, out))
    throw new Error(`--out ${out} would hold ${inside(root, out) ? 'the project' : 'the reader'}; choose a directory of its own, as .docs-site`)
  if (existsSync(out) && !existsSync(path.join(out, manifestFile)))
    throw new Error(`--out ${out} exists and is not a site this reader built; choose another directory or remove it`)
}

/**
 * Writes the site into `directory` for `attempt`: every route reachable from
 * the roots, then the manifest. Undefined when the attempt learned that an
 * input changed and stopped: what was written is of no use.
 */
async function writeSite(reader: Reader, directory: string, place: Pick<BuildManifest, 'root' | 'settings'>, attempt: Attempt): Promise<Candidate | undefined> {
  const { site, tree } = reader
  const files: Record<string, { bytes: number; sha256: string }> = {}
  const missing: { from: string; to: string }[] = []
  const linkedFrom = new Map<string, string>()

  const homes = await site.caches.homes.read('', attempt.reads)
  attempt.begin()
  const entries = [pagePaths.home, pagePaths.gettingStarted, pagePaths.files, pagePaths.search, ...Object.keys(homes.redirects)]
  const queue = [...new Set([...entries, ...reader.assetNames, '_reader/search-catalog'])]
  const seen = new Set(queue)
  let pages = 0
  while (queue.length) {
    if (attempt.stale) return undefined
    const route = queue.shift()!
    let bytes: Buffer
    try {
      // A site is kept, and answered for by a reader opened later: its documents are portable.
      const answer = await reader.staticAnswer(route, { portable: true, reads: attempt.reads })
      if (!answer || answer.status === 404) {
        missing.push({ from: linkedFrom.get(route) ?? '', to: route })
        continue
      }
      const file = path.join(directory, route)
      await mkdir(path.dirname(file), { recursive: true })
      if ('file' in answer) {
        await copyFile(answer.file, file)
        bytes = await readFile(file)
      } else {
        bytes = typeof answer.body === 'string' ? Buffer.from(answer.body) : answer.body
        await writeFile(file, bytes)
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      files[route] = { bytes: bytes.length, sha256 }
      if ('file' in answer) attempt.copied(route, answer.file, sha256)
    } catch (error) {
      throw new Error(`Building ${route}${linkedFrom.has(route) ? ` (linked from ${linkedFrom.get(route)})` : ''} failed`, { cause: error })
    }
    if (route.endsWith('.html')) pages++
    if (!/\.(?:html|css)$/.test(route)) continue
    for (const target of links(route, bytes.toString()))
      if (!seen.has(target)) {
        seen.add(target)
        linkedFrom.set(target, route)
        queue.push(target)
      }
  }
  if (attempt.stale) return undefined
  const compiler = await site.compiler(attempt.reads)
  // The primary program also answers future expansions. Other programs enter
  // through the source and example answers this attempt actually consumed.
  await site.withCompiler(attempt.reads, async () => {})
  const published = publishedInventory(tree, attempt.reads)
  const inputs = await attempt.sources()
  if (!inputs) return undefined
  const manifest: BuildManifest = {
    format: 1,
    reader: await readerIdentity(),
    compiler: compiler.identity,
    root: place.root.split(path.sep).join('/'),
    settings: place.settings,
    sources: {
      files: sorted(inputs.files),
      listings: sorted(inputs.listings),
      ...(inputs.links.size ? { links: sorted(inputs.links) } : {}),
      published,
    },
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))),
  }
  await writeFile(path.join(directory, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`)
  return { manifest, pages, bytes: Object.values(files).reduce((total, file) => total + file.bytes, 0), missing }
}

/**
 * The site's own addresses a page or stylesheet refers to: attribute and
 * `url()` references, and media addresses inside scripts of media pages.
 */
export function links(route: string, text: string): readonly string[] {
  const base = new URL(route, 'http://site/')
  const values = [
    ...[...text.matchAll(/\s(?:href|src|poster)="([^"]*)"/g)].map((match) => match[1]!),
    ...[...text.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map((match) => match[1]!),
    ...[...text.matchAll(/["'`]([^"'`\s]*_(?:capture|media)\/[^"'`\s]+)["'`]/g)].map((match) => match[1]!),
  ]
  const targets = new Set<string>()
  for (const value of values) {
    const decoded = value.replaceAll('&amp;', '&')
    if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith('#') || decoded.startsWith('//')) continue
    const url = new URL(decoded, base)
    if (url.origin !== base.origin) continue
    let target = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    if (target === '' || target.endsWith('/')) target += 'index.html'
    targets.add(target)
  }
  return [...targets]
}

/** The reader package's name and version. */
export async function readerIdentity(): Promise<{ readonly name: string; readonly version: string }> {
  const { name, version } = JSON.parse(await readFile(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { name: string; version?: string }
  return { name, version: version ?? '0.0.0' }
}

export async function readBuildManifest(directory: string): Promise<BuildManifest> {
  const file = path.join(directory, manifestFile)
  let manifest: BuildManifest
  try {
    manifest = JSON.parse(await readFile(file, 'utf8')) as BuildManifest
  } catch (error) {
    throw new Error(`${directory} is not a built site: ${file} could not be read`, { cause: error })
  }
  if (manifest.format !== 1) throw new Error(`${file} has format ${String(manifest.format)}; this reader reads format 1`)
  return manifest
}

/** The inputs that are no longer as the build read them. */
export function sourcesSinceBuild(manifest: BuildManifest, tree: SourceTree): readonly string[] {
  const changed: string[] = []
  for (const [file, fingerprint] of Object.entries(manifest.sources.files))
    if (tree.read(file).fingerprint !== fingerprint) changed.push(file)
  // Where a link leads is compared, not what it leads to: equal bytes in another place are another project.
  for (const [place, target] of Object.entries(manifest.sources.links ?? {}))
    if (tree.link(place).target !== target) changed.push(`the package link ${place}`)
  for (const [key, fingerprint] of Object.entries(manifest.sources.listings)) {
    if (key !== inventoryKey) {
      changed.push(key)
      continue
    }
    publishedInventory(tree, new Reads())
    if (tree.listingFingerprint(key) !== fingerprint) changed.push('the published files')
  }
  return changed
}

function sorted<V>(map: ReadonlyMap<string, V>): Record<string, V> {
  return Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)))
}
