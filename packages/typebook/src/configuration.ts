/**
 * Configuration in the documentation reader.
 *
 * @packageDocumentation
 * @title Configuration
 * @category Implementation API
 */
import path from 'node:path/posix'
import type { SourceTree } from './sources.ts'
import type { Reads } from './answers.ts'
import type { OrientationPattern } from './orientation.ts'
import { firstHeading, splitFrontmatter } from './frontmatter.ts'
import { isSourcePath } from './source-paths.ts'
import { filePattern } from './file-patterns.ts'

/** The authored documentation settings, read from the project's own configuration files. */
export interface DocumentationConfiguration {
  readonly name: string
  readonly tsconfig: string
  /** The documented package: examples and checked examples import it by name, and read it from its sources. */
  readonly packageRoot: string
  readonly entries: readonly { readonly module: string; readonly file: string }[]
  readonly readme: string
  readonly projectDocuments: readonly string[]
  readonly categories: string | undefined
  /** Published URLs that name a declaration (`Module.name`); they lead to its home. */
  readonly referenceAliases: Readonly<Record<string, string>>
  readonly logo: { readonly light: string; readonly dark: string; readonly width: number; readonly height: number } | undefined
  readonly favicon: string | undefined
  /** The Getting started chapters, when the project authors them. */
  readonly onboarding: OnboardingConfiguration | undefined
  /** Repository directories that are the source of a documentation section, and where that section is read. */
  readonly documentationRoots: readonly DocumentationRoot[]
  /** `owner/name` on GitHub, where Files links each file at the sources' revision. */
  readonly githubRepository: string | undefined
  /** The orientation patterns declarations take roles in (orientation.ts), by pattern key. */
  readonly orientationPatterns: Readonly<Record<string, OrientationPattern>>
}

/**
 * A directory whose Files page leads to the documentation it is the source of,
 * as the original's `documentationRoots`: a published `document` (by its file) or
 * a `page` of the reader's own (the API reference, Getting started, a module).
 */
export interface DocumentationRoot {
  /** Relative to the repository. */
  readonly path: string
  readonly section: 'getting-started' | 'api'
  readonly label: string
  readonly page: string | undefined
  readonly document: string | undefined
}

export interface OnboardingConfiguration {
  /** The directory holding the chapters (`<id>.md`), their media and media manifest. */
  readonly root: string
  readonly pages: readonly OnboardingPage[]
  /**
   * The journeys Getting started offers. Every page belongs to exactly one. A
   * project that declares none has one journey holding all of its pages.
   */
  readonly journeys: readonly OnboardingJourney[]
  /** The label of the link that ends a journey's last chapter, back to the API reference. */
  readonly returnLabel: string
}

/**
 * One sequence of chapters a reader follows from its first page, with the pages
 * those chapters link to. Its chapter list and its Previous and Continue links
 * stay within it.
 */
export interface OnboardingJourney {
  /** Names the journey in configuration and markup; stable when its title or pages change. */
  readonly id: string
  readonly title: string
  /** Page ids in reading order. The first is where choosing the journey leads. */
  readonly pages: readonly string[]
}

/** The journey a project has when it declares none. */
const soleJourney = { id: 'getting-started', title: 'Getting started' }

export interface OnboardingPage {
  readonly id: string
  readonly title: string
  /** The chapter's eyebrow: "01", or a word such as "Reference". */
  readonly step: string | undefined
  /** Whether the page is a chapter in the sequence, rather than a page chapters link to. */
  readonly navigation: boolean
  /** A module whose default export writes the page's Markdown, instead of `<id>.md`. */
  readonly generator: string | undefined
}

/** Settings used to assemble page configuration. File inclusion is read separately by `additionalFileMatcher`. */
interface ReaderSettings {
  readonly name?: string
  readonly packageRoot?: string
  readonly typedoc?: string
  readonly apiCategories?: string
  readonly referenceAliases?: Readonly<Record<string, string>>
  readonly onboarding?: string
  readonly documentationRoots?: readonly {
    readonly path: string
    readonly section: string
    readonly label?: string
    readonly page?: string
    readonly document?: string
  }[]
  readonly orientationPatterns?: Readonly<Record<string, OrientationPattern>>
  readonly githubRepository?: string
  readonly branding?: {
    readonly logo?: { readonly light: string; readonly dark: string; readonly width: number; readonly height: number }
    readonly favicon?: { readonly svg?: string }
  }
}

interface ApiSettings {
  readonly tsconfig?: string
  readonly entryPoints?: readonly string[]
  readonly readme?: string
  readonly projectDocuments?: readonly string[]
}

export const settingsFile = 'documentation/typebook.json'

/** A selected settings file is always relative to the documented project. */
export function settingsPath(file: string): string {
  const normalized = path.posix.normalize(file.replaceAll('\\', '/'))
  if (!file || path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('\0'))
    throw new Error(`--config names a file within the project root; got ${JSON.stringify(file)}`)
  return normalized
}

/**
 * Match the additional files selected by `files.include`. Missing settings add
 * nothing. This reads only the optional settings file, without loading API or
 * onboarding configuration.
 *
 * The tree observes settings edits, but inventory consumers depend on the
 * selected membership, not these bytes. Unlike `readConfiguration`, this takes
 * no caller `Reads`: an edit selecting the same files must leave their cached
 * answers reusable.
 */
export function additionalFileMatcher(tree: SourceTree): (file: string) => boolean {
  const file = tree.settingsFile ?? settingsFile
  const text = tree.read(file).text
  if (text === undefined && tree.settingsFile !== undefined) throw new Error(`The selected configuration ${file} does not exist`)
  if (text === undefined) return () => false
  const settings = parseJson<unknown>(text, file)
  if (!isRecord(settings)) throw new Error(`${file}: settings must be a JSON object`)
  const matchers = includeMatchers(settings['files'], file)
  return (file) => matchers.some((matches) => matches(file))
}

function includeMatchers(files: unknown, settingsFile: string): readonly ((file: string) => boolean)[] {
  const example = '"**/LICENSE.private"'
  const invalid = (message: string) => new Error(`${settingsFile}: ${message}`)
  if (files === undefined) return []
  if (!isRecord(files)) throw invalid(`files is an object, as { "include": [${example}] }; got ${JSON.stringify(files)}`)
  // Silently accepting `exclude` would leave an author believing files were withheld.
  const unknown = Object.keys(files).find((key) => key !== 'include')
  if (unknown !== undefined) throw invalid(`files.${unknown} is not a setting. files has only include, which adds files to the ones published by default`)
  const include = files['include']
  if (include === undefined) return []
  if (!Array.isArray(include)) throw invalid(`files.include is a list of path patterns, as [${example}]; got ${JSON.stringify(include)}`)
  return include.map((pattern: unknown, index) => {
    const matches = typeof pattern === 'string' ? filePattern(pattern) : undefined
    if (!matches)
      throw invalid(
        `files.include[${index}] is a path pattern from the project root, as ${example}: names separated by /, with no empty, . or .. name, backslash or NUL; got ${JSON.stringify(pattern)}`,
      )
    return matches
  })
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readConfiguration(tree: SourceTree, reads: Reads): DocumentationConfiguration {
  const file = tree.settingsFile ?? settingsFile
  const settings = readJson<ReaderSettings>(tree, reads, file)
  const base = path.dirname(file)
  const apiFile = path.join(base, settings.typedoc ?? 'typedoc.json')
  const api = readJson<ApiSettings>(tree, reads, apiFile)
  const apiBase = path.dirname(apiFile)
  const inBase = (file: string) => path.join(apiBase, file)
  const logo = settings.branding?.logo
  return {
    name: settings.name ?? 'Documentation',
    tsconfig: inBase(api.tsconfig ?? 'tsconfig.json'),
    packageRoot: settings.packageRoot !== undefined ? path.normalize(path.join(base, settings.packageRoot)) : '.',
    entries: (api.entryPoints ?? []).map((entry) => ({
      module: path.basename(entry, path.extname(entry)),
      file: inBase(entry),
    })),
    readme: inBase(api.readme ?? 'README.md'),
    projectDocuments: (api.projectDocuments ?? []).map(inBase),
    categories: settings.apiCategories ? path.join(base, settings.apiCategories) : undefined,
    referenceAliases: settings.referenceAliases ?? {},
    logo: logo && { ...logo, light: path.join(base, logo.light), dark: path.join(base, logo.dark) },
    favicon: settings.branding?.favicon?.svg && path.join(base, settings.branding.favicon.svg),
    onboarding: settings.onboarding ? readOnboarding(tree, reads, base, settings) : undefined,
    documentationRoots: (settings.documentationRoots ?? []).flatMap((root): DocumentationRoot[] =>
      root.section === 'getting-started' || root.section === 'api'
        ? [{
            path: path.normalize(root.path),
            section: root.section,
            label: root.label ?? (root.section === 'api' ? 'API reference' : 'Getting started'),
            page: root.page,
            document: root.document && path.normalize(root.document),
          }]
        : [],
    ),
    orientationPatterns: settings.orientationPatterns ?? {},
    githubRepository: settings.githubRepository,
  }
}

/** A chapter as a chapter catalog declares it. Only `id` is required. */
export interface ChapterSettings {
  /** The chapter's Markdown file under the Getting started root, without `.md`; it may be in a directory. */
  readonly id: string
  /** The navigation label. Without one, the file's opening `# Heading`. */
  readonly title?: string
  readonly step?: string
  readonly navigation?: boolean
  readonly generator?: string | null
}

export interface OnboardingSettings {
  readonly pages?: readonly ChapterSettings[]
  readonly journeys?: readonly {
    readonly id: string
    readonly title: string
    /** Ids of `pages` declared above, in reading order. */
    readonly pages?: readonly string[]
    /** The journey's own chapters, in reading order: an id, or a chapter with its settings. */
    readonly chapters?: readonly (string | ChapterSettings)[]
  }[]
  readonly returnLabel?: string
}

function readOnboarding(tree: SourceTree, reads: Reads, base: string, settings: ReaderSettings): OnboardingConfiguration {
  const file = path.join(base, settings.onboarding!)
  const authored = readJson<OnboardingSettings>(tree, reads, file)
  const root = path.normalize(settings.documentationRoots?.find((entry) => entry.section === 'getting-started')?.path ?? 'onboarding')
  const catalog = chapterCatalog(authored, tree.relative(file))
  return {
    root,
    returnLabel: authored.returnLabel ?? 'API reference',
    pages: catalog.pages.map((page) => ({
      id: page.id,
      title: page.title ?? chapterTitle(tree, reads, root, page, tree.relative(file)),
      step: page.step || undefined,
      navigation: page.navigation ?? true,
      generator: page.generator ? path.join(path.dirname(file), page.generator) : undefined,
    })),
    journeys: catalog.journeys,
  }
}

/**
 * A chapter's title when its catalog states none: the heading its Markdown opens
 * with, read as an input, so renaming the chapter renames it in navigation. A
 * generated chapter has no Markdown to read until it is generated.
 */
function chapterTitle(tree: SourceTree, reads: Reads, root: string, page: ChapterSettings, catalog: string): string {
  if (page.generator) throw new Error(`${catalog}: generated chapter ${page.id} needs a title`)
  const file = path.join(root, `${page.id}.md`)
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  const text = tree.read(file).text
  // A chapter without its file, or without a heading yet, is still listed, by its id.
  return (text === undefined ? undefined : firstHeading(splitFrontmatter(text, file).body)) ?? page.id
}

/**
 * The chapters a catalog declares and the journeys that order them. Chapters are
 * declared in `pages`, which journeys then name, or by a journey itself in its
 * `chapters`; either way every chapter belongs to exactly one journey, since it
 * has one chapter list to appear in. A catalog without journeys has one, holding
 * all of its pages. A journey's own chapters are numbered in order, counting on
 * from any number one of them states.
 */
export function chapterCatalog(authored: OnboardingSettings, file: string): { readonly pages: readonly ChapterSettings[]; readonly journeys: readonly OnboardingJourney[] } {
  const invalid = (message: string) => new Error(`${file}: ${message}`)
  const pages: ChapterSettings[] = []
  const declare = (page: ChapterSettings) => {
    if (typeof page.id !== 'string' || !isSourcePath(page.id) || page.id.endsWith('.md'))
      throw invalid(`a chapter's id is its Markdown file's path without .md, as contribute/tests; got ${JSON.stringify(page.id)}`)
    if (pages.some((declared) => declared.id === page.id)) throw invalid(`chapter ${page.id} is declared twice`)
    pages.push(page)
  }
  for (const page of authored.pages ?? []) declare(page)
  const listed = pages.map((page) => page.id)
  if (authored.journeys === undefined) return { pages, journeys: [{ ...soleJourney, pages: listed }] }
  const placed = new Map<string, string>()
  const journeys = new Set<string>()
  const result: OnboardingJourney[] = []
  for (const journey of authored.journeys) {
    if (!journey.id || !journey.title) throw invalid('each journey needs an id and a title')
    if (journeys.has(journey.id)) throw invalid(`journey ${journey.id} is declared twice`)
    journeys.add(journey.id)
    if (journey.pages && journey.chapters) throw invalid(`journey ${journey.id} lists both pages and chapters`)
    // Chapters count 01, 02, … in order. A stated number is where the count goes on
    // from, in its own width; a stated word, as "Overview", takes no number.
    let count = 0
    let width = 2
    const own = (journey.chapters ?? []).map((chapter) => {
      const page = typeof chapter === 'string' ? { id: chapter } : chapter
      if (page.step !== undefined && /^\d+$/.test(page.step)) {
        count = Number(page.step)
        width = page.step.length
      }
      const counted = page.step === undefined && (page.navigation ?? true)
      declare(counted ? { ...page, step: String(++count).padStart(width, '0') } : page)
      return page.id
    })
    const ids = journey.chapters ? own : (journey.pages ?? [])
    if (ids.length === 0) throw invalid(`journey ${journey.id} has no pages`)
    for (const page of ids) {
      if (!journey.chapters && !listed.includes(page)) throw invalid(`journey ${journey.id} names ${page}, which is not a page`)
      const other = placed.get(page)
      if (other !== undefined) throw invalid(`page ${page} is in journeys ${other} and ${journey.id}`)
      placed.set(page, journey.id)
    }
    result.push({ id: journey.id, title: journey.title, pages: [...ids] })
  }
  const unplaced = listed.filter((id) => !placed.has(id))
  if (unplaced.length > 0) throw invalid(`${unplaced.join(', ')} ${unplaced.length === 1 ? 'is' : 'are'} in no journey`)
  return { pages, journeys: result }
}

/** The journeys of a chapter catalog (`chapterCatalog`). */
export function onboardingJourneys(authored: OnboardingSettings, file: string): readonly OnboardingJourney[] {
  return chapterCatalog(authored, file).journeys
}

export function readJson<T>(tree: SourceTree, reads: Reads, file: string): T {
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  return parseJson<T>(tree.text(file), tree.relative(file))
}

function parseJson<T>(text: string, file: string): T {
  try {
    return JSON.parse(text) as T
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${file} is not valid JSON: ${error.message}`)
    throw error
  }
}

export function readText(tree: SourceTree, reads: Reads, file: string): string {
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  return tree.text(file)
}
