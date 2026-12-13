import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  fileNameToDocumentURI,
  type Checker,
  type Program,
  type Project,
  SymbolFlags,
  type Snapshot,
  type Symbol,
  type UserPreferences,
} from 'typescript/async'
import type { Node, SourceFile } from 'typescript/ast'
import { indexDeclarations, type DeclarationIndex } from '@typebook/declaration-selection'
import { exampleProject, type AuthoredConfig, type PackageSources } from './examples.ts'
import { fingerprint, type Fingerprint, type Freshness } from './fingerprint.ts'
import { HoverBudgetGate, hoverLengths, type HoverBudget } from './hover-budget.ts'
import { CompilerServer } from './compiler-server.ts'
import { Installation, InstallationUnsettledError, installationDirectory, observeMarker, resolutionDirectories } from './installations.ts'
import { LspConnection, type ReleaseReport } from './lsp-connection.ts'
import { leadsToInstalledPackage, linksHeldThrough, PackageLinksUnsettledError, resolutionContext, resolutionDirectoriesOf, type PackageLink, type ResolutionContext } from './package-links.ts'
import { linkInput, type SourceTree } from './sources.ts'
import { lspOffset, sourceLineAt } from './source-lines.ts'
import { Reads, type Dependency, type DependencyState } from './answers.ts'
import { compilerReadFiles } from './compiler-read-files.ts'
import { resolveHandle } from './resolve-handles.ts'

function parseJsonc(text: string | undefined): unknown {
  if (!text) return {}
  let out = ''
  let i = 0
  let inString = false
  while (i < text.length) {
    const ch = text[i]!
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (ch === '\\' && next !== undefined) {
        out += next
        i += 2
        continue
      }
      if (ch === '"') inString = false
      i++
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += ch
    i++
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

const readConfig = (text: string | undefined): AuthoredConfig => parseJsonc(text) as AuthoredConfig

export interface Hover {
  /** The display, without documentation. */
  readonly text: string
  /**
   * The server's `canIncreaseVerbosity`: a deeper level differs. It says nothing
   * about this level's completeness; a display past the length budget still
   * carries it, with members elided (see `hasElisions`).
   */
  readonly canIncreaseVerbosity: boolean
}

/**
 * One source state, borrowed for a `NativeCompiler.use` computation. Its
 * compiler objects must not outlive that computation. Every answer derived
 * from it is remembered by its freshness.
 */
export interface CompilerState {
  readonly revision: number
  /**
   * Counts what makes the server's programs other than this state: each
   * document change delivered to it, and each time its imports have to be
   * resolved again, counted when that is known, before the server is told.
   * The state is current while it is unchanged.
   */
  readonly epoch: number
  /**
   * The identity of what the documentation's project sees: the same for any
   * reader of the same sources, compiler and installed package versions.
   */
  readonly fingerprint: Fingerprint
  /**
   * What this process's answers from the documentation's project are valid
   * for: `fingerprint`, until an installation the project consumed has been
   * read again (`Freshness`).
   */
  readonly freshness: Freshness
  /**
   * The other configured projects a reader inspected source in (an example
   * with its own tsconfig), each with the fingerprint of what it sees. Answers
   * from the documentation's own project do not depend on them.
   */
  readonly projects: ReadonlyMap<string, Fingerprint>
  /** The freshness of each of `projects`, as `freshness` is the documentation project's. */
  readonly projectFreshness: ReadonlyMap<string, Freshness>
  /** Inputs owned by each accepted program, including files needed by later type queries. */
  readonly inputs: ReadonlyMap<string, ReadonlyMap<string, Dependency>>
  /** Those projects as the server holds them in this state, once it has loaded them. */
  readonly loaded: ReadonlyMap<string, Project>
  /** Every file the compiler's programs hold in this state, from the sources and installed packages. */
  readonly files: readonly string[]
  /** The package links those programs' imports can have resolved through to what they hold (`PackageLink`). */
  readonly links: readonly PackageLink[]
  readonly project: Project
  readonly program: Program
  readonly checker: Checker
}

/**
 * A configured project other than the documentation's, opened because a reader
 * inspected source in it. The package's own project is the server's project
 * for its tsconfig. An example, which imports the package by name, is read as
 * its authors wrote it against the package's sources: the compiler keeps, in a
 * directory it owns, a tsconfig from `exampleProject` and a copy of each
 * example file with the source tree's text, so offsets in the copy are offsets
 * in the authored file. The copies sit in a mirror of the source tree, which
 * also holds what the example's imports resolve through at its own place
 * (`#writeResolutionContext`).
 */
interface DemandedProject {
  /** Its tsconfig, or the document identifying a checked example or installed source project. */
  readonly config: string
  /** The tsconfig the server loads: `config` itself, or the example's overlay tsconfig. */
  readonly serverConfig: string
  /** The document first asked about; opening it makes the server load the project. */
  readonly opener: string
  /** An installed source's actual default project, loaded by opening that source. */
  readonly installed?: true
  /** For an example, the tsconfig it was authored with, before the package's sources are mapped in. */
  readonly authored?: {
    readonly config: () => AuthoredConfig
    /** Where its relative paths are written from. */
    readonly directory: string
    /** Whether the overlay holds copies of that directory's files, at the same places. */
    readonly copied: boolean
  }
}

/**
 * A document the compiler reads that the sources do not hold as a file: an
 * example file's copy (its text is the file's), or a checked example in a
 * document (its text is the example's code, read from the document).
 */
interface DerivedDocument {
  /** The source file the text comes from; its edits change the document. */
  readonly source: string
  readonly text: () => string | undefined
  /** Whether a position in the document is the same position in `source`. */
  readonly sameOffsets: boolean
}

/**
 * What a module's export is declared as, read while its tree is held, or why
 * the project has no answer: it does not read the file as a module, or the
 * module exports no such name (an alias that leads nowhere exports nothing).
 */
export type ExportedDeclaration<T> = { readonly kind: 'declared'; readonly value: T } | { readonly kind: 'no-module' } | { readonly kind: 'no-export' }

/** A checked example in a document, given to the compiler as a file of its own. */
export interface CheckedExample {
  /** The document holding it. */
  readonly source: string
  /** Its place among the document's checked examples. */
  readonly index: number
  /** Its whole code, setup included, read from the current document. */
  readonly text: () => string | undefined
}

interface Lease {
  state: CompilerState
  readonly snapshot: Snapshot
  borrowers: number
  superseded: boolean
}

const fileChange = { created: 1, changed: 2, deleted: 3 } as const

/** How a change to a consumed installation is named among a source change's inputs, before its marker's path from the root. */
const installationInput = 'installation:'

/** How many more times one sync reads an installation whose marker changed while it was being read, before it gives up. */
const installationRetries = 2

/** How many readings in a row one sync makes because each found directories it had not seen its programs resolve from, before it gives up. */
const discoveryReadings = 8

interface Range {
  readonly start: { readonly line: number; readonly character: number }
  readonly end: { readonly line: number; readonly character: number }
}
interface Location {
  readonly uri: string
  readonly range: Range
}
interface LocationLink {
  readonly targetUri: string
  readonly targetRange: Range
  readonly targetSelectionRange: Range
}

/**
 * The native TypeScript compiler, as one language server with an API session
 * attached to the same project state. Project files are given to the server as
 * open documents with the contents the source tree read, so every compiler answer
 * belongs to a fingerprinted revision; only installed packages and the compiler's
 * libraries are read from disk. Answers are computed only for the current state:
 * older states are released once no evaluation is using them.
 *
 * Installed packages can be replaced while the compiler runs. It follows the
 * installations its programs have read from, and no others: each is checked by
 * its marker's metadata when a state is asked for (`Installation`), and one
 * that changed is read again before the next state (`#rereadInstallation`). A
 * state is made only when no marker changed during that reading; asking while an
 * install keeps replacing the marker fails with `InstallationUnsettledError`,
 * and asking again tries again. Nothing is computed until a reader asks.
 *
 * A package installed as a link is held where the link leads, and the server
 * does not say which names or manifests it resolved through. So a state is
 * made only from a reading they were seen unchanged across: what every
 * directory the programs' imports resolve from gives to resolution
 * (`ResolutionContext`) is looked at before the server reads and again
 * after, and the server resolves again whenever a directory differs or is
 * new (`#admitContexts`). The links that lead to what a project holds in one
 * of the project's own packages, and the manifests that scope it there, are
 * then part of what the project sees: they are in its fingerprint, and the
 * source tree holds them as inputs (`#packageLinks`). A link to an installed
 * package is its installation's, followed as that is.
 */
export class NativeCompiler {
  readonly tree: SourceTree
  readonly configPath: string
  readonly identity: Fingerprint
  /**
   * `installStats` counts looks at consumed installations' markers: `stat`
   * alone, as a marker's content is never read. `installRefreshes` counts the
   * times the server was told to read a consumed installation again, and
   * `linkResolutions` the times it was told to resolve imports again because
   * package links were new to the reader or had changed.
   */
  readonly work = { syncs: 0, documentsOpened: 0, documentsChanged: 0, hovers: 0, completeHovers: 0, queries: 0, installStats: 0, installRefreshes: 0, linkResolutions: 0 }
  readonly #server: CompilerServer
  readonly #entries: readonly string[]
  readonly #open = new Map<string, number>()
  readonly #lockfile: string
  /** Projects a reader inspected source in, by their tsconfig or installed source. */
  readonly #demanded = new Map<string, DemandedProject>()
  /** Documents the compiler reads in the overlays, and where their text comes from. */
  readonly #copies = new Map<string, DerivedDocument>()
  /** The overlay document for an authored file or a checked example's name. */
  readonly #copyOf = new Map<string, string>()
  readonly #packageSources: PackageSources
  /** The documented package, which examples import by name. */
  readonly #packageRoot: string
  #overlays: string | undefined
  #configuration = new Set<string>()
  /** The compiler's own libraries, which its identity names; the installation they are in is not one a project consumes. */
  readonly #libraries: string
  /** Read-only immutable hosted sources: read disk files directly without 320-file `didOpen` copies or live re-resolution passes. */
  readonly #readOnlySources: boolean
  /** The installations a project's program has held a file from, by their directory in the sources (`#installationOf`). */
  readonly #installations = new Map<string, Installation>()
  /** How many times an installation each project consumed has been read again since the project first had a state; its freshness counts them. */
  readonly #rereadings = new Map<string, number>()
  readonly #unobserve: (() => void)[] = []
  /**
   * What each directory the programs' imports resolve from gave to resolution
   * (`ResolutionContext.key`), as it was when the server last read after the
   * reader had looked at it.
   */
  readonly #contexts = new Map<string, string>()
  /** The directories whose context the server may have read as something other than what is recorded: it is told of each when it next resolves again. */
  readonly #reread = new Set<string>()
  /**
   * The server has to resolve imports again before its next reading: a link,
   * or a manifest that scopes what one leads to, changed (`#resolveAgain`).
   */
  #relink = false
  /** The manifests that scope what the current state's programs hold through links: a change to one changes where imports lead. */
  #linkManifests = new Set<string>()
  /** Installed packages' versions, by their directory as a program names it; read once, and again when their installation is. */
  readonly #installedVersions = new Map<string, string | undefined>()
  readonly #installedVersion = (directory: string): string | undefined => {
    if (!this.#installedVersions.has(directory)) {
      let version: string | undefined
      try {
        version = (JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')) as { version?: string }).version
      } catch {
        version = undefined
      }
      this.#installedVersions.set(directory, version)
    }
    return this.#installedVersions.get(directory)
  }
  readonly #budgets: HoverBudgetGate
  readonly #unsubscribe: () => void
  #pending: string[] = []
  #epoch = 0
  #current: Lease | undefined
  #syncing: Promise<Lease> | undefined

  private constructor(
    tree: SourceTree,
    configPath: string,
    entries: readonly string[],
    identity: Fingerprint,
    server: CompilerServer,
    budgets: HoverBudgetGate,
    packageSources: PackageSources,
    packageRoot: string,
    libraries: string,
    readOnlySources: boolean,
  ) {
    this.#libraries = libraries
    this.#readOnlySources = readOnlySources
    this.#budgets = budgets
    this.#packageSources = packageSources
    this.#packageRoot = packageRoot
    this.tree = tree
    this.configPath = configPath
    this.#entries = entries
    this.identity = identity
    this.#server = server
    this.#lockfile = path.join(tree.root, lockfileName)
    this.#unsubscribe = tree.onChange((change) => this.#pending.push(...change.inputs))
  }

  /**
   * Spawns the server and opens it (`CompilerServer.open`). Aborting `signal`
   * while that is pending releases the server and rejects with
   * `CompilerStartError`, so an owner that is shutting down never waits on a
   * server that does not answer.
   */
  static async start(
    tree: SourceTree,
    configPath: string,
    entries: readonly string[],
    signal?: AbortSignal,
    packageSources: PackageSources = {},
    packageRoot = '.',
    options: { readonly readOnlySources?: boolean | undefined; readonly knownIdentity?: Fingerprint | undefined } = {},
  ): Promise<NativeCompiler> {
    signal?.throwIfAborted()
    const { executable, version } = compilerExecutable()
    const identity = options.knownIdentity ?? compilerIdentity(executable, version)
    // The reader owns the protocol shutdown. A terminal or service manager may
    // signal the reader's whole group; the compiler must stay alive to answer
    // that shutdown. Its stdio remains owned here (never unref'ed), and losing
    // this process closes input, which also ends the server after a crash.
    const child = spawn(executable, ['--lsp', '--stdio'], {
      cwd: tree.root,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const lsp = new LspConnection(child)
    // The server's one hover length setting, changed only between hovers (see `HoverBudgetGate`).
    const entry = entries[0] && path.resolve(tree.root, entries[0])
    const budgets = new HoverBudgetGate(async (budget) => {
      lsp.notify('workspace/didChangeConfiguration', { settings: { 'js/ts': readerPreferences(budget) } })
      if (entry) await synchronize(lsp, entry)
    })
    const server = await CompilerServer.open(lsp, tree.root, () => readerPreferences(budgets.current), signal)
    return new NativeCompiler(
      tree,
      path.resolve(tree.root, configPath),
      entries.map((entry) => path.resolve(tree.root, entry)),
      identity,
      server,
      budgets,
      packageSources,
      path.resolve(tree.root, packageRoot),
      path.dirname(executable),
      options.readOnlySources ?? false,
    )
  }

  /** The fingerprint of the current source state. */
  fingerprint(): Promise<Fingerprint> {
    return this.#server.during(async () => (await this.#lease()).state.fingerprint)
  }

  /** The freshness of the current source state: what remembered answers and open pages are checked against. */
  freshness(): Promise<Freshness> {
    return this.#server.during(async () => (await this.#lease()).state.freshness)
  }

  /** The directories of the installations this compiler's programs have read from. */
  get installations(): readonly string[] {
    return [...this.#installations.keys()]
  }

  /**
   * The source requirements of a current program. A checked snippet can stay
   * semantically unchanged while its surrounding document changes, so physical
   * source fingerprints come from the current tree after validating the program.
   * These are remembered file/link observations, not new filesystem or type queries.
   */
  async programInputs(config = this.configPath): Promise<DependencyState> {
    return this.use(async (state) => {
      const fingerprint = config === this.configPath ? state.freshness : state.projectFreshness.get(config)
      const inputs = state.inputs.get(config)
      if (fingerprint === undefined || inputs === undefined) throw new Error(`The compiler no longer holds ${this.tree.relative(config)}`)
      const dependencies = new Map(await Promise.all([...inputs].map(async ([key, input]) =>
        [key, { ...input, fingerprint: await input.current() }] as const,
      )))
      return { fingerprint, dependencies }
    })
  }

  /**
   * Looks at the marker of each installation this compiler read from, as
   * asking for a state does, without asking for one: nothing is read again
   * and nothing is computed. One that was replaced is reported to the source
   * tree, whose revision moves; the next state asked for reads it again.
   * Throws `InstallationUnsettledError` for a marker that cannot be looked
   * at: that is not a change to wait out.
   *
   * A build asks this before it publishes: an install can finish after the
   * last page was asked for, when nothing else would look.
   */
  observeInstallations(): Promise<void> {
    return this.#server.during(async () => {
      const changed = [...this.#installations.values()].filter((installation) => installation.changed())
      const unobservable = changed.filter((installation) => installation.failure)
      if (unobservable.length) throw new InstallationUnsettledError(unobservable)
      if (changed.length) this.#announce(changed)
    })
  }

  /**
   * The project that answers questions about `file`: the documentation's own,
   * or the configured project of the nearest other tsconfig, which the compiler
   * then keeps current too. The package's own tsconfig is its project as
   * written; any other is an example of using the package, read through an
   * overlay. Undefined for a file no tsconfig in the sources covers.
   */
  projectOf(file: string, checked?: CheckedExample, reads?: Reads): string | undefined {
    const absolute = path.resolve(this.tree.root, file)
    if (checked) return this.#checkedProject(absolute, checked)
    // A declaration map's source is not necessarily in the declaration's
    // program. Open it and retain its actual graph, including implementation
    // imports the hosted function must hold privately to answer the same hover.
    if (absolute.split(path.sep).includes('node_modules')) {
      if (!this.#demanded.has(absolute))
        this.#demanded.set(absolute, { config: absolute, serverConfig: absolute, opener: absolute, installed: true })
      return absolute
    }
    for (let directory = path.dirname(absolute); this.tree.contains(directory) || directory === this.tree.root; directory = path.dirname(directory)) {
      const config = path.join(directory, 'tsconfig.json')
      if (this.tree.read(config, reads).text !== undefined) {
        if (config === this.configPath) return config
        // The next lease opens the project and fingerprints what it sees.
        if (!this.#demanded.has(config))
          this.#demanded.set(
            config,
            config === path.join(this.#packageRoot, 'tsconfig.json')
              ? { config, serverConfig: config, opener: absolute }
              : this.#overlay(config, absolute),
          )
        return config
      }
      if (directory === this.tree.root) break
    }
    return undefined
  }

  /**
   * The project of a document's checked examples: the package's own options,
   * with its exports mapped to its sources, as a reader of the package would
   * import it. Each example is a file in it, named after its place.
   */
  #checkedProject(name: string, checked: CheckedExample): string {
    const source = path.resolve(this.tree.root, checked.source)
    const config = `${source}#checked`
    let overlay = this.#demanded.get(config)
    if (!overlay) {
      this.#overlays ??= realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-examples-')))
      // A directory named for the document, without its extension, holds its examples.
      const directory = path.join(this.#overlays, 'checked', path.relative(this.tree.root, source).replace(/\.[^./]+$/, ''))
      const packageRoot = this.#packageRoot
      overlay = {
        config,
        serverConfig: path.join(directory, 'tsconfig.json'),
        opener: path.join(directory, `example-${checked.index}.ts`),
        authored: {
          config: () => {
            const options = { ...readConfig(this.tree.read(path.join(packageRoot, 'tsconfig.json')).text).compilerOptions }
            // The package's build layout says where its exports come from; it is not the examples' own.
            for (const key of ['rootDir', 'outDir', 'declaration', 'composite', 'paths']) delete options[key]
            return { compilerOptions: options, include: [path.join(directory, '*.ts')] }
          },
          directory: packageRoot,
          copied: false,
        },
      }
      this.#writeOverlay(overlay)
      // The examples are modules of the package's own kind, as its readers' code would be.
      const kind = (JSON.parse(this.tree.read(path.join(packageRoot, 'package.json')).text ?? '{}') as { type?: string }).type
      writeFileSync(path.join(directory, 'package.json'), JSON.stringify(kind ? { type: kind } : {}))
      this.#demanded.set(config, overlay)
    }
    if (!this.#copyOf.has(name)) {
      const document = path.join(path.dirname(overlay.serverConfig), `example-${checked.index}.ts`)
      this.#writeDocument(document, { source, text: checked.text, sameOffsets: false })
      this.#copyOf.set(name, document)
    }
    return config
  }

  /** Writes an example's overlay: its tsconfig and a copy of each of its source files. */
  #overlay(config: string, opener: string): DemandedProject {
    // The real path: the server names files by it (the system temporary directory is a link on macOS).
    this.#overlays ??= realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-examples-')))
    const directory = path.dirname(config)
    const overlay: DemandedProject = {
      config,
      serverConfig: this.#copyPath(config),
      opener: this.#copyPath(opener),
      authored: { config: () => readConfig(this.tree.read(config).text), directory, copied: true },
    }
    this.#writeOverlay(overlay)
    const visit = (from: string) => {
      for (const entry of readdirSync(from, { withFileTypes: true })) {
        const file = path.join(from, entry.name)
        if (entry.isDirectory()) {
          if (copiedSegment(entry.name)) visit(file)
        } else if (copiedFile(directory, file)) this.#writeCopy(file)
      }
    }
    visit(directory)
    return overlay
  }

  /** The example overlay that holds a copy of `file` when it exists, if any. */
  #copyingOverlay(file: string): DemandedProject | undefined {
    for (const project of this.#demanded.values())
      if (project.authored?.copied && copiedFile(project.authored.directory, file)) return project
    return undefined
  }

  /**
   * Removes a derived document whose source no longer holds it: a deleted
   * example file's copy, or a checked example removed from its document.
   */
  #removeDocument(document: string, events: { uri: string; type: number }[]): void {
    rmSync(document, { force: true })
    this.#copies.delete(document)
    for (const [name, copy] of this.#copyOf) if (copy === document) this.#copyOf.delete(name)
    if (this.#open.has(document)) this.#closeDocument(document)
    events.push({ uri: fileNameToDocumentURI(document), type: fileChange.deleted })
  }

  /**
   * Writes what an overlay's project is read from: its tsconfig and, for a
   * copied example, the resolution context of its place. Returns the changes
   * beside the tsconfig, for the server to read again.
   */
  #writeOverlay(overlay: DemandedProject): { uri: string; type: number }[] {
    if (!overlay.authored) return []
    const packageRoot = this.#packageRoot
    const read = (file: string) => parseJsonc(this.tree.read(file).text) as Record<string, never>
    const copied = overlay.authored.copied
    const changes = copied ? this.#writeResolutionContext(overlay.authored.directory) : []
    // A copied example finds installed packages where its own place does. The package's install
    // is named for an example its place does not reach it from, and for checked examples.
    const reachesPackage = copied && resolutionDirectories(this.tree.root, overlay.authored.directory).includes(packageRoot)
    const project = exampleProject({
      exampleConfig: overlay.authored.config(),
      configDirectory: overlay.authored.directory,
      ...(copied && { copiedDirectory: overlay.authored.directory }),
      packageRoot,
      packageJson: read(path.join(packageRoot, 'package.json')),
      packageConfig: read(path.join(packageRoot, 'tsconfig.json')),
      packageSources: this.#packageSources,
      modules: reachesPackage ? [] : [path.join(packageRoot, 'node_modules')],
    })
    mkdirSync(path.dirname(overlay.serverConfig), { recursive: true })
    writeFileSync(overlay.serverConfig, JSON.stringify(project, null, 2))
    return changes
  }

  /**
   * What a copied example's imports resolve through at its own place, written
   * in the mirror at each directory from the example's up to the root: the
   * package manifest the sources hold there, which says whether the example is
   * an ES module and what its own name and `imports` lead to, and a link to the
   * packages installed there, so bare imports resolve through each dependency's
   * `exports` as they do for the example's authors. Installed packages are read
   * from disk, like every installed package, and are never published; the
   * lockfile beside them identifies them (`#overlayInputs`).
   */
  #writeResolutionContext(directory: string): { uri: string; type: number }[] {
    const changes: { uri: string; type: number }[] = []
    for (const place of resolutionDirectories(this.tree.root, directory)) {
      const mirror = this.#copyPath(place)
      mkdirSync(mirror, { recursive: true })
      const manifest = path.join(mirror, 'package.json')
      const text = this.tree.read(path.join(place, 'package.json')).text
      const previous = readOptional(manifest)
      if (text !== previous) {
        if (text === undefined) rmSync(manifest, { force: true })
        else writeFileSync(manifest, text)
        const type = previous === undefined ? fileChange.created : text === undefined ? fileChange.deleted : fileChange.changed
        changes.push({ uri: fileNameToDocumentURI(manifest), type })
      }
      const installed = path.join(place, 'node_modules')
      const link = path.join(mirror, 'node_modules')
      const present = isDirectory(installed)
      if (linkTarget(link) !== (present ? installed : undefined)) {
        rmSync(link, { force: true })
        if (present) symlinkSync(installed, link, 'dir')
        changes.push({ uri: fileNameToDocumentURI(link), type: present ? fileChange.created : fileChange.deleted })
      }
    }
    return changes
  }

  /**
   * The files an example's overlay is written from; none for the package's own
   * project: its tsconfig, the package's manifest and tsconfig, and for a copied
   * example the manifest and lockfile at each directory its imports resolve through.
   */
  #overlayInputs(overlay: DemandedProject): readonly string[] {
    if (!overlay.authored) return []
    const packageRoot = this.#packageRoot
    const context = overlay.authored.copied
      ? resolutionDirectories(this.tree.root, overlay.authored.directory).flatMap((place) => [path.join(place, 'package.json'), path.join(place, lockfileName)])
      : []
    return [...new Set([overlay.config, path.join(packageRoot, 'package.json'), path.join(packageRoot, 'tsconfig.json'), ...context])]
  }

  #writeDocument(document: string, derived: DerivedDocument): void {
    const text = derived.text()
    if (text === undefined) return
    mkdirSync(path.dirname(document), { recursive: true })
    writeFileSync(document, text)
    this.#copies.set(document, derived)
  }

  /**
   * The place of an authored file or directory in the overlays' mirror of the
   * source tree, beside (not above) the checked examples' directories, so what
   * the mirror holds for examples is never on a checked example's lookup path.
   */
  #copyPath(file: string): string {
    return path.join(this.#overlays!, 'sources', path.relative(this.tree.root, file))
  }

  /** The authored place a path in the mirror stands for (`#copyPath`); a path anywhere else is its own. */
  #authoredPath(file: string): string {
    if (!this.#overlays) return file
    const mirror = this.#copyPath(this.tree.root) + path.sep
    return file.startsWith(mirror) ? path.join(this.tree.root, file.slice(mirror.length)) : file
  }

  /**
   * Where the sources hold a file a program names: for an example's copy, the
   * authored file it copies, where its imports resolve as its authors' do.
   * Undefined for a file with no place in the sources: a checked example, or a
   * file outside the root.
   */
  sourcePlace(file: string): string | undefined {
    const place = this.#authoredPath(file)
    return this.tree.contains(place) ? place : undefined
  }

  /**
   * Physical inputs for later questions about this state's programs. Packaging
   * asks once; reading a page never does. Recreating programs records resolution
   * metadata without expanding a type or making installed files live watchers.
   */
  async queryFiles(state: CompilerState): Promise<ReadonlySet<string>> {
    const files = new Set(await compilerReadFiles(this.tree.root, [state.project, ...state.loaded.values()], (file) => this.#ownsContent(file)))
    // The reader also names installed members by package version. A nearer
    // package scope can stop the compiler before the root manifest the reader
    // used for that identity, so retain it for packages contributing a file.
    for (const file of state.files) {
      if (this.#ownsContent(file)) continue
      const installed = installedPackage(file)
      if (!installed) continue
      const manifest = path.join(installed.directory, 'package.json')
      if (!files.has(manifest) && existsSync(manifest)) files.add(manifest)
    }
    // Program ownership also includes authored snippets, private configuration
    // and lockfiles which are not themselves compiler source files.
    for (const dependencies of state.inputs.values())
      for (const [file, value] of this.tree.consumed(dependencies).files)
        if (value !== fingerprint('absent')) files.add(path.join(this.tree.root, file))
    return files
  }

  #writeCopy(file: string): void {
    const copy = this.#copyPath(file)
    this.#writeDocument(copy, { source: file, text: () => this.tree.read(file).text, sameOffsets: true })
    if (this.#copies.has(copy)) this.#copyOf.set(file, copy)
  }

  /** The document the server answers for `file`: an example file's copy, or the file itself. */
  #documentFor(file: string): string {
    return this.#copyOf.get(file) ?? file
  }

  /** The source tree's text for a document, or the text derived from its source for an overlay document. */
  #textOf(document: string): string {
    const derived = this.#copies.get(document)
    if (!derived) return this.tree.text(document)
    const text = derived.text()
    if (text === undefined) throw new Error(`Missing input: ${this.tree.relative(derived.source)}`)
    return text
  }

  /** The fingerprint of what `config`'s project sees, as of the current state. */
  projectFingerprint(config: string): Promise<Fingerprint> {
    return this.#server.during(async () => {
      const state = (await this.#lease()).state
      if (config === this.configPath) return state.fingerprint
      const project = state.projects.get(config)
      if (!project) throw new Error(`The compiler has not opened ${config}`)
      return project
    })
  }

  /** The freshness of `config`'s project, as of the current state. */
  projectFreshness(config: string): Promise<Freshness> {
    return this.#server.during(async () => {
      const state = (await this.#lease()).state
      if (config === this.configPath) return state.freshness
      const project = state.projectFreshness.get(config)
      if (!project) throw new Error(`The compiler has not opened ${config}`)
      return project
    })
  }

  /** Read a temporary syntax tree without adding a project file. Return a value independent of the tree. */
  parseSource<T>(file: string, text: string, read: (source: SourceFile) => T): Promise<T> {
    return this.#server.during(async () => {
      const lease = await this.#server.api.createSourceFile(path.join(this.tree.root, file), text)
      try {
        return await read(lease.sourceFile)
      } finally {
        await lease.dispose()
      }
    })
  }

  declarationIndex(file: string, text: string): Promise<DeclarationIndex> {
    return this.parseSource(file, text, (source) => indexDeclarations(source, { file }))
  }

  /**
   * `file` as the project `config` reads it in this state: its tree, and the
   * project's checker to ask about it. The documentation's own project reads
   * the authored file; an example's project reads its copy, at the same
   * offsets. Undefined when the project is not loaded or does not hold the file.
   */
  async sourceIn(state: CompilerState, config: string, file: string): Promise<{ readonly source: SourceFile; readonly checker: Checker } | undefined> {
    const held = await this.#held(state, config, file)
    return held && { source: held.source, checker: held.project.checker }
  }

  async #held(state: CompilerState, config: string, file: string): Promise<{ readonly project: Project; readonly document: string; readonly source: SourceFile } | undefined> {
    const own = config === this.configPath
    const project = own ? state.project : state.loaded.get(config)
    if (!project) return undefined
    const absolute = path.resolve(this.tree.root, file)
    const document = own ? absolute : this.#documentFor(absolute)
    const source = await project.program.getSourceFile(document)
    return source && { project, document, source }
  }

  /**
   * What `file` exports as `name`, as the project `config` resolves it: the
   * module's own export table, followed through export lists, defaults and
   * re-exports to the declaration they name. The compiler decides what an
   * export means; nothing is matched by spelling. `read` is given that
   * declaration as `declarationOf` gives it.
   */
  async exportedDeclaration<T>(
    state: CompilerState,
    config: string,
    file: string,
    name: string,
    read: (declaration: Node, file: string | undefined) => T,
  ): Promise<ExportedDeclaration<T>> {
    const held = await this.#held(state, config, file)
    const module = held && (await held.project.checker.getSymbolOfSourceFile(held.document))
    if (!module) return { kind: 'no-module' }
    const exported = await held.project.checker.getMemberInModuleExports(module, name)
    if (!exported) return { kind: 'no-export' }
    const target = exported.flags & SymbolFlags.Alias ? await held.project.checker.getAliasedSymbol(exported) : exported
    const declared = await this.#declaration(held.project, target, (declaration, written) => ({ value: read(declaration, written) }))
    return declared ? { kind: 'declared', value: declared.value } : { kind: 'no-export' }
  }

  /**
   * The declaration a symbol of `config`'s project names. `read` is given it
   * while its tree is held, with the file of the sources it is written in
   * (undefined for one outside them: an installed package, or the compiler's
   * libraries), and returns a value that keeps neither. Undefined for a symbol
   * that declares nothing, or a project that is not loaded.
   */
  async declarationOf<T>(state: CompilerState, config: string, symbol: Symbol, read: (declaration: Node, file: string | undefined) => T): Promise<T | undefined> {
    const project = config === this.configPath ? state.project : state.loaded.get(config)
    return project && this.#declaration(project, symbol, read)
  }

  async #declaration<T>(project: Project, symbol: Symbol, read: (declaration: Node, file: string | undefined) => T): Promise<T | undefined> {
    const declaration = await resolveHandle(project, symbol.valueDeclaration ?? symbol.declarations[0])
    // An example's copy is named as the file its author wrote.
    return declaration && read(declaration, this.authoredFile(new URL(fileNameToDocumentURI(declaration.getSourceFile().fileName))))
  }

  /**
   * Runs a computation against the current state. The state stays queryable until
   * the computation finishes, even if the sources change meanwhile; the caller's
   * cache then discards the answer because the revision moved. It also stays
   * queryable during graceful shutdown: `close` waits for the computation
   * within its shutdown allowance, and refuses ones that have not begun.
   * Methods taking this `CompilerState` belong to the computation that received
   * it and must finish before it settles; they do not acquire admission themselves.
   * Hovers and definitions use the language-server connection rather than the API
   * session, but still use this state to check that their answer is current.
   */
  use<T>(compute: (state: CompilerState) => Promise<T>): Promise<T> {
    return this.#server.during(async () => {
      const lease = await this.#lease()
      lease.borrowers++
      try {
        this.work.queries++
        return await compute(lease.state)
      } finally {
        lease.borrowers--
        if (lease.superseded && lease.borrowers === 0) await lease.snapshot.dispose()
      }
    })
  }

  /**
   * The bounded verbose hover at a declaration's name, as editors show it. The
   * server answers from its current state, so the answer is tied to `state` only
   * if no revision arrived while it was computed.
   */
  async hover(state: CompilerState, file: string, position: number, verbosityLevel: number, budget: HoverBudget = 'compact'): Promise<Hover | undefined> {
    const result = await this.rawHover(state, file, position, verbosityLevel, budget)
    if (!result) return undefined
    // The display is the first fenced block; the fence grows when the code contains backticks.
    const display = /^(`{3,})typescript\n([\s\S]*?)\n\1/.exec(result.contents.value)?.[2]
    if (display === undefined) throw new Error(`Unexpected hover content: ${result.contents.value.slice(0, 200)}`)
    return { text: display, canIncreaseVerbosity: result.canIncreaseVerbosity ?? false }
  }

  /** The server's hover response as sent, at `verbosityLevel` with the `budget` length budget in effect. */
  async rawHover(state: CompilerState, file: string, position: number, verbosityLevel: number, budget: HoverBudget): Promise<RawHover | null> {
    const absolute = path.resolve(this.tree.root, file)
    const text = this.#textOf(this.#documentFor(absolute))
    this.work.hovers++
    if (budget === 'complete') this.work.completeHovers++
    const result = await this.#budgets.hover(budget, () =>
      this.#server.lsp.request<RawHover | null>('textDocument/hover', {
        textDocument: { uri: fileNameToDocumentURI(this.#documentFor(absolute)) },
        position: lineAndCharacter(text, position),
        verbosityLevel,
      }),
    )
    if (this.#epoch !== state.epoch) throw new SupersededError()
    return result
  }

  /**
   * Where the name at `position` is declared, when that is a file in the
   * sources: its path relative to the root and its 1-based line.
   */
  async definition(state: CompilerState, file: string, position: number): Promise<{ readonly file: string; readonly line: number } | undefined> {
    const absolute = path.resolve(this.tree.root, file)
    const text = this.#textOf(this.#documentFor(absolute))
    this.work.queries++
    const result = await this.#server.lsp.request<Location | Location[] | LocationLink[] | null>('textDocument/definition', {
      textDocument: { uri: fileNameToDocumentURI(this.#documentFor(absolute)) },
      position: lineAndCharacter(text, position),
    })
    if (this.#epoch !== state.epoch) throw new SupersededError()
    const first = Array.isArray(result) ? result[0] : result
    if (!first) return undefined
    const uri = 'targetUri' in first ? first.targetUri : first.uri
    const range = 'targetSelectionRange' in first ? first.targetSelectionRange : first.range
    const source = this.authoredFile(new URL(uri))
    if (!source) return undefined
    const textAtTarget = this.tree.text(source)
    const offset = lspOffset(textAtTarget, range.start)
    return offset === undefined ? undefined : { file: source, line: sourceLineAt(textAtTarget, offset) }
  }

  /** The project file at a compiler location. A same-offset overlay shares its author's lines. */
  authoredFile(uri: URL): string | undefined {
    if (uri.protocol !== 'file:' || uri.host) return undefined
    let file: string
    try {
      file = fileURLToPath(uri)
    } catch {
      return undefined
    }
    if (file.includes('\0')) return undefined
    const derived = this.#copies.get(file)
    if (derived && !derived.sameOffsets) return undefined
    const authored = derived?.source ?? file
    const relative = this.tree.relative(authored)
    return this.tree.contains(authored) && !relative.split('/').includes('node_modules') ? relative : undefined
  }

  /**
   * Closes the server (`CompilerServer.close`): computations already running
   * finish first, within the allowance graceful shutdown shares, and new ones
   * are refused. Throws `CompilerCloseError` when closing was not clean.
   */
  async close(): Promise<ReleaseReport> {
    // A replacement owns future source changes, even while this process is
    // finishing its shutdown. The tree must not retain the retired compiler.
    this.#unsubscribe()
    for (const unobserve of this.#unobserve.splice(0)) unobserve()
    try {
      return await this.#server.close()
    } finally {
      if (this.#overlays) rmSync(this.#overlays, { recursive: true, force: true })
    }
  }

  #lease(): Promise<Lease> {
    // A sync under way ends by checking the installations itself. Read-only hosted bundles never reinstall.
    const reinstalled = !this.#readOnlySources && !this.#syncing && this.#checkInstallations()
    const current = this.#current
    // A sync that learned of changes and then failed made no state of them, and has taken the inputs that led
    // to it: the state held is of the server as it was before, and is not one to answer from.
    const behind = !this.#syncing && current !== undefined && current.state.epoch !== this.#epoch
    if (current && !this.#syncing && !behind && !this.#pending.some((input) => this.#affects(input)))
      if (current.state.revision !== this.tree.revision) {
        // Edits to files the compiler never reads leave its state, and every answer from it, valid.
        this.#pending = []
        current.state = { ...current.state, revision: this.tree.revision }
      }
    // A project a reader has just asked about is opened by the next sync.
    const complete = current && [...this.#demanded.keys()].every((config) => current.state.projects.has(config))
    if (current && complete && current.state.revision === this.tree.revision && !reinstalled && !behind) return Promise.resolve(current)
    this.#syncing ??= this.#sync().finally(() => {
      this.#syncing = undefined
    })
    return this.#syncing
  }

  async #sync(): Promise<Lease> {
    let retries = 0
    let readings = 0
    for (;;) {
      const revision = this.tree.revision
      const began = Date.now()
      this.work.syncs++
      this.#deliver(this.#pending.splice(0))
      if (!this.#open.size) {
        if (!this.#readOnlySources) this.#lookBeforeOpening(this.configPath)
        for (const entry of this.#entries) this.#openDocument(entry)
      }
      if (this.#readOnlySources) {
        for (const { opener } of this.#demanded.values())
          if (!this.#open.has(opener)) this.#openDocument(opener)
      }
      let discoveries = 0
      for (;;) {
        // Links that differ between two readings of one sync were replaced while it read. The server has been
        // asked to resolve again either way; a sync that keeps finding them replaced gives up, as it does below.
        const between = this.#readOnlySources ? [] : this.#lookAtContexts()
        if (readings++ > 0 && between.length && retries++ >= installationRetries) throw new PackageLinksUnsettledError(between)
        // Reading the snapshot discards a pending configuration change, so the hover budget holds still.
        const snapshot = await this.#budgets.steady(async () => {
          await this.#synchronize()
          return this.#server.api.getCurrentLanguageServerSnapshot()
        })
        const project = snapshot.getConfiguredProject(this.configPath)
        if (!project) throw new Error(`The language server did not load ${this.configPath}`)
        const files = (await project.program.getSourceFileNames()).map((file) => path.resolve(file))
        const members = new Set(files)
        const others = new Map<string, readonly string[]>()
        const loaded = new Map<string, Project>()
        const installedConfigurations = new Map<string, readonly string[]>()
        const unopened: string[] = []
        for (const [config, { serverConfig, opener, installed }] of this.#demanded) {
          const other = installed ? await snapshot.getDefaultProjectForFile(opener) : snapshot.getConfiguredProject(serverConfig)
          if (!other) {
            // Opening a file makes the server load its configured or inferred project.
            if (!this.#open.has(opener)) {
              this.#lookBeforeOpening(config)
              unopened.push(opener)
            }
            others.set(config, [opener])
            continue
          }
          const names = (await other.program.getSourceFileNames()).map((file) => path.resolve(file))
          others.set(config, names)
          loaded.set(config, other)
          if (installed) {
            const configs = (await other.program.getConfigFileNames()).map((file) => path.resolve(file))
            installedConfigurations.set(config, configs)
            for (const file of configs) members.add(file)
          }
        }
        for (const names of others.values()) for (const file of names) members.add(file)
        const missing = this.#readOnlySources
          ? [...members].filter((file) => {
              const derived = this.#copies.get(file)
              return derived !== undefined && !derived.sameOffsets && !this.#open.has(file)
            })
          : [...members].filter((file) => this.#ownsContent(file) && !this.#open.has(file))
        const departed = this.#readOnlySources
          ? []
          : [...this.#open.keys()].filter((file) => !members.has(file) && !this.#entries.includes(file))
        if (!this.#readOnlySources) {
          // What these programs read stays in the server's memory, whether or not they become a state.
          this.#consume(this.configPath, files, began)
          for (const [config, names] of others) this.#consume(config, names, began)
        }
        if (!missing.length && !departed.length && !unopened.length) {
          if (!this.#readOnlySources) {
            // The programs are built. If a marker changed while they were, they may hold a mixture, and are not kept.
            const unsettled = [...this.#installations.values()].filter((installation) => !installation.endReading())
            if (unsettled.length) {
              await snapshot.dispose()
              // The tree's own installed reads follow, and a marker not yet reported is: an open page asks again.
              this.#announce(unsettled)
              if (retries++ >= installationRetries || unsettled.some((installation) => installation.failure)) throw new InstallationUnsettledError(unsettled)
              break
            }
          }
          // Where each program's files are in the sources, and every directory its imports resolve from.
          const programs = new Map([[this.configPath, files] as const, ...others].map(([config, names]) => {
            // The compiler's own libraries are named by its identity, wherever it is installed: they are not
            // the project's, and no link of the project's leads a program to them (as in `#consume`).
            const places = names.filter((file) => !file.startsWith(this.#libraries + path.sep)).map((file) => this.sourcePlace(file)).filter((place) => place !== undefined)
            const holding = resolutionDirectoriesOf(this.tree.root, places)
            return [config, { places, holding, directories: new Set([...holding, ...this.#knownContexts(config)]) }] as const
          }))
          const looked = new Map<string, ResolutionContext>()
          let admitted: { readonly discovered: boolean; readonly replaced: readonly string[] } | undefined
          try {
            for (const { directories } of programs.values()) for (const directory of directories) if (!looked.has(directory)) looked.set(directory, resolutionContext(directory))
            if (!this.#readOnlySources) admitted = this.#admitContexts(looked)
          } catch (error) {
            await snapshot.dispose()
            throw error
          }
          if (admitted && (admitted.discovered || admitted.replaced.length)) {
            // The programs may have been resolved through other links and manifests than these: they are not kept, and the server resolves again.
            await snapshot.dispose()
            if (admitted.replaced.length ? retries++ >= installationRetries : discoveries++ >= discoveryReadings) throw new PackageLinksUnsettledError(admitted.replaced)
            continue
          }
          const linked = new Map([...programs].map(([config, { places, holding, directories }]) => [config, this.#packageLinks(places, holding, [...directories].map((directory) => looked.get(directory)!))]))
          if (this.tree.revision !== revision) {
            await snapshot.dispose()
            break
          }
          const links = everyLink(linked.values())
          this.#linkManifests = new Set(links.flatMap((link) => link.manifests.map((manifest) => path.join(this.tree.root, manifest))))
          const primary = this.#programInputs(this.configPath, files, linked.get(this.configPath)!)
          const described = new Map([...others].map(([config, names]) => [config, this.#programInputs(config, names, linked.get(config)!, installedConfigurations.get(config))]))
          const fingerprint = primary.fingerprint
          const projects = new Map([...described].map(([config, inputs]) => [config, inputs.fingerprint]))
          const state: CompilerState = {
            revision,
            epoch: this.#epoch,
            fingerprint,
            freshness: this.#freshness(this.configPath, fingerprint),
            projects,
            projectFreshness: new Map([...projects].map(([config, project]) => [config, this.#freshness(config, project)])),
            inputs: new Map([[this.configPath, primary.reads.dependencies], ...[...described].map(([config, inputs]) => [config, inputs.reads.dependencies] as const)]),
            loaded,
            files: [...members].sort(),
            links,
            project,
            program: project.program,
            checker: project.checker,
          }
          const previous = this.#current
          this.#current = { state, snapshot, borrowers: 0, superseded: false }
          if (previous) {
            previous.superseded = true
            if (previous.borrowers === 0) await previous.snapshot.dispose()
          }
          return this.#current
        }
        for (const file of [...missing, ...unopened]) if (!this.#open.has(file)) this.#openDocument(file)
        for (const file of departed) this.#closeDocument(file)
        await snapshot.dispose()
      }
    }
  }

  /** Sends what changed since the last sync: contents of open documents, and other files' events. */
  #deliver(inputs: readonly string[]): void {
    const events: { uri: string; type: number }[] = []
    // An installation is read again until a reading of it has settled.
    for (const installation of this.#installations.values()) if (installation.changed()) this.#rereadInstallation(installation, events)
    for (const input of inputs) {
      // A change to an installation is in the source change so that answers are not computed across it; what to read is decided above.
      if (input.startsWith('listing:') || input.startsWith(installationInput)) continue
      // A link that leads elsewhere changes no file the server holds: it is asked to resolve again (`#lookAtContexts`).
      if (input.startsWith(linkInput)) {
        this.#resolveAgain()
        continue
      }
      const created = input.startsWith('created:')
      const authored = path.resolve(this.tree.root, created ? input.slice('created:'.length) : input)
      // So does a manifest a link leads to, which the server is also told has changed, below.
      if (this.#linkManifests.has(authored)) this.#resolveAgain()
      for (const overlay of this.#demanded.values())
        if (this.#overlayInputs(overlay).includes(authored))
          events.push(...this.#writeOverlay(overlay), { uri: fileNameToDocumentURI(overlay.serverConfig), type: fileChange.changed })
      // Overlay documents read from this source follow it; a document is one of them.
      for (const [document, derived] of [...this.#copies]) {
        if (derived.source !== authored || this.#copyOf.get(authored) === document) continue
        const text = derived.text()
        if (text === undefined) {
          this.#removeDocument(document, events)
          continue
        }
        // An edit elsewhere in the document leaves its examples, and the compiler's state, as they are.
        if (text === readFileSync(document, 'utf8')) continue
        writeFileSync(document, text)
        this.#change(document, text)
      }
      const absolute = this.#documentFor(authored)
      if (absolute !== authored) {
        // An example file's copy follows it, and goes when it does.
        const text = this.tree.read(authored).text
        if (text === undefined) {
          this.#removeDocument(absolute, events)
          continue
        }
        writeFileSync(absolute, text)
      } else if (this.#copyingOverlay(authored) && this.tree.read(authored).text !== undefined) {
        // A file new to an example (or back again) joins its overlay as a copy.
        // The server did not read a created overlay file from the event alone
        // (S10-create-diagnose-1); opened, it joins the project as its include says,
        // and imports of it resolve.
        this.#writeCopy(authored)
        const copy = this.#documentFor(authored)
        events.push({ uri: fileNameToDocumentURI(copy), type: fileChange.created })
        if (!this.#open.has(copy)) this.#openDocument(copy)
        continue
      }
      const version = this.#open.get(absolute)
      if (version === undefined) {
        events.push({ uri: fileNameToDocumentURI(absolute), type: created ? fileChange.created : fileChange.changed })
        continue
      }
      const text = this.tree.read(authored).text
      if (text === undefined) {
        this.#closeDocument(absolute)
        events.push({ uri: fileNameToDocumentURI(absolute), type: fileChange.deleted })
        continue
      }
      this.#open.set(absolute, version + 1)
      this.#epoch++
      this.work.documentsChanged++
      this.#server.lsp.notify('textDocument/didChange', {
        textDocument: { uri: fileNameToDocumentURI(absolute), version: version + 1 },
        contentChanges: [{ text }],
      })
    }
    if (events.length) {
      this.#epoch++
      this.#server.lsp.notify('workspace/didChangeWatchedFiles', { changes: events })
    }
  }

  #change(document: string, text: string): void {
    const version = this.#open.get(document)
    if (version === undefined) return
    this.#open.set(document, version + 1)
    this.#epoch++
    this.work.documentsChanged++
    this.#server.lsp.notify('textDocument/didChange', {
      textDocument: { uri: fileNameToDocumentURI(document), version: version + 1 },
      contentChanges: [{ text }],
    })
  }

  /** Whether an input can change what the compiler sees. */
  #affects(input: string): boolean {
    if (input.startsWith('created:') || input.startsWith(installationInput) || input.startsWith(linkInput)) return true
    if (input.startsWith('listing:')) return false
    const absolute = path.resolve(this.tree.root, input)
    return (
      this.#open.has(this.#documentFor(absolute)) ||
      this.#linkManifests.has(absolute) ||
      [...this.#copies].some(([document, derived]) => derived.source === absolute && derived.text() !== readFileSync(document, 'utf8')) ||
      this.#configuration.has(absolute) ||
      absolute === this.#lockfile ||
      [...this.#demanded.values()].some((overlay) => this.#overlayInputs(overlay).includes(absolute)) ||
      // A file that returns to an example was read before, so it arrives as a change, not a creation.
      this.#copyingOverlay(absolute) !== undefined
    )
  }

  /**
   * Looks at the marker of each consumed installation. Any that is not the
   * one its last reading settled on has to be read again, by a sync;
   * the source tree is told, and asks the installation whether that is news
   * (`Installation.announce`). If it is, the revision moves, as it does when
   * the tree's watcher notices the marker first.
   */
  #checkInstallations(): boolean {
    const changed = [...this.#installations.values()].filter((installation) => installation.changed())
    if (changed.length) this.#announce(changed)
    return changed.length > 0
  }

  /**
   * Has the source tree look again at what it knows of `installations`: each
   * marker, the lockfile beside it, and the installed files the tree itself
   * read (a declaration map's source), which a watcher does not name when the
   * package they are in was linked elsewhere.
   */
  #announce(installations: readonly Installation[]): void {
    const read = [...this.tree.inputs().files.keys()].map((file) => path.resolve(this.tree.root, file))
    this.tree.refresh(
      installations.flatMap(({ directory, marker }) => {
        const modules = path.join(directory, 'node_modules') + path.sep
        return [marker, path.join(directory, lockfileName), ...read.filter((file) => file.startsWith(modules))]
      }),
    )
  }

  /**
   * Records that `config`'s program, built by a sync that began at `beganMs`,
   * holds `files`: the installations they are in are ones it consumes, and
   * are followed from now on. The files are remembered with their
   * installation even when the program is discarded, because the server
   * remembers what it read of them, and by the names the program holds them
   * under, because those are the names the server knows.
   */
  #consume(config: string, files: readonly string[], beganMs: number): void {
    for (const file of files) {
      const directory = this.#installationOf(file)
      if (directory === undefined || file.startsWith(this.#libraries + path.sep)) continue
      let installation = this.#installations.get(directory)
      if (!installation) {
        installation = new Installation(directory, (marker) => {
          this.work.installStats++
          return observeMarker(marker)
        })
        const followed = installation
        this.#installations.set(directory, installation)
        this.#unobserve.push(this.tree.observe(installation.marker, installationInput + this.tree.relative(installation.marker), () => followed.announce()))
        installation.admit(beganMs)
      }
      installation.consumers.add(config)
      installation.files.add(file)
    }
  }

  /**
   * The directories a project's imports resolve from that are known before it
   * has a program: those above its configuration and the documents that open
   * it and, for an example, above the directories its overlay sends imports
   * to, the example's own and the documented package's (`#writeOverlay`). A
   * checked example has no place in the sources, so only these say where its
   * imports lead.
   */
  #knownContexts(config: string): ReadonlySet<string> {
    const project = this.#demanded.get(config)
    const within = (directory: string) => path.join(directory, 'package.json')
    const from = project ? [this.sourcePlace(project.opener), ...(project.authored ? [within(project.authored.directory), within(this.#packageRoot)] : [])] : [this.configPath, ...this.#entries]
    return resolutionDirectoriesOf(this.tree.root, from.filter((file) => file !== undefined))
  }

  /**
   * Looks at a project's known contexts before the document that opens it is
   * opened: the server has read nothing of the project yet, so these are
   * seen as it will first read them.
   */
  #lookBeforeOpening(config: string): void {
    for (const directory of this.#knownContexts(config)) if (!this.#contexts.has(directory)) this.#contexts.set(directory, resolutionContext(directory).key)
  }

  /**
   * Looks, before the server reads, at every directory the programs' imports
   * were last seen to resolve from. Where one is not what the server last
   * read, or a link or manifest was reported changed, the server is asked to
   * resolve again, so the reading that follows is of them as they are now.
   * Gives the directories found replaced, from the root.
   */
  #lookAtContexts(): readonly string[] {
    const replaced: string[] = []
    for (const [directory, read] of this.#contexts) {
      const { key } = resolutionContext(directory)
      if (key === read) continue
      this.#recordContext(directory, key)
      replaced.push(this.tree.relative(directory) || '.')
    }
    if (!this.#relink) return replaced
    this.#relink = false
    this.work.linkResolutions++
    // A package held under a link's name is named by the version the link now leads to.
    this.#installedVersions.clear()
    // The files a program holds did not change, so nothing about them is reported. The server resolves a
    // project's imports again when a manifest it looked for while building the program appears.
    const events: { uri: string; type: number }[] = [this.configPath, ...this.#demanded.keys()].flatMap((config) =>
      this.#scopeManifests(config, this.#demanded.get(config)).map((manifest) => ({ uri: fileNameToDocumentURI(manifest), type: fileChange.created })),
    )
    // It remembers a manifest it has read. Those of the directories it may have read differently are
    // reported, so it reads them again; an installed package's are reported with its installation (`#rereadInstallation`).
    for (const directory of this.#reread) {
      if (directory.split(path.sep).includes('node_modules')) continue
      const manifest = path.join(directory, 'package.json')
      events.push({ uri: fileNameToDocumentURI(manifest), type: existsSync(manifest) ? fileChange.changed : fileChange.deleted })
    }
    this.#reread.clear()
    this.#epoch++
    this.#server.lsp.notify('workspace/didChangeWatchedFiles', { changes: events })
    return replaced
  }

  /**
   * What the server holds is not resolved through the links and manifests
   * as they are: it has to resolve again before a state is made. The state
   * held, if any, stops being one to answer from at once (`#lease`), whether
   * or not the reading that follows comes to anything.
   */
  #resolveAgain(): void {
    this.#relink = true
    this.#epoch++
  }

  /** A directory's context is recorded as it was just seen, which is not as the server may have read it. */
  #recordContext(directory: string, key: string): void {
    this.#contexts.set(directory, key)
    this.#reread.add(directory)
    this.#resolveAgain()
  }

  /**
   * Whether the programs just built were resolved from `looked`: every
   * directory their imports resolve from, as it is now.
   *
   * The server reads a link or a manifest when it resolves an import, and
   * the reader can only look before and after. A directory it looked at
   * before the reading and finds the same after is one the server read as
   * recorded. One that differs was `replaced` during the reading. One the
   * reader had not looked at, because only the programs show that imports
   * resolve from it, is `discovered`: whatever it held while the server
   * read, links, a manifest or nothing at all, the reader saw it only now.
   * Either way it is recorded as it is, and the caller has the server
   * resolve again, for a reading it can be seen unchanged across.
   */
  #admitContexts(looked: ReadonlyMap<string, ResolutionContext>): { readonly discovered: boolean; readonly replaced: readonly string[] } {
    let discovered = false
    const replaced: string[] = []
    for (const [directory, { key }] of looked) {
      const read = this.#contexts.get(directory)
      if (read === key) continue
      this.#recordContext(directory, key)
      if (read === undefined) discovered = true
      else replaced.push(this.tree.relative(directory) || '.')
    }
    // Directories no program resolves from now are no longer looked at.
    if (!discovered && !replaced.length) for (const directory of [...this.#contexts.keys()]) if (!looked.has(directory)) this.#contexts.delete(directory)
    return { discovered, replaced }
  }

  /**
   * The package links that can have led a program to the files it holds at
   * `places` (`linksHeldThrough`). Nothing is asked of the compiler, and no
   * installation is walked.
   *
   * A link to one of the project's own packages is held as the source tree
   * holds it: the link, and each manifest that scopes what the program holds
   * through it, becomes an input, so a change to it is a change of the
   * sources. The tree remembers an input until it is told otherwise. This
   * look is the fresher one, so a link or manifest it remembers differently
   * is reported to it: the revision moves, and no state is made of this
   * reading. A link to an installed package is not an input
   * (`leadsToInstalledPackage`).
   */
  #packageLinks(places: readonly string[], holding: ReadonlySet<string>, contexts: readonly ResolutionContext[]): readonly PackageLink[] {
    const links: PackageLink[] = []
    for (const { place, target } of linksHeldThrough(this.tree.root, holding, contexts)) {
      const leads = this.tree.relative(target) || '.'
      if (leadsToInstalledPackage(leads)) {
        links.push({ place: this.tree.relative(place), target: leads, manifests: [] })
        continue
      }
      if (this.tree.link(place).target !== leads) this.tree.refresh([place])
      links.push({ place: this.tree.relative(place), target: leads, manifests: this.#scopingManifests(place, target, places) })
    }
    return links.sort((a, b) => (a.place < b.place ? -1 : 1))
  }

  /**
   * The manifests that scope what a program holds through a link to one of
   * the project's own packages: the `package.json` of the package it leads
   * to, and of each directory from there down to a held file, read from the
   * source tree whether or not one is there. The compiler reads them where
   * they are, published or not; here they become inputs, and nothing is
   * published.
   */
  #scopingManifests(place: string, target: string, places: readonly string[]): readonly string[] {
    const directories = new Set([target])
    for (const file of places) {
      // Held where the link leads; or, by a project that preserves symlinks, under the link's name.
      const from = [target, place].find((directory) => file.startsWith(directory + path.sep))
      if (from === undefined) continue
      const segments = file.slice(from.length + 1).split(path.sep).slice(0, -1)
      // A package installed inside the linked one is not the linked package's own.
      if (segments.includes('node_modules')) continue
      for (let depth = segments.length; depth > 0; depth--) directories.add(path.join(target, ...segments.slice(0, depth)))
    }
    return [...directories].sort().map((directory) => {
      const manifest = path.join(directory, 'package.json')
      const text = readOptional(manifest)
      if (this.tree.read(manifest).fingerprint !== (text === undefined ? fingerprint('absent') : fingerprint(text))) this.tree.refresh([manifest])
      return this.tree.relative(manifest)
    })
  }

  /**
   * The installation an installed path belongs to, where the sources hold it.
   * A program does not always name an installed file there: a copied example
   * whose tsconfig preserves symlinks reaches its packages through the link
   * its overlay holds (`#writeResolutionContext`), and the server names them
   * under that link. The installation is the one the link leads to, at the
   * same place in the sources: its marker is the one an install replaces and
   * the source tree's watcher reports.
   */
  #installationOf(installed: string): string | undefined {
    return installationDirectory(this.#authoredPath(installed), this.tree.root)
  }

  /**
   * Has the server read `installation` again, for the projects that consume
   * it. Two things are stale, and the server is told of each as file events.
   *
   * What it remembers: installed files replaced where they are (a hoisted
   * layout, or a repair) are reported changed, with their packages'
   * manifests, and ones that are gone are reported deleted. These are all the
   * files it was seen to hold, not only those of the current state: a program
   * that was discarded because the marker changed under it read them too.
   * The versions those files are named by are read again with them.
   *
   * Where imports lead: pnpm's linked layout keeps the old version's files and
   * points the package's link at the new ones, so the files the program holds
   * have not changed at all; and a program that lost a dependency holds
   * nothing from it to report. The server resolves a project's imports again
   * when a manifest it looked for while building the program appears
   * (`#scopeManifests`), so one is reported for each consuming project.
   */
  #rereadInstallation(installation: Installation, events: { uri: string; type: number }[]): void {
    this.work.installRefreshes++
    installation.beginReading()
    // A version is remembered by the name a program held its package under, which can be an overlay's.
    for (const directory of [...this.#installedVersions.keys()])
      if (this.#installationOf(directory) === installation.directory) this.#installedVersions.delete(directory)
    const remembered = new Set<string>()
    for (const file of installation.files) {
      remembered.add(file)
      const installed = installedPackage(file)
      if (installed) remembered.add(path.join(installed.directory, 'package.json'))
    }
    for (const file of remembered) {
      const present = existsSync(file)
      // The server forgets a deleted file, and reads it from disk if it is there again.
      if (!present) installation.files.delete(file)
      events.push({ uri: fileNameToDocumentURI(file), type: present ? fileChange.changed : fileChange.deleted })
    }
    for (const config of installation.consumers) {
      // Freshness tells what was answered from an earlier state that it no longer stands. A project
      // with no state yet has answered nothing: its first state keeps its identity as its freshness.
      if (this.#hasState(config)) this.#rereadings.set(config, (this.#rereadings.get(config) ?? 0) + 1)
      const project = this.#demanded.get(config)
      // A copied example reaches the installation through its overlay's link, which follows the directory coming or going.
      if (project?.authored) events.push(...this.#writeOverlay(project))
      for (const manifest of this.#scopeManifests(config, project)) events.push({ uri: fileNameToDocumentURI(manifest), type: fileChange.created })
    }
  }

  /**
   * Where a project's own files look for the package manifest they are scoped
   * by, whether one is there or not: `package.json` in the project's
   * directory and in the directory of the document that opens it (for an
   * example, in its overlay). The server looked there while building the
   * program whatever the program imports, and no project elsewhere did, so
   * reporting them asks this project alone to resolve its imports again.
   */
  #scopeManifests(config: string, project: DemandedProject | undefined): readonly string[] {
    const directory = project?.authored?.copied ? this.#copyPath(project.authored.directory) : path.dirname(project?.serverConfig ?? config)
    const opener = project ? project.opener : this.#entries[0]
    return [...new Set([directory, ...(opener ? [path.dirname(opener)] : [])])].map((place) => path.join(place, 'package.json'))
  }

  /** Whether a state has been made that holds `config`'s project, so answers may have come from it. */
  #hasState(config: string): boolean {
    const state = this.#current?.state
    return state !== undefined && (config === this.configPath || state.projects.has(config))
  }

  /**
   * A project's freshness: its fingerprint, renamed once an installation it
   * consumes has been read again under a state of the project (`#hasState`).
   */
  #freshness(config: string, canonical: Fingerprint): Freshness {
    const rereadings = this.#rereadings.get(config)
    return (rereadings ? fingerprint(canonical, 'installations read again', String(rereadings)) : canonical) as string as Freshness
  }

  #openDocument(file: string): void {
    const text = this.#textOf(file)
    this.#open.set(file, 1)
    this.#epoch++
    this.work.documentsOpened++
    this.#server.lsp.notify('textDocument/didOpen', {
      textDocument: { uri: fileNameToDocumentURI(file), languageId: languageId(file), version: 1, text },
    })
  }

  #closeDocument(file: string): void {
    this.#open.delete(file)
    this.#epoch++
    this.#server.lsp.notify('textDocument/didClose', { textDocument: { uri: fileNameToDocumentURI(file) } })
  }

  /**
   * Brings the server's projects up to what it has been told: the documentation's
   * own through its entry, and each demanded project through a document it has
   * open. A request about a document updates only that document's project, so a
   * snapshot taken after the entry alone can still hold a demanded project's
   * program from before a change to its manifest.
   */
  async #synchronize(): Promise<void> {
    const entry = this.#entries[0]
    if (!entry) throw new Error('The compiler has no entry document to synchronize with')
    await synchronize(this.#server.lsp, entry)
    for (const { opener } of this.#demanded.values()) if (this.#open.has(opener)) await synchronize(this.#server.lsp, opener)
  }

  /** Project files are supplied from the source tree; installed packages come from disk. */
  #ownsContent(file: string): boolean {
    if (this.#copies.has(file)) return true
    return this.tree.contains(file) && !file.split(path.sep).includes('node_modules')
  }

  /** Describe a program's identity and its source requirements from the same observations. */
  #programInputs(config: string, files: readonly string[], links: readonly PackageLink[], installedConfigurations?: readonly string[]): { readonly fingerprint: Fingerprint; readonly reads: Reads } {
    const reads = new Reads()
    const read = (file: string) => this.tree.read(file, reads)
    const configuration = installedConfigurations
      ? installedConfigurations.map((file) => ({ file, fingerprint: read(file).fingerprint }))
      : configurationFiles(this.tree, config)
    for (const { file } of configuration) read(file)
    if (config === this.configPath) this.#configuration = new Set()
    for (const { file } of configuration) this.#configuration.add(file)
    // Paths are named from the root, so the same project fingerprints the same wherever it is checked out.
    const named = (file: string) => this.tree.relative(file)
    const parts = [this.identity, ...configuration.flatMap(({ file, fingerprint }) => [named(file), fingerprint])]
    const overlay = this.#demanded.get(config)
    if (overlay?.authored) {
      // An example also reads the package's exports and tsconfig, which decide where its imports lead.
      for (const input of this.#overlayInputs(overlay)) parts.push(named(input), read(input).fingerprint)
      parts.push(JSON.stringify(this.#packageSources))
    }
    const documents = files
      .map((document) => {
        const derived = this.#copies.get(document)
        // Checked examples of one document are named by their place among them.
        const place = derived && !derived.sameOffsets ? `#${path.basename(document)}` : ''
        if (derived) return { document, name: named(derived.source) + place }
        // An installed file is named by its package and version, wherever it is installed.
        const installed = this.#ownsContent(document) ? undefined : installedMemberName(document, this.#installedVersion)
        return { document, name: installed ?? named(document) }
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const { document, name } of documents) {
      const derived = this.#copies.get(document)
      parts.push(name)
      // A checked example is its code, not the whole document it is written in.
      if (derived && !derived.sameOffsets) {
        read(derived.source)
        parts.push(fingerprint(derived.text() ?? 'absent'))
      } else if (this.#ownsContent(document)) parts.push(read(derived?.source ?? document).fingerprint)
    }
    // Where the program's imports lead through links to the project's own packages: the link, the package it
    // leads to, and what the manifests that scope its files there say. Equal bytes somewhere else are another
    // program. A project that holds nothing through such a link is named as it always was: installed packages
    // are named by package and version in any layout, whatever links an installation reaches them through.
    for (const link of links) {
      // The accepted program owns this relationship. Recording an installed
      // link must not add a source watcher alongside its installation marker.
      const target = fingerprint(link.target)
      reads.record(`${linkInput}${link.place}`, target, () => target, { value: link.target })
      if (leadsToInstalledPackage(link.target)) continue
      parts.push('package link', link.place, link.target)
      for (const manifest of link.manifests) parts.push(manifest, read(manifest).fingerprint)
    }
    // Installed files are in the state by name; their contents are identified by the lockfile
    // that selected them (and the compiler's own libraries by the compiler's identity).
    parts.push(read(this.#lockfile).fingerprint)
    return { fingerprint: fingerprint(...parts), reads }
  }

}

/** The lockfile that identifies the packages installed beside it. */
const lockfileName = 'pnpm-lock.yaml'

/** Every link of several programs, once each, with every manifest any of them holds something through it under. */
function everyLink(programs: Iterable<readonly PackageLink[]>): readonly PackageLink[] {
  const links = new Map<string, PackageLink>()
  for (const program of programs)
    for (const link of program) {
      const held = links.get(link.place)
      links.set(link.place, held ? { ...held, manifests: [...new Set([...held.manifests, ...link.manifests])].sort() } : link)
    }
  return [...links.values()].sort((a, b) => (a.place < b.place ? -1 : 1))
}

function readOptional(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}

function linkTarget(link: string): string | undefined {
  try {
    return lstatSync(link).isSymbolicLink() ? readlinkSync(link) : undefined
  } catch {
    return undefined
  }
}

/** Whether a directory under an example is copied into its overlay. */
function copiedSegment(name: string): boolean {
  return !name.startsWith('.') && name !== 'node_modules'
}

/** Whether `file`, under an example's `directory`, is a source file its overlay holds a copy of. */
function copiedFile(directory: string, file: string): boolean {
  const relative = path.relative(directory, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return false
  const segments = relative.split(path.sep)
  return segments.slice(0, -1).every(copiedSegment) && !segments.at(-1)!.startsWith('.') && /\.(?:[cm]?[jt]sx?)$/.test(relative)
}

/**
 * The language-service preferences the reader depends on, in the API's public
 * `UserPreferences` shape. The server reads these raw names at the top level of
 * its `js/ts` configuration section, the channel editors use: asked for once
 * when it starts, and taken from `workspace/didChangeConfiguration` when the
 * settings are sent with it (a change without settings is not asked about).
 */
function readerPreferences(budget: HoverBudget): UserPreferences {
  return { maximumHoverLength: hoverLengths[budget] }
}

/**
 * Brings the language server's own snapshot up to date. A document request makes
 * the server's session take its pending changes, including configuration, into
 * the canonical snapshot (`Session.getSnapshot`).
 *
 * The API's `getCurrentLanguageServerSnapshot` takes pending file changes too,
 * but discards pending configuration while marking it applied (`Session.APIUpdate`,
 * `tsc/internal/project/api.go` at 7.1.0-beta). Without this request, the
 * reader's hover length budget would never reach hover. The server handles
 * messages in order, so the reply also shows every earlier document change is in.
 */
async function synchronize(lsp: LspConnection, entry: string): Promise<void> {
  await lsp.request('textDocument/hover', {
    textDocument: { uri: fileNameToDocumentURI(entry) },
    position: { line: 0, character: 0 },
  })
}

/** A hover response as native TypeScript sends it: markdown contents and its verbosity metadata. */
export interface RawHover {
  readonly contents: { readonly kind?: string; readonly value: string }
  readonly range?: unknown
  readonly canIncreaseVerbosity?: boolean
}

export class SupersededError extends Error {
  constructor() {
    super('The sources changed while the compiler was answering')
  }
}

/** The configuration file and the files it extends, with their fingerprints. */
function configurationFiles(tree: SourceTree, configPath: string): { file: string; fingerprint: Fingerprint }[] {
  const parts: { file: string; fingerprint: Fingerprint }[] = []
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const read = tree.read(file)
    parts.push({ file, fingerprint: read.fingerprint })
    if (read.text === undefined) return
    const extended = /"extends"\s*:\s*"([^"]+)"/.exec(read.text)?.[1]
    if (extended?.startsWith('.')) visit(path.resolve(path.dirname(file), extended))
  }
  visit(configPath)
  return parts
}

/**
 * An installed file's name in a compiler state: its package, that package's
 * version, and its path in the package, as `name@version/path`. The same
 * resolved file is named the same in pnpm's linked layout and a hoisted one,
 * and in any directory; two versions of a package are named apart. Undefined
 * for a file not under `node_modules`.
 */
export function installedMemberName(file: string, version: (packageDirectory: string) => string | undefined): string | undefined {
  const installed = installedPackage(file)
  return installed && `${installed.name}@${version(installed.directory) ?? 'unversioned'}/${installed.inPackage}`
}

/** The installed package a file is in, that package's directory, and the file's path in it. Undefined for a file not under `node_modules`. */
function installedPackage(file: string): { readonly name: string; readonly directory: string; readonly inPackage: string } | undefined {
  const segments = file.split(path.sep)
  const last = segments.lastIndexOf('node_modules')
  if (last < 0 || last + 1 >= segments.length) return undefined
  const width = segments[last + 1]!.startsWith('@') ? 2 : 1
  return {
    name: segments.slice(last + 1, last + 1 + width).join('/'),
    directory: segments.slice(0, last + 1 + width).join(path.sep),
    inPackage: segments.slice(last + 1 + width).join('/'),
  }
}

/**
 * The compiler a state's answers come from: its version and the digest of its
 * executable, so a site is answered only by the build of the compiler it was
 * built with, on that build's platform.
 */
export function compilerIdentity(executable: string, version: string): Fingerprint {
  return fingerprint('typescript', version, createHash('sha256').update(readFileSync(executable)).digest('hex'))
}

function compilerExecutable(): { executable: string; version: string } {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('typescript/package.json')
  const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version
  const platform = createRequire(manifest).resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)
  const executable = path.join(path.dirname(platform), 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc')
  return { executable, version }
}

function languageId(file: string): string {
  if (file.endsWith('.tsx')) return 'typescriptreact'
  if (file.endsWith('.jsx')) return 'javascriptreact'
  if (/\.[cm]?js$/.test(file)) return 'javascript'
  if (file.endsWith('.json')) return 'json'
  return 'typescript'
}

/** LSP lines use CR/LF; Unicode separators remain characters, unlike TypeScript AST line positions. */
export function lineAndCharacter(text: string, offset: number): { line: number; character: number } {
  let line = 0
  let start = 0
  for (const match of text.matchAll(/\r\n|[\r\n]/g)) {
    if (match.index >= offset) break
    line++
    start = match.index + match[0].length
  }
  return { line, character: offset - start }
}
