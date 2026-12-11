import path from 'node:path/posix'
import { AnswerCache, Reads } from './answers.ts'
import { apiCatalog, apiIndex, type ApiCatalog, type ApiDeclaration, type ApiIndex } from './api-index.ts'
import { classDisplay } from './class-display.ts'
import { NativeCompiler, type CheckedExample, type CompilerState } from './compiler.ts'
import { CompilerStartError } from './compiler-server.ts'
import { readConfiguration, readJson } from './configuration.ts'
import { addressedDefinition, declarationModel, definitionAt, signatureNameSite, type DeclarationModel } from './declarations.ts'
import { declarationSource, isPackageSource } from './declaration-source.ts'
import type { PackageSources } from './examples.ts'
import { expansionViews, type ExpansionView, type VerbosityDisplay } from './expansion.ts'
import { fingerprint, type Fingerprint, type Freshness } from './fingerprint.ts'
import { fragmentMarkup, type FragmentContext, type LinkTarget } from './fragments.ts'
import type { CodeHighlighterBase } from './highlight-core.ts'
import { declarationHomes, homeHref, type DeclarationHomes, type Home } from './homes.ts'
import { hoverLengths, type HoverBudget } from './hover-budget.ts'
import { hasElisions, hoverSignature, nameInspection, parseHover, projectRelativePaths, type InspectionLimit, type NameDisplay, type NameInspection } from './inspection.ts'
import type { ReleaseReport } from './lsp-connection.ts'
import type { ApiCategories } from './navigation.ts'
import type { PreparedView } from './reader-protocol.ts'
import { referenceGraph, type ReferenceGraph } from './references.ts'
import { isContainedFile, isListed, isListedText, isRecognizedSource } from './source-files.ts'
import { lspOffset, sourceLineAt } from './source-lines.ts'
import type { SourceTree } from './sources.ts'
import { memberAnchor, pagePaths, relativeUrl } from './urls.ts'

export interface QuerySiteOptions {
  /** Built package directories compiled from sources other than the package's rootDir. */
  readonly packageSources?: PackageSources | undefined
  /** The revision the sources are at, when known. */
  readonly revision?: string | undefined
  /** Pages are output for hosting, whose sources never change; they say so, and never ask for updates. */
  readonly fixedSources?: boolean | undefined
  /** Read-only immutable hosted bundle: skip 320-file `didOpen` copies and live re-resolution passes. */
  readonly readOnlySources?: boolean | undefined
  /** Pre-verified compiler identity, skipping startup SHA-256 of the `tsc` binary when provided. */
  readonly compilerIdentity?: Fingerprint | undefined
  /** Pre-extracted checked (`twoslash`) example code keyed by `<document>#example-<n>`. */
  readonly checkedExamples?: Readonly<Record<string, string>> | undefined
  /** Live checked example extractor (supplied by `DocumentationSite` for editable sources). */
  readonly readCheckedExample?: ((source: string, index: number) => string | undefined) | undefined
}

export type QueryCaches = ReturnType<typeof queryCaches>

/**
 * Compiler-backed query engine for `_reader/inspection` and `_reader/expansion`.
 *
 * Kept free of page/guide/HTML rendering, onboarding media, and search indexing
 * so the hosted Vercel query function can answer every inspection and expansion
 * request without bundling the full static site generator.
 */
export class QuerySite {
  readonly tree: SourceTree
  readonly highlighter: CodeHighlighterBase
  readonly caches: QueryCaches
  #compiler: { readonly key: string; readonly compiler: Promise<NativeCompiler> } | undefined
  readonly #retiring = new Set<Promise<void>>()
  readonly #retirementFailures: unknown[] = []
  #closed: Promise<ReleaseReport | undefined> | undefined
  /** Aborted by `close`: a compiler still starting then gives up and releases its server. */
  readonly #closing = new AbortController()

  /** Where built package modules come from beyond the package's own rootDir, for reading examples against sources. */
  readonly packageSources: PackageSources

  /** The revision the sources are at, when known: Files links each file to it on GitHub. */
  readonly revision: string | undefined

  /** Pages are output for hosting, whose sources never change; they say so, and never ask for updates. */
  readonly fixedSources: boolean

  readonly #readOnlySources: boolean
  readonly #knownCompilerIdentity: Fingerprint | undefined
  readonly #checkedExamples: Readonly<Record<string, string>> | undefined
  readonly #readCheckedExample: ((source: string, index: number) => string | undefined) | undefined

  constructor(tree: SourceTree, highlighter: CodeHighlighterBase, options: QuerySiteOptions = {}) {
    this.tree = tree
    this.highlighter = highlighter
    this.packageSources = options.packageSources ?? {}
    this.revision = options.revision
    this.fixedSources = options.fixedSources ?? false
    this.#readOnlySources = options.readOnlySources ?? false
    this.#knownCompilerIdentity = options.compilerIdentity
    this.#checkedExamples = options.checkedExamples
    this.#readCheckedExample = options.readCheckedExample
    this.caches = queryCaches(this)
  }

  /** One compiler per configured project; a configuration change starts a new one. */
  async compiler(reads?: Reads): Promise<NativeCompiler> {
    if (this.#closing.signal.aborted) throw new Error('The documentation site is closed')
    const configuration = (await this.caches.configuration.get('', reads)).value
    this.#closing.signal.throwIfAborted()
    const key = JSON.stringify([configuration.tsconfig, configuration.entries.map((entry) => entry.file), configuration.packageRoot])
    if (this.#compiler?.key !== key) {
      const previous = this.#compiler
      this.#compiler = {
        key,
        compiler: NativeCompiler.start(
          this.tree,
          configuration.tsconfig,
          configuration.entries.map((entry) => entry.file),
          this.#closing.signal,
          this.packageSources,
          configuration.packageRoot,
          { readOnlySources: this.#readOnlySources, knownIdentity: this.#knownCompilerIdentity },
        ),
      }
      if (previous) {
        const retiring = releaseCompiler(previous.compiler).then(
          () => {},
          (error: unknown) => {
            this.#retirementFailures.push(error)
            console.error('Releasing the previous compiler failed', error)
          },
        )
        this.#retiring.add(retiring)
        void retiring.then(() => this.#retiring.delete(retiring))
      }
    }
    return this.#compiler.compiler
  }

  /**
   * Looks again at the installations the compiler read from, if a compiler
   * was started; no compiler is started to look, and no state is asked for
   * (`NativeCompiler.observeInstallations`).
   */
  async observeInstallations(): Promise<void> {
    await (await this.#compiler?.compiler)?.observeInstallations()
  }

  /**
   * Releases the current compiler and waits for any previous compiler still
   * closing. A failed start counts as released only when its cleanup succeeded.
   * Reports the current release, or throws the cleanup failures together.
   */
  close(): Promise<ReleaseReport | undefined> {
    return (this.#closed ??= this.#close())
  }

  async #close(): Promise<ReleaseReport | undefined> {
    this.#closing.abort(new Error('The documentation site is closing'))
    const pending = this.#compiler?.compiler
    // Replacing a configuration can leave the previous compiler finishing a
    // release. Closing owns that work too, even if its failure happened earlier.
    const [current] = await Promise.allSettled([
      pending ? releaseCompiler(pending) : Promise.resolve(undefined),
      ...this.#retiring,
    ] as const)
    const failures = [...this.#retirementFailures]
    if (current?.status === 'rejected') failures.push(current.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new AggregateError(failures, 'Releasing the documentation site failed')
    return current?.status === 'fulfilled' ? current.value : undefined
  }

  /**
   * The fingerprint of the source state that inspections are answered from:
   * its identity, which any reader of the same sources and installed package
   * versions computes.
   */
  async inspection(): Promise<Fingerprint> {
    return (await this.compiler()).fingerprint()
  }

  /**
   * What a page's expanded definitions are held by: the freshness of the state
   * they were answered from. It is `inspection` until an installation the
   * documentation's project consumed is read again, and then another value
   * though the identity is the same, so a page a reader has open is prepared
   * again after a dependency was repaired in place.
   */
  async inspectionFreshness(): Promise<Freshness> {
    return (await this.compiler()).freshness()
  }

  /** Runs a compiler query and records the compiler state it was answered from. */
  async withCompiler<T>(reads: Reads, query: (state: CompilerState, compiler: NativeCompiler) => Promise<T>): Promise<T> {
    const compiler = await this.compiler()
    return compiler.use(async (state) => {
      reads.record('compiler', state.freshness, () => compiler.freshness(), { dependencies: () => compiler.programInputs() })
      return query(state, compiler)
    })
  }

  /**
   * Runs a compiler query about a source file, recording the state of the
   * project that answers for it: the documentation's own, or the example's.
   * Undefined when no project in the sources covers the file.
   */
  async withSourceCompiler<T>(reads: Reads, file: string, query: (state: CompilerState, compiler: NativeCompiler, config: string) => Promise<T>): Promise<T | undefined> {
    const compiler = await this.compiler()
    const config = compiler.projectOf(file, this.#checkedExample(file), reads)
    if (!config) return undefined
    return compiler.use(async (state) => {
      const freshness = config === compiler.configPath ? state.freshness : state.projectFreshness.get(config)
      if (!freshness) return undefined
      reads.record(`compiler:${config}`, freshness, () => compiler.projectFreshness(config), { dependencies: () => compiler.programInputs(config) })
      return query(state, compiler, config)
    })
  }

  /**
   * What a reader sees on inspecting the name at `at` in `file`, up to reading
   * level `level`. Asked only when a reader activates the name: level 0 from
   * compact displays alone, and a complete display only for a level the reader
   * expands to (`nameInspection`). Each hover is a remembered answer, so
   * returning to it, or to it after an unrelated edit, asks the compiler
   * nothing.
   */
  async inspectName(file: string, at: number, level: number, page = pagePaths.sourceFile(file)): Promise<NameInspection | undefined> {
    if (!(await this.isInspectable(file, new Reads()))) return undefined
    const example = this.#checkedExample(file)
    const text = example ? example.text() : this.tree.read(file).text
    if (text === undefined) return undefined
    const name = /^[\p{ID_Start}$_][\p{ID_Continue}$]*/u.exec(text.slice(at))?.[0]
    if (!name) return undefined
    return nameInspection(
      name,
      level,
      async (verbosity, budget) => (await this.caches.nameDisplay.get(JSON.stringify([file, at, verbosity, budget]))).value ?? undefined,
      async () => (await this.caches.nameDefinition.get(JSON.stringify([file, at]))).value ?? undefined,
      this.highlighter,
      (uri) => this.#hoverLink(page, uri),
    )
  }

  /** Native hover Markdown points to a declaration by its one-based LSP line and column. */
  async #hoverLink(page: string, uri: URL): Promise<string | undefined> {
    const start = /^#(\d+),(\d+)(?:-\d+,\d+)?$/.exec(uri.hash)
    if (!start) return undefined
    const file = (await this.compiler()).authoredFile(uri)
    if (!file || !(await this.isPublished(file, new Reads()))) return undefined
    const text = this.tree.read(file).text
    if (text === undefined) return undefined
    const at = lspOffset(text, { line: Number(start[1]) - 1, character: Number(start[2]) - 1 })
    if (at === undefined) return undefined
    const url = pagePaths.sourceFile(file.split('/').map(encodeURIComponent).join('/'))
    return relativeUrl(page, `${url}#L${sourceLineAt(text, at)}`)
  }

  /**
   * Whether a reader may see `file`: a file Files lists, or the file a
   * documented declaration is written in, which has a page even where Files does
   * not list it. The name is checked first and the inventory next; only a source
   * the inventory does not hold waits for the API. Nothing about `file` is read
   * until it is published.
   */
  async isPublished(file: string, reads: Reads): Promise<boolean> {
    if (isPackageSource(file)) return (await this.caches.mappedSources.read('', reads)).includes(file)
    if (isListedText(this.tree, reads, file)) return true
    // A file the project includes by name is published only by being listed. What follows admits the compiler's sources.
    if (!isRecognizedSource(file)) return false
    return (await this.caches.declarationSources.read('', reads)).includes(file) && isContainedFile(this.tree.root, file)
  }

  /** A published source, or a checked example in a published document. */
  async isInspectable(file: string, reads: Reads): Promise<boolean> {
    const source = /^(.+)#example-\d+$/.exec(file)?.[1]
    return source === undefined ? this.isPublished(file, reads) : isListed(this.tree, reads, source) && isRecognizedSource(source)
  }

  /**
   * The identity of what the compiler knows about `file`: the fingerprint of
   * the project that answers for it. Every name inspection in the file is
   * answered from that state, so an inspection, and every level a reader
   * reaches from it, belongs to one identity; an edit to anything the project
   * reads gives a new one, and an unrelated edit leaves it.
   */
  async sourceIdentity(file: string): Promise<string | undefined> {
    const compiler = await this.compiler()
    const config = compiler.projectOf(file, this.#checkedExample(file))
    return config && compiler.projectFingerprint(config)
  }

  /**
   * What an inspection of a name in `file`, and every level a reader reaches
   * from it, is held by: the freshness of the project that answers for the
   * file. It is `sourceIdentity` until an installation that project consumed
   * is read again; after that an open inspection is asked again though the
   * identity is the same.
   */
  async sourceFreshness(file: string): Promise<string | undefined> {
    const compiler = await this.compiler()
    const config = compiler.projectOf(file, this.#checkedExample(file))
    return config && compiler.projectFreshness(config)
  }

  /**
   * Records what a name's answers depend on in its source: the file, or for a
   * checked example, its code alone, so an edit elsewhere in the document
   * leaves the example's answers as they are.
   */
  readSource(reads: Reads, file: string): void {
    const example = this.#checkedExample(file)
    if (example) reads.add(`example:${file}`, () => fingerprint(example.text() ?? 'absent'))
    else reads.add(`file:${file}`, () => this.tree.read(file).fingerprint)
  }

  /**
   * A checked example named as `<document>#example-<n>`: the nth `twoslash`
   * fence of the document, setup included.
   */
  #checkedExample(name: string): CheckedExample | undefined {
    const match = /^(.+)#example-(\d+)$/.exec(name)
    if (!match) return undefined
    const source = match[1]!
    // A document Files publishes; nothing else.
    if (!isRecognizedSource(source) || !isListed(this.tree, new Reads(), source)) return undefined
    const index = Number(match[2])
    return {
      source,
      index,
      text: () => {
        if (this.#checkedExamples && Object.hasOwn(this.#checkedExamples, name)) return this.#checkedExamples[name]
        return this.#readCheckedExample?.(source, index)
      },
    }
  }

  /**
   * Views of the definition at `address` up to `level`. Compact discovery may
   * already be cached. Expanding an overload requests complete displays only
   * for that function or method signature.
   */
  async expansion(address: string, level: number): Promise<{ readonly views: readonly PreparedView[]; readonly limit: InspectionLimit | null } | undefined> {
    const catalog = (await this.caches.catalog.get('')).value
    const qualifiedName = addressedDeclaration(catalog, address).declaration
    const declaration = catalog.declarations[qualifiedName]
    if (!declaration) return undefined
    const homes = (await this.caches.homes.get('')).value
    const model = (await this.caches.declaration.get(qualifiedName)).value
    const definition = definitionAt(model, address)
    if (!definition) return undefined
    const { views, limit } = await expansionViews(definition, level, async (verbosity, budget) =>
      (await this.caches.display.get(`${address}@${verbosity}@${budget}`)).value,
    )
    // Links are relative to the page that presents the definition.
    const page = homes.homes[qualifiedName]?.page ?? declaration.url
    const context = this.fragmentContext(page, homes)
    return { views: views.map((view) => this.#prepareView(view, context, model)), limit }
  }

  /** Where links on a page lead: to each declaration's home, or a member's row there, relative to the page. */
  protected fragmentContext(page: string, homes: DeclarationHomes): FragmentContext {
    return {
      page,
      href: (target: LinkTarget) => {
        if (target.kind === 'anchor') return `#${target.id}`
        const home: Home | undefined = homes.homes[target.name]
        if (!home) return undefined
        return homeHref(target.member === undefined ? home : { ...home, anchor: memberAnchor(home.anchor, target.member) }, page)
      },
    }
  }

  #prepareView(view: ExpansionView, context: FragmentContext, model: DeclarationModel): PreparedView {
    return {
      level: view.level,
      html: fragmentMarkup(this.highlighter, view.fragment, context, model.contexts),
      text: view.fragment.text,
      next: view.next,
      ...(view.limit && { limit: view.limit }),
    }
  }
}

export function queryCaches(site: QuerySite) {
  const tree = site.tree
  const revision = () => tree.revision
  const cache = <V>(name: string, compute: (key: string, reads: Reads) => V | Promise<V>) =>
    new AnswerCache<V>(name, revision, compute)
  const configuration = cache('configuration', (_key, reads) => readConfiguration(tree, reads))
  const categories = cache<ApiCategories>('categories', async (_key, reads) => {
    const settings = await configuration.read('', reads)
    return settings.categories ? readJson<ApiCategories>(tree, reads, settings.categories) : {}
  })
  const index = cache<ApiIndex>('API index', async (_key, reads) => {
    const settings = await configuration.read('', reads)
    return site.withCompiler(reads, (state) => apiIndex(state, tree, settings))
  })
  const catalog = cache<ApiCatalog>('API catalog', async (_key, reads) => apiCatalog(await index.read('', reads)))
  const references = cache<ReferenceGraph>('references', async (_key, reads) => {
    const current = await index.read('', reads)
    return site.withCompiler(reads, (state) => referenceGraph(state, tree, current))
  })
  // Ownership is computed from values without positions: an edit that does not change
  // who uses what leaves every home, and every page that links by them, unchanged.
  const homes = cache<DeclarationHomes>('homes', async (_key, reads) =>
    declarationHomes({
      catalog: await catalog.read('', reads),
      categories: await categories.read('', reads),
      graph: await references.read('', reads),
      aliases: (await configuration.read('', reads)).referenceAliases,
    }),
  )
  const declaration = cache<DeclarationModel>('declaration', async (name, reads) => {
    const current = await index.read('', reads)
    const target = requireDeclaration(current, name)
    // Each emitted declaration the model names a place in is read, with its map, as an input of the answer.
    return site.withCompiler(reads, (state) =>
      declarationModel(state, tree, current, target, (file, position) => declarationSource(tree, reads, file, position)),
    )
  })
  // The address selects the declaration's name or the exact name occurrence of a
  // function or method overload. The compiler answers there with that signature.
  const display = cache<VerbosityDisplay>('type display', async (key, reads) => {
    const [address, verbosityKey, budget] = splitDisplayKey(key)
    const current = await index.read('', reads)
    const { declaration: name, position, member } = addressedDeclaration(current, address)
    const target = requireDeclaration(current, name)
    const isClass = target.kind === 'class' && address === name
    const construction = isClass ? (await declaration.read(name, reads)).construction : undefined
    const verbosity = Number(verbosityKey)
    const method = member ? definitionAt(await declaration.read(name, reads), address) : undefined
    return site.withCompiler(reads, async (state, compiler) => {
      const at = member ? method?.hoverSite : position === 0 ? target.site : await signatureNameSite(state, tree, target, position)
      const hover = at && (await compiler.hover(state, at.file, at.position, verbosity, budget))
      // Why a display is not shown is kept with the answer: `elided` says it was cut for length, at this budget.
      let text = hover?.text
      let elided = text !== undefined && hasElisions(text, budget)
      if (isClass && text && !elided && text.includes('{') && (construction?.access === 'protected' || /private|#/.test(text))) {
        text = await compiler.parseSource('class-display.d.ts', text, (source) => classDisplay(source, construction))
        // Replacing one placeholder with every overload can itself exceed the display budget.
        if (text !== undefined && text.length > hoverLengths[budget]) {
          elided = true
          text = undefined
        }
      }
      if (elided && budget === 'complete') text = undefined
      return { verbosity, text, canIncrease: hover?.canIncreaseVerbosity ?? false, elided }
    })
  })
  // A name in a source file, as the compiler shows it, asked only when a reader inspects it.
  // Absent answers are null: an answer's identity is its serialized value.
  const nameDisplay = cache<NameDisplay | null>('name display', async (key, reads) => {
    const [file, at, verbosity, budget] = JSON.parse(key) as [string, number, number, HoverBudget]
    site.readSource(reads, file)
    const display = await site.withSourceCompiler(reads, file, async (state, compiler): Promise<NameDisplay | null> => {
      const hover = await compiler.rawHover(state, file, Number(at), Number(verbosity), budget)
      const parsed = hover && parseHover(hover.contents.value)
      if (!parsed) return null
      const elided = hasElisions(parsed.text, budget)
      const common = { verbosity: Number(verbosity), documentation: parsed.documentation, canIncrease: hover.canIncreaseVerbosity ?? false, elided }
      // An incomplete display at the complete-view budget is never shown; its text is not kept.
      if (elided && budget === 'complete') return { ...common, text: '' }
      const shown = projectRelativePaths(parsed.text, path.dirname(path.resolve(site.tree.root, file)), site.tree.root)
      return { ...common, ...hoverSignature(shown) }
    })
    return display ?? null
  })
  const nameDefinition = cache<{ readonly file: string; readonly line: number } | null>('name definition', async (key, reads) => {
    const [file, at] = JSON.parse(key) as [string, number]
    site.readSource(reads, file)
    const target = await site.withSourceCompiler(reads, file, (state, compiler) => compiler.definition(state, file, Number(at)))
    // Only a published file has a page to lead to.
    return target && (await site.isPublished(target.file, reads)) ? target : null
  })
  // Only mapped sources of documented exports are exposed from installed packages.
  const mappedSources = cache<readonly string[]>('mapped sources', async (_key, reads) => {
    if (!(await configuration.read('', reads)).entries.length) return []
    const current = await index.read('', reads)
    return [...new Set(Object.values(current.declarations).flatMap((entry) => {
      const source = declarationSource(tree, reads, entry.site.file, entry.site.position)
      return source ? [source.file] : []
    }))].sort()
  })
  // The files the documented API is declared in. Each has a page even where Files does not
  // list it, as generated declarations in an ignored `dist/` are; nothing else the compiler reads does.
  const declarationSources = cache<readonly string[]>('declaration sources', async (_key, reads) => {
    if (!(await configuration.read('', reads)).entries.length) return []
    const current = await index.read('', reads)
    const declared = new Set([...current.modules.map((module) => module.file), ...Object.values(current.declarations).map((entry) => entry.site.file)])
    return [...declared].filter(isRecognizedSource).sort()
  })
  return {
    configuration,
    categories,
    index,
    catalog,
    references,
    homes,
    declaration,
    display,
    nameDisplay,
    nameDefinition,
    declarationSources,
    mappedSources,
  }
}

async function releaseCompiler(pending: Promise<NativeCompiler>): Promise<ReleaseReport> {
  let compiler: NativeCompiler
  try {
    compiler = await pending
  } catch (error) {
    if (error instanceof CompilerStartError && error.release.clean) return error.release
    throw error
  }
  return compiler.close()
}

export function requireDeclaration(index: ApiIndex, name: string): ApiDeclaration {
  const declaration = index.declarations[name]
  if (!declaration) throw new Error(`No API declaration ${name}`)
  return declaration
}

/**
 * The declaration a definition's address names, and the place of its signature
 * (`definitionAddress`). An address that is a declaration's own name is that
 * declaration, whatever the name holds.
 */
export function addressedDeclaration(catalog: ApiCatalog, address: string): { readonly declaration: string; readonly position: number; readonly member?: string } {
  if (Object.hasOwn(catalog.declarations, address)) return { declaration: address, position: 0 }
  const separator = address.lastIndexOf('#')
  if (separator >= 0) {
    const owner = address.slice(0, separator)
    if (Object.hasOwn(catalog.declarations, owner)) return { declaration: owner, member: address.slice(separator + 1), position: 0 }
  }
  return addressedDefinition(address)
}

/** A display key, `<definition address>@<verbosity>@<budget>`; an address may itself hold `@`. */
function splitDisplayKey(key: string): [string, string, HoverBudget] {
  const budgetAt = key.lastIndexOf('@')
  const verbosityAt = key.lastIndexOf('@', budgetAt - 1)
  return [key.slice(0, verbosityAt), key.slice(verbosityAt + 1, budgetAt), key.slice(budgetAt + 1) as HoverBudget]
}
