import { leadingImportLines } from './import-lines.ts'
import { selectDeclaration } from '@typebook/declaration-selection'
import { requireSelection, selectionKey } from './declaration-selection.ts'
import { readFileSync } from 'node:fs'
import path from 'node:path/posix'
import { getJSDocCommentsAndTags, type Node } from 'typescript/ast'
import { isJSDoc } from 'typescript/ast/is'
import type { Symbol as CompilerSymbol } from 'typescript/async'
import { documentImports, importedModule, readImports, wholeModule, type DocumentImports, type ReadImports } from './document-imports.ts'
import { packageModuleSources } from './examples.ts'
import { declarationIn, defaultBinding, moduleDeclarations, type DeclarationIdentity } from './module-bindings.ts'
import { lspOffset, sourceLineAt } from './source-lines.ts'
import { jsdocBindings, type JSDocBindings } from './jsdoc-links.ts'
import { imageSize } from './image-size.ts'
import { AnswerCache, Reads, unremembered, type Answer } from './answers.ts'
import { apiCatalog, apiIndex, publishedBy, type ApiCatalog, type ApiDeclaration, type ApiIndex, type CatalogModule } from './api-index.ts'
import { classDisplay } from './class-display.ts'
import { NativeCompiler, type CheckedExample, type CompilerState } from './compiler.ts'
import { CompilerStartError } from './compiler-server.ts'
import type { ReleaseReport } from './lsp-connection.ts'
import { readConfiguration, readJson, readText } from './configuration.ts'
import { addressedDefinition, addressedRows, callables, declarationAt, declarationModel, definitionAt, definitions, signatureNameSite, type DeclarationModel } from './declarations.ts'
import { declarationSource, isPackageSource, sourceLabel } from './declaration-source.ts'
import { expansionViews, hasExpansion, type ExpansionView, type VerbosityDisplay } from './expansion.ts'
import { fingerprint, type Fingerprint, type Freshness } from './fingerprint.ts'
import type { LinkTarget } from './fragments.ts'
import { frontmatterList, splitFrontmatter } from './frontmatter.ts'
import { allDocuments, documentByFile, findGuide, guideCatalog, type GuideCatalog, type GuideDocument, type OnboardingChapter } from './guide-catalog.ts'
import { apiDestination, apiLink, declarationRequests, checkedExamples, fileNames, inspectableLanguage, isRenderableJson, orientationNames, renderMarkdown, sourceLineLink, withTrailingMarkup, type LinkContext, type OrientationOccurrence, type RenderedMarkdown } from './guides.ts'
import { hasElisions, hoverSignature, nameInspection, parseHover, projectRelativePaths, type NameDisplay, type NameInspection } from './inspection.ts'
import { hoverLengths, type HoverBudget } from './hover-budget.ts'
import type { InspectionLimit } from './inspection.ts'
import type { PackageSources } from './examples.ts'
import type { CaptureMedia } from './onboarding/capture-media.ts'
import { chapterMarkdown, chapterMedia, mediaLocation } from './onboarding/chapters.ts'
import type { CodeHighlighter } from './highlight.ts'
import { declarationHomes, homeHref, homeUrl, isPackageIndex, type DeclarationHomes, type Home, type ReferencePage } from './homes.ts'
import { html, raw, type Markup } from './html.ts'
import { documentationTree, pathTo, type ApiCategories, type NavigationNode } from './navigation.ts'
import { referenceGraph, type ReferenceGraph } from './references.ts'
import { legacyAddresses } from './row-addresses.ts'
import {
  declarationRecords,
  fileRecord,
  guideRecords,
  moduleRecord,
  navigationLabels,
  searchCatalog,
} from './search-catalog.ts'
import type { DocumentationCatalog, PublishedFile, PublishedGuide, PublishedSymbol } from './search/model/catalog.ts'
import { guideMetadata } from './search/model/guide-metadata.ts'
import {
  declarationOutline,
  fragmentMarkup,
  guideOutline,
  renderDeclarationPage,
  renderGroupPage,
  renderGuide,
  renderModulePage,
  renderChapter,
  renderDirectory,
  renderJsonFilePage,
  renderMarkdownFilePage,
  renderPlaceholder,
  renderSearchPage,
  renderSourcePage,
  type DeclarationAvailability,
  type DefinitionView,
  type FileCrumb,
  type FileDocument,
  type FilePlace,
  type FragmentContext,
  type ModuleEntry,
  type ModuleSection,
  type PresentedDeclaration,
} from './render/pages.ts'
import { fileRow, renderChapters, renderFileTree, renderOrientationMap, renderNavigation, renderOutline, renderShell, type RootDestination, type Section } from './render/shell.ts'
import { fileTree, findDirectory, isContainedFile, isListed, isListedText, isMediaFile, isRecognizedSource, publishedFiles, sourceLanguage, type FileNode } from './source-files.ts'
import { isSourcePath } from './source-paths.ts'
import { testPairs, type TestPairs } from './test-pairs.ts'
import { memberPlace, orientationComment, orientationDeclarations, requireShown, resolveMap, roleChoices, type OrientationDeclaration, type OrientationMember, type RoleChoice } from './orientation.ts'
import type { SourceTree } from './sources.ts'
import type { PreparedView } from './reader-protocol.ts'
import { memberAnchor, pagePaths, relativeUrl } from './urls.ts'

/** A page's replaceable parts, as serializable values. */
export interface PageOutput {
  readonly kind: 'page'
  /** False for the not-found page, which is served with status 404. */
  readonly found: boolean
  readonly url: string
  readonly section: Section
  readonly title: string
  readonly main: string
  readonly navigation: string
  readonly outline: string
  /** Declarations on the page whose reading level a reader can change. */
  readonly declarations: readonly string[]
}

/**
 * An address whose declaration is presented elsewhere: an `@page` section, a
 * supporting definition, or a configured alias. `hashes` carries member
 * anchors over to their place on the new page.
 */
export interface PageRedirect {
  readonly kind: 'redirect'
  readonly url: string
  readonly to: string
  readonly hashes: Readonly<Record<string, string>>
}

export type PageAnswer = PageOutput | PageRedirect | undefined

type PageKind = 'guide' | 'onboarding' | 'module' | 'declaration' | 'directory' | 'source' | 'search'


/**
 * The documentation site as ordinary functions over sources. Each explicit cache
 * names one function and remembers its answers; consumers depend on the answers
 * they read, so an intermediate answer that is recomputed to the same value
 * leaves its consumers valid. Pages are computed when requested, and type
 * displays only when a reader asks for another level.
 */
export class DocumentationSite {
  readonly tree: SourceTree
  readonly highlighter: CodeHighlighter
  readonly caches: SiteCaches
  #compiler: { readonly key: string; readonly compiler: Promise<NativeCompiler> } | undefined
  readonly #retiring = new Set<Promise<void>>()
  readonly #retirementFailures: unknown[] = []
  #closed: Promise<ReleaseReport | undefined> | undefined
  /** Aborted by `close`: a compiler still starting then gives up and releases its server. */
  readonly #closing = new AbortController()

  /** A local capture collection for Getting started's screenshots, videos and recordings, when the host has one. */
  readonly captures: CaptureMedia | undefined

  /** Where built package modules come from beyond the package's own rootDir, for reading examples against sources. */
  readonly packageSources: PackageSources

  /** The revision the sources are at, when known: Files links each file to it on GitHub. */
  readonly revision: string | undefined

  /** Pages are output for hosting, whose sources never change; they say so, and never ask for updates. */
  readonly fixedSources: boolean

  constructor(
    tree: SourceTree,
    highlighter: CodeHighlighter,
    options: { readonly captures?: CaptureMedia; readonly packageSources?: PackageSources; readonly revision?: string; readonly fixedSources?: boolean } = {},
  ) {
    this.tree = tree
    this.highlighter = highlighter
    this.captures = options.captures
    this.packageSources = options.packageSources ?? {}
    this.revision = options.revision
    this.fixedSources = options.fixedSources ?? false
    this.caches = siteCaches(this)
  }

  /**
   * The file behind a Getting started media URL (`_capture/<name>` or a text
   * asset), read from the current sources and the capture collection.
   */
  async mediaFile(name: string, reads = new Reads()): Promise<{ readonly kind: 'capture'; readonly file: string } | { readonly kind: 'text'; readonly file: string } | undefined> {
    const onboarding = (await this.caches.configuration.read('', reads)).onboarding
    if (!onboarding) return undefined
    const location = mediaLocation(this.tree, reads, onboarding, name)
    if (location?.kind === 'capture') {
      const file = this.captures?.file(location.asset)
      return file ? { kind: 'capture', file } : undefined
    }
    return location && { kind: 'text', file: location.file }
  }

  /** One compiler per configured project; a configuration change starts a new one. */
  async compiler(reads?: Reads): Promise<NativeCompiler> {
    if (this.#closing.signal.aborted) throw new Error('The documentation site is closed')
    const configuration = (await this.caches.configuration.get('', reads)).value
    this.#closing.signal.throwIfAborted()
    const key = JSON.stringify([configuration.tsconfig, configuration.entries, configuration.packageRoot])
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

  /**
   * The inspection context of a page this reader answers for: its freshness.
   * A page without inspectable declarations has no inspection context to keep
   * consistent.
   */
  async inspectionFor(page: PageOutput): Promise<string> {
    return page.declarations.length ? this.inspectionFreshness() : 'none'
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
   * fence of the document, setup included, read from its current text.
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
        const text = this.tree.read(source).text
        return text === undefined ? undefined : checkedExamples(splitFrontmatter(text, source).body)[index]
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
    const context = this.#fragmentContext(page, homes)
    return { views: views.map((view) => this.#prepareView(view, context, model)), limit }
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

  /**
   * The answer at the address `url`, as served, updated and inspected. A page
   * or redirect the site publishes is remembered, reused and invalidated like
   * every answer. Any other address is answered with a not-found page computed
   * for this request alone, or undefined outside every page family: readers can
   * name addresses without end, and none of them is kept.
   */
  async page(url: string, reads = new Reads()): Promise<Answer<PageAnswer>> {
    return (await this.publishedPage(url, reads)) ?? unremembered(await this.#notFound(url, reads))
  }

  /** The remembered answer for an address the site publishes; undefined, with nothing rendered or remembered, for any other. */
  async publishedPage(url: string, reads = new Reads()): Promise<Answer<PageAnswer> | undefined> {
    if (!(await this.#publishes(url, reads))) return undefined
    return this.caches.page.get(url, reads)
  }

  /**
   * Whether the site publishes `url`, decided from its family's own index
   * without rendering anything: the guide catalog and chapters, the API's
   * modules, homes and old addresses, or the published files. Membership is
   * exact, so an alias, query, fragment or dot segment of a published address
   * is not published. An address outside every family asks nothing, and Files
   * waits for the API only for a file outside the inventory, as its pages do.
   */
  async #publishes(url: string, reads: Reads): Promise<boolean> {
    const kind = pageKind(url)
    if (!kind) return false
    if (kind === 'search') return true
    if (kind === 'source') return this.isPublished(sourceFileOf(url), reads)
    if (kind === 'directory') {
      const directory = directoryOf(url)
      return pagePaths.directory(directory) === url && listedDirectory(await this.#files(reads), directory) !== undefined
    }
    if (kind === 'guide') return findGuide(await this.caches.guides.read('', reads), url) !== undefined
    if (kind === 'onboarding') return (await this.caches.guides.read('', reads)).onboarding.some((chapter) => chapter.url === url)
    if ((await this.caches.catalog.read('', reads)).modules.some((module) => module.url === url)) return true
    const homes = await this.caches.homes.read('', reads)
    return Object.hasOwn(homes.pages, url) || Object.hasOwn(homes.redirects, url)
  }

  /**
   * The not-found page for an address the site does not publish, in the
   * navigation of the family it names; undefined outside every family. Only
   * navigation is rendered, from answers every page of the family shares.
   */
  async #notFound(url: string, reads: Reads): Promise<PageOutput | undefined> {
    const kind = pageKind(url)
    if (!kind) return undefined
    if (kind === 'source' || kind === 'directory') {
      const current = kind === 'source' ? sourceFileOf(url) : directoryOf(url)
      return { ...missing(url, await this.#fileTree(url, current, await this.#files(reads), reads)), section: 'files' }
    }
    if (kind === 'onboarding') {
      const { journeys } = await this.caches.guides.read('', reads)
      return { ...missing(url, renderChapters(journeys, journeys[0], url).text), section: 'getting-started' }
    }
    const tree = await this.caches.navigation.read('', reads)
    return missing(url, renderNavigation(tree, url, new Set(pathTo(tree, url))).text)
  }

  /**
   * The document for an address: the page in its shell, or a redirect that
   * keeps the reader's place.
   *
   * The document says what its definitions are held by, and whoever answers
   * for the page later compares that with its own. A document this reader
   * serves is answered for by this reader, so it carries the freshness. A
   * `portable` document is written to be kept (a built site) and answered for
   * by a reader opened later, which has only the identity: it carries that.
   */
  async document(url: string, options: { readonly portable?: boolean; readonly reads?: Reads } = {}): Promise<{ readonly status: 200 | 404; readonly html: string } | undefined> {
    const reads = options.reads ?? new Reads()
    const page = await this.page(url, reads)
    const output = page.value
    if (!output) return undefined
    if (output.kind === 'redirect') return { status: 200, html: redirectDocument(output) }
    const { name, logo, favicon } = await this.caches.configuration.read('', reads)
    const inspection = output.declarations.length
      ? await this.withCompiler(reads, async (state) => options.portable ? state.fingerprint : state.freshness)
      : 'none'
    const html = renderShell({
      url,
      section: output.section,
      branding: { name, logo, favicon },
      parts: { title: output.title, main: raw(output.main), navigation: raw(output.navigation), outline: raw(output.outline) },
      context: JSON.stringify({ page: url, visible: page.fingerprint, inspection }),
      fixedSources: this.fixedSources,
    })
    return { status: output.found ? 200 : 404, html }
  }

  /** A published address's page, computed by the page cache; `page` asks it only for an address the site publishes. */
  async renderPage(url: string, reads: Reads): Promise<PageAnswer> {
    const kind = pageKind(url)
    if (!kind) return undefined
    if (kind === 'source') return this.#sourcePage(url, reads)
    if (kind === 'directory') return this.#directoryPage(url, reads)
    if (kind === 'onboarding') return this.#onboardingPage(url, reads)
    const tree = await this.caches.navigation.read('', reads)
    const navigation = renderNavigation(tree, url, new Set(pathTo(tree, url))).text
    const empty = { kind: 'page' as const, found: true, section: 'api' as Section, outline: renderOutline([]).text, declarations: [] as string[] }
    if (kind === 'guide') {
      const document = findGuide(await this.caches.guides.read('', reads), url)
      if (!document) return missing(url, navigation)
      return { kind: 'page', found: true, url, navigation, ...(await this.#guide(url, document, reads)) }
    }
    if (kind === 'search')
      // The view reads its query from the address and asks the search catalog when one is entered.
      return { ...empty, url, navigation, title: 'Search', main: renderSearchPage(url).text }
    const index = await this.caches.catalog.read('', reads)
    const module = index.modules.find((candidate) => candidate.url === url)
    if (module) return { ...empty, url, navigation, ...(await this.#modulePage(url, module, index, reads)) }
    const homes = await this.caches.homes.read('', reads)
    const reference = homes.pages[url]
    if (reference)
      return { kind: 'page', found: true, url, navigation, section: 'api', ...(await this.#referencePage(url, reference, index, homes, reads)) }
    const redirect = homes.redirects[url]
    if (redirect) {
      const { declaration, home } = redirect
      const model = declaration && home.anchor ? await this.caches.declaration.read(declaration, reads) : undefined
      const rows = model ? addressedRows(model) : []
      // A row's address leads to the row at its new home. So does its legacy address, where that names the row alone
      // among the declaration's own, as on the page this address once was (`legacyAddresses`): it is no row's address now.
      const leads: (readonly [from: string, row: string])[] = [
        ...[...legacyAddresses(rows)].map(([row, legacy]) => [legacy, row] as const),
        ...rows.map(({ address }) => [address, address] as const),
      ]
      const hashes = Object.fromEntries(leads.map(([from, row]) => [from, memberAnchor(home.anchor, row)]))
      return { kind: 'redirect', url, to: relativeUrl(url, homeUrl(home)), hashes }
    }
    return missing(url, navigation)
  }

  /**
   * A page that presents declarations: one declaration's own page, or an
   * authored group. Every definition on it, including supporting ones, is a
   * reading context the reader can expand and keep across updates.
   */
  async #referencePage(url: string, reference: ReferencePage, index: ApiCatalog, homes: DeclarationHomes, reads: Reads) {
    const module = index.modules.find((candidate) => candidate.name === reference.module)!
    const guides = await this.caches.guides.read('', reads)
    const view = async (name: string, anchor: string | undefined): Promise<DefinitionView> => {
      const model = await this.caches.declaration.read(name, reads)
      const addresses = definitions(model).map((definition) => definition.address)
      const available = await Promise.all(addresses.map((address) => this.caches.availability.read(address, reads)))
      const availability = new Map(addresses.map((address, position) => [address, available[position]!]))
      // A signature may be written in another file than the declaration that presents it: an inherited
      // one is in its ancestor's. Files may not publish that file. Its prose, like an origin's that a
      // method adopts or attributes, is read where it was written: its relative links are its author's.
      const signatureFiles = [...new Set(callables(model).flatMap((callable) => callable.source?.file ?? []))]
      const published = await Promise.all(signatureFiles.map((file) => this.isPublished(file, reads)))
      const sourcePages = new Set(signatureFiles.filter((_, position) => published[position]))
      const contexts = new Map<string, LinkContext>()
      const linksIn = (file: string) => {
        const known = contexts.get(file) ?? this.#linkContext(url, file, index, guides, homes, reads)
        contexts.set(file, known)
        return known
      }
      return {
        model,
        availability: (address) => availability.get(address) ?? { expandable: false },
        anchor,
        documentation: (markdown, context) => renderMarkdown(markdown, { ...linksIn(context?.file ?? model.source.file), jsdocBindings: context?.jsdocBindings }).html,
        hasSourcePage: (file) => sourcePages.has(file),
      }
    }
    const presented: PresentedDeclaration[] = await Promise.all(
      reference.declarations.map(async (name) => ({
        definition: await view(name, reference.group ? homes.homes[name]?.anchor : undefined),
        supporting: await Promise.all((homes.supporting[name] ?? []).map((type) => view(type, homes.homes[type]?.anchor))),
      })),
    )
    const rendering = { highlighter: this.highlighter, fragments: this.#fragmentContext(url, homes) }
    const main = reference.group
      ? renderGroupPage(url, reference.title, presented, module, rendering)
      : renderDeclarationPage(url, presented[0]!, module, rendering)
    return {
      title: reference.title,
      main: main.text,
      outline: renderOutline(declarationOutline(presented, reference.group)).text,
      declarations: presented.flatMap((entry) => [entry.definition, ...entry.supporting].flatMap((view) => definitions(view.model).map((definition) => definition.address))),
    }
  }

  /** Only summaries that contain a symbol link need the compiler binding from their original comment. */
  async #summaryLinks(markdown: string, origin: SummaryOrigin, reads: Reads): Promise<JSDocBindings | undefined> {
    if (!markdown.includes('{@link')) return undefined
    return (await this.caches.summaryLinks.read(JSON.stringify(origin), reads)) ?? undefined
  }

  /** A module's prose and its authored groups as rows, every row leading to its entry's home. */
  async #modulePage(url: string, module: CatalogModule, index: ApiCatalog, reads: Reads) {
    const [guides, categories, homes, graph] = await Promise.all([
      this.caches.guides.read('', reads),
      this.caches.categories.read('', reads),
      this.caches.homes.read('', reads),
      this.caches.references.read('', reads),
    ])
    const documents = (guides.modules[module.name] ?? []).flatMap((file) => documentByFile(guides, file) ?? [])
    const introduction = module.introduction ? documentByFile(guides, module.introduction) : undefined
    const showsSupporting = isPackageIndex(module)
    const prose = async (markdown: string, origin: SummaryOrigin) =>
      renderMarkdown(markdown, {
        ...this.#linkContext(url, origin.file, index, guides, homes, reads),
        module: module.name,
        jsdocBindings: await this.#summaryLinks(markdown, origin, reads),
      }).html
    const entry = async (name: string): Promise<ModuleEntry | undefined> => {
      const qualified = index.names[`${module.name}.${name}`]
      if (qualified) {
        const home = homes.homes[qualified]
        const declaration = index.declarations[qualified]
        if (!home || !declaration || (home.placement === 'supporting' && !showsSupporting)) return undefined
        const facts = graph.declarations[qualified]
        return {
          kind: 'declaration',
          name,
          declaration: declaration.kind,
          href: homeHref(home, url),
          summary: facts?.summary ? await prose(facts.summary, { kind: 'declaration', file: facts.file, name: qualified }) : '',
        }
      }
      // Authored categories name the module's documents by title; they are guides, not symbols.
      const document = documents.find((candidate) => candidate.title === name)
      return document ? { kind: 'guide', title: document.title, href: relativeUrl(url, document.url) } : undefined
    }
    const authored = categories.modules?.[module.name] ?? {}
    const listed = new Set(Object.values(authored).flat())
    const omitted = new Set((categories.omit ?? []).filter((omit) => omit.module === module.name).map((omit) => omit.name))
    const remaining = module.exports.map((item) => item.name).filter((name) => !listed.has(name) && !omitted.has(name))
    const rows = new Map(await Promise.all([...listed, ...remaining].map(async (name) => [name, await entry(name)] as const)))
    const sections: ModuleSection[] = Object.entries(authored).map(([label, names]) => ({
      label,
      entries: names.flatMap((name) => rows.get(name) ?? []),
    }))
    for (const [kind, label] of kindGroups) {
      const entries = remaining.flatMap((name) => {
        const row = rows.get(name)
        return row?.kind === 'declaration' && kindGroupOf(row.declaration) === kind ? [row] : []
      })
      if (entries.length) sections.push({ label: Object.keys(authored).length ? 'Other' : label, entries })
    }
    const page = renderModulePage(
      module,
      module.prose ? await prose(module.prose, { kind: 'package', file: module.file }) : '',
      introduction && { href: relativeUrl(url, introduction.url), title: introduction.title },
      sections.filter((section) => section.entries.length),
    )
    return { title: module.title, main: page.main.text, outline: renderOutline(page.outline).text }
  }

  /** Authored Markdown as `page` renders it: links resolved relative to that page. */
  async renderProse(page: string, file: string, markdown: string, reads: Reads, module?: string, bindings?: JSDocBindings): Promise<string> {
    const [index, guides, homes] = await Promise.all([
      this.caches.catalog.read('', reads),
      this.caches.guides.read('', reads),
      this.caches.homes.read('', reads),
    ])
    const context = this.#linkContext(page, file, index, guides, homes, reads)
    return renderMarkdown(markdown, { ...context, ...(module && { module }), jsdocBindings: bindings }).html
  }

  /** Where links on a page lead: to each declaration's home, or a member's row there, relative to the page. */
  #fragmentContext(page: string, homes: DeclarationHomes): FragmentContext {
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

  /**
   * Source pages read only their file and its directories; they never wait for the
   * compiler. A paired test is a view of its source, with tabs between them. A
   * Markdown file is shown rendered, with its source a toggle away and a link to the
   * documentation page that presents it; it asks for the API only if it names it.
   */
  async #sourcePage(url: string, reads: Reads): Promise<PageOutput> {
    const file = sourceFileOf(url)
    const files = await this.#files(reads)
    const navigation = await this.#fileTree(url, file, files, reads)
    // Publication is decided before the file is read, or recorded as an input.
    if (!(await this.isPublished(file, reads))) return { ...missing(url, navigation), section: 'files' }
    reads.add(`file:${file}`, () => this.tree.read(file).fingerprint)
    if (this.tree.read(file).text === undefined) return { ...missing(url, navigation), section: 'files' }
    const text = readText(this.tree, reads, file)
    const code = text.replace(/(?:\r\n|[\r\n\u2028\u2029])$/, '')
    // Names are found lexically, so offering them never asks the compiler.
    const names = inspectableLanguage(path.extname(file).slice(1)) ? fileNames(code) : []
    // Included files with no recognized language are shown as plain text.
    const lines = this.highlighter.lines(code, sourceLanguage(file), names)
    const leading = inspectableLanguage(path.extname(file).slice(1)) ? leadingImportLines(code) : undefined
    const imports = leading && leading.end > leading.start ? { lines: leading, summary: this.highlighter.lines(leading.collapsed, sourceLanguage(file)).join('') } : undefined
    const views = files.pairs.viewsFor(file).map((view) => ({
      href: relativeUrl(url, pagePaths.sourceFile(view.file)),
      label: view.label,
      title: path.basename(view.file),
      current: view.file === file,
    }))
    const markdown = path.extname(file) === '.md'
    const json = path.extname(file) === '.json' && isRenderableJson(text)
    const place: FilePlace = {
      crumbs: fileCrumbs(url, isPackageSource(file) ? sourceLabel(file) : file, files.list),
      views,
      document: markdown ? await this.#documentOf(url, file, reads) : undefined,
      github: isPackageSource(file) ? undefined : await this.#github('blob', file, reads),
    }
    return {
      kind: 'page',
      found: true,
      url,
      section: 'files',
      title: path.basename(file),
      navigation,
      outline: renderOutline([]).text,
      main: markdown
        ? renderMarkdownFilePage(file, (await this.renderAuthored(url, file, text, reads)).html, lines, place).text
        : json
          ? renderJsonFilePage(file, text, lines, place).text
          : renderSourcePage(file, lines, names.length > 0, place, imports).text,
      declarations: [],
    }
  }

  /** A file or directory on GitHub at the sources' revision, when the project names its repository and the revision is known. */
  async #github(kind: 'blob' | 'tree', file: string, reads: Reads): Promise<string | undefined> {
    const repository = (await this.caches.configuration.read('', reads)).githubRepository
    if (!repository || !this.revision) return undefined
    return `https://github.com/${repository}/${kind}/${this.revision}/${file.split('/').map(encodeURIComponent).join('/')}`
  }

  /** The published files, and which tests are views of their sources. */
  async #files(reads: Reads): Promise<{ readonly list: readonly string[]; readonly pairs: TestPairs }> {
    const list = await this.caches.files.read('', reads)
    return { list, pairs: testPairs(list) }
  }

  /** The page that presents an authored document, where the guide catalog publishes it. */
  async #documentOf(url: string, file: string, reads: Reads): Promise<FileDocument | undefined> {
    const page = (await this.caches.guides.read('', reads)).pages[file]
    if (!page) return undefined
    const section = page.startsWith('getting-started/') ? 'getting-started' : 'api'
    return { href: relativeUrl(url, page), section, label: section === 'api' ? 'API reference' : 'Getting started' }
  }

  /**
   * The directories that are the source of a documentation section, and the page each
   * leads to: a published document, or one of this reader's own pages. A root naming
   * a page this reader does not publish leads nowhere.
   */
  async #documentationRoots(reads: Reads): Promise<ReadonlyMap<string, RootDestination>> {
    const [configuration, guides] = await Promise.all([this.caches.configuration.read('', reads), this.caches.guides.read('', reads)])
    const modules = new Set(configuration.entries.map((entry) => entry.module))
    const own = (page: string) =>
      page === pagePaths.home ||
      (page === pagePaths.gettingStarted && configuration.onboarding !== undefined) ||
      modules.has(/^modules\/(.+)\.html$/.exec(page)?.[1] ?? '')
    const roots = new Map<string, RootDestination>()
    for (const root of configuration.documentationRoots) {
      const page = root.document ? guides.pages[root.document] : root.page && own(root.page) ? root.page : undefined
      if (page) roots.set(root.path, { page, section: root.section, label: root.label })
    }
    return roots
  }

  /** The documentation a directory is the source of: its root's page, or else its README's. */
  async #rootDocument(url: string, directory: string, readme: string | undefined, reads: Reads): Promise<FileDocument | undefined> {
    const root = (await this.#documentationRoots(reads)).get(directory)
    if (root) return { href: relativeUrl(url, root.page), section: root.section, label: root.label }
    return readme === undefined ? undefined : this.#documentOf(url, readme, reads)
  }

  /**
   * Authored Markdown read where `page` presents it: its links, media and imports
   * resolved for that page. Only API references need the API, and with it the
   * compiler: a document without them is prose and media alone.
   */
  async renderAuthored(page: string, file: string, markdown: string, reads: Reads): Promise<RenderedMarkdown> {
    const [configuration, guides] = await Promise.all([this.caches.configuration.read('', reads), this.caches.guides.read('', reads)])
    const authored = splitFrontmatter(markdown, file)
    const imports = await this.#imports(file, authored.frontmatter['imports'], reads)
    const names = orientationNames(authored.body)
    const referencesApi = imports.size > 0 || /\{@link/.test(authored.body) || names.length > 0
    const [index, homes] = referencesApi
      ? await Promise.all([this.caches.catalog.read('', reads), this.caches.homes.read('', reads)])
      : [noApi.catalog, noApi.homes]
    const onboarding = configuration.onboarding
    const chapter = onboarding && !path.relative(onboarding.root, file).startsWith('..')
    const context: LinkContext = {
      ...this.#linkContext(page, file, index, guides, homes, reads),
      ...(chapter ? { media: chapterMedia(this.tree, reads, onboarding, this.captures, page) } : {}),
      imports,
    }
    const selections = new Map<string, ReturnType<typeof requireSelection>>()
    for (const { file: target, selector } of declarationRequests(authored.body)) {
      const key = selectionKey(target, selector)
      if (!selections.has(key)) selections.set(key, requireSelection(await this.caches.sourceSelection.read(key, reads)))
    }
    const prepared: LinkContext = { ...context, declaration: (target, selector) => {
      const selection = selections.get(selectionKey(target, selector))
      if (!selection) throw new Error(`Declaration was not prepared: ${target}#declaration=${selector}`)
      return selection
    } }
    if (!names.length) return renderMarkdown(authored.body, prepared)
    const orientation = await this.#orientation(file, authored.frontmatter['orientations'], names, context, reads)
    const body = renderMarkdown(authored.body, { ...prepared, orientation: orientation.occurrence })
    // The page publishes each map its markers show, once.
    const maps = await Promise.all((body.orientations ?? []).map((pattern) => orientation.map(pattern)))
    return maps.length ? withTrailingMarkup(body, maps.join('')) : body
  }

  /** The names a document's frontmatter imports, read as TypeScript reads imports. */
  async #imports(file: string, written: unknown, reads: Reads): Promise<DocumentImports> {
    if (typeof written !== 'string' || !written.trim()) return documentImports([])
    const read = await this.caches.documentImports.read(written, reads)
    if ('problem' in read) throw new Error(`${file}: ${read.problem}`)
    return documentImports(read.bindings)
  }

  /**
   * Runs a query about `file` in the project it belongs to, given that
   * project's tsconfig. A name in a file means what its author's project makes
   * it mean, so the project that answers for the file is asked first: the one
   * source inspection asks (`projectOf`), which is an example's own where the
   * example has a tsconfig, even when the documentation's project also
   * includes the file. The documentation's project is asked only when that one
   * does not read the file. Each project asked is a dependency of the answer.
   *
   * `query` answers undefined when the project it is given does not hold the
   * file; undefined overall when no project of the site does.
   */
  async withReadingProject<T>(reads: Reads, file: string, query: (state: CompilerState, compiler: NativeCompiler, config: string) => Promise<T | undefined>): Promise<T | undefined> {
    const documented = (await this.compiler()).configPath
    // Asking about a file opens its project, so only a file the sources hold is asked about.
    reads.add(`file:${file}`, () => this.tree.read(file).fingerprint)
    if (this.tree.read(file).text !== undefined) {
      const own = await this.withSourceCompiler(reads, file, async (state, compiler, config) => ({
        config, value: await query(state, compiler, config),
      }))
      if (own && (own.value !== undefined || own.config === documented)) return own.value
    }
    return this.withCompiler(reads, (state, compiler) => query(state, compiler, compiler.configPath))
  }

  /**
   * What a document's orientation markers show. Each marker's name, and each
   * name the document chooses for a role, is followed through the document's own
   * import to the declaration it means; that declaration's JSDoc supplies the
   * role and the explanation, and where the declaration is published supplies
   * the link.
   *
   * A name is a label. Each marker keeps the name written in it, so two names
   * for one declaration each read as written. The page publishes one map of a
   * pattern for all of its markers, so the map names a declaration without
   * regard to which marker came first: by the name the document chose it under,
   * or else as it is published.
   *
   * Preparation visits rendered markers only. Illustrative code makes no
   * request for a declaration, its metadata, or its map.
   */
  async #orientation(file: string, chosen: unknown, names: readonly string[], context: LinkContext, reads: Reads) {
    const references = new Map<string, Promise<OrientationMember>>()
    const reference = (written: string) => {
      const known = references.get(written) ?? this.#orientationMember(file, written, context, reads)
      references.set(written, known)
      return known
    }
    type Shown = OrientationOccurrence & { readonly member: OrientationMember }
    const prepare = async (written: string): Promise<Shown> => {
      const member = await reference(written)
      return { member, ...memberPlace(member), link: await this.#memberLink(member, written, context, reads) }
    }
    const prepared = new Map(await Promise.all(names.map(async (written) => [written, await prepare(written)] as const)))
    const shown = new Map<string, Shown>()
    return {
      occurrence: (written: string): OrientationOccurrence => {
        const occurrence = prepared.get(written)
        if (!occurrence) throw new Error(`${file}: :orientation[${written}] was not prepared`)
        shown.set(written, occurrence)
        return occurrence
      },
      map: async (pattern: string): Promise<string> => {
        const [configuration, members] = await Promise.all([this.caches.configuration.read('', reads), this.caches.orientation.read('', reads)])
        const written = roleChoices(chosen)
        const choices = new Map<string, RoleChoice>()
        for (const [role, name] of Object.entries(Object.hasOwn(written, pattern) ? written[pattern]! : {})) choices.set(role, { written: name, member: await reference(name) })
        const map = resolveMap(pattern, Object.hasOwn(configuration.orientationPatterns, pattern) ? configuration.orientationPatterns[pattern] : undefined, members, choices)
        for (const [name, occurrence] of shown) if (occurrence.pattern === pattern) requireShown(map, name, occurrence.member, occurrence.role)
        const roles = new Map(await Promise.all(map.roles.map(async ({ id, member }) => {
          const summary = member.summaries[0]!
          const bindings = await this.#summaryLinks(summary, { kind: 'orientation', file: member.file, name: member.name }, reads)
          return [member, {
            link: await this.#memberLink(member, choices.get(id)?.written, context, reads),
            summary: renderMarkdown(summary, { ...context, file: member.file, jsdocBindings: bindings }).html,
          }] as const
        })))
        return renderOrientationMap(map, (member) => roles.get(member)!)
      },
    }
  }

  /**
   * The declaration a document means by `written`: a name it imports, or a
   * member of a namespace it imports. The declaration's file is admitted before
   * anything in it is read.
   */
  async #orientationMember(file: string, written: string, context: LinkContext, reads: Reads): Promise<OrientationMember> {
    // A marker and a role choice name declarations the same way, so the account fits either.
    const subject = `${file}: orientation name ${written}`
    const [local, ...members] = written.split('.')
    const binding = context.imports?.get(local!)
    if (!binding) {
      const imported = [...(context.imports?.keys() ?? [])]
      throw new Error(`${subject} is not imported by the document${imported.length ? ` (it imports ${imported.join(', ')})` : ''}; add it to the frontmatter's imports`)
    }
    const namespace = binding.imported === wholeModule
    if (namespace ? members.length !== 1 : members.length > 0)
      throw new Error(`${subject}: ${local} is ${namespace ? 'a namespace; name one of its exports, as' : 'not a namespace, so it has no'} ${local}.name`)
    const exported = namespace ? members[0]! : binding.imported
    const meaning = `${subject} imports ${exported} from ${binding.from}`
    const module = importedModule(file, binding.from)
    const packaged = 'specifier' in module ? await this.caches.packageModules.read('', reads) : {}
    const source = 'file' in module ? module.file : Object.hasOwn(packaged, module.specifier) ? packaged[module.specifier] : undefined
    if (source === undefined) throw new Error(`${meaning}, which is neither a path from the document nor a module the documented package exports from its sources`)
    const declaration = await this.caches.importedDeclaration.read(JSON.stringify([source, exported]), reads)
    if (declaration.kind !== 'declaration') throw new Error(`${meaning}: ${declaration.reason}`)
    // Resolving a name publishes nothing: only a file the site publishes is read.
    if (!(await this.isPublished(declaration.file, reads))) throw new Error(`${meaning}, which is ${declaration.name} in ${declaration.file}; the site does not publish that file`)
    const declared = (await this.caches.orientationSource.read(declaration.file, reads)).find((candidate) => candidate.name === declaration.name)
    if (!declared) throw new Error(`${meaning}, which is ${declaration.name} (${declaration.file}); it declares no @orientation role`)
    return { ...declared, file: declaration.file }
  }

  /**
   * The link to a declaration in a map: its API home where the API publishes
   * that declaration, under whatever name, else its line in Files. `label` is
   * a name the document gave it. Without one it is named as it is published: by
   * the API's name for it, or by the name it declares where the API has none or
   * exports it only as `default`.
   */
  async #memberLink(member: OrientationMember, label: string | undefined, context: LinkContext, reads: Reads): Promise<string> {
    const published = await this.caches.publishedBindings.read(member.file, reads)
    const declaration = Object.hasOwn(published, member.name) ? context.index.declarations[published[member.name]!] : undefined
    if (!declaration) return sourceLineLink(member.file, member.line, label ?? member.name, context)
    return apiLink(declaration, label ?? (declaration.name === defaultBinding ? member.name : declaration.name), context)
  }


  async #guide(url: string, document: GuideDocument, reads: Reads) {
    const index = await this.caches.catalog.read('', reads)
    const homes = await this.caches.homes.read('', reads)
    const markdown = readText(this.tree, reads, document.file)
    const authored = splitFrontmatter(markdown, document.file)
    const body = await this.renderAuthored(url, document.file, markdown, reads)
    const introduced = index.modules.filter((module) => module.introduction === document.file)
    const related = [
      ...introduced.map((module) => ({ href: relativeUrl(url, module.url), label: module.name, qualifiedName: module.name })),
      ...frontmatterList(authored, 'explains').flatMap((reference) => {
        const declaration = apiDestination(index, reference)
        const home = declaration && homes.homes[declaration.qualifiedName]
        return declaration && home ? [{ href: homeHref(home, url), label: declaration.name, qualifiedName: declaration.qualifiedName }] : []
      }),
    ]
    return {
      section: 'api' as Section,
      title: document.title,
      main: renderGuide(url, document.title, related, body).text,
      outline: renderOutline(guideOutline(body)).text,
      declarations: [],
    }
  }

  #linkContext(
    page: string,
    file: string,
    index: ApiCatalog,
    guides: GuideCatalog,
    homes: DeclarationHomes,
    reads: Reads,
  ): LinkContext {
    return {
      page,
      file,
      index,
      homes,
      guides: guides.pages,
      highlighter: this.highlighter,
      // A link leads to a file the project publishes; any other is reported, and never read.
      exists: (target) => {
        if (!isListed(this.tree, reads, target)) return false
        reads.add(`file:${target}`, () => this.tree.read(target).fingerprint)
        return this.tree.read(target).text !== undefined
      },
      // Media links resolve without `exists`, so sizing records its own input.
      imageSize: (target) => {
        if (!isListed(this.tree, reads, target) || !isMediaFile(target)) return undefined
        try {
          reads.add(`file:${target}`, () => this.tree.read(target).fingerprint)
          return imageSize(readFileSync(path.join(this.tree.root, target)))
        } catch {
          return undefined
        }
      },
      source: (target) => {
        if (!isListedText(this.tree, reads, target)) return undefined
        reads.add(`file:${target}`, () => this.tree.read(target).fingerprint)
        return this.tree.read(target).text
      },
      // The listing is the dependency: publishing another file changes what a pattern matches.
      published: () => publishedFiles(this.tree, reads),
    }
  }

  /**
   * Files in the Documentation panel, with the current file or directory's path open
   * and marked. A paired test has no row of its own: its source's row stands for it.
   * A documentation root's name leads to the documentation, as in the original; its
   * chevron still opens its files.
   */
  async #fileTree(url: string, current: string, files: { readonly list: readonly string[]; readonly pairs: TestPairs }, reads: Reads): Promise<string> {
    const { list, pairs } = files
    const roots = await this.#documentationRoots(reads)
    return renderFileTree(fileTree(list.filter((file) => !pairs.isPairedTest(file))), url, {
      current: pairs.sourceFor(current),
      tested: (file) => pairs.viewsFor(file).length > 0,
      destination: (directory) => roots.get(directory),
    }).text
  }

  /**
   * A directory in Files: its README rendered, as the original showed it, or else the
   * entries it holds; and the documentation it is the source of. It never waits for
   * the compiler unless its README names the API.
   */
  async #directoryPage(url: string, reads: Reads): Promise<PageOutput> {
    const directory = directoryOf(url)
    const files = await this.#files(reads)
    const navigation = await this.#fileTree(url, directory, files, reads)
    const node = listedDirectory(files, directory)
    if (!node) return { ...missing(url, navigation), section: 'files' }
    const readme = node.find((entry) => !entry.children && /^readme\.md$/i.test(entry.name))?.path
    const content = readme
      ? { readme: (await this.renderAuthored(url, readme, readText(this.tree, reads, readme), reads)).html }
      : {
          entries: node.map((entry) =>
            fileRow(entry, url, { current: '', url, tested: (file) => files.pairs.viewsFor(file).length > 0, destination: () => undefined }),
          ),
        }
    return {
      kind: 'page',
      found: true,
      url,
      section: 'files',
      title: directory ? `${directory}/` : 'Files',
      navigation,
      outline: renderOutline([]).text,
      main: renderDirectory(directory, content, {
        crumbs: directory ? fileCrumbs(url, directory, files.list) : [],
        document: await this.#rootDocument(url, directory, readme, reads),
        github: await this.#github('tree', directory, reads),
      }).text,
      declarations: [],
    }
  }

  /**
   * A Getting started page: the authored chapter, rendered like every guide,
   * with its media, source excerpts and links, and its place in the sequence.
   */
  async #onboardingPage(url: string, reads: Reads): Promise<PageOutput> {
    const { onboarding: chapters, journeys } = await this.caches.guides.read('', reads)
    const chapter = chapters.find((candidate) => candidate.url === url)
    if (!chapter) return { ...missing(url, renderChapters(journeys, journeys[0], url).text), section: 'getting-started' }
    // The page's journey scopes its chapter list and the way on from it.
    const journey = journeys.find((candidate) => candidate.chapters.includes(chapter))!
    const navigation = renderChapters(journeys, journey, url).text
    const body = await this.renderChapterBody(chapter, reads)
    const sequence = journey.chapters.filter((candidate) => candidate.page.navigation)
    const at = sequence.indexOf(chapter)
    const previous = at > 0 ? sequence[at - 1] : undefined
    const following = at >= 0 ? sequence[at + 1] : undefined
    const configuration = (await this.caches.configuration.read('', reads)).onboarding
    return {
      kind: 'page',
      found: true,
      url,
      section: 'getting-started',
      title: chapter.title,
      navigation,
      outline: renderOutline(guideOutline(body)).text,
      main: renderChapter(
        {
          step: chapter.page.step,
          previous: previous && { href: relativeUrl(url, previous.url), title: previous.title },
          next: following
            ? { href: relativeUrl(url, following.url), title: following.title, label: 'Continue' }
            : { href: relativeUrl(url, pagePaths.home), title: configuration?.returnLabel ?? 'API reference', label: 'Return' },
        },
        body,
      ).text,
      declarations: [],
    }
  }

  /** A chapter's Markdown rendered in its page's link context, with its media and frontmatter imports. */
  async renderChapterBody(chapter: OnboardingChapter, reads: Reads): Promise<RenderedMarkdown> {
    const configuration = await this.caches.configuration.read('', reads)
    const markdown = await chapterMarkdown(this.tree, reads, chapter.file, chapter.page.generator !== undefined)
    // Generated pages link as if authored beside the chapters.
    const file = chapter.page.generator ? path.join(configuration.onboarding!.root, `${chapter.page.id}.md`) : chapter.file
    return this.renderAuthored(chapter.url, file, markdown, reads)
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

/**
 * The directories above a file or directory in Files, Files first. Every directory
 * page is reached this way, whatever the tree's names lead to. A directory leads to
 * its page only if it has one: some files have pages outside the published listing
 * (a package's generated declarations, which API Source links reach), and their
 * directories are named but not linked.
 */
function fileCrumbs(url: string, file: string, published: readonly string[]): readonly FileCrumb[] {
  const segments = file.split('/').slice(0, -1)
  const directories = new Set(published.flatMap((entry) => entry.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))
  return [
    { href: relativeUrl(url, pagePaths.files), label: 'Files' },
    ...segments.map((segment, index) => {
      const directory = segments.slice(0, index + 1).join('/')
      return { href: directories.has(directory) ? relativeUrl(url, pagePaths.directory(directory)) : undefined, label: segment }
    }),
  ]
}

/** The API as a document without API references sees it. */
const noApi: { readonly catalog: ApiCatalog; readonly homes: DeclarationHomes } = {
  catalog: { modules: [], declarations: {}, names: {} },
  homes: { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
}

type SummaryOrigin =
  | { kind: 'declaration'; file: string; name: string }
  | { kind: 'package'; file: string }
  /** A declaration that declares a role, by the name it binds in its file: a line would name whatever an edit moved there. */
  | { kind: 'orientation'; file: string; name: string }

/**
 * What a module's export is declared as: a top-level declaration of a file in
 * the sources, or why there is none to name.
 */
type ImportedDeclaration = ({ readonly kind: 'declaration' } & DeclarationIdentity) | { readonly kind: 'unreadable'; readonly reason: string }

/** The API's qualified name for each top-level declaration of `file` that it publishes, by the name the declaration binds there. */
function publishedBindingsOf(index: ApiIndex, file: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.values(index.declarations).flatMap((declaration) => (declaration.site.file === file && declaration.binding !== undefined ? [[declaration.binding, declaration.qualifiedName]] : [])),
  )
}

/** Source files that can declare roles: TypeScript and JavaScript, apart from generated declaration files, which would repeat their sources' tags. */
const declaresRoles = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file)

type SiteCaches = ReturnType<typeof siteCaches>

/** Each cache names one ordinary function of its key; what it reads becomes its dependencies. */
function siteCaches(site: DocumentationSite) {
  const tree = site.tree
  const revision = () => tree.revision
  const cache = <V>(name: string, compute: (key: string, reads: Reads) => V | Promise<V>) =>
    new AnswerCache<V>(name, revision, compute)
  const configuration = cache('configuration', (_key, reads) => readConfiguration(tree, reads))
  const guides = cache<GuideCatalog>('guide catalog', async (_key, reads) =>
    guideCatalog(tree, await configuration.read('', reads), reads),
  )
  const sourceDeclarations = cache('source declarations', async (file, reads) => {
    // Admission precedes both the file read and native parser creation.
    if (!isRecognizedSource(file) || !isListed(tree, reads, file)) throw new Error(`Declaration source is not published: ${file}`)
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) throw new Error(`Declaration selection requires a TypeScript or JavaScript file: ${file}`)
    const text = readText(tree, reads, file)
    return (await site.compiler()).declarationIndex(file, text)
  })
  const sourceSelection = cache('source selection', async (key, reads) => {
    const [file, selector] = JSON.parse(key) as [string, string]
    return selectDeclaration(await sourceDeclarations.read(file, reads), selector)
  })
  const categories = cache<ApiCategories>('categories', async (_key, reads) => {
    const settings = await configuration.read('', reads)
    return settings.categories ? readJson<ApiCategories>(tree, reads, settings.categories) : {}
  })
  const index = cache<ApiIndex>('API index', async (_key, reads) => {
    const settings = await configuration.read('', reads)
    return site.withCompiler(reads, (state) => apiIndex(state, tree, settings))
  })
  const catalog = cache<ApiCatalog>('API catalog', async (_key, reads) => apiCatalog(await index.read('', reads)))
  const summaryLinks = cache<JSDocBindings | null>('JSDoc summary links', async (key, reads) => {
    const origin: SummaryOrigin = JSON.parse(key)
    const api = await index.read('', reads)
    if (origin.kind === 'orientation') {
      // The comment is read in the project its declaration is written in: a link's name means
      // what that file's imports make it mean, and never a declaration elsewhere spelled like it.
      const bindings = await site.withReadingProject(reads, origin.file, async (state, compiler, config) => {
        const held = await compiler.sourceIn(state, config, origin.file)
        if (!held) return undefined
        const comment = moduleDeclarations(held.source).flatMap(({ name, node }) => (name === origin.name ? orientationComment(node) ?? [] : []))[0]
        if (!comment) return null
        // The API's own project knows which of its symbols are published. Another project's
        // symbol is named apart from its state, and published where the API publishes that declaration.
        const published = config === compiler.configPath
          ? publishedBy(api)
          : async (symbol: CompilerSymbol) => {
              const declared = await compiler.declarationOf(state, config, symbol, declarationIn)
              const names = declared && publishedBindingsOf(api, declared.file)
              return names && Object.hasOwn(names, declared.name) ? names[declared.name] : undefined
            }
        return (await jsdocBindings(held.checker, comment, published)) ?? null
      })
      return bindings ?? null
    }
    return site.withCompiler(reads, async (state) => {
      const source = await state.program.getSourceFile(path.join(tree.root, origin.file))
      if (!source) return null
      if (origin.kind === 'declaration') {
        const { position } = requireDeclaration(api, origin.name).site
        return (await jsdocBindings(state.checker, declarationAt(source, position), publishedBy(api))) ?? null
      }
      const block = getJSDocCommentsAndTags(source.statements[0] ?? source.endOfFileToken).find((doc) => isJSDoc(doc) && doc.tags?.some((t) => t.tagName.text === 'packageDocumentation'))
      return block ? (await jsdocBindings(state.checker, block, publishedBy(api))) ?? null : null
    })
  })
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
  const navigation = cache<readonly NavigationNode[]>('navigation', async (_key, reads) =>
    documentationTree(
      await catalog.read('', reads),
      await guides.read('', reads),
      await categories.read('', reads),
      await homes.read('', reads),
    ),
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
  // Controls appear when a distinct reading view exists, or may: asked through the same
  // displays the views use, at most one compact display for each verbosity the reader shows
  // (`hasExpansion`). Complete displays are asked only when a reader expands.
  const availability = cache<DeclarationAvailability>('expansion availability', async (address, reads) => {
    const { declaration: name } = addressedDeclaration(await catalog.read('', reads), address)
    const definition = definitionAt(await declaration.read(name, reads), address)
    return { expandable: definition !== undefined && (await hasExpansion(definition, (verbosity, budget) => display.read(`${address}@${verbosity}@${budget}`, reads))) }
  })
  // Keyed only by addresses the site publishes: `site.page` admits an address before asking.
  const page = cache<PageAnswer>('page', (url, reads) => site.renderPage(url, reads))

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

  // Search records, one answer per declaration, module, guide and the file inventory.
  // A guide edit recomputes that guide's records; every semantic answer is reused.
  const searchDeclaration = cache<readonly PublishedSymbol[]>('search declaration', async (name, reads) => {
    const home = (await homes.read('', reads)).homes[name]
    if (!home) return []
    const model = await declaration.read(name, reads)
    const published = await site.isPublished(model.source.file, reads)
    if (published) reads.add(`file:${model.source.file}`, () => tree.read(model.source.file).fingerprint)
    const shown = published && tree.read(model.source.file).text !== undefined
    return declarationRecords(model, home, (markdown, context) => site.renderProse(home.page, context?.file ?? model.source.file, markdown, reads, undefined, context?.jsdocBindings), shown)
  })
  const searchModule = cache<readonly PublishedSymbol[]>('search module', async (name, reads) => {
    const module = (await catalog.read('', reads)).modules.find((candidate) => candidate.name === name)
    if (!module) return []
    return [await moduleRecord(module, (markdown) => site.renderProse(module.url, module.file, markdown, reads, module.name))]
  })
  const searchGuide = cache<readonly PublishedGuide[]>('search guide', async (url, reads) => {
    const catalogOfGuides = await guides.read('', reads)
    const chapter = catalogOfGuides.onboarding.find((candidate) => candidate.url === url)
    const document = chapter ?? findGuide(catalogOfGuides, url)
    if (!document) return []
    const markdown = chapter ? await chapterMarkdown(tree, reads, chapter.file, chapter.page.generator !== undefined) : readText(tree, reads, document.file)
    const authored = splitFrontmatter(markdown, document.file)
    const index = chapter && !/\{@link|:orientation\[/.test(authored.body) ? noApi.catalog : await catalog.read('', reads)
    return guideRecords({
      document,
      html: chapter ? (await site.renderChapterBody(chapter, reads)).html : (await site.renderAuthored(url, document.file, markdown, reads)).html,
      metadata: guideMetadata(authored.frontmatter, document.file),
      resolve: (reference) => apiDestination(index, reference)?.qualifiedName,
      introduces: index.modules.filter((module) => module.introduction === document.file).map((module) => module.name),
      // The first chapter is what the header's Getting started leads to.
      navigationLabels: chapter
        ? chapter === catalogOfGuides.onboarding[0] ? ['Getting started'] : []
        : (navigationLabels(await navigation.read('', reads)).get(url) ?? []),
    })
  })
  // The published source files: the Files tree and directory pages, and Search's file records.
  const files = cache<readonly string[]>('files', (_key, reads) => publishedFiles(tree, reads))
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
  // What one published source file's declarations say about their roles, read from its syntax
  // tree. It depends on that file alone and needs a parser, never a project.
  const orientationSource = cache<readonly OrientationDeclaration[]>('orientation declarations', async (file, reads) => {
    // Admission precedes both the file read and native parser creation.
    if (!isRecognizedSource(file) || !(await site.isPublished(file, reads))) throw new Error(`Orientation source is not published: ${file}`)
    const text = readText(tree, reads, file)
    if (!text.includes('@orientation')) return []
    return (await site.compiler()).parseSource(file, text, orientationDeclarations)
  })
  // The roles the published sources declare: the candidates a map fills its roles from.
  const orientation = cache<readonly OrientationMember[]>('orientation members', async (_key, reads) => {
    const sources = (await files.read('', reads)).filter(declaresRoles)
    const declared = await Promise.all(sources.map((file) => orientationSource.read(file, reads)))
    return sources.flatMap((file, position) => declared[position]!.map((declaration) => ({ ...declaration, file })))
  })
  // A frontmatter import block's bindings, by its text: the same block reads the same in every document.
  const documentImportBindings = cache<ReadImports>('document imports', async (written) => (await site.compiler()).parseSource('document-imports.ts', written, readImports))
  // The documented package's modules by the names its consumers import, with the source each is built from.
  const packageModules = cache<Readonly<Record<string, string>>>('package modules', async (_key, reads) => {
    const { packageRoot } = await configuration.read('', reads)
    const read = (file: string) => {
      reads.add(`file:${file}`, () => tree.read(file).fingerprint)
      return parseManifest(tree.read(file).text, file)
    }
    const modules = packageModuleSources({
      packageRoot,
      packageJson: read(path.join(packageRoot, 'package.json')),
      packageConfig: read(path.join(packageRoot, 'tsconfig.json')),
      packageSources: site.packageSources,
    })
    // Compiler mappings use native paths; reader identities use the source tree's paths.
    return Object.fromEntries(Object.entries(modules).map(([specifier, file]) => [specifier, tree.relative(file)]))
  })
  // What a module exports under a name, keyed `[file, name]`: the top-level declaration the
  // compiler follows the export to, named without positions. An edit to the project asks again;
  // while the export means the same declaration, every map that reads this answer stands.
  const importedDeclaration = cache<ImportedDeclaration>('imported declaration', async (key, reads) => {
    const [file, name] = JSON.parse(key) as [string, string]
    const unreadable = (reason: string): ImportedDeclaration => ({ kind: 'unreadable', reason })
    if (!isSourcePath(file)) return unreadable(`${file} is not a file of this site's sources`)
    const identified = (declaration: Node, declared: string | undefined): ImportedDeclaration => {
      if (declared === undefined) return unreadable(`${file} exports ${name} from outside this site's sources`)
      const identity = declarationIn(declaration, declared)
      return identity ? { kind: 'declaration', ...identity } : unreadable(`${name} of ${file} is not a declaration at the top level of a module`)
    }
    const found = await site.withReadingProject(reads, file, async (state, compiler, config) => {
      const exported = await compiler.exportedDeclaration(state, config, file, name, identified)
      return exported.kind === 'no-module' ? undefined : exported
    })
    if (!found) return unreadable(`no TypeScript project of this site reads ${file} as a module`)
    return found.kind === 'declared' ? found.value : unreadable(`${file} exports no ${name}`)
  })
  // The top-level declarations of a file that the API publishes, by the name each binds there,
  // with its canonical qualified name. Positions stay in the index: this changes when ownership does.
  const publishedBindings = cache<Readonly<Record<string, string>>>('published bindings', async (file, reads) => publishedBindingsOf(await index.read('', reads), file))
  const searchFiles = cache<readonly PublishedFile[]>('search files', async (_key, reads) => (await files.read('', reads)).map(fileRecord))
  const search = cache<DocumentationCatalog>('search catalog', async (_key, reads) => {
    const [index, guideCatalog] = await Promise.all([catalog.read('', reads), guides.read('', reads)])
    const documents = [guideCatalog.home, ...allDocuments(guideCatalog), ...guideCatalog.onboarding]
    // One answer at a time: the first catalog models every declaration, and the
    // compiler answers them in turn rather than holding all of them at once.
    const records = []
    for (const module of index.modules) records.push(await searchModule.read(module.name, reads))
    for (const name of Object.keys(index.declarations)) records.push(await searchDeclaration.read(name, reads))
    for (const document of documents) records.push(await searchGuide.read(document.url, reads))
    records.push(await searchFiles.read('', reads))
    return searchCatalog(records)
  })
  return {
    configuration,
    summaryLinks,
    sourceDeclarations,
    sourceSelection,
    guides,
    categories,
    index,
    catalog,
    references,
    homes,
    navigation,
    declaration,
    display,
    availability,
    page,
    nameDisplay,
    nameDefinition,
    files,
    declarationSources,
    mappedSources,
    orientationSource,
    orientation,
    documentImports: documentImportBindings,
    packageModules,
    importedDeclaration,
    publishedBindings,
    searchDeclaration,
    searchModule,
    searchGuide,
    searchFiles,
    search,
  }
}

function pageKind(url: string): PageKind | undefined {
  if (url === pagePaths.home || url.startsWith('documents/')) return 'guide'
  if (url.startsWith('modules/')) return 'module'
  if (/^(functions|classes|interfaces|types|enums|variables)\//.test(url)) return 'declaration'
  if (url.startsWith('getting-started/')) return 'onboarding'
  // A directory page is `files/<directory>/index.html`; a file named index.html has `index.html.html`.
  if (url === pagePaths.files || (url.startsWith('files/') && url.endsWith('/index.html'))) return 'directory'
  if (url.startsWith('files/') && url.endsWith('.html')) return 'source'
  if (url === pagePaths.search) return 'search'
  return undefined
}

/** The file a Files source page presents: `files/<file>.html`. */
function sourceFileOf(url: string): string {
  return url.slice('files/'.length, -'.html'.length)
}

/** The directory a Files directory page presents: `files/<directory>/index.html`, or the root's `files/index.html`. */
function directoryOf(url: string): string {
  return url === pagePaths.files ? '' : url.slice('files/'.length, -'/index.html'.length)
}

/** A directory's entries in Files, a paired test standing behind its source; undefined where Files lists no such directory. */
function listedDirectory(files: { readonly list: readonly string[]; readonly pairs: TestPairs }, directory: string): readonly FileNode[] | undefined {
  const tree = fileTree(files.list.filter((file) => !files.pairs.isPairedTest(file)))
  return directory ? findDirectory(tree, directory) : tree
}

/** A package manifest or tsconfig as far as its exports and options are read; an absent or unreadable one says nothing. */
function parseManifest(text: string | undefined, file: string): Readonly<Record<string, never>> {
  if (text === undefined) return {}
  try {
    return JSON.parse(text) as Readonly<Record<string, never>>
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function requireDeclaration(index: ApiIndex, name: string): ApiDeclaration {
  const declaration = index.declarations[name]
  if (!declaration) throw new Error(`No API declaration ${name}`)
  return declaration
}

function missing(url: string, navigation: string): PageOutput {
  return {
    kind: 'page',
    found: false,
    url,
    navigation,
    section: 'api',
    title: 'Not found',
    main: renderPlaceholder('Not found', `No page is published at ${url}.`).text,
    outline: renderOutline([]).text,
    declarations: [],
  }
}

const kindGroups = [
  ['class', 'Classes'],
  ['interface', 'Interfaces'],
  ['type-alias', 'Type Aliases'],
  ['enum', 'Enumerations'],
  ['function', 'Functions'],
  ['variable', 'Variables'],
  ['namespace', 'Namespaces'],
] as const

function kindGroupOf(kind: ApiDeclaration['kind']): (typeof kindGroups)[number][0] {
  return kind === 'constant' ? 'variable' : kind
}

/**
 * A moved address leads to the new home in place, keeping a member anchor when
 * the member now has a prefixed anchor there.
 */
function redirectDocument(redirect: PageRedirect): string {
  const target = JSON.stringify(redirect.to)
  const hashes = JSON.stringify(redirect.hashes)
  return `<!doctype html>
${html`<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Moved</title><link rel="canonical" href="${redirect.to}">
<script>${raw(`{const target=new URL(${target},location.href);const hash=decodeURIComponent(location.hash.slice(1));const hashes=${hashes};if(hash&&hashes[hash])target.hash=hashes[hash];else if(hash&&!target.hash)target.hash=hash;location.replace(target)}`)}</script></head>
<body><p>This definition is now presented at <a href="${redirect.to}">${redirect.to}</a>.</p></body></html>`}`
}

/**
 * The declaration a definition's address names, and the place of its signature
 * (`definitionAddress`). An address that is a declaration's own name is that
 * declaration, whatever the name holds.
 */
function addressedDeclaration(catalog: ApiCatalog, address: string): { readonly declaration: string; readonly position: number; readonly member?: string } {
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
