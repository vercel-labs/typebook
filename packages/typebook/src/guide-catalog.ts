import path from 'node:path/posix'
import type { Reads } from './answers.ts'
import { readText, resolveConfiguredAsset, type DocumentationConfiguration, type OnboardingPage } from './configuration.ts'
import { firstHeading, frontmatterEnvironmentControl, frontmatterLayout, frontmatterList, frontmatterMapping, frontmatterPermalink, frontmatterString, splitFrontmatter, type Authored, type PageLayout } from './frontmatter.ts'
import { moduleComment } from './module-comment.ts'
import type { SourceTree } from './sources.ts'
import { pagePaths } from './urls.ts'

export interface GuideDocument {
  readonly file: string
  readonly url: string
  readonly title: string
  /** Optional compact label for navigation; the page retains its full title. */
  readonly navigationTitle?: string | undefined
  readonly category: string | undefined
  readonly layout?: PageLayout | undefined
  readonly children: readonly GuideDocument[]
}

/** Authored documents and their hierarchy, as declared by each document's `children`. */
export interface GuideCatalog {
  readonly home: GuideDocument
  readonly documents: readonly GuideDocument[]
  /**
   * Documents a module attaches with `@introduction` or `@document` that no
   * project document reaches; they are published under their module.
   */
  readonly attached: readonly GuideDocument[]
  /** The Getting started pages, in their authored order. */
  readonly onboarding: readonly OnboardingChapter[]
  /** Those pages by journey, each journey's in its own reading order. */
  readonly journeys: readonly ChapterJourney[]
  /** Each API module's documents, its introduction first. */
  readonly modules: Readonly<Record<string, readonly string[]>>
  /** Repository file to the one page that presents it. */
  readonly pages: Readonly<Record<string, string>>
  /** Client entry routes (`_client/...`) declared in authored page frontmatter, mapped to project-relative source files. */
  readonly clientEntries?: Readonly<Record<string, string>> | undefined
}

/** A Getting started page: a chapter in the sequence, or a page the chapters link to. */
export interface OnboardingChapter extends GuideDocument {
  readonly page: OnboardingPage
}

/** A journey with its pages resolved. */
export interface ChapterJourney {
  readonly id: string
  readonly title: string
  readonly chapters: readonly OnboardingChapter[]
}

function collectFrontmatterClientEntries(
  authored: Authored,
  file: string,
  passthroughPrefixes: readonly string[],
  clientEntries: Record<string, string>,
): void {
  const dir = path.dirname(file)
  for (const [position, entry] of frontmatterList(authored, 'scripts').entries()) {
    resolveConfiguredAsset(entry, dir, passthroughPrefixes, `${file}: front matter scripts[${position}]`, {
      clientEntries,
      bundleMode: 'ts-only',
      kind: 'script',
    })
  }
  const rawEnvironment = frontmatterEnvironmentControl(authored, file)
  if (typeof rawEnvironment === 'string') {
    resolveConfiguredAsset(rawEnvironment, dir, passthroughPrefixes, `${file}: front matter environmentControl`, {
      clientEntries,
      bundleMode: 'ts-only',
      kind: 'script',
    })
  }
}

export function guideCatalog(tree: SourceTree, configuration: DocumentationConfiguration, reads: Reads): GuideCatalog {
  const pages: Record<string, string> = {}
  const clientEntries: Record<string, string> = {}
  const passthroughPrefixes = configuration.passthrough.map((entry) => entry.to)
  const claimedUrls = new Map<string, string>([
    [configuration.apiHome, configuration.readme],
    [pagePaths.search, 'search page'],
    [pagePaths.files, 'Files index'],
  ])
  for (const entry of configuration.entries) {
    claimedUrls.set(pagePaths.module(entry.module), `API module ${entry.module}`)
  }
  for (const page of configuration.onboarding?.pages ?? []) {
    claimedUrls.set(pagePaths.onboarding(page.id), `onboarding chapter ${page.id}`)
  }
  for (const page of configuration.pages) {
    const existing = claimedUrls.get(page.route)
    if (existing !== undefined)
      throw new Error(`Duplicate published page URL ${JSON.stringify(page.route)} claimed by ${existing} and page ${page.source}`)
    claimedUrls.set(page.route, page.source)
    pages[page.source] ??= page.route
    const pageRead = tree.read(page.source, reads)
    if (pageRead.text !== undefined) {
      collectFrontmatterClientEntries(splitFrontmatter(pageRead.text, page.source), page.source, passthroughPrefixes, clientEntries)
    }
  }
  const readmeRead = tree.read(configuration.readme, reads)
  if (readmeRead.text !== undefined) {
    collectFrontmatterClientEntries(splitFrontmatter(readmeRead.text, configuration.readme), configuration.readme, passthroughPrefixes, clientEntries)
  }
  const visit = (file: string, segments: readonly string[], label: string | undefined): GuideDocument => {
    const authored = splitFrontmatter(readText(tree, reads, file), file)
    collectFrontmatterClientEntries(authored, file, passthroughPrefixes, clientEntries)
    const permalink = frontmatterPermalink(authored, file)
    const url = permalink ?? pagePaths.guide(segments)
    if (permalink) {
      if (permalink.startsWith('files/') || permalink.startsWith('getting-started/')) {
        throw new Error(`Guide permalink ${JSON.stringify(permalink)} in ${file} cannot use reserved prefix`)
      }
      const passthrough = configuration.passthrough.find((entry) => permalink === entry.to || permalink.startsWith(`${entry.to}/`))
      if (passthrough) {
        throw new Error(`Guide permalink ${JSON.stringify(permalink)} in ${file} collides with passthrough directory ${JSON.stringify(passthrough.to)}`)
      }
    }
    const existing = claimedUrls.get(url)
    if (existing !== undefined && existing !== file)
      throw new Error(`Duplicate published page URL ${JSON.stringify(url)} claimed by ${existing} and ${file}`)
    claimedUrls.set(url, file)
    pages[file] ??= url
    const link = frontmatterMapping(authored, 'link')
    const children = Object.entries(frontmatterMapping(authored, 'children'))
      .map(([childLabel, relative]) => ({ childLabel, file: path.normalize(path.join(path.dirname(file), relative)) }))
      .filter((child) => !pages[child.file])
      .map((child) => visit(child.file, [...segments, child.childLabel], child.childLabel))
    return {
      file,
      url,
      title: link.title ?? firstHeading(authored.body) ?? label ?? segments.at(-1)!,
      navigationTitle: frontmatterString(authored, 'navigationTitle')?.trim() || undefined,
      category: frontmatterString(authored, 'category'),
      layout: frontmatterLayout(authored, file),
      children,
    }
  }
  const home: GuideDocument = {
    file: configuration.readme,
    url: configuration.apiHome,
    title: 'API reference',
    category: undefined,
    children: [],
  }
  pages[configuration.readme] = configuration.apiHome
  const documents = configuration.projectDocuments.map((file) =>
    visit(file, [path.basename(file, path.extname(file))], undefined),
  )
  // A module's documents are part of its API reference: the original published them as
  // the module's own documents, so they have pages even when no guide links to them.
  const attached: GuideDocument[] = []
  const modules: Record<string, readonly string[]> = {}
  for (const entry of configuration.entries) {
    const comment = moduleComment(entry.file, readText(tree, reads, entry.file))
    const files = [...new Set([...(comment.introduction ? [comment.introduction] : []), ...comment.documents])]
    modules[entry.module] = files
    for (const file of files) {
      if (pages[file]) continue
      reads.add(`file:${file}`, () => tree.read(file).fingerprint)
      if (tree.read(file).text === undefined) continue
      const authored = splitFrontmatter(tree.text(file), file)
      const title = frontmatterMapping(authored, 'link').title ?? firstHeading(authored.body) ?? path.basename(file, path.extname(file))
      // Published as `documents/<Module>.<file basename>.html`, the original reader's address
      // (for example `Hosting.README.html`); the title stays the label.
      attached.push(visit(file, [entry.module, path.basename(file, path.extname(file))], title))
    }
  }
  const onboarding = (configuration.onboarding?.pages ?? []).map((page): OnboardingChapter => {
    const authored = path.join(configuration.onboarding!.root, `${page.id}.md`)
    const file = page.generator ?? authored
    const url = pagePaths.onboarding(page.id)
    pages[file] ??= url
    // Chapters link to each other as `<id>.md` or as their page, `<id>.html`; a generated page is named either way too.
    pages[authored] ??= url
    pages[path.join(configuration.onboarding!.root, `${page.id}.html`)] ??= url
    if (!page.generator) {
      const chapterRead = tree.read(authored, reads)
      if (chapterRead.text !== undefined) {
        collectFrontmatterClientEntries(splitFrontmatter(chapterRead.text, authored), authored, passthroughPrefixes, clientEntries)
      }
    }
    return { file, url, title: page.title, category: undefined, children: [], page }
  })
  const journeys = (configuration.onboarding?.journeys ?? []).map(({ id, title, pages: ids }): ChapterJourney => ({
    id,
    title,
    chapters: ids.map((page) => onboarding.find((chapter) => chapter.page.id === page)!),
  }))
  return { home, documents, attached, onboarding, journeys, modules, pages, clientEntries }
}

/** Every published document, in catalog order: project documents, then documents attached to modules. */
export function allDocuments(catalog: GuideCatalog): readonly GuideDocument[] {
  const all: GuideDocument[] = []
  const visit = (documents: readonly GuideDocument[]) => {
    for (const document of documents) {
      all.push(document)
      visit(document.children)
    }
  }
  visit(catalog.documents)
  visit(catalog.attached)
  return all
}

export function documentByFile(catalog: GuideCatalog, file: string): GuideDocument | undefined {
  return allDocuments(catalog).find((document) => document.file === file)
}

export function findGuide(catalog: GuideCatalog, url: string): GuideDocument | undefined {
  if (catalog.home.url === url) return catalog.home
  const search = (documents: readonly GuideDocument[]): GuideDocument | undefined => {
    for (const document of documents) {
      if (document.url === url) return document
      const found = search(document.children)
      if (found) return found
    }
    return undefined
  }
  return search(catalog.documents) ?? search(catalog.attached)
}
