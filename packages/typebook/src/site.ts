import { leadingImportLines } from './import-lines.ts'
import { renderReflowLines } from './code-reflow/render.ts'
import { selectDeclaration } from '@typebook/declaration-selection'
import { requireSelection, selectionKey } from './declaration-selection.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path/posix'
import { getJSDocCommentsAndTags, type Node } from 'typescript/ast'
import { isJSDoc } from 'typescript/ast/is'
import type { Symbol as CompilerSymbol } from 'typescript/async'
import { documentImports, importedModule, readImports, wholeModule, type DocumentImports, type ReadImports } from './document-imports.ts'
import { packageModuleSources, type PackageSources } from './examples.ts'
import { declarationIn, defaultBinding, moduleDeclarations, type DeclarationIdentity } from './module-bindings.ts'
import { jsdocBindings, type JSDocBindings } from './jsdoc-links.ts'
import { imageSize } from './image-size.ts'
import { AnswerCache, Reads, unremembered, type Answer } from './answers.ts'
import { publishedBy, type ApiCatalog, type ApiDeclaration, type ApiIndex, type CatalogModule } from './api-index.ts'
import type { CompilerState, NativeCompiler } from './compiler.ts'
import { ClientBundler } from './client-bundler.ts'
import { matchSection, readText, resolveConfiguredAsset, resolveGithubTarget, type DocumentationConfiguration, type PageConfiguration } from './configuration.ts'
import { addressedRows, callables, declarationAt, definitionAt, definitions } from './declarations.ts'
import { isPackageSource, sourceLabel } from './declaration-source.ts'
import { hasExpansion } from './expansion.ts'
import { firstHeading, frontmatterEnvironmentControl, frontmatterLayout, frontmatterList, frontmatterString, splitFrontmatter, type Authored, type PageLayout } from './frontmatter.ts'
import { allDocuments, documentByFile, findGuide, guideCatalog, type GuideCatalog, type GuideDocument, type OnboardingChapter } from './guide-catalog.ts'
import { apiDestination, apiLink, declarationRequests, checkedExamples, fileNames, inspectableLanguage, isRenderableJson, orientationNames, renderMarkdown, sourceLineLink, withTrailingMarkup, type LinkContext, type OrientationOccurrence, type RenderedMarkdown } from './guides.ts'
import { rewriteHtmlFragmentUrls } from './html-fragment.ts'
import type { CaptureMedia } from './onboarding/capture-media.ts'
import { chapterMarkdown, chapterMedia, mediaLocation } from './onboarding/chapters.ts'
import type { CodeHighlighter } from './highlight.ts'
import { homeHref, homeUrl, isPackageIndex, type DeclarationHomes, type ReferencePage } from './homes.ts'
import { html, raw } from './html.ts'
import { documentationTree, pathTo, type NavigationNode } from './navigation.ts'
import { addressedDeclaration, QuerySite, requireDeclaration, type QueryCaches } from './query-site.ts'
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
  type ModuleEntry,
  type ModuleSection,
  type PresentedDeclaration,
} from './render/pages.ts'
import { fileRow, renderChapters, renderFileTree, renderOrientationMap, renderNavigation, renderOutline, renderShell, type RootDestination, type Section } from './render/shell.ts'
import { fileTree, findDirectory, isListed, isListedText, isMediaFile, isRecognizedSource, publishedFiles, sourceLanguage, type FileNode } from './source-files.ts'
import { isSourcePath } from './source-paths.ts'
import { testPairs, type TestPairs } from './test-pairs.ts'
import { memberPlace, orientationComment, orientationDeclarations, requireShown, resolveMap, roleChoices, type OrientationDeclaration, type OrientationMember, type RoleChoice } from './orientation.ts'
import type { SourceTree } from './sources.ts'
import { memberAnchor, pagePaths, relativeUrl, resolveAssetRoute } from './urls.ts'

/** A page's replaceable parts, as serializable values. */
export interface PageOutput {
  readonly kind: 'page'
  /** False for the not-found page, which is served with status 404. */
  readonly found: boolean
  readonly url: string
  readonly section: Section
  readonly layout?: PageLayout | undefined
  readonly scripts?: readonly string[] | undefined
  readonly stylesheets?: readonly string[] | undefined
  /** Resolved module route, `null` to suppress a site default, or `undefined` to inherit it. */
  readonly environmentControl?: string | null | undefined
  /** Whether to inherit site-wide scripts/stylesheets; defaults to true (false on chromeless). */
  readonly inheritAssets?: boolean | undefined
  readonly title: string
  /** Optional complete `<title>` override. */
  readonly documentTitle?: string | undefined
  /** Optional `<meta name="description">` value. */
  readonly description?: string | undefined
  /** Optional `<link rel="canonical">` URL. */
  readonly canonical?: string | undefined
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
export class DocumentationSite extends QuerySite {
  declare readonly highlighter: CodeHighlighter
  declare readonly caches: SiteCaches
  readonly clientBundler: ClientBundler

  /** A local capture collection for Getting started's screenshots, videos and recordings, when the host has one. */
  readonly captures: CaptureMedia | undefined

  constructor(
    tree: SourceTree,
    highlighter: CodeHighlighter,
    options: { readonly captures?: CaptureMedia; readonly packageSources?: PackageSources; readonly revision?: string; readonly fixedSources?: boolean } = {},
  ) {
    super(tree, highlighter, {
      ...options,
      readCheckedExample: (source, index) => {
        const text = tree.read(source).text
        return text === undefined ? undefined : checkedExamples(splitFrontmatter(text, source).body)[index]
      },
    })
    this.captures = options.captures
    this.clientBundler = new ClientBundler(tree)
    const base = this.caches as QueryCaches
    ;(this as { caches: SiteCaches }).caches = siteCaches(this, base)
  }

  override async observeInstallations(): Promise<void> {
    await super.observeInstallations()
    this.clientBundler.observeInstallations()
  }

  override async close() {
    this.clientBundler.close()
    return super.close()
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

  /**
   * The inspection context of a page this reader answers for: its freshness.
   * A page without inspectable declarations has no inspection context to keep
   * consistent.
   */
  async inspectionFor(page: PageOutput): Promise<string> {
    return page.declarations.length ? this.inspectionFreshness() : 'none'
  }

  /**
   * All explicitly configured and trusted page-declared `_client/...` entry
   * routes mapped to their project-relative source files.
   */
  async clientEntries(reads = new Reads()): Promise<Readonly<Record<string, string>>> {
    const [configuration, guides] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.guides.read('', reads),
    ])
    return {
      ...configuration.clientEntries,
      ...(guides.clientEntries ?? {}),
      ...this.clientBundler.registeredEntries(),
    }
  }

  /**
   * Aggregate client-bundle fingerprint for a rendered page, using the same
   * asset inheritance rules as `document()`.
   */
  async clientFor(
    page: PageOutput,
    options: { readonly portable?: boolean | undefined; readonly reads?: Reads | undefined } = {},
  ): Promise<string | undefined> {
    const reads = options.reads ?? new Reads()
    const configuration = await this.caches.configuration.read('', reads)
    const clientInfo = await this.#pageClientInfo(configuration, page, reads, { portable: options.portable })
    return clientInfo.fingerprint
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
    const configuration = await this.caches.configuration.read('', reads)
    if (configuration.pages.some((page) => page.route === url)) return true
    if (url === configuration.apiHome) return true
    const kind = pageKind(url)
    if (!kind) {
      if (!isSourcePath(url) || !url.endsWith('.html')) return false
      return findGuide(await this.caches.guides.read('', reads), url) !== undefined
    }
    if (kind === 'search') return true
    if (kind === 'source') return this.isPublished(sourceFileOf(url), reads)
    if (kind === 'directory') {
      const directory = directoryOf(url)
      return pagePaths.directory(directory) === url && listedDirectory(await this.#files(reads), directory) !== undefined
    }
    if (kind === 'guide') return findGuide(await this.caches.guides.read('', reads), url) !== undefined
    if (kind === 'onboarding') return (await this.caches.guides.read('', reads)).onboarding.some((chapter) => chapter.url === url)
    if (findGuide(await this.caches.guides.read('', reads), url) !== undefined) return true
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
    const [configuration, guides] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.guides.read('', reads),
    ])
    const { name, logo, favicon } = configuration
    const inspection = output.declarations.length
      ? await this.withCompiler(reads, async (state) => options.portable ? state.fingerprint : state.freshness)
      : 'none'
    const layout = output.layout ?? 'reader'
    const inherit = layout !== 'chromeless' && output.inheritAssets !== false
    const scripts = inherit ? [...new Set([...configuration.scripts, ...(output.scripts ?? [])])] : [...new Set(output.scripts ?? [])]
    const baseStylesheets = inherit ? [...new Set([...configuration.stylesheets, ...(output.stylesheets ?? [])])] : [...new Set(output.stylesheets ?? [])]
    const environmentControl =
      layout === 'chromeless'
        ? undefined
        : output.environmentControl === null
          ? undefined
          : (output.environmentControl ?? configuration.environmentControl)
    const clientInfo = await this.#pageClientInfo(configuration, output, reads, { portable: options.portable })
    const stylesheets = [...new Set([...baseStylesheets, ...clientInfo.companionStylesheets])]
    const isolatedRoutes = [
      ...configuration.passthrough.map((entry) => `${entry.to}/`),
      ...allDocuments(guides)
        .filter((document) => document.layout === 'chromeless')
        .map((document) => document.url),
      ...configuration.pages
        .filter((entry) => entry.layout === 'chromeless')
        .map((entry) => entry.route),
    ]
    const clientFingerprint = clientInfo.fingerprint
    const html = renderShell({
      url,
      section: output.section,
      sections: configuration.sections,
      layout,
      scripts,
      stylesheets,
      environmentControl,
      ...(isolatedRoutes.length ? { isolatedRoutes } : {}),
      branding: { name, logo, favicon },
      parts: {
        title: output.title,
        documentTitle: output.documentTitle,
        description: output.description,
        canonical: output.canonical,
        main: raw(output.main),
        navigation: raw(output.navigation),
        outline: raw(output.outline),
      },
      context: JSON.stringify({
        page: url,
        visible: page.fingerprint,
        inspection,
        ...(clientFingerprint !== undefined ? { client: clientFingerprint } : {}),
      }),
      fixedSources: this.fixedSources,
    })
    return { status: output.found ? 200 : 404, html }
  }

  /** A published address's page, computed by the page cache; `page` asks it only for an address the site publishes. */
  async renderPage(url: string, reads: Reads): Promise<PageAnswer> {
    const kind = pageKind(url)
    if (kind === 'source') return this.#sourcePage(url, reads)
    if (kind === 'directory') return this.#directoryPage(url, reads)
    if (kind === 'onboarding') return this.#onboardingPage(url, reads)
    const [configuration, guides] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.guides.read('', reads),
    ])
    const customPage = configuration.pages.find((entry) => entry.route === url)
    if (customPage) return this.#customPage(url, customPage, configuration, guides, reads)
    const document = findGuide(guides, url)
    if (!kind && !document) return undefined
    const tree = await this.caches.navigation.read('', reads)
    const navigation = renderNavigation(tree, url, new Set(pathTo(tree, url))).text
    const defaultSection: Section = matchSection(configuration.sections, url) ?? 'api'
    const empty = { kind: 'page' as const, found: true, section: defaultSection, outline: renderOutline([]).text, declarations: [] as string[] }
    if (document) {
      if (kind === 'declaration') {
        const homes = await this.caches.homes.read('', reads)
        if (Object.hasOwn(homes.pages, url) || Object.hasOwn(homes.redirects, url))
          throw new Error(`Duplicate published page URL ${JSON.stringify(url)} claimed by API declaration and ${document.file}`)
      }
      return { kind: 'page', found: true, url, navigation, ...(await this.#guide(url, document, reads)) }
    }
    if (kind === 'guide') return missing(url, navigation)
    if (kind === 'search')
      // The view reads its query from the address and asks the search catalog when one is entered.
      return { ...empty, url, navigation, title: 'Search', main: renderSearchPage(url, configuration.apiHome).text }
    const index = await this.caches.catalog.read('', reads)
    const module = index.modules.find((candidate) => candidate.url === url)
    if (module) return { ...empty, url, navigation, ...(await this.#modulePage(url, module, index, reads)) }
    const homes = await this.caches.homes.read('', reads)
    const reference = homes.pages[url]
    if (reference)
      return { kind: 'page', found: true, url, navigation, section: defaultSection, ...(await this.#referencePage(url, reference, index, homes, reads)) }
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
    const [configuration, guides] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.guides.read('', reads),
    ])
    const githubSource = (file: string, line: number): string | undefined => {
      if (isPackageSource(file)) return undefined
      const target = resolveGithubTarget(configuration, file, module.name)
      if (!target) return undefined
      const location = this.#githubLocation(target, file)
      if (!location) return undefined
      return `https://github.com/${location.repository}/blob/${location.revision}/${location.path.split('/').map(encodeURIComponent).join('/')}#L${line}`
    }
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
        const known = contexts.get(file) ?? this.#linkContext(url, file, index, guides, homes, configuration, reads)
        contexts.set(file, known)
        return known
      }
      return {
        model,
        availability: (address) => availability.get(address) ?? { expandable: false },
        anchor,
        documentation: (markdown, context) => renderMarkdown(markdown, { ...linksIn(context?.file ?? model.source.file), jsdocBindings: context?.jsdocBindings }).html,
        hasSourcePage: (file) => sourcePages.has(file),
        githubSource,
      }
    }
    const presented: PresentedDeclaration[] = await Promise.all(
      reference.declarations.map(async (name) => ({
        definition: await view(name, reference.group ? homes.homes[name]?.anchor : undefined),
        supporting: await Promise.all((homes.supporting[name] ?? []).map((type) => view(type, homes.homes[type]?.anchor))),
      })),
    )
    const rendering = { highlighter: this.highlighter, fragments: this.fragmentContext(url, homes) }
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
    const [configuration, guides, categories, homes, graph] = await Promise.all([
      this.caches.configuration.read('', reads),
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
        ...this.#linkContext(url, origin.file, index, guides, homes, configuration, reads),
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
    const [configuration, index, guides, homes] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.catalog.read('', reads),
      this.caches.guides.read('', reads),
      this.caches.homes.read('', reads),
    ])
    const context = this.#linkContext(page, file, index, guides, homes, configuration, reads)
    return renderMarkdown(markdown, { ...context, ...(module && { module }), jsdocBindings: bindings }).html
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
    const inspectable = inspectableLanguage(path.extname(file).slice(1))
    // Names are found lexically, so offering them never asks the compiler.
    const names = inspectable ? fileNames(code) : []
    // Included files with no recognized language are shown as plain text.
    const lines = renderReflowLines({
      code,
      language: sourceLanguage(file),
      highlighter: this.highlighter,
      marks: names,
      syntactic: inspectable,
      wrapLines: true,
    })
    const leading = inspectable ? leadingImportLines(code) : undefined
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
    const configuration = await this.caches.configuration.read('', reads)
    const section = matchSection(configuration.sections, url) ?? 'files'
    return {
      kind: 'page',
      found: true,
      url,
      section,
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

  readonly #submoduleRevisions = new Map<string, string | undefined>()

  /**
   * Resolves the Git revision and repository-relative path for a mapped
   * `githubRepositories` prefix. Only strips the prefix when `<root>/<prefix>`
   * is an independent Git checkout (e.g. a submodule); monorepo subdirectories
   * inside the same Git repo keep their full path and the root revision.
   */
  #githubLocation(
    target: { readonly repository: string; readonly prefix?: string; readonly path: string },
    fullFile: string,
  ): { readonly repository: string; readonly revision: string; readonly path: string } | undefined {
    if (target.prefix) {
      let subRevision: string | undefined
      if (this.#submoduleRevisions.has(target.prefix)) {
        subRevision = this.#submoduleRevisions.get(target.prefix)
      } else {
        const subDir = path.join(this.tree.root, target.prefix)
        try {
          const topLevel = execFileSync('git', ['-C', subDir, 'rev-parse', '--show-toplevel'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim()
          const rootTopLevel = execFileSync('git', ['-C', this.tree.root, 'rev-parse', '--show-toplevel'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim()
          if (topLevel && topLevel !== rootTopLevel) {
            subRevision = execFileSync('git', ['-C', subDir, 'rev-parse', 'HEAD'], {
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'ignore'],
            }).trim() || undefined
          }
        } catch {
          subRevision = undefined
        }
        this.#submoduleRevisions.set(target.prefix, subRevision)
      }
      if (subRevision) {
        return { repository: target.repository, revision: subRevision, path: target.path }
      }
    }
    if (!this.revision) return undefined
    return { repository: target.repository, revision: this.revision, path: fullFile.replace(/^\/+/, '').replace(/\/+$/, '') }
  }

  /** A file or directory on GitHub at the sources' revision, when the project names its repository and the revision is known. */
  async #github(kind: 'blob' | 'tree', file: string, reads: Reads, options?: { readonly module?: string; readonly line?: number }): Promise<string | undefined> {
    const configuration = await this.caches.configuration.read('', reads)
    const target = resolveGithubTarget(configuration, file, options?.module)
    if (!target) return undefined
    const location = this.#githubLocation(target, file)
    if (!location) return undefined
    const suffix = options?.line === undefined ? '' : `#L${options.line}`
    const encodedPath = location.path ? `/${location.path.split('/').map(encodeURIComponent).join('/')}` : ''
    return `https://github.com/${location.repository}/${kind}/${location.revision}${encodedPath}${suffix}`
  }

  /** The published files, and which tests are views of their sources. */
  async #files(reads: Reads): Promise<{ readonly list: readonly string[]; readonly pairs: TestPairs }> {
    const list = await this.caches.files.read('', reads)
    return { list, pairs: testPairs(list) }
  }

  /** The page that presents an authored document, where the guide catalog publishes it. */
  async #documentOf(url: string, file: string, reads: Reads): Promise<FileDocument | undefined> {
    const [configuration, guides] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.guides.read('', reads),
    ])
    const page = guides.pages[file]
    if (!page) return undefined
    const fallback = page.startsWith('getting-started/') ? 'getting-started' : 'api'
    const section = matchSection(configuration.sections, page) ?? fallback
    const label = configuration.sections.find((entry) => entry.id === section)?.label ?? (section === 'api' ? 'API reference' : 'Getting started')
    return { href: relativeUrl(url, page), section, label }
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
      page === configuration.apiHome ||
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
      ...this.#linkContext(page, file, index, guides, homes, configuration, reads),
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
    const [configuration, index, homes] = await Promise.all([
      this.caches.configuration.read('', reads),
      this.caches.catalog.read('', reads),
      this.caches.homes.read('', reads),
    ])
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
    const pageClientEntries: Record<string, string> = {}
    const options = authoredPageOptions(configuration, authored, document.file, url, url === configuration.apiHome ? '' : 'api', pageClientEntries)
    this.clientBundler.registerEntries(pageClientEntries)
    return {
      ...options,
      title: document.title,
      main: renderGuide(url, document.title, related, body).text,
      outline: renderOutline(guideOutline(body)).text,
      declarations: [],
    }
  }

  async #pageClientInfo(
    configuration: DocumentationConfiguration,
    options: Pick<PageOutput, 'layout' | 'scripts' | 'stylesheets' | 'environmentControl' | 'inheritAssets'>,
    reads: Reads,
    bundleOptions: { readonly portable?: boolean | undefined } = {},
  ) {
    const layout = options.layout ?? 'reader'
    const inherit = layout !== 'chromeless' && options.inheritAssets !== false
    const scripts = inherit ? [...configuration.scripts, ...(options.scripts ?? [])] : (options.scripts ?? [])
    const stylesheets = inherit ? [...configuration.stylesheets, ...(options.stylesheets ?? [])] : (options.stylesheets ?? [])
    const env =
      layout === 'chromeless'
        ? undefined
        : options.environmentControl === null
          ? undefined
          : (options.environmentControl ?? configuration.environmentControl)
    const clientRoutes = [...scripts, ...stylesheets, ...(env ? [env] : [])]
    if (!clientRoutes.some((route) => route.startsWith('_client/'))) {
      return { fingerprint: undefined, companionStylesheets: [] as readonly string[] }
    }
    const clientEntries = await this.clientEntries(reads)
    return this.clientBundler.pageClientInfo(clientRoutes, { clientEntries }, reads, bundleOptions)
  }

  /** Renders a custom `.html` or `.md` page registered in `typebook.json` `pages`. */
  async #customPage(
    url: string,
    pageConfig: PageConfiguration,
    configuration: DocumentationConfiguration,
    guides: GuideCatalog,
    reads: Reads,
  ): Promise<PageOutput> {
    const sourceText = readText(this.tree, reads, pageConfig.source)
    const authored = splitFrontmatter(sourceText, pageConfig.source)
    const pageClientEntries: Record<string, string> = {}
    const fm = authoredPageOptions(configuration, authored, pageConfig.source, url, '', pageClientEntries)
    this.clientBundler.registerEntries(pageClientEntries)
    const layout = pageConfig.layout
    const section: Section = pageConfig.section ?? matchSection(configuration.sections, url) ?? fm.section
    const scripts = [...new Set([...(fm.scripts ?? []), ...pageConfig.scripts])]
    const stylesheets = [...new Set([...(fm.stylesheets ?? []), ...pageConfig.stylesheets])]
    const environmentControl =
      pageConfig.environmentControl !== undefined ? pageConfig.environmentControl : fm.environmentControl
    const documentTitle = pageConfig.documentTitle ?? fm.documentTitle
    const description = pageConfig.description ?? fm.description
    const canonical = pageConfig.canonical ?? fm.canonical
    const inheritAssets = pageConfig.inheritAssets

    const needsNavigation = layout === 'reader' || layout === 'editorial'
    const navigation = needsNavigation
      ? renderNavigation(await this.caches.navigation.read('', reads), url, new Set()).text
      : ''

    let main: string
    let outline = renderOutline([]).text
    let title: string
    if (pageConfig.source.endsWith('.html')) {
      const publishedUrls = new Set<string>([
        ...Object.values(guides.pages),
        ...guides.onboarding.map((chapter) => chapter.url),
        ...configuration.pages.map((entry) => entry.route),
        ...configuration.entries.map((entry) => pagePaths.module(entry.module)),
        configuration.apiHome,
        pagePaths.home,
        pagePaths.search,
        pagePaths.files,
      ])
      main = rewriteHtmlFragmentUrls(authored.body, {
        pageUrl: url,
        sourceFile: pageConfig.source,
        passthroughPrefixes: configuration.passthrough.map((entry) => entry.to),
        publishedUrls,
      })
      title =
        pageConfig.title ??
        frontmatterString(authored, 'title')?.trim() ??
        configuration.name
    } else {
      const body = await this.renderAuthored(url, pageConfig.source, sourceText, reads)
      title =
        pageConfig.title ??
        frontmatterString(authored, 'title')?.trim() ??
        firstHeading(authored.body) ??
        path.basename(pageConfig.source, path.extname(pageConfig.source))
      main = layout === 'stage' || layout === 'chromeless' ? body.html : renderGuide(url, title, [], body).text
      outline = renderOutline(guideOutline(body)).text
    }

    return {
      kind: 'page',
      found: true,
      url,
      section,
      layout,
      ...(scripts.length ? { scripts } : {}),
      ...(stylesheets.length ? { stylesheets } : {}),
      ...(environmentControl !== undefined ? { environmentControl } : {}),
      inheritAssets,
      title,
      ...(documentTitle !== undefined ? { documentTitle } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(canonical !== undefined ? { canonical } : {}),
      main,
      navigation,
      outline,
      declarations: [],
    }
  }

  #linkContext(
    page: string,
    file: string,
    index: ApiCatalog,
    guides: GuideCatalog,
    homes: DeclarationHomes,
    configuration: DocumentationConfiguration,
    reads: Reads,
  ): LinkContext {
    const publishedUrls = new Set<string>([
      ...Object.values(guides.pages),
      ...guides.onboarding.map((chapter) => chapter.url),
      ...configuration.pages.map((entry) => entry.route),
      ...index.modules.map((module) => module.url),
      ...Object.keys(homes.pages),
      configuration.apiHome,
      pagePaths.home,
      pagePaths.search,
      pagePaths.files,
    ])
    return {
      page,
      file,
      index,
      homes,
      guides: guides.pages,
      publishedUrls,
      passthroughPrefixes: configuration.passthrough.map((entry) => entry.to),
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
    const configuration = await this.caches.configuration.read('', reads)
    const section = matchSection(configuration.sections, url) ?? 'files'
    return {
      kind: 'page',
      found: true,
      url,
      section,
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
    const configuration = await this.caches.configuration.read('', reads)
    const markdown = await chapterMarkdown(this.tree, reads, chapter.file, chapter.page.generator !== undefined)
    const file = chapter.page.generator ? path.join(configuration.onboarding!.root, `${chapter.page.id}.md`) : chapter.file
    const authored = splitFrontmatter(markdown, file)
    const body = await this.renderAuthored(chapter.url, file, markdown, reads)
    const sequence = journey.chapters.filter((candidate) => candidate.page.navigation)
    const at = sequence.indexOf(chapter)
    const previous = at > 0 ? sequence[at - 1] : undefined
    const following = at >= 0 ? sequence[at + 1] : undefined
    const pageClientEntries: Record<string, string> = {}
    const options = authoredPageOptions(configuration, authored, file, url, 'getting-started', pageClientEntries)
    this.clientBundler.registerEntries(pageClientEntries)
    return {
      kind: 'page',
      found: true,
      url,
      ...options,
      title: chapter.title,
      navigation,
      outline: renderOutline(guideOutline(body)).text,
      main: renderChapter(
        {
          step: chapter.page.step,
          previous: previous && { href: relativeUrl(url, previous.url), title: previous.title },
          next: following
            ? { href: relativeUrl(url, following.url), title: following.title, label: 'Continue' }
            : { href: relativeUrl(url, configuration.apiHome), title: configuration.onboarding?.returnLabel ?? 'API reference', label: 'Return' },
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

function authoredPageOptions(
  configuration: Pick<DocumentationConfiguration, 'sections' | 'passthrough'>,
  authored: Authored,
  file: string,
  url: string,
  fallbackSection: Section,
  clientEntries?: Record<string, string>,
): Pick<PageOutput, 'section' | 'layout' | 'scripts' | 'stylesheets' | 'environmentControl' | 'documentTitle' | 'description' | 'canonical'> {
  const dir = path.dirname(file)
  const passthroughPrefixes = configuration.passthrough.map((entry) => entry.to)
  const layout = frontmatterLayout(authored, file)
  const explicitSection = frontmatterString(authored, 'section')?.trim() || undefined
  const section: Section = explicitSection ?? matchSection(configuration.sections, url) ?? fallbackSection
  const scripts = frontmatterList(authored, 'scripts').map((entry, position) =>
    resolveConfiguredAsset(entry, dir, passthroughPrefixes, `${file}: front matter scripts[${position}]`, {
      clientEntries,
      bundleMode: 'ts-only',
      kind: 'script',
    }),
  )
  const stylesheets = frontmatterList(authored, 'stylesheets').map((entry, position) =>
    resolveAssetRoute(entry, dir, passthroughPrefixes, `${file}: front matter stylesheets[${position}]`),
  )
  const rawEnvironment = frontmatterEnvironmentControl(authored, file)
  const environmentControl =
    typeof rawEnvironment === 'string'
      ? resolveConfiguredAsset(rawEnvironment, dir, passthroughPrefixes, `${file}: front matter environmentControl`, {
          clientEntries,
          bundleMode: 'ts-only',
          kind: 'script',
        })
      : rawEnvironment
  const documentTitle = frontmatterString(authored, 'documentTitle')?.trim() || undefined
  const description = frontmatterString(authored, 'description')?.trim() || undefined
  const canonical = frontmatterString(authored, 'canonical')?.trim() || undefined
  return {
    section,
    layout,
    ...(scripts.length ? { scripts } : {}),
    ...(stylesheets.length ? { stylesheets } : {}),
    ...(environmentControl !== undefined ? { environmentControl } : {}),
    ...(documentTitle !== undefined ? { documentTitle } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(canonical !== undefined ? { canonical } : {}),
  }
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
function siteCaches(site: DocumentationSite, base: QueryCaches) {
  const tree = site.tree
  const revision = () => tree.revision
  const cache = <V>(name: string, compute: (key: string, reads: Reads) => V | Promise<V>) =>
    new AnswerCache<V>(name, revision, compute)
  const { configuration, categories, index, catalog, references, homes, declaration, display } = base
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
  const navigation = cache<readonly NavigationNode[]>('navigation', async (_key, reads) =>
    documentationTree(
      await catalog.read('', reads),
      await guides.read('', reads),
      await categories.read('', reads),
      await homes.read('', reads),
    ),
  )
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
    ...base,
    summaryLinks,
    sourceDeclarations,
    sourceSelection,
    guides,
    navigation,
    availability,
    page,
    files,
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
