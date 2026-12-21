import { existsSync, lstatSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { fingerprint, fingerprintValue, type Fingerprint } from './fingerprint.ts'
import type { Dependency, Reads } from './answers.ts'

/** A file as a consumer read it. Absence is an input too: creating the file changes it. */
export interface FileRead {
  readonly path: string
  readonly text: string | undefined
  readonly fingerprint: Fingerprint
}

/**
 * Inputs that changed together, observed as one revision: files and listings
 * whose fingerprints changed, and what an observer reported (`SourceTree.observe`).
 */
export interface SourceChange {
  readonly revision: number
  readonly inputs: readonly string[]
}

/**
 * A name in the tree as a consumer observed where it leads. That it is not a
 * link is an observation too: making it one changes it.
 */
export interface LinkRead {
  readonly path: string
  /**
   * Where the link leads, as its real path from the root, which begins with
   * `..` for one that leaves it. Undefined for a name that is not a link, or
   * a link that leads nowhere.
   */
  readonly target: string | undefined
  /** Of the target: two links to equal bytes in different places differ. */
  readonly fingerprint: Fingerprint
}

/** How a changed link is named among a change's inputs, before its path from the root. */
export const linkInput = 'link:'

interface Observer {
  readonly input: string
  readonly changed: () => boolean
}

interface Listing {
  readonly list: () => readonly string[]
  state: ListingState
}

/** A listing's members, or why it could not be listed; either way an input with a fingerprint. */
type ListingState =
  | { readonly entries: readonly string[]; readonly fingerprint: Fingerprint }
  | { readonly failure: unknown; readonly fingerprint: Fingerprint }

function captureListing(list: () => readonly string[]): ListingState {
  try {
    const entries = list()
    return { entries, fingerprint: fingerprintValue([...entries].sort()) }
  } catch (failure) {
    return { failure, fingerprint: fingerprintValue({ failure: failure instanceof Error ? failure.message : String(failure) }) }
  }
}

const ignoredSegments = new Set(['node_modules', '.git', 'dist'])
const compilerExtensions = ['.ts', '.tsx', '.mts', '.cts', '.json']

function isCompilerInput(file: string): boolean {
  return compilerExtensions.some((extension) => file.endsWith(extension))
}

/**
 * The source of every input. Each read is remembered with its fingerprint until a
 * change notification shows that the file's content differs. Only inputs someone
 * read can change a revision; edits to unread files cannot affect any answer.
 */
export class SourceTree {
  readonly root: string
  /** The project's selected documentation settings; omission uses the reader's default. */
  readonly settingsFile: string | undefined
  /**
   * The published files a build recorded, for a copy of the project without Git
   * metadata of its own; otherwise Git's inventory decides (`publishedInventory`).
   */
  readonly recordedInventory: readonly string[] | undefined
  readonly work = { fileReads: 0, refreshes: 0 }
  #reads = new Map<string, FileRead>()
  #links = new Map<string, LinkRead>()
  #listings = new Map<string, Listing>()
  #observed = new Map<string, Set<Observer>>()
  #revision = 0
  #listeners = new Set<(change: SourceChange) => void>()
  #watcher: FSWatcher | undefined
  #pending = new Set<string>()
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(root: string, options: { readonly recordedInventory?: readonly string[]; readonly settingsFile?: string | undefined } = {}) {
    this.root = path.resolve(root)
    this.recordedInventory = options.recordedInventory
    this.settingsFile = options.settingsFile
  }

  get revision(): number {
    return this.#revision
  }

  /**
   * A file as the compiler and configuration name it, which may be outside the
   * root (a configuration a project extends). What a reader may ask for is
   * decided before this, by publication (`source-files.ts`).
   */
  read(file: string, reads?: Reads): FileRead {
    const absolute = path.resolve(this.root, file)
    let read = this.#reads.get(absolute)
    if (!read) {
      read = readFile(absolute)
      this.work.fileReads++
      this.#reads.set(absolute, read)
    }
    reads?.record(`file:${this.relative(absolute)}`, read.fingerprint, () => this.read(absolute).fingerprint)
    return read
  }

  text(file: string): string {
    const read = this.read(file)
    if (read.text === undefined) throw new Error(`Missing input: ${this.relative(read.path)}`)
    return read.text
  }

  /**
   * Where the name at `file` leads, as an input: a package's name in an
   * installation, which the compiler resolves imports through. It is
   * remembered like a file's text, until a change notification shows that it
   * leads elsewhere. Only the name itself is looked at, never what it leads to.
   */
  link(file: string): LinkRead {
    const absolute = path.resolve(this.root, file)
    let link = this.#links.get(absolute)
    if (!link) {
      link = readLink(this.root, absolute)
      this.#links.set(absolute, link)
    }
    return link
  }

  /**
   * A directory listing is an input whose fingerprint is its sorted membership.
   * One that cannot be listed is an input too: asking for it throws what
   * listing it threw, and a change that lets it be listed changes it, so
   * whoever asked is asked again.
   */
  listing(key: string, list: () => readonly string[]): readonly string[] {
    let listing = this.#listings.get(key)
    if (!listing) {
      listing = { list, state: captureListing(list) }
      this.#listings.set(key, listing)
    }
    if ('failure' in listing.state) throw listing.state.failure
    return listing.state.entries
  }

  listingFingerprint(key: string): Fingerprint | undefined {
    return this.#listings.get(key)?.state.fingerprint
  }

  /**
   * Every input read so far, with the fingerprint it was read with: files by
   * their path relative to the root (absence included), listings by key.
   */
  inputs(): { readonly files: ReadonlyMap<string, Fingerprint>; readonly listings: ReadonlyMap<string, Fingerprint> } {
    return {
      files: new Map([...this.#reads.values()].map((read) => [this.relative(read.path), read.fingerprint])),
      listings: new Map([...this.#listings].map(([key, listing]) => [key, listing.state.fingerprint])),
    }
  }

  /** The source inputs reached through an answer's dependency graph, rather than the reader's history. */
  consumed(dependencies: ReadonlyMap<string, Dependency>): {
    readonly files: ReadonlyMap<string, string>
    readonly clientFiles: ReadonlyMap<string, string>
    readonly listings: ReadonlyMap<string, string>
    readonly links: ReadonlyMap<string, string>
  } {
    const files = new Map<string, string>()
    const clientFiles = new Map<string, string>()
    const listings = new Map<string, string>()
    const links = new Map<string, string>()
    for (const [key, dependency] of dependencies) {
      if (key.startsWith('file:')) files.set(this.relative(key.slice(5)), dependency.fingerprint)
      else if (key.startsWith('client-file:')) clientFiles.set(this.relative(key.slice(12)), dependency.fingerprint)
      else if (key.startsWith('listing:')) listings.set(key.slice(8), dependency.fingerprint)
      else if (key.startsWith(linkInput)) {
        const file = this.relative(key.slice(linkInput.length))
        if (typeof dependency.value !== 'string') throw new Error(`The consumed package link ${file} has no recorded destination`)
        links.set(file, dependency.value)
      }
    }
    return { files, clientFiles, listings, links }
  }

  relative(file: string): string {
    return path.relative(this.root, path.resolve(this.root, file)).split(path.sep).join('/')
  }

  contains(file: string): boolean {
    const relative = path.relative(this.root, file)
    return !relative.startsWith('..') && !path.isAbsolute(relative)
  }

  /**
   * Has `changed` decide whether `file` changed, for a consumer that judges it
   * by something other than its text: an installation's marker is replaced
   * with the same bytes by an install that repairs the files beside it. The
   * file is not read and is not an input (`inputs`). A notification about it,
   * from the watcher even under `node_modules` or through `refresh`, asks
   * `changed`; true moves the revision with `input` as what changed. Nothing
   * is computed: whoever depends on it finds out when next asked. Returns how
   * to stop observing.
   */
  observe(file: string, input: string, changed: () => boolean): () => void {
    const absolute = path.resolve(this.root, file)
    const observer = { input, changed }
    const observers = this.#observed.get(absolute) ?? new Set()
    this.#observed.set(absolute, observers.add(observer))
    return () => {
      observers.delete(observer)
      if (!observers.size && this.#observed.get(absolute) === observers) this.#observed.delete(absolute)
    }
  }

  /** Tells `listener` of every change from now on, after the revision has moved (`refresh`). Returns how to stop. */
  onChange(listener: (change: SourceChange) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  watch(): void {
    if (this.#watcher) return
    this.#watcher = watch(this.root, { recursive: true }, (_event, name) => {
      if (!name) return
      const relative = name.toString()
      // A consumed declaration map is an input even when emitted under dist/, and an observed file or link wherever it is.
      const absolute = path.resolve(this.root, relative)
      const consumed = this.#reads.has(absolute) || this.#observed.has(absolute) || this.#links.has(absolute)
      if (relative.split(path.sep).some((segment) => ignoredSegments.has(segment)) && !consumed) return
      this.#pending.add(path.join(this.root, relative))
      clearTimeout(this.#timer)
      this.#timer = setTimeout(() => {
        const files = [...this.#pending]
        this.#pending.clear()
        this.refresh(files)
      }, 40)
    })
  }

  /**
   * Compares consumed inputs with the filesystem, and asks the observers of
   * observed files. Unread files matter only through directory listings, which
   * are listed again on every notification.
   *
   * An input that cannot be looked at ends the refresh, which throws what
   * looking at it threw. What the refresh saw before that is a change like
   * any other, made known first: the revision has moved for every value the
   * tree now gives differently, so an answer computed across the change is
   * computed again. The input itself, and those not yet looked at, are as
   * consumers were last given them, to be looked at when next named.
   *
   * Every listener that was listening when the change was seen is told of
   * it, even after one of them throws or stops another. The refresh then
   * throws the first failure it met: the input's, when there was one, and
   * otherwise the first listener's.
   */
  refresh(files: Iterable<string>): SourceChange | undefined {
    return this.#refresh(files, false)
  }

  /**
   * Looks again at everything a consumer was given, for a tree nothing
   * watches: every file read, every observed file, every link and every listing. A
   * watcher names the files that appear; here a listing that gained files
   * names them, so one that can join a program is reported created. A build
   * asks this before it publishes, and before it builds again. An input that
   * cannot be looked at ends it as it ends `refresh`.
   */
  refreshAll(): SourceChange | undefined {
    return this.#refresh(new Set([...this.#reads.keys(), ...this.#observed.keys(), ...this.#links.keys()]), true)
  }

  #refresh(files: Iterable<string>, listingsNameCreatedFiles: boolean): SourceChange | undefined {
    this.work.refreshes++
    const changed: string[] = []
    const report = (input: string) => {
      if (!changed.includes(input)) changed.push(input)
    }
    const look = (file: string) => {
      const absolute = path.resolve(this.root, file)
      // Every observer is asked: each keeps its own account of the file.
      for (const observer of [...(this.#observed.get(absolute) ?? [])]) if (observer.changed()) report(observer.input)
      const link = this.#links.get(absolute)
      if (link) {
        const current = readLink(this.root, absolute)
        if (current.fingerprint !== link.fingerprint) {
          this.#links.set(absolute, current)
          report(linkInput + this.relative(absolute))
        }
      }
      const previous = this.#reads.get(absolute)
      if (!previous) {
        // An unread source file can still join a program through module resolution.
        if (isCompilerInput(absolute) && existsSync(absolute)) report(`created:${this.relative(absolute)}`)
        return
      }
      const current = readFile(absolute)
      this.work.fileReads++
      if (current.fingerprint === previous.fingerprint) return
      this.#reads.set(absolute, current)
      report(this.relative(absolute))
    }
    // The first failure met, which is thrown once every change seen has been made known.
    let failed: { readonly error: unknown } | undefined
    try {
      for (const file of files) look(file)
      for (const [key, listing] of this.#listings) {
        const current = captureListing(listing.list)
        if (current.fingerprint === listing.state.fingerprint) continue
        if (listingsNameCreatedFiles && 'entries' in current) {
          const listed = new Set('entries' in listing.state ? listing.state.entries : [])
          for (const entry of current.entries) if (!listed.has(entry) && !this.#reads.has(path.resolve(this.root, entry))) look(entry)
        }
        listing.state = current
        report(`listing:${key}`)
      }
    } catch (error) {
      failed = { error }
    }
    const change = changed.length ? { revision: ++this.#revision, inputs: changed } : undefined
    if (change)
      for (const listener of [...this.#listeners]) {
        try {
          listener(change)
        } catch (error) {
          failed ??= { error }
        }
      }
    if (failed) throw failed.error
    return change
  }

  close(): void {
    clearTimeout(this.#timer)
    this.#watcher?.close()
    this.#watcher = undefined
  }
}

/** Only a regular file has text; a device, pipe or directory reads as absent, and is never opened. */
function readFile(absolute: string): FileRead {
  let text: string | undefined
  try {
    if (statSync(absolute).isFile()) text = readFileSync(absolute, 'utf8')
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  return { path: absolute, text, fingerprint: text === undefined ? fingerprint('absent') : fingerprint(text) }
}

/** Where a name leads, without reading anything it leads to. */
function readLink(root: string, absolute: string): LinkRead {
  let target: string | undefined
  try {
    if (lstatSync(absolute).isSymbolicLink()) target = path.relative(root, realpathSync(absolute)).split(path.sep).join('/') || '.'
  } catch (error) {
    // A link that leads nowhere, or only back to itself, has nowhere to name.
    if (!isMissing(error) && !(error instanceof Error && 'code' in error && error.code === 'ELOOP')) throw error
  }
  return { path: absolute, target, fingerprint: target === undefined ? fingerprint('no link') : fingerprint('link', target) }
}

function isMissing(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) return false
  return error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR'
}
