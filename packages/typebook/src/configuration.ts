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
import { firstHeading, pageLayouts, splitFrontmatter, type PageLayout } from './frontmatter.ts'
import { clientEntryRoute, isClientScriptSource, isClientStylesheetSource, isTypeScriptClientSource } from './client-bundler.ts'
import { sectionIcons } from './icons.ts'
import { isSourcePath } from './source-paths.ts'
import { filePattern } from './file-patterns.ts'
import { isExternalUrl, normalizePermalink, normalizeSectionHref, pagePaths, resolveAssetRoute, splitFragment } from './urls.ts'

export type SectionIcon = keyof typeof sectionIcons

/** One top-level section link in the site header navigation. */
export interface NavSection {
  readonly id: string
  readonly label: string
  /** Site-relative route (e.g. `manifesto/index.html`) or absolute `http(s):` URL. */
  readonly href: string
  readonly icon?: SectionIcon | undefined
  /** Site-relative URL prefixes that activate this section; defaults to the href's directory. */
  readonly match?: readonly string[] | undefined
}

/** The default three-section Typebook header navigation when `sections` is omitted. */
export const defaultNavSections: readonly NavSection[] = [
  { id: 'getting-started', label: 'Getting started', href: pagePaths.gettingStarted, icon: 'guide' },
  { id: 'api', label: 'API reference', href: pagePaths.home, icon: 'api' },
  { id: 'files', label: 'Files', href: pagePaths.files, icon: 'source' },
]

/** A static directory copied verbatim into the built site without Typebook shell chrome. */
export interface PassthroughDirectory {
  /** Source directory relative to the project root. */
  readonly from: string
  /** Destination directory prefix inside the built site (no leading or trailing slash). */
  readonly to: string
}

/** One documented API entry point and its published module slug. */
export interface EntryConfiguration {
  /** Published module slug (e.g. `index`, `color`, `layout/more`). */
  readonly module: string
  /** Source file path relative to the project root. */
  readonly file: string
  /** Optional fallback module title when the source has no `@title` tag. */
  readonly title?: string | undefined
  /** Optional `owner/name` GitHub repository override for this package/module. */
  readonly githubRepository?: string | undefined
}

/** Entry point syntax accepted in `typedoc.json` `entryPoints` and `typebook.json` `entries`. */
export type AuthoredEntry =
  | string
  | {
      readonly module: string
      readonly file: string
      readonly title?: string
      readonly githubRepository?: string
    }

/** A custom HTML or Markdown page registered in `typebook.json` `pages`. */
export interface PageConfiguration {
  /** Canonical site-relative HTML route (e.g. `index.html`, `demo/index.html`). */
  readonly route: string
  /** Project-relative `.html` or `.md` source file. */
  readonly source: string
  /** Layout mode; defaults to `'stage'` for `.html` sources and `'reader'` for `.md`. */
  readonly layout: PageLayout
  readonly title?: string | undefined
  readonly documentTitle?: string | undefined
  readonly description?: string | undefined
  readonly canonical?: string | undefined
  readonly section?: string | undefined
  readonly scripts: readonly string[]
  readonly stylesheets: readonly string[]
  /** Resolved module route, `null` to suppress site default, or `undefined` to inherit. */
  readonly environmentControl?: string | null | undefined
  /** Whether to inherit site-wide `scripts` and `stylesheets`; defaults to `true` (always `false` for `chromeless`). */
  readonly inheritAssets: boolean
}

/** Client asset bundling options in `typebook.json` `client`. */
export interface ClientConfiguration {
  /** Enable esbuild ESM code splitting across client entrypoints during `buildSite`. */
  readonly splitting: boolean
}

/** The authored documentation settings, read from the project's own configuration files. */
export interface DocumentationConfiguration {
  readonly name: string
  readonly tsconfig: string
  /** The documented package: examples and checked examples import it by name, and read it from its sources. */
  readonly packageRoot: string
  readonly entries: readonly EntryConfiguration[]
  readonly readme: string
  /** Published route of the API reference overview (`index.html`, or `api/index.html` when `pages` claims `/`). */
  readonly apiHome: string
  readonly projectDocuments: readonly string[]
  readonly categories: string | undefined
  /** Published URLs that name a declaration (`Module.name`); they lead to its home. */
  readonly referenceAliases: Readonly<Record<string, string>>
  readonly logo: { readonly light: string; readonly dark: string; readonly width: number; readonly height: number } | undefined
  readonly favicon: string | undefined
  /** Top-level masthead navigation sections; defaults to Getting started, API reference, and Files. */
  readonly sections: readonly NavSection[]
  /** Site-wide ES module scripts resolved to subpath-safe site routes (or external URLs). */
  readonly scripts: readonly string[]
  /** Site-wide stylesheets resolved to subpath-safe site routes (or external URLs). */
  readonly stylesheets: readonly string[]
  /** Optional site-wide environment popover extension module route. */
  readonly environmentControl: string | undefined
  /** Static directories copied verbatim into the built site with zero Typebook interference. */
  readonly passthrough: readonly PassthroughDirectory[]
  /** Custom HTML and Markdown pages declared in `typebook.json` `pages`. */
  readonly pages: readonly PageConfiguration[]
  /** Client asset bundling settings. */
  readonly client: ClientConfiguration
  /** Map from `_client/...` entry route to project-relative source file. */
  readonly clientEntries: Readonly<Record<string, string>>
  /** The Getting started chapters, when the project authors them. */
  readonly onboarding: OnboardingConfiguration | undefined
  /** Repository directories that are the source of a documentation section, and where that section is read. */
  readonly documentationRoots: readonly DocumentationRoot[]
  /** `owner/name` on GitHub, where Files links each file at the sources' revision. */
  readonly githubRepository: string | undefined
  /** Path-prefix overrides mapping a repository directory prefix to `owner/name` on GitHub. */
  readonly githubRepositories: Readonly<Record<string, string>>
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
  readonly section: string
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
  readonly entries?: readonly AuthoredEntry[]
  readonly apiCategories?: string
  readonly referenceAliases?: Readonly<Record<string, string>>
  readonly onboarding?: string
  readonly sections?: readonly {
    readonly id?: unknown
    readonly label?: unknown
    readonly href?: unknown
    readonly icon?: unknown
    readonly match?: unknown
  }[]
  readonly scripts?: unknown
  readonly stylesheets?: unknown
  readonly environmentControl?: unknown
  readonly passthrough?: readonly {
    readonly from?: unknown
    readonly to?: unknown
  }[]
  readonly pages?: unknown
  readonly client?: unknown
  readonly documentationRoots?: readonly {
    readonly path: string
    readonly section: string
    readonly label?: string
    readonly page?: string
    readonly document?: string
  }[]
  readonly orientationPatterns?: Readonly<Record<string, OrientationPattern>>
  readonly githubRepository?: string
  readonly githubRepositories?: unknown
  readonly branding?: {
    readonly logo?: { readonly light: string; readonly dark: string; readonly width: number; readonly height: number }
    readonly favicon?: { readonly svg?: string }
  }
}

interface ApiSettings {
  readonly tsconfig?: string
  readonly entryPoints?: readonly AuthoredEntry[]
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
  const inBase = (entry: string) => path.join(apiBase, entry)
  const logo = settings.branding?.logo
  const passthrough = readPassthrough(settings.passthrough, file)
  const passthroughPrefixes = passthrough.map((entry) => entry.to)
  const clientEntries: Record<string, string> = {}
  const client = readClientConfiguration(settings.client, file)
  const pages = readPages(settings.pages, base, passthroughPrefixes, clientEntries, file)
  const apiHome = pages.some((page) => page.route === pagePaths.home) ? pagePaths.apiHome : pagePaths.home
  const sections = readSections(settings.sections, file, apiHome)
  const sectionLabels = new Map(sections.map((section) => [section.id, section.label]))
  const scripts = readAssetList(settings.scripts, base, passthroughPrefixes, `${file}: scripts`, { clientEntries, bundleMode: 'ts-only', kind: 'script' })
  const stylesheets = readAssetList(settings.stylesheets, base, passthroughPrefixes, `${file}: stylesheets`, { clientEntries, bundleMode: 'none', kind: 'stylesheet' })
  const environmentControl = readEnvironmentControl(settings.environmentControl, base, passthroughPrefixes, file, clientEntries, 'ts-only')
  const entries = settings.entries !== undefined
    ? readEntries(settings.entries, base, `${file}: entries`)
    : readEntries(api.entryPoints ?? [], apiBase, `${apiFile}: entryPoints`)
  const githubRepositories = readGithubRepositories(settings.githubRepositories, file)
  return {
    name: settings.name ?? 'Documentation',
    tsconfig: inBase(api.tsconfig ?? 'tsconfig.json'),
    packageRoot: settings.packageRoot !== undefined ? path.normalize(path.join(base, settings.packageRoot)) : '.',
    entries,
    readme: inBase(api.readme ?? 'README.md'),
    apiHome,
    projectDocuments: (api.projectDocuments ?? []).map(inBase),
    categories: settings.apiCategories ? path.join(base, settings.apiCategories) : undefined,
    referenceAliases: settings.referenceAliases ?? {},
    logo: logo && { ...logo, light: path.join(base, logo.light), dark: path.join(base, logo.dark) },
    favicon: settings.branding?.favicon?.svg && path.join(base, settings.branding.favicon.svg),
    sections,
    scripts,
    stylesheets,
    environmentControl,
    passthrough,
    pages,
    client,
    clientEntries,
    onboarding: settings.onboarding ? readOnboarding(tree, reads, base, settings) : undefined,
    documentationRoots: (settings.documentationRoots ?? []).flatMap((root): DocumentationRoot[] =>
      typeof root.section === 'string' && root.section.trim()
        ? [{
            path: path.normalize(root.path),
            section: root.section,
            label: root.label ?? sectionLabels.get(root.section) ?? (root.section === 'api' ? 'API reference' : root.section === 'getting-started' ? 'Getting started' : root.section),
            page: root.page,
            document: root.document && path.normalize(root.document),
          }]
        : [],
    ),
    orientationPatterns: settings.orientationPatterns ?? {},
    githubRepository: settings.githubRepository,
    githubRepositories,
  }
}

/** Resolves which configured navigation section matches `url` by exact href or longest prefix. */
export function matchSection(sections: readonly NavSection[], url: string): string | undefined {
  let bestId: string | undefined
  let bestScore = -1
  for (const section of sections) {
    if (isExternalUrl(section.href)) continue
    const [hrefPath] = splitFragment(section.href)
    if (hrefPath === url) {
      const score = url.length + 10_000
      if (score > bestScore) {
        bestId = section.id
        bestScore = score
      }
    }
    const prefixes = section.match ?? defaultSectionPrefixes(hrefPath)
    for (const rawPrefix of prefixes) {
      const prefix = rawPrefix.replace(/^\/+/, '')
      if (!prefix) continue
      const matches = prefix.endsWith('/')
        ? url.startsWith(prefix)
        : url === prefix || url.startsWith(`${prefix}/`)
      if (matches && prefix.length > bestScore) {
        bestId = section.id
        bestScore = prefix.length
      }
    }
  }
  return bestId
}

function defaultSectionPrefixes(hrefPath: string): readonly string[] {
  const dir = path.dirname(hrefPath)
  return dir === '.' ? [] : [`${dir}/`]
}

export interface GithubTarget {
  readonly repository: string
  /** Optional prefix stripped when mapping into a submodule repository. */
  readonly prefix?: string
  /** Path relative to the resolved repository root. */
  readonly path: string
}

/**
 * Resolves the GitHub `owner/name` repository and repository-relative path for
 * `file` (and optionally an API `moduleName`), checking explicit
 * `entry.githubRepository` / longest prefix in `githubRepositories`, and
 * falling back to site-wide `githubRepository`.
 */
export function resolveGithubTarget(
  configuration: Pick<DocumentationConfiguration, 'entries' | 'githubRepository' | 'githubRepositories'>,
  file: string,
  moduleName?: string,
): GithubTarget | undefined {
  const normalized = file.replace(/^\/+/, '').replace(/\/+$/, '')
  let bestScore = -1
  let bestRepo: string | undefined
  let bestPrefix: string | undefined
  for (const [prefix, repo] of Object.entries(configuration.githubRepositories)) {
    if ((normalized === prefix || normalized.startsWith(`${prefix}/`)) && prefix.length > bestScore) {
      bestScore = prefix.length
      bestRepo = repo
      bestPrefix = prefix
    }
  }
  for (const entry of configuration.entries) {
    if (!entry.githubRepository) continue
    if (normalized === entry.file) {
      return {
        repository: entry.githubRepository,
        ...(bestPrefix && bestRepo === entry.githubRepository ? { prefix: bestPrefix } : {}),
        path: bestPrefix && bestRepo === entry.githubRepository ? stripPrefix(normalized, bestPrefix) : normalized,
      }
    }
    const dir = path.dirname(entry.file)
    if (dir !== '.' && (normalized === dir || normalized.startsWith(`${dir}/`)) && dir.length > bestScore) {
      bestScore = dir.length
      bestRepo = entry.githubRepository
      bestPrefix = undefined
    }
  }
  if (bestRepo !== undefined) {
    return {
      repository: bestRepo,
      ...(bestPrefix ? { prefix: bestPrefix } : {}),
      path: bestPrefix ? stripPrefix(normalized, bestPrefix) : normalized,
    }
  }
  if (moduleName !== undefined) {
    const byModule = configuration.entries.find((entry) => entry.module === moduleName)?.githubRepository
    if (byModule !== undefined) return { repository: byModule, path: normalized }
  }
  return configuration.githubRepository ? { repository: configuration.githubRepository, path: normalized } : undefined
}

function stripPrefix(file: string, prefix: string): string {
  if (file === prefix) return ''
  return file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file
}

export function resolveGithubRepository(
  configuration: Pick<DocumentationConfiguration, 'entries' | 'githubRepository' | 'githubRepositories'>,
  file: string,
  moduleName?: string,
): string | undefined {
  return resolveGithubTarget(configuration, file, moduleName)?.repository
}

const reservedPassthroughTargets = new Set(['_reader', '_media', '_capture', '_client'])

function readSections(raw: ReaderSettings['sections'], file: string, apiHome: string = pagePaths.home): readonly NavSection[] {
  if (raw === undefined) {
    if (apiHome === pagePaths.home) return defaultNavSections
    return [
      { id: 'getting-started', label: 'Getting started', href: pagePaths.gettingStarted, icon: 'guide' },
      {
        id: 'api',
        label: 'API reference',
        href: apiHome,
        icon: 'api',
        match: ['api/', 'modules/', 'functions/', 'classes/', 'interfaces/', 'types/', 'enums/', 'variables/'],
      },
      { id: 'files', label: 'Files', href: pagePaths.files, icon: 'source' },
    ]
  }
  if (!Array.isArray(raw)) throw new Error(`${file}: sections must be an array`)
  const ids = new Set<string>()
  return raw.map((item, index) => {
    const labelPrefix = `${file}: sections[${index}]`
    if (!isRecord(item)) throw new Error(`${labelPrefix} must be an object`)
    if (typeof item['id'] !== 'string' || !item['id'].trim()) throw new Error(`${labelPrefix}.id must be a non-empty string`)
    if (typeof item['label'] !== 'string' || !item['label'].trim()) throw new Error(`${labelPrefix}.label must be a non-empty string`)
    if (typeof item['href'] !== 'string' || !item['href'].trim()) throw new Error(`${labelPrefix}.href must be a non-empty string`)
    const id = item['id'].trim()
    if (ids.has(id)) throw new Error(`${file}: duplicate section id ${JSON.stringify(id)}`)
    ids.add(id)
    let icon: SectionIcon | undefined
    if (item['icon'] !== undefined) {
      if (typeof item['icon'] !== 'string' || !(item['icon'] in sectionIcons))
        throw new Error(`${labelPrefix}.icon must be one of ${Object.keys(sectionIcons).join(', ')}; got ${JSON.stringify(item['icon'])}`)
      icon = item['icon'] as SectionIcon
    }
    let match: readonly string[] | undefined
    if (item['match'] !== undefined) {
      if (!Array.isArray(item['match']) || item['match'].some((prefix) => typeof prefix !== 'string' || !prefix.trim()))
        throw new Error(`${labelPrefix}.match must be an array of non-empty URL prefixes`)
      match = (item['match'] as string[]).map((prefix, matchIndex) => {
        const cleaned = prefix.trim().replace(/^\/+/, '')
        const candidate = cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned
        if (!isSourcePath(candidate))
          throw new Error(`${labelPrefix}.match[${matchIndex}] must be a site-relative URL prefix without "." or ".."; got ${JSON.stringify(prefix)}`)
        return cleaned
      })
    }
    return {
      id,
      label: item['label'].trim(),
      href: normalizeSectionHref(item['href'], `${labelPrefix}.href`),
      ...(icon !== undefined ? { icon } : {}),
      ...(match !== undefined ? { match } : {}),
    }
  })
}

function readPassthrough(raw: ReaderSettings['passthrough'], file: string): readonly PassthroughDirectory[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`${file}: passthrough must be an array of { from, to } objects`)
  const targets: string[] = []
  return raw.map((item, index) => {
    const labelPrefix = `${file}: passthrough[${index}]`
    if (!isRecord(item)) throw new Error(`${labelPrefix} must be an object with "from" and "to" strings`)
    if (typeof item['from'] !== 'string' || !item['from'].trim()) throw new Error(`${labelPrefix}.from must be a non-empty directory path`)
    if (typeof item['to'] !== 'string' || !item['to'].trim()) throw new Error(`${labelPrefix}.to must be a non-empty output directory path`)
    const from = item['from'].trim().replace(/\/+$/, '')
    const to = item['to'].trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (!isSourcePath(from)) throw new Error(`${labelPrefix}.from must be a project-relative path without "." or ".."; got ${JSON.stringify(item['from'])}`)
    if (!isSourcePath(to)) throw new Error(`${labelPrefix}.to must be a site-relative path without "." or ".."; got ${JSON.stringify(item['to'])}`)
    if (reservedPassthroughTargets.has(to.split('/')[0]!))
      throw new Error(`${labelPrefix}.to cannot target reserved prefix ${to.split('/')[0]}/`)
    for (const existing of targets) {
      if (existing === to || existing.startsWith(`${to}/`) || to.startsWith(`${existing}/`))
        throw new Error(`${file}: passthrough target ${JSON.stringify(to)} overlaps with ${JSON.stringify(existing)}`)
    }
    targets.push(to)
    return { from, to }
  })
}

function readClientConfiguration(raw: unknown, file: string): ClientConfiguration {
  if (raw === undefined) return { splitting: false }
  if (!isRecord(raw)) throw new Error(`${file}: client must be an object`)
  const unknown = Object.keys(raw).find((key) => key !== 'splitting')
  if (unknown !== undefined) throw new Error(`${file}: client.${unknown} is not a known setting`)
  const splitting = raw['splitting']
  if (splitting !== undefined && typeof splitting !== 'boolean')
    throw new Error(`${file}: client.splitting must be a boolean`)
  return { splitting: splitting ?? false }
}

function readPages(
  raw: unknown,
  fromDirectory: string,
  passthroughPrefixes: readonly string[],
  clientEntries: Record<string, string>,
  file: string,
): readonly PageConfiguration[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`${file}: pages must be an array`)
  const seenRoutes = new Set<string>()
  return raw.map((item, index): PageConfiguration => {
    const label = `${file}: pages[${index}]`
    if (!isRecord(item)) throw new Error(`${label} must be an object`)
    if (typeof item['route'] !== 'string' || !item['route'].trim())
      throw new Error(`${label}.route must be a non-empty string`)
    const route = normalizePermalink(item['route'], `${label}.route`)
    if (route.startsWith('files/') || route.startsWith('getting-started/'))
      throw new Error(`${label}.route cannot use reserved prefix ${route.split('/')[0]}/`)
    const passthrough = passthroughPrefixes.find((prefix) => route === prefix || route.startsWith(`${prefix}/`))
    if (passthrough)
      throw new Error(`${label}.route ${JSON.stringify(route)} collides with passthrough directory ${JSON.stringify(passthrough)}`)
    if (seenRoutes.has(route))
      throw new Error(`${file}: duplicate page route ${JSON.stringify(route)} in pages`)
    seenRoutes.add(route)

    if (typeof item['source'] !== 'string' || !item['source'].trim())
      throw new Error(`${label}.source must be a non-empty project-relative .html or .md path`)
    const rawSource = item['source'].trim()
    const source = rawSource.startsWith('./') || rawSource.startsWith('../')
      ? path.normalize(path.join(fromDirectory, rawSource))
      : path.normalize(rawSource)
    if (!isSourcePath(source) || (!source.endsWith('.html') && !source.endsWith('.md')))
      throw new Error(`${label}.source must be a project-relative .html or .md file path; got ${JSON.stringify(item['source'])}`)

    let layout: PageLayout = source.endsWith('.html') ? 'stage' : 'reader'
    if (item['layout'] !== undefined) {
      if (typeof item['layout'] !== 'string' || !(pageLayouts as readonly string[]).includes(item['layout']))
        throw new Error(`${label}.layout must be one of ${pageLayouts.join(', ')}; got ${JSON.stringify(item['layout'])}`)
      layout = item['layout'] as PageLayout
    }

    const optionalString = (key: string): string | undefined => {
      const value = item[key]
      if (value === undefined) return undefined
      if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}.${key} must be a non-empty string`)
      return value.trim()
    }
    const title = optionalString('title')
    const documentTitle = optionalString('documentTitle')
    const description = optionalString('description')
    const canonical = optionalString('canonical')
    const section = optionalString('section')

    const scripts = readAssetList(item['scripts'], fromDirectory, passthroughPrefixes, `${label}.scripts`, {
      clientEntries,
      bundleMode: 'all',
      kind: 'script',
    })
    const stylesheets = readAssetList(item['stylesheets'], fromDirectory, passthroughPrefixes, `${label}.stylesheets`, {
      clientEntries,
      bundleMode: 'all',
      kind: 'stylesheet',
    })

    let environmentControl: string | null | undefined
    if (Object.hasOwn(item, 'environmentControl')) {
      const rawEnv = item['environmentControl']
      if (rawEnv === null || rawEnv === false) environmentControl = null
      else if (rawEnv !== undefined) {
        if (typeof rawEnv !== 'string' || !rawEnv.trim())
          throw new Error(`${label}.environmentControl must be a non-empty string or false`)
        environmentControl = resolveConfiguredAsset(rawEnv, fromDirectory, passthroughPrefixes, `${label}.environmentControl`, {
          clientEntries,
          bundleMode: 'all',
          kind: 'script',
        })
      }
    }

    let inheritAssets = layout !== 'chromeless'
    if (item['inheritAssets'] !== undefined) {
      if (typeof item['inheritAssets'] !== 'boolean')
        throw new Error(`${label}.inheritAssets must be a boolean`)
      inheritAssets = layout === 'chromeless' ? false : item['inheritAssets']
    }

    return {
      route,
      source,
      layout,
      ...(title !== undefined ? { title } : {}),
      ...(documentTitle !== undefined ? { documentTitle } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(canonical !== undefined ? { canonical } : {}),
      ...(section !== undefined ? { section } : {}),
      scripts,
      stylesheets,
      ...(environmentControl !== undefined ? { environmentControl } : {}),
      inheritAssets,
    }
  })
}

interface AssetResolutionOptions {
  readonly clientEntries?: Record<string, string> | undefined
  readonly bundleMode: 'none' | 'ts-only' | 'all'
  readonly kind: 'script' | 'stylesheet'
}

/**
 * Resolves a configured or frontmatter asset route, routing client-bundled
 * entries to `_client/...` and static assets to `_media/...`, passthrough, or
 * external URLs.
 */
export function resolveConfiguredAsset(
  value: string,
  fromDirectory: string,
  passthroughPrefixes: readonly string[],
  label: string,
  options: AssetResolutionOptions,
): string {
  const trimmed = value.trim()
  const resolved = resolveAssetRoute(trimmed, fromDirectory, passthroughPrefixes, label)
  if (
    options.bundleMode === 'none' ||
    isExternalUrl(resolved) ||
    trimmed.startsWith('_media/') ||
    trimmed.startsWith('_reader/') ||
    trimmed.startsWith('_client/') ||
    !resolved.startsWith('_media/')
  ) {
    return resolved
  }
  const sourceFile = resolved.slice('_media/'.length)
  const shouldBundle =
    options.kind === 'stylesheet'
      ? options.bundleMode === 'all' && isClientStylesheetSource(sourceFile)
      : options.bundleMode === 'all'
        ? isClientScriptSource(sourceFile)
        : isTypeScriptClientSource(sourceFile)
  if (!shouldBundle) return resolved
  const route = clientEntryRoute(sourceFile)
  if (options.clientEntries) {
    const existing = options.clientEntries[route]
    if (existing !== undefined && existing !== sourceFile)
      throw new Error(`${label}: client entry route ${route} collides between ${existing} and ${sourceFile}`)
    options.clientEntries[route] = sourceFile
  }
  return route
}

function readAssetList(
  raw: unknown,
  fromDirectory: string,
  passthroughPrefixes: readonly string[],
  label: string,
  options: AssetResolutionOptions = { bundleMode: 'none', kind: 'script' },
): readonly string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== 'string'))
    throw new Error(`${label} must be an array of strings`)
  const resolved = (raw as string[]).map((entry, index) =>
    resolveConfiguredAsset(entry, fromDirectory, passthroughPrefixes, `${label}[${index}]`, options),
  )
  return [...new Set(resolved)]
}

function readEnvironmentControl(
  raw: unknown,
  fromDirectory: string,
  passthroughPrefixes: readonly string[],
  file: string,
  clientEntries?: Record<string, string>,
  bundleMode: 'none' | 'ts-only' | 'all' = 'ts-only',
): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string' || !raw.trim())
    throw new Error(`${file}: environmentControl must be a non-empty string`)
  return resolveConfiguredAsset(raw, fromDirectory, passthroughPrefixes, `${file}: environmentControl`, {
    clientEntries,
    bundleMode,
    kind: 'script',
  })
}

function readEntries(raw: unknown, fromDirectory: string, label: string): readonly EntryConfiguration[] {
  if (!Array.isArray(raw)) throw new Error(`${label} must be an array`)
  const seen = new Map<string, string>()
  return raw.map((item, index): EntryConfiguration => {
    const itemLabel = `${label}[${index}]`
    let entry: EntryConfiguration
    if (typeof item === 'string') {
      if (!item.trim()) throw new Error(`${itemLabel} must be a non-empty file path`)
      const resolvedFile = path.normalize(path.join(fromDirectory, item))
      entry = {
        module: path.basename(item, path.extname(item)),
        file: resolvedFile,
      }
    } else if (isRecord(item)) {
      if (typeof item['module'] !== 'string' || !isSourcePath(item['module'].trim()))
        throw new Error(`${itemLabel}.module must be a clean module slug (e.g. "color" or "layout/more"); got ${JSON.stringify(item['module'])}`)
      if (typeof item['file'] !== 'string' || !item['file'].trim())
        throw new Error(`${itemLabel}.file must be a non-empty file path`)
      if (item['title'] !== undefined && (typeof item['title'] !== 'string' || !item['title'].trim()))
        throw new Error(`${itemLabel}.title must be a non-empty string`)
      if (item['githubRepository'] !== undefined && (typeof item['githubRepository'] !== 'string' || !item['githubRepository'].trim()))
        throw new Error(`${itemLabel}.githubRepository must be a non-empty "owner/name" string`)
      entry = {
        module: item['module'].trim(),
        file: path.normalize(path.join(fromDirectory, item['file'].trim())),
        ...(typeof item['title'] === 'string' ? { title: item['title'].trim() } : {}),
        ...(typeof item['githubRepository'] === 'string' ? { githubRepository: item['githubRepository'].trim() } : {}),
      }
    } else {
      throw new Error(`${itemLabel} must be a file path string or a { module, file } object`)
    }
    const existing = seen.get(entry.module)
    if (existing !== undefined)
      throw new Error(`${label}: duplicate API module ${JSON.stringify(entry.module)} from ${existing} and ${entry.file}; assign distinct { module, file } names`)
    seen.set(entry.module, entry.file)
    return entry
  })
}

function readGithubRepositories(raw: unknown, file: string): Readonly<Record<string, string>> {
  if (raw === undefined) return {}
  if (!isRecord(raw)) throw new Error(`${file}: githubRepositories must be an object mapping path prefixes to "owner/repo" strings`)
  const result: Record<string, string> = {}
  for (const [rawPrefix, repo] of Object.entries(raw)) {
    const prefix = rawPrefix.trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (!isSourcePath(prefix))
      throw new Error(`${file}: githubRepositories prefix must be a project-relative directory without "." or ".."; got ${JSON.stringify(rawPrefix)}`)
    if (typeof repo !== 'string' || !repo.trim())
      throw new Error(`${file}: githubRepositories[${JSON.stringify(rawPrefix)}] must be a non-empty "owner/repo" string`)
    result[prefix] = repo.trim()
  }
  return result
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
