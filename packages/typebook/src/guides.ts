import type { JSDocBindings } from './jsdoc-links.ts'
import { declarationExcerpt, declarationTarget, rangeLines, selectionWords, sourceAddress, type DeclarationLookup } from './declaration-selection.ts'
import MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import type Token from 'markdown-it/lib/token.mjs'
import path from 'node:path/posix'
import type { ApiCatalog, ApiDestination } from './api-index.ts'
import { importedModule, type DocumentImports } from './document-imports.ts'
import type { CodeHighlighter, NameMark } from './highlight.ts'
import { isMediaFile } from './source-files.ts'
import { escapeHtml } from './html.ts'
import { homeHref, type DeclarationHomes } from './homes.ts'
import { actionIcon, sectionIcons, siteIcon, treeIcon } from './icons.ts'
import { figures, type FigureMedia } from './onboarding/figures.ts'
import { documentationComponents, markdownDiff, proseDiff, parseTestCounts, testCountsMarkup, type TestCounts } from './onboarding/documentation-components.ts'
import { isFilePattern, listDirectory, matchingFiles } from './file-patterns.ts'
import { selectJson, type JsonOmission } from './json-selection.ts'
import { fileRow } from './render/shell.ts'
import { sizeAttributes } from './image-size.ts'
import { packageManagerControl, packageManagers, scriptVariants } from './package-manager.ts'
import { identifierRanges } from './identifiers.ts'
import { fingerprint } from './fingerprint.ts'
import { leadingImportLines } from './import-lines.ts'
import { renderReflowLines } from './code-reflow/render.ts'
import { foldImportLines } from './import-fold.ts'
import { codeCallouts, locateCallouts, calloutLines, calloutColumns, type LocatedCallout } from './onboarding/code-callouts.ts'
import { extractRegion, isSourceRegionMarker, regionFileLines } from './onboarding/source-regions.ts'
import { pagePaths, relativeUrl, slug, splitFragment } from './urls.ts'

export interface OutlineEntry {
  readonly id: string
  readonly text: string
  readonly level: number
}

/** Where an authored link leads, decided once for every renderer that shows it. */
export type Destination =
  | { readonly kind: 'guide'; readonly url: string }
  | { readonly kind: 'api'; readonly url: string; readonly declaration: ApiDestination }
  | { readonly kind: 'source'; readonly url: string; readonly file: string; readonly directory?: true }
  | { readonly kind: 'media'; readonly url: string; readonly file: string }
  | { readonly kind: 'site'; readonly url: string }
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'unresolved'; readonly url: string }

export interface LinkContext {
  /** Lexical destinations of link tags in the JSDoc being rendered. */
  readonly jsdocBindings?: JSDocBindings | undefined
  /** The page being rendered; links are relative to it. */
  readonly page: string
  /** The authored file; relative links resolve against it. */
  readonly file: string
  readonly index: ApiCatalog
  /** Where each declaration is presented; API links lead there. */
  readonly homes: DeclarationHomes
  /** A module's own prose names its exports without the module prefix. */
  readonly module?: string
  readonly guides: Readonly<Record<string, string>>
  /** Published site routes (guide permalinks, passthrough prefixes) recognized by relative HTML/Markdown links. */
  readonly publishedUrls?: ReadonlySet<string>
  readonly passthroughPrefixes?: readonly string[]
  readonly exists: (file: string) => boolean
  /** An image file's intrinsic size, so its space is reserved before it loads. */
  readonly imageSize?: (file: string) => { readonly width: number; readonly height: number } | undefined
  /** A published source file's text, read as a dependency; undefined when absent. */
  readonly source: (file: string) => string | undefined
  /** Every file with a page in Files, for a file list's patterns and links to directories. */
  readonly published?: () => readonly string[]
  /** Resolved asynchronously before rendering authored Markdown. */
  readonly declaration?: DeclarationLookup
  readonly highlighter: CodeHighlighter
  /** Host-provided capture collection; otherwise figure media resolves relative to the authored file. */
  readonly media?: FigureMedia
  /** Names the document imports in its frontmatter: each links where it is written in backticks. */
  readonly imports?: DocumentImports
  /**
   * What an `:orientation[name]` occurrence shows, resolved before rendering:
   * the link to the declaration the name means, and its place in a pattern.
   * Without it, or for a name it has no place for, the occurrence is an ordinary link.
   */
  readonly orientation?: (name: string) => OrientationOccurrence | undefined
}

export interface OrientationOccurrence {
  /** The declaration's link, labelled with the name as the document wrote it. */
  readonly link: string
  readonly pattern: string
  readonly role: string
}

export interface RenderedMarkdown {
  readonly html: string
  /** The orientation patterns the document's markers show, whose maps the page publishes. */
  readonly orientations?: readonly string[]
  readonly outline: readonly OutlineEntry[]
  /** The `#` heading the markdown begins with, if any, rendered apart from the rest of `html`. */
  readonly opening: OpeningHeading | undefined
}

export interface OpeningHeading {
  /** The heading as authored. */
  readonly text: string
  readonly html: string
  /** `html` after the heading. */
  readonly rest: string
}

interface Environment {
  readonly context: LinkContext
  readonly figureMedia: FigureMedia | undefined
  readonly outline: OutlineEntry[]
  readonly ids: Map<string, number>
  /** Whether the page has said how to inspect a name yet; it does so once, under its first inspectable code. */
  typeHint: boolean
  readonly orientations: Set<string>
  /** How many authored examples enclose what is being rendered; their headings are not the page's sections. */
  example: number
}

const markdown = createMarkdown()
/** Preparation and rendering recognize the same authored HTML anchors. */
const htmlAnchorLink = /(<a\s[^>]*?href=")([^"]*)(")/g

/** Requests made by rendered imports and links, excluding illustrative code fences. */
export function declarationRequests(source: string): readonly { file: string; selector: string }[] {
  const requests: { file: string; selector: string }[] = []
  const add = (file: string, selector: string | undefined) => {
    if (selector !== undefined) requests.push({ file, selector })
  }
  const link = (href: string | null) => {
    if (!href?.startsWith('source:')) return
    const [file, fragment] = sourceAddress(href.slice(7))
    if (fragment?.startsWith('declaration=')) add(decodeURIComponent(file), decodeURIComponent(fragment.slice(12)))
  }
  const visit = (tokens: readonly Token[]) => {
    for (const token of tokens) {
      const excerpt = sourceExcerptToken(token)
      if (excerpt) {
        const { reference, highlight, callouts } = excerpt
        const [file, fragment] = sourceAddress(reference)
        const base = fragment?.startsWith('declaration=') ? fragment.slice(12) : undefined
        add(file, base)
        for (const target of [highlight, ...selectionWords(callouts ?? '', /,/)].filter((value): value is string => value !== undefined))
          add(file, declarationTarget(base, target))
      }
      if (token.type === 'link_open') link(token.attrGet('href'))
      if (token.type === 'html_inline' || token.type === 'html_block')
        for (const anchor of token.content.matchAll(htmlAnchorLink)) link(anchor[2]!)
      if (token.children) visit(token.children)
    }
  }
  visit(markdown.parse(source, {}))
  return requests
}

const MAX_RENDERABLE_JSON_BYTES = 512 * 1024

/** True when `text` is a bounded, strictly valid JSON document suitable for `<typebook-json>`. */
export function isRenderableJson(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > MAX_RENDERABLE_JSON_BYTES) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

export function renderMarkdown(source: string, context: LinkContext): RenderedMarkdown {
  const figureMedia: FigureMedia = context.media ?? Object.assign((name: string) => {
    const destination = resolveLink(`media/${name}`, context)
    if (destination.kind !== 'media' || !context.exists(destination.file))
      throw new Error(`Figure asset is not published: media/${name}`)
    return { url: destination.url, size: context.imageSize?.(destination.file) }
  }, { has: (name: string) => {
    const destination = resolveLink(`media/${name}`, context)
    return destination.kind === 'media' && context.exists(destination.file)
  } })
  const environment: Environment = { context, figureMedia, outline: [], ids: new Map(), typeHint: false, orientations: new Set(), example: 0 }
  const tokens = markdown.parse(source, environment)
  const render = (part: Token[]) => markdown.renderer.render(part, markdown.options, environment)
  const [open, inline, close] = tokens
  if (open?.type !== 'heading_open' || open.tag !== 'h1' || inline?.type !== 'inline' || close?.type !== 'heading_close') {
    return { html: render(tokens), outline: environment.outline, opening: undefined, orientations: [...environment.orientations] }
  }
  const heading = render(tokens.slice(0, 3))
  const rest = render(tokens.slice(3))
  return {
    html: heading + rest,
    outline: environment.outline,
    opening: { text: inline.content.trim(), html: heading, rest },
    orientations: [...environment.orientations],
  }
}

/** Resolves `Module.name` the way TypeDoc link tags do, through the module's exports. */
export function apiDestination(index: ApiCatalog, reference: string): ApiDestination | undefined {
  const qualified = index.names[reference] ?? (index.declarations[reference] ? reference : undefined)
  return qualified ? index.declarations[qualified] : undefined
}

export function resolveLink(href: string, context: LinkContext): Destination {
  if (href.startsWith('source:')) return sourceLink(href, context)
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: 'external', url: href }
  if (href.startsWith('#')) return { kind: 'site', url: href }
  if (href.startsWith('/')) return { kind: 'site', url: relativeUrl(context.page, href.slice(1)) }
  const [target, fragment] = splitFragment(href)
  const file = path.normalize(path.join(path.dirname(context.file), decodeURI(target)))
  const guide = context.guides[file]
  const withFragment = (url: string) => (fragment === undefined ? url : `${url}#${fragment}`)
  if (guide) return { kind: 'guide', url: relativeUrl(context.page, withFragment(guide)) }
  if (isMediaFile(file)) return { kind: 'media', file, url: relativeUrl(context.page, withFragment(`_media/${file}`)) }
  if (context.exists(file))
    return { kind: 'source', file, url: relativeUrl(context.page, withFragment(pagePaths.sourceFile(file))) }
  // Also recognize relative site URLs pointing to published guide permalinks or passthrough routes.
  const resolvedRoute = resolveRelativeSiteRoute(context.page, target)
  if (resolvedRoute !== undefined) {
    if (context.publishedUrls?.has(resolvedRoute)) {
      return { kind: 'site', url: relativeUrl(context.page, withFragment(resolvedRoute)) }
    }
    if (
      context.passthroughPrefixes?.some(
        (prefix) => resolvedRoute === prefix || resolvedRoute.startsWith(`${prefix}/`),
      )
    ) {
      return { kind: 'site', url: relativeUrl(context.page, withFragment(resolvedRoute)) }
    }
  }
  return { kind: 'unresolved', url: href }
}

function resolveRelativeSiteRoute(page: string, target: string): string | undefined {
  if (!target) return undefined
  const base = new URL(page, 'http://site/')
  const resolved = new URL(target, base)
  if (resolved.origin !== base.origin) return undefined
  let route = decodeURIComponent(resolved.pathname).replace(/^\/+/, '')
  if (route === '' || route.endsWith('/')) route += 'index.html'
  return route
}

/**
 * `source:path`, optionally `#declaration=name`, `#L12`, `#region=name` or `#symbol=name`: a line of a
 * repository file, at its page in Files. Paths are relative to the repository.
 */
function sourceLink(href: string, context: LinkContext): Destination {
  const [encodedFile, encodedSelector] = sourceAddress(href.slice('source:'.length))
  const file = decodeURIComponent(encodedFile)
  const selector = encodedSelector === undefined ? undefined : decodeURIComponent(encodedSelector)
  if (selector?.startsWith('declaration=')) {
    const selected = context.declaration?.(file, selector.slice(12))
    if (!selected) throw new Error(`Declaration was not prepared: ${href}`)
    return { kind: 'source', file, url: relativeUrl(context.page, `${pagePaths.sourceFile(file)}#L${selected.name.start.line + 1}`) }
  }
  const text = context.source(file)
  if (text === undefined) return (selector === undefined && directoryLink(file, context)) || { kind: 'unresolved', url: href }
  const line = selector === undefined ? undefined : selectedLine(text, selector, file)
  const page = pagePaths.sourceFile(file)
  return { kind: 'source', file, url: relativeUrl(context.page, line ? `${page}#L${line}` : page) }
}

/** `source:examples/messages`, a directory with published files, at its page in Files; `source:.` is Files itself. */
function directoryLink(name: string, context: LinkContext): Destination | undefined {
  const directory = name === '.' ? '' : name.replace(/\/$/, '')
  if (directory && !context.published?.().some((file) => file.startsWith(`${directory}/`))) return undefined
  if (!directory && !context.published) return undefined
  return { kind: 'source', file: directory, directory: true, url: relativeUrl(context.page, pagePaths.directory(directory)) }
}

function selectedLine(text: string, selector: string, file: string): number | undefined {
  if (/^L[1-9]\d*$/.test(selector)) return Number(selector.slice(1))
  const [kind, name] = selector.split('=') as [string, string | undefined]
  if (kind === 'region' && name) return extractRegion(text, name, file).line
  if (kind === 'symbol' && name) return declarationLine(text, name)
  return undefined
}

/** The line of a top-level declaration of `name`, as authored. */
export function declarationLine(text: string, name: string): number | undefined {
  const declaration = new RegExp(
    `^(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|abstract\\s+class|interface|type|enum)\\s+${name.replace(/[$.]/g, '\\$&')}\\b`,
  )
  const index = text.split('\n').findIndex((line) => declaration.test(line))
  return index < 0 ? undefined : index + 1
}

/** The shared presentation of an API destination inside prose; it leads to the declaration's home. */
export function apiLink(
  declaration: ApiDestination,
  label: string,
  context: Pick<LinkContext, 'page' | 'homes'>,
): string {
  const home = context.homes.homes[declaration.qualifiedName]
  const href = home ? homeHref(home, context.page) : relativeUrl(context.page, declaration.url)
  return (
    `<a class="reference" data-destination="api" href="${escapeHtml(href)}" ` +
    `aria-label="API reference: ${escapeHtml(declaration.qualifiedName)}">` +
    `${siteIcon(sectionIcons.api, 14)}<code>${escapeHtml(label)}</code></a>`
  )
}

function createMarkdown(): MarkdownIt {
  const instance = new MarkdownIt({ html: true, linkify: false, typographer: false })
  instance.use(figures)
  instance.use(documentationComponents)
  instance.inline.ruler.before('link', 'doc_reference', documentationReference)
  instance.inline.ruler.before('link', 'orientation_reference', orientationReference)
  instance.renderer.rules.orientation_reference = (tokens, index, _options, environment: Environment) => {
    const name = String(tokens[index]!.meta.name)
    const { context } = environment
    // A name that plays a role in a pattern shows its place in the map beside its link.
    const occurrence = context.orientation?.(name)
    if (!occurrence) return symbolLink(name, context)
    environment.orientations.add(occurrence.pattern)
    return `<harness-orientation-map data-pattern="${escapeHtml(occurrence.pattern)}" current-role="${escapeHtml(occurrence.role)}">${occurrence.link}</harness-orientation-map>`
  }
  instance.renderer.rules.doc_reference = (tokens, index, _options, environment: Environment) => {
    const token = tokens[index]!
    const reference = String(token.meta.reference)
    const { index: catalog, module, jsdocBindings } = environment.context
    const declaration = jsdocBindings && Object.hasOwn(jsdocBindings, reference)
      ? catalog.declarations[jsdocBindings[reference] ?? '']
      : (module && apiDestination(catalog, `${module}.${reference}`)) || apiDestination(catalog, reference)
    const label = String(token.meta.label ?? reference)
    if (!declaration) return `<code class="reference" data-destination="unresolved">${escapeHtml(label)}</code>`
    return apiLink(declaration, label, environment.context)
  }

  const defaultLinkOpen = instance.renderer.rules.link_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  instance.renderer.rules.link_open = (tokens, index, options, environment: Environment, self) => {
    const token = tokens[index]!
    const destination = resolveLink(token.attrGet('href') ?? '', environment.context)
    token.attrSet('href', destination.url)
    token.attrSet('data-destination', destination.kind)
    if (destination.kind === 'source') {
      token.attrSet('aria-label', !destination.directory ? `File: ${destination.file}` : destination.file ? `Directory: ${destination.file}` : 'Files')
      token.attrJoin('class', 'reference')
      // Keep mixed code and prose in one inline formatting context beside the icon.
      const close = tokens.slice(index + 1).find((token) => token.type === 'link_close')
      if (close) close.meta = { ...close.meta, referenceLabel: true }
      return defaultLinkOpen(tokens, index, options, environment, self) + siteIcon(sectionIcons.source, 14) + '<span class="reference-label">'
    }
    return defaultLinkOpen(tokens, index, options, environment, self)
  }

  const defaultLinkClose = instance.renderer.rules.link_close ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  instance.renderer.rules.link_close = (tokens, index, options, environment, self) =>
    (tokens[index]!.meta?.referenceLabel ? '</span>' : '') + defaultLinkClose(tokens, index, options, environment, self)

  instance.renderer.rules.html_inline = (tokens, index, _options, environment: Environment) =>
    rewriteHtmlLinks(tokens[index]!.content, environment.context)
  instance.renderer.rules.html_block = (tokens, index, _options, environment: Environment) =>
    rewriteHtmlLinks(tokens[index]!.content, environment.context)

  const defaultHeading = instance.renderer.rules.heading_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  instance.renderer.rules.heading_open = (tokens, index, options, environment: Environment, self) => {
    const token = tokens[index]!
    const inline = tokens[index + 1]
    const text = inline?.children?.map((child) => child.content).join('') ?? ''
    const base = slug(text)
    const count = environment.ids.get(base) ?? 0
    environment.ids.set(base, count + 1)
    const id = count ? `${base}-${count}` : base
    token.attrSet('id', id)
    const level = Number(token.tag.slice(1))
    if (level >= 2 && level <= 3 && !environment.example) {
      token.attrSet('tabindex', '-1')
      environment.outline.push({ id, text, level })
    }
    return defaultHeading(tokens, index, options, environment, self)
  }

  const defaultTableOpen = instance.renderer.rules.table_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  const defaultTableClose = instance.renderer.rules.table_close ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  instance.renderer.rules.table_open = (tokens, index, options, environment: Environment, self) =>
    `<div class="prose-table-wrap" tabindex="0">${defaultTableOpen(tokens, index, options, environment, self)}`
  instance.renderer.rules.table_close = (tokens, index, options, environment: Environment, self) =>
    `${defaultTableClose(tokens, index, options, environment, self)}</div>`

  codeCallouts(instance)
  instance.block.ruler.before('fence', 'source_import', sourceImport, { alt: ['paragraph', 'reference', 'blockquote', 'list'] })
  instance.renderer.rules.source_import = (tokens, index, _options, environment: Environment) =>
    sourceExcerpt(environment, sourceExcerptToken(tokens[index]!)!)

  instance.renderer.rules.markdown_example_open = (tokens, index, _options, environment: Environment) => {
    environment.example++
    return (
      `<figure class="markdown-example"><div class="markdown-example-source">${codeBlock(environment, { code: tokens[index]!.content.replace(/\n$/, ''), language: 'md' })}</div>` +
      '<div class="markdown-example-preview"><div class="markdown-example-label">Preview</div>'
    )
  }
  instance.renderer.rules.markdown_example_close = (_tokens, _index, _options, environment: Environment) => {
    environment.example--
    return '</div></figure>\n'
  }

  instance.renderer.rules.fence = (tokens, position, _options, environment: Environment) => {
    const token = tokens[position]!
    const [language, ...flags] = token.info.trim().split(/\s+/)
    const { context } = environment
    const option = (name: string) => flags.find((flag) => flag.startsWith(`${name}=`))?.slice(name.length + 1)
    if (language === 'console' && flags.includes('test-result')) {
      const values = new Map<string, string>()
      for (const flag of flags) {
        if (flag === 'test-result' && !values.has(flag)) { values.set(flag, ''); continue }
        const match = /^(passed|failed)=(.*)$/.exec(flag)
        if (!match || values.has(match[1]!)) throw new Error('console test-result requires passed= and failed= once each, with no other options')
        values.set(match[1]!, match[2]!)
      }
      const counts = parseTestCounts(values)
      const commands = token.content.split('\n').filter((line) => line.startsWith('$ '))
      if (!token.content.startsWith('$ ') || commands.length !== 1 || !commands[0]!.slice(2).trim())
        throw new Error('console test-result requires one command beginning with $ , followed by optional output')
      return terminalSession(context, token.content, counts)
    }
    if (flags.includes('package-manager')) {
      const variants = scriptVariants(token.content.replace(/\n$/, ''))
      return `<div class="package-commands">${packageManagers
        .map((manager) => `<div data-package-manager-variant="${manager}">${codeBlock(environment, { code: variants[manager], language, title: packageManagerControl() })}</div>`)
        .join('')}</div>\n`
    }
    if (language === 'diff' && (flags[0] === 'md' || flags[0] === 'markdown')) return proseDiff(markdownDiff(token.content))
    if (language === 'console' && /^\$ /m.test(token.content)) return terminalSession(context, token.content)
    if (flags.some((flag) => flag === 'markers' || flag.startsWith('callouts=') || flag.startsWith('id=')))
      throw new Error('Source callouts and markers use <<< imports, not code fences')
    const reference = option('source')
    if (language === 'tree' && reference !== undefined) return fileList(environment, reference, token.content, flags.includes('preview'))
    const pick = option('pick')
    const highlight = option('highlight')
    const excerpt = sourceExcerptToken(token)
    if (excerpt) return sourceExcerpt(environment, excerpt)
    if (highlight !== undefined) throw new Error('highlight= requires a source excerpt and a named source region')
    if (pick !== undefined) throw new Error('pick= requires a source-backed JSON fence')
    if (!flags.includes('twoslash')) {
      const code = token.content.replace(/\n$/, '')
      if (language === 'json' && flags.length === 0 && isRenderableJson(code)) return jsonBlock(environment, code)
      return codeBlock(environment, { code, language })
    }
    // A checked example: its setup is read by the compiler and hidden from the reader.
    const index = tokens.slice(0, position).filter(isCheckedExample).length
    const example = checkedExample(token.content)
    const names = example.inspectable && inspectableLanguage(language) ? identifierRanges(example.shown).map(([start, end]) => ({ start, end, at: example.start + start })) : []
    const code = codeBlock(environment, { code: example.shown.replace(/\n$/, ''), language, names })
    return names.length ? `<figure class="checked-example" data-inspection-file="${escapeHtml(`${context.file}#example-${index}`)}">${code}${typeHint(environment)}</figure>\n` : code
  }

  const defaultInline = instance.renderer.rules.code_inline!
  instance.renderer.rules.code_inline = (tokens, index, options, environment: Environment, self) => {
    const content = tokens[index]!.content
    // A page opts names into API linking through its imports. Ordinary code and
    // code already inside an authored link retain their original presentation.
    const insideLink = tokens.slice(0, index).reduce((depth, token) => depth + (token.type === 'link_open' ? 1 : token.type === 'link_close' ? -1 : 0), 0) > 0
    if (!insideLink && environment.context.imports?.has(content)) return symbolLink(content, environment.context)
    if (!content.startsWith('npm run ')) return defaultInline(tokens, index, options, environment, self)
    const variants = scriptVariants(content)
    return packageManagers
      .map((manager) => `<span data-package-manager-variant="${manager}"><code>${escapeHtml(variants[manager])}</code></span>`)
      .join('')
  }

  instance.renderer.rules.image = (tokens, index, _options, environment: Environment) => {
    const token = tokens[index]!
    const source = token.attrGet('src') ?? ''
    const alt = token.children?.map((child) => child.content).join('') ?? token.content
    const destination = resolveLink(source, environment.context)
    let url = destination.url
    let size
    if (destination.kind === 'source') {
      url = relativeUrl(environment.context.page, pagePaths.media(destination.file))
      size = environment.context.imageSize?.(destination.file)
    } else if (destination.kind === 'media') {
      size = environment.context.imageSize?.(destination.file)
    }
    return (
      `<span class="expandable-image"><button type="button" class="expand-image" data-expand-image aria-label="Expand image">` +
      `${actionIcon('maximize-2')}<span>Expand</span></button>` +
      `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${sizeAttributes(size)} loading="lazy"></span>`
    )
  }

  instance.core.ruler.after('inline', 'alerts', (state) => {
    const tokens = state.tokens
    for (let index = 0; index < tokens.length; index++) {
      if (tokens[index]!.type !== 'blockquote_open') continue
      const inline = tokens[index + 2]
      const match = inline?.type === 'inline' ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(inline.content) : null
      if (!match || !inline) continue
      const kind = match[1]!.toLowerCase()
      const label = `${kind[0]!.toUpperCase()}${kind.slice(1)}`
      // A callout is an aside that names its kind, as the original's admonitions did (onboarding/markdown/admonitions.ts).
      const opening = tokens[index]!
      const closing = tokens.find((token, position) => position > index && token.type === 'blockquote_close' && token.level === opening.level)
      opening.tag = 'aside'
      opening.attrJoin('class', `alert alert-${kind}`)
      opening.attrSet('aria-label', label)
      if (closing) closing.tag = 'aside'
      const first = inline.children?.[0]
      if (first?.type === 'text') first.content = first.content.slice(match[0].length)
      if (inline.children?.[1]?.type === 'softbreak') inline.children.splice(1, 1)
      const title = new state.Token('html_block', '', 0)
      title.content = `<p class="alert-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/></svg>${label}</p>\n`
      tokens.splice(index + 1, 0, title)
    }
  })
  return instance
}

/** `{@link Module.name}`, `{@linkcode Module.name | label}` and `{@link Module.name label}`. */
function documentationReference(state: StateInline, silent: boolean): boolean {
  const start = state.pos
  if (state.src.charCodeAt(start) !== 0x7b || !state.src.startsWith('{@link', start)) return false
  const end = state.src.indexOf('}', start)
  if (end < 0) return false
  const match = /^\{@(link|linkcode|linkplain)\s+([^\s|}]+)(?:\s*\|\s*([^}]+)|\s+([^}]+))?\}$/.exec(
    state.src.slice(start, end + 1),
  )
  if (!match) return false
  if (!silent) {
    const token: Token = state.push('doc_reference', '', 0)
    token.meta = { reference: match[2], label: (match[3] ?? match[4])?.trim(), code: match[1] !== 'linkplain' }
  }
  state.pos = end + 1
  return true
}

function rewriteHtmlLinks(markup: string, context: LinkContext): string {
  return markup.replace(htmlAnchorLink, (_match, open: string, href: string, close: string) => {
    const destination = resolveLink(href, context)
    return `${open}${escapeHtml(destination.url)}${close} data-destination="${destination.kind}"`
  })
}

/** A selection of a project file and how it is shown. */
interface SourceExcerpt {
  /** A project-relative file, optionally followed by a declaration or region selector. */
  readonly reference: string
  readonly language: string | undefined
  /** A declaration or region inside the excerpt to draw attention to. */
  readonly highlight?: string | undefined
  /** The fields of a JSON file to show. */
  readonly pick?: string | undefined
  readonly markers?: boolean | undefined
  readonly id?: string | undefined
  readonly callouts?: string | undefined
}

/** Preparation and rendering consume the same import, including the earlier fence spelling. */
function sourceExcerptToken(token: Token): SourceExcerpt | undefined {
  if (token.type === 'source_import') return token.meta as SourceExcerpt
  if (token.type !== 'fence' || !/(?:^|\s)source=/.test(token.info)) return undefined
  const [language, ...flags] = selectionWords(token.info.trim())
  if (language === 'tree') return undefined // A file explorer, not an excerpt.
  const option = (name: string) => flags.find((flag) => flag.startsWith(`${name}=`))?.slice(name.length + 1)
  const reference = option('source')
  return reference === undefined ? undefined : { reference, language, highlight: option('highlight'), pick: option('pick') }
}

/**
 * `<<< path#region highlight=name pick=fields`, alone on a line: an excerpt of a
 * project file, in the language of its extension. It says what a `source=` fence
 * with an empty body says, without the fence.
 */
function sourceImport(state: StateBlock, start: number, _end: number, silent: boolean): boolean {
  if (state.sCount[start]! - state.blkIndent >= 4) return false
  const line = state.src.slice(state.bMarks[start]! + state.tShift[start]!, state.eMarks[start])
  const match = /^<<<[ \t]+(.+?)[ \t]*$/.exec(line)
  if (!match) return false
  if (silent) return true
  const [reference, ...flags] = selectionWords(match[1]!)
  if (!reference) return false
  const options: { highlight?: string; pick?: string; markers?: boolean; id?: string; callouts?: string } = {}
  for (const option of flags) {
    if (option === 'markers' && !options.markers) { options.markers = true; continue }
    const [name, value] = option.split(/=(.*)/s) as [string, string | undefined]
    if ((name !== 'highlight' && name !== 'pick' && name !== 'id' && name !== 'callouts') || !value || options[name] !== undefined)
      throw new Error(`<<< ${reference}: expected highlight=<region>, pick=<fields>, markers, id=<name>, or callouts=<targets> once each, not ${option}`)
    options[name] = value
  }
  const token = state.push('source_import', '', 0)
  token.block = true
  token.map = [start, start + 1]
  token.meta = { reference, language: path.extname(reference.split('#')[0]!).slice(1) || undefined, ...options } satisfies SourceExcerpt
  state.line = start + 1
  return true
}

/** An excerpt shown from the file as it is now; its header links to the excerpt in Files. */
function sourceExcerpt(environment: Environment, { reference, language, highlight, pick, markers, id, callouts }: SourceExcerpt): string {
  const { context } = environment
  if (highlight !== undefined && pick !== undefined) throw new Error('highlight= requires a source excerpt and a named source region')
  if (pick !== undefined && (markers || callouts || id)) throw new Error('JSON pick= cannot be combined with region markers or callouts')
  if (pick !== undefined && language !== 'json') throw new Error('pick= requires a source-backed JSON fence')
  const [file, fragment] = sourceAddress(reference)
  const base = fragment?.startsWith('declaration=') ? fragment.slice(12) : undefined
  const region = base === undefined ? fragment?.replace(/^region=/, '') : undefined
  if (base !== undefined && markers) throw new Error('Declaration excerpts do not have region markers')
  const text = context.source(file)
  if (text === undefined && callouts) throw new Error(`Callout source unavailable: ${file}`)
  if (text === undefined) return `<p class="source-excerpt-missing" role="note">Source excerpt unavailable: <code>${escapeHtml(reference)}</code></p>\n`
  const title = (line: number) =>
    `<a class="reference code-source" data-destination="source" href="${escapeHtml(relativeUrl(context.page, `${pagePaths.sourceFile(file)}#L${line}`))}" title="Open ${escapeHtml(file.slice(file.lastIndexOf('/') + 1))} in Files" aria-label="Open ${escapeHtml(file)} in Files, line ${line}">${treeIcon({ name: file, directory: false })}<code>${escapeHtml(file.slice(file.lastIndexOf('/') + 1))}</code>${actionIcon('external-link')}</a>`
  if (pick !== undefined) {
    if (fragment !== undefined) throw new Error('JSON pick= selects fields from the whole file, not a region')
    const selection = selectJson(text, pick, file)
    return `<figure class="source-excerpt">${codeBlock(environment, { code: selection.lines.join('\n'), language, title: title(1), omissions: selection.omissions })}</figure>\n`
  }
  const selected = base === undefined ? undefined : context.declaration?.(file, base)
  if (base !== undefined && !selected) throw new Error(`Declaration was not prepared: ${reference}`)
  const declaration = selected && declarationExcerpt(text, selected)
  const excerpt = declaration ? { excerpt: declaration.code, line: declaration.line } : extractRegion(text, region, file, markers)
  const shown = declaration?.lines ?? regionFileLines(text, region, file, markers)
  const names = inspectableLanguage(language) ? excerptNames(text, region, file, excerpt.excerpt, shown, declaration?.offsets) : []
  const targetLines = (target: string): readonly number[] => {
    const selector = declarationTarget(base, target)
    if (selector === undefined) return regionFileLines(text, target.replace(/^region=/, ''), file)
    const child = context.declaration?.(file, selector)
    if (!child) throw new Error(`Declaration was not prepared: ${file}#declaration=${selector}`)
    if (selected && (child.declaration.start.offset < selected.excerpt.start.offset || child.declaration.end.offset > selected.excerpt.end.offset))
      throw new Error(`${file}: declaration ${selector} must be inside the excerpt`)
    return rangeLines(child.declaration)
  }
  const located = id && callouts ? locateCallouts(environment, id, callouts, text, shown, file, (target) =>
    declarationTarget(base, target) === undefined ? undefined : targetLines(target)) : undefined
  let emphasized: ReadonlySet<number> | undefined
  if (highlight !== undefined) {
    const selectedLines = new Set(targetLines(highlight))
    if ([...selectedLines].some((line) => !shown.includes(line))) throw new Error(`${file}: highlighted target ${highlight} must be inside the excerpt`)
    emphasized = new Set(shown.flatMap((line, index) => selectedLines.has(line) ? [index] : []))
  }
  if (language === 'json' && highlight === undefined && callouts === undefined && !markers && region === undefined && base === undefined && isRenderableJson(excerpt.excerpt)) {
    return `<figure class="source-excerpt">${jsonBlock(environment, excerpt.excerpt, { title: title(excerpt.line), identity: `excerpt:${reference}:${id ?? ''}` })}</figure>\n`
  }
  const inspection = names.length ? ` data-inspection-file="${escapeHtml(file)}"` : ''
  return `<figure class="source-excerpt"${inspection}>${codeBlock(environment, { code: excerpt.excerpt, language, names, identity: `excerpt:${reference}:${id ?? ""}`, title: title(excerpt.line), callouts: located, ...(emphasized ? { emphasized } : {}) })}${names.length ? typeHint(environment) : ''}</figure>\n`
}

/**
 * A `tree source=<directory>` fence: the files it names, in its order, as links
 * into Files or, with `preview`, readable in place. An entry with `*` is a
 * pattern over the files the project publishes, so it can choose among them and
 * never add to them; its matches are listed by path, after any listed above.
 */
function fileList(environment: Environment, authoredDirectory: string, content: string, preview: boolean): string {
  const { context } = environment
  const directory = listDirectory(authoredDirectory)
  const prefix = directory && `${directory}/`
  const entries = content.split('\n').map((line) => line.trim()).filter(Boolean)
  if (!entries.length) throw new Error('A source file list requires at least one relative file path')
  const files = new Map<string, { name: string; file: string; text: string }>()
  for (const entry of entries) {
    if (isFilePattern(entry)) {
      const matches = matchingFiles(entry, directory, context.published?.() ?? [])
      if (!matches.length) throw new Error(`File list pattern matches no published file: ${prefix}${entry}`)
      for (const file of matches) {
        const text = context.source(file)
        if (text !== undefined && !files.has(file)) files.set(file, { name: file.slice(prefix.length), file, text })
      }
      continue
    }
    const file = path.normalize(path.join(directory, entry))
    const text = context.source(file)
    if (path.isAbsolute(entry) || file.startsWith('../') || !file.startsWith(prefix) || text === undefined) throw new Error(`File list entry unavailable: ${file}`)
    if (!files.has(file)) files.set(file, { name: entry, file, text })
  }
  const url = relativeUrl(context.page, pagePaths.directory(directory))
  // The project root has no name of its own; it is written as the author wrote it.
  const label = directory || '.'
  if (preview) return sourceExplorer([...files.values()], label, url, environment)
  const rows = [...files.values()].map(({ name, file }) => `<li>${fileRow({ name, path: file, children: undefined }, context.page, { current: '', url: context.page, tested: () => false, destination: () => undefined }).text}</li>`).join('')
  return `<figure class="source-file-list"><figcaption><a href="${escapeHtml(url)}"><code>${escapeHtml(label)}/</code></a></figcaption><ul>${rows}</ul></figure>`
}

/** A small set of real files, readable in place with the same inspection as source excerpts. */
function sourceExplorer(
  files: readonly { name: string; file: string; text: string }[],
  directoryName: string,
  directoryUrl: string,
  environment: Environment,
): string {
  const { context } = environment
  const count = environment.ids.get('source-explorer') ?? 0
  environment.ids.set('source-explorer', count + 1)
  const id = `source-explorer-${count}`
  const preview = ({ file, text }: { file: string; text: string }) => {
    const language = path.extname(file).slice(1)
    const inspectable = inspectableLanguage(language)
    // A whole-file preview hides editor markers without requiring named,
    // balanced guide regions. Retain the original lines for type inspection.
    const lines = text.replaceAll('\r\n', '\n').split('\n')
    const fileLines = lines.flatMap((line, index) => inspectable && isSourceRegionMarker(line) ? [] : [index])
    const code = (inspectable ? fileLines.map((line) => lines[line]).join('\n') : text).replace(/\n$/, '')
    const names = inspectable ? excerptNames(text, undefined, file, code, fileLines) : []
    return { code, language, names, identity: `preview:${file}` }
  }
  if (files.length === 1) {
    const { name, file, text } = files[0]!
    const panel = preview({ file, text })
    const href = relativeUrl(context.page, pagePaths.sourceFile(file))
    const title = `<span class="code-source source-preview-path" id="${id}-file" title="${escapeHtml(file)}">${treeIcon({ name, directory: false })}<a href="${escapeHtml(directoryUrl)}"><code>${escapeHtml(directoryName)}/</code></a><a href="${escapeHtml(href)}" aria-label="Open ${escapeHtml(name)} in Files"><code>${escapeHtml(name)}</code>${actionIcon('external-link')}</a></span>`
    const inspection = panel.names.length ? ` data-inspection-file="${escapeHtml(file)}"` : ''
    return `<figure class="source-file-list source-explorer source-explorer-single" aria-labelledby="${id}-file"${inspection}>${codeBlock(environment, { ...panel, title })}</figure>`
  }
  const first = files[0]!
  const firstHref = relativeUrl(context.page, pagePaths.sourceFile(first.file))
  const tabs = files.map(({ name, file }, index) => {
    const fileHref = relativeUrl(context.page, pagePaths.sourceFile(file))
    return (
      `<span class="source-file-tab" data-tab-member${index === 0 ? ' data-active=""' : ''}>` +
      `<a class="source-file-link" id="${id}-tab-${index}" data-file-link data-file-path="${escapeHtml(name)}" href="${escapeHtml(fileHref)}"${index === 0 ? ' aria-current="true"' : ''} aria-label="${escapeHtml(name)}">${treeIcon({ name, directory: false })}<code title="${escapeHtml(name)}">${tabLabel(name)}</code></a>` +
      `<a class="code-source-open" data-source-open href="${escapeHtml(fileHref)}" title="Open ${escapeHtml(name)} in Files" aria-label="Open ${escapeHtml(name)} in Files"${index === 0 ? '' : ' hidden'}>${actionIcon('external-link')}</a>` +
      `</span>`
    )
  }).join('')
  const row =
    `<harness-source-tabs><nav class="source-file-row" data-source-row aria-label="Files in ${escapeHtml(directoryName)}" tabindex="-1">` +
    tabs +
    `<button type="button" class="source-more-trigger" id="${id}-more" data-source-more popovertarget="${id}-panel" aria-label="More files in ${escapeHtml(directoryName)}"><span>More</span>${actionIcon('chevron-right')}</button>` +
    `<div class="source-tabs-panel" id="${id}-panel" data-source-panel popover="auto"></div>` +
    `</nav></harness-source-tabs>`
  const panels = files.map(({ file, text }, index) => {
    const panel = preview({ file, text })
    const inspection = panel.names.length ? ` data-inspection-file="${escapeHtml(file)}"` : ''
    return `<div class="source-file-panel" id="${id}-panel-${index}" data-file-panel="${index}"${inspection}${index === 0 ? '' : ' hidden'}>${codeBlock(environment, { ...panel, sharedHeader: true })}</div>`
  }).join('')
  const title =
    `<span class="code-source source-explorer-header">` +
    `<a class="source-explorer-dir" href="${escapeHtml(directoryUrl)}" title="${escapeHtml(directoryName)}/">${treeIcon({ name: directoryName, directory: true })}<code>${escapeHtml(directoryName)}/</code></a>` +
    `<a class="source-explorer-parked-file" data-current-file-link href="${escapeHtml(firstHref)}" title="Open ${escapeHtml(first.name)} in Files" aria-label="Open ${escapeHtml(first.name)} in Files"><code data-current-file-name>${tabLabel(first.name)}</code>${actionIcon('external-link')}</a>` +
    `</span>`
  return `<figure class="source-file-list source-explorer" data-source-explorer>${codeHeader(title)}${row}${panels}</figure>`
}

function tabLabel(name: string): string {
  const cut = name.lastIndexOf('/')
  const filename = cut < 0 ? name : name.slice(cut + 1)
  if (filename.length > 14) {
    const tail = longFilenameTail(filename)
    const split = name.length - tail.length
    return `<span class="tab-directory">${escapeHtml(name.slice(0, split))}</span><span class="tab-file">${escapeHtml(tail)}</span>`
  }
  if (cut < 0) return `<span class="tab-file">${escapeHtml(name)}</span>`
  return `<span class="tab-directory">${escapeHtml(name.slice(0, cut))}</span><span class="tab-file">${escapeHtml(name.slice(cut))}</span>`
}

function longFilenameTail(filename: string): string {
  const minTail = 8
  const maxTail = 14
  const start = Math.max(1, filename.length - maxTail)
  const end = Math.max(start, filename.length - minTail)
  for (let i = start; i <= end; i++) {
    const ch = filename[i]
    if (ch === '-' || ch === '_' || ch === '.') return filename.slice(i)
  }
  return filename.slice(-11)
}

/** What a code panel shows. */
interface CodePanel {
  readonly code: string
  readonly language: string | undefined
  readonly names?: readonly NameMark[]
  /** What the header says the code is: its language, unless the panel names a file or offers a choice. */
  readonly title?: string
  /** A tabbed preview owns one header for the selected panel. */
  readonly sharedHeader?: boolean
  /** The lines, counted from 0, the author draws attention to. */
  readonly emphasized?: ReadonlySet<number>
  /** Rows that say what the code leaves out, each above the line it precedes. Copy takes the code without them. */
  readonly omissions?: readonly JsonOmission[]
  readonly callouts?: readonly LocatedCallout[] | undefined
  /** Source-backed panels keep their reading choice when their code changes or moves. */
  readonly identity?: string
}

/**
 * A code panel, as in the original: a header inside the panel names what the code
 * is (its language, the package-manager choice, or the file it is excerpted from)
 * beside its Copy button.
 */
function codeBlock(environment: Environment, panel: CodePanel): string {
  const { context } = environment
  const { code, language, emphasized } = panel
  const omitted = (line: number) =>
    (panel.omissions ?? [])
      .filter((omission) => omission.before === line)
      .map(({ indent, count }) => `<span class="code-omission" data-uncopied>${' '.repeat(indent)}<span aria-hidden="true">… </span>${count} ${count === 1 ? 'field' : 'fields'} omitted\n</span>`)
      .join('')
  const lines = renderReflowLines({
    code,
    language,
    highlighter: context.highlighter,
    marks: panel.names ?? [],
    syntactic: inspectableLanguage(language),
    wrapLines: !panel.callouts,
    ...(emphasized ? { emphasized } : {}),
  }).map((line, index) => omitted(index) + line)
  const annotated = panel.callouts ? calloutLines(lines, panel.callouts, code, emphasized) : lines
  const imports = inspectableLanguage(language) ? leadingImportLines(code) : undefined
  let markup = annotated.join('\n')
  if (imports) {
    const key = `imports-${fingerprint(panel.identity ?? code, language ?? '')}`
    const occurrence = environment.ids.get(key) ?? 0
    environment.ids.set(key, occurrence + 1)
    const summary = context.highlighter.lines(imports.collapsed, language).join('')
    // The summary participates in the same callout gutter as the source lines.
    const summaryLine = panel.callouts ? `<span class="code-callout-line" style="--callout-columns:${calloutColumns(panel.callouts)}">${summary}</span>` : summary
    const concernsImports = (line: number) => line >= imports.start && line <= imports.end
    const expanded = Array.from(emphasized ?? []).some(concernsImports) ||
      panel.callouts?.some((callout) => callout.lines.some(concernsImports))
    markup = foldImportLines(annotated, imports, {
      key: `${key}-${occurrence}`, summary: summaryLine, separator: '\n', expanded: Boolean(expanded),
    })
  }
  return codePanel(panel.sharedHeader ? undefined : panel.title ?? languageLabel(language), markup, language === 'md' || language === 'markdown', Boolean(imports))
}

/** Interactive `<typebook-json>` view for valid JSON guide blocks, with a Rendered / Source toggle and copyable source. */
function jsonBlock(environment: Environment, code: string, options: { readonly title?: string; readonly identity?: string } = {}): string {
  const key = `json-${fingerprint(options.identity ?? code, 'json')}`
  const occurrence = environment.ids.get(key) ?? 0
  environment.ids.set(key, occurrence + 1)
  const identity = `${key}-${occurrence}`
  const title = options.title ?? languageLabel('json')
  const toggle =
    `<span class="segmented" role="group" aria-label="JSON view">` +
    `<button type="button" data-json-mode="rendered" aria-pressed="true">Rendered</button>` +
    `<button type="button" data-json-mode="source" aria-pressed="false">Source</button>` +
    `</span>`
  const header =
    `<div class="code-actions">${title}<span class="code-tools">${toggle}` +
    `<button type="button" class="copy-code" data-copy-code aria-label="Copy code"><span>Copy</span></button>` +
    `</span></div>`
  const source = codeBlock(environment, { code, language: 'json', sharedHeader: true, ...(options.identity ? { identity: options.identity } : {}) })
  return (
    `<div class="json-block" data-json-block data-json-mode="rendered" data-json-view data-json="${escapeHtml(code.trim())}" data-json-identity="${escapeHtml(identity)}">` +
    header +
    `<div class="json-block-rendered" data-json-panel="rendered"><typebook-json><pre class="json-fallback">${escapeHtml(code)}</pre></typebook-json></div>` +
    `<div class="json-block-source" data-json-panel="source" hidden>${source}</div>` +
    `</div>\n`
  )
}

/** File identity and actions share one header in excerpts and previews. */
function codeHeader(title: string): string {
  return `<div class="code-actions">${title}<span class="code-tools"><button type="button" class="copy-code" data-copy-code aria-label="Copy code"><span>Copy</span></button></span></div>`
}

function codePanel(title: string | undefined, code: string, prose = false, imports = false): string {
  return (
    `<div class="code-block${prose ? ' code-prose' : ''}">${title === undefined ? '' : codeHeader(title)}` +
    `<pre class="highlighted${imports ? ' has-import-fold' : ''}"${title === undefined ? ' tabindex="0"' : ''}><code>${code}</code></pre></div>\n`
  )
}

function languageLabel(language: string | undefined): string {
  return `<span class="code-language">${escapeHtml(languageNames[language || 'text'] ?? language ?? '')}</span>`
}

/**
 * A `console` fence that marks its commands, as shell sessions are written: `$ `
 * begins a command, `> ` continues one whose line ends in `\`, and every other
 * line is what was printed (which may itself begin with `>`, as a package
 * manager's script banner does). The prompts are drawn, not text, and Copy takes
 * the commands alone, so what a reader pastes is what they are meant to run.
 */
function terminalSession(context: LinkContext, content: string, result?: TestCounts): string {
  const lines = content.replace(/\n$/, '').split('\n')
  let continues = false
  const kinds = lines.map((line) => {
    const kind = line.startsWith('$ ') ? 'command' : continues && line.startsWith('> ') ? 'continuation' : 'output'
    continues = kind !== 'output' && line.endsWith('\\')
    return kind
  })
  const commands = context.highlighter.lines(lines.filter((_, index) => kinds[index] !== 'output').map((line) => line.slice(2)).join('\n'), 'sh')
  let next = 0
  let markup = ''
  let begun = false
  for (let index = 0; index < lines.length; ) {
    const kind = kinds[index]!
    if (kind !== 'output') {
      markup += `${begun ? '\n' : ''}<span class="shell-${kind}">${commands[next++]}</span>`
      begun = true
      index++
      continue
    }
    let end = index
    while (end < lines.length && kinds[end] === 'output') end++
    const output = escapeHtml(lines.slice(index, end).join('\n'))
    // Output takes its line break with it, so Copy leaves exactly one between commands.
    markup += `<span class="shell-output" data-uncopied>${begun ? `\n${output}` : `${output}\n`}</span>`
    index = end
  }
  return codePanel(languageLabel('console') + (result ? testCountsMarkup(result) : ''), markup)
}

const languageNames: Readonly<Record<string, string>> = {
  tree: 'File tree',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  typescript: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  javascript: 'JavaScript',
  sh: 'Terminal',
  bash: 'Terminal',
  shell: 'Terminal',
  zsh: 'Terminal',
  console: 'Terminal',
  css: 'CSS',
  html: 'HTML',
  json: 'JSON',
  markdown: 'Markdown',
  md: 'Markdown',
  text: 'Text',
  operations: 'Operation sequence',
}

/** How to inspect a name, under the first code on the page that offers it. */
function typeHint(environment: Environment): string {
  if (environment.typeHint) return ''
  environment.typeHint = true
  return '<div class="code-type-help">Hover, focus, or tap a name in the code to inspect its type.</div>'
}

/**
 * A name the document imports, linked where it is read: its API home when it is
 * imported from one of the API's entry points, else its declaration in Files,
 * in the file the document imports it from. The link is labelled with the
 * document's own name and found by the name the module exports, so an alias
 * never leads to another export that happens to be spelled like it.
 */
export function symbolLink(name: string, context: LinkContext): string {
  const unresolved = `<code class="reference" data-destination="unresolved">${escapeHtml(name)}</code>`
  const binding = context.imports?.get(name)
  const module = binding && importedModule(context.file, binding.from)
  const imported = module && 'file' in module ? module.file : undefined
  const exported = binding?.imported ?? name
  const entry = context.index.modules.find((candidate) => candidate.file === imported)
  if (entry) {
    const declaration = apiDestination(context.index, `${entry.name}.${exported}`)
    return declaration ? apiLink(declaration, name, context) : unresolved
  }
  const candidates = Object.entries(context.index.names).filter(([key]) => key.endsWith(`.${name}`))
  const identities = [...new Set(candidates.map(([, identity]) => identity))]
  const declaration = !binding && identities.length === 1 ? context.index.declarations[identities[0]!] : undefined
  if (declaration) return apiLink(declaration, name, context)
  const line = imported === undefined ? undefined : declarationLine(context.source(imported) ?? '', exported)
  return imported !== undefined && line !== undefined ? sourceLineLink(imported, line, name, context) : unresolved
}

/** A declaration's line in Files, presented as a name in prose. The caller knows the file is published. */
export function sourceLineLink(file: string, line: number, label: string, context: Pick<LinkContext, 'page'>): string {
  const url = relativeUrl(context.page, `${pagePaths.sourceFile(file)}#L${line}`)
  return `<a class="reference" data-destination="source" href="${escapeHtml(url)}" aria-label="File: ${escapeHtml(file)}">${siteIcon(sectionIcons.source, 14)}<code>${escapeHtml(label)}</code></a>`
}

/**
 * Names in rendered orientation markers. Code examples and raw HTML remain
 * literal; preview blocks and captions expose their rendered tokens as children.
 */
export function orientationNames(source: string): readonly string[] {
  if (!source.includes(':orientation[')) return []
  const names = new Set<string>()
  const visit = (tokens: readonly Token[]) => {
    for (const token of tokens) {
      if (token.type === 'orientation_reference') names.add(String(token.meta.name))
      // Image children supply alt text, not rendered inline markers.
      if (token.children && token.type !== 'image') visit(token.children)
    }
  }
  visit(markdown.parse(source, {}))
  return [...names]
}

/** What a marker may name: a name the document imports, or a member of a namespace it imports. */
const orientationName = '[\\w$.]+'
const isOrientationName = new RegExp(`^${orientationName}$`)

/** `body` followed by markup that Markdown did not write, in both readings of its content: whole, and after its opening heading. */
export function withTrailingMarkup(body: RenderedMarkdown, markup: string): RenderedMarkdown {
  return { ...body, html: body.html + markup, opening: body.opening && { ...body.opening, rest: body.opening.rest + markup } }
}

/** `:orientation[name]`: a name the reader should be able to find, linked to where it is declared. */
function orientationReference(state: StateInline, silent: boolean): boolean {
  const start = state.pos
  if (!state.src.startsWith(':orientation[', start)) return false
  const end = state.src.indexOf(']', start)
  if (end < 0) return false
  const name = state.src.slice(start + ':orientation['.length, end)
  if (!isOrientationName.test(name)) return false
  if (!silent) state.push('orientation_reference', '', 0).meta = { name }
  state.pos = end + 1
  return true
}

/** Languages whose names the compiler can answer for. */
export function inspectableLanguage(language: string | undefined): boolean {
  return ['ts', 'typescript', 'js', 'javascript', 'mts', 'cts', 'mjs', 'cjs', 'jsx', 'tsx'].includes(language ?? '')
}

/** Every name in a file, at its own offset. */
export function fileNames(text: string): readonly NameMark[] {
  return identifierRanges(text).map(([start, end]) => ({ start, end, at: start }))
}

/** The names in an excerpt of `file`, each carrying its offset in the file itself. */
function excerptNames(text: string, region: string | undefined, file: string, excerpt: string, fileLines = regionFileLines(text, region, file), origins?: readonly number[]): readonly NameMark[] {
  const lineStarts = [0]
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) lineStarts.push(index + 1)
  const excerptStarts = [0]
  for (let index = excerpt.indexOf('\n'); index >= 0; index = excerpt.indexOf('\n', index + 1)) excerptStarts.push(index + 1)
  return identifierRanges(excerpt).flatMap(([start, end]) => {
    let line = excerptStarts.length - 1
    while (excerptStarts[line]! > start) line--
    const fileLine = fileLines[line]
    if (fileLine === undefined) return []
    const at = (origins?.[line] ?? lineStarts[fileLine]!) + start - excerptStarts[line]!
    // The excerpt shows the file's own characters; a name whose characters differ there is not offered.
    if (text.slice(at, at + end - start) !== excerpt.slice(start, end)) return []
    return [{ start, end, at }]
  })
}

function isCheckedExample(token: Token): boolean {
  const [, ...flags] = token.info.trim().split(/\s+/)
  return token.type === 'fence' && flags.includes('twoslash') && !flags.some((flag) => flag.startsWith('source='))
}

/**
 * A checked example's code as the reader sees it: what follows its
 * `// ---cut---` setup, up to a `// ---cut-after---`, and where that begins in
 * the whole code the compiler reads. An example of several files
 * (`// @filename:`) is shown whole and not offered for inspection.
 */
export function checkedExample(code: string): { readonly shown: string; readonly start: number; readonly inspectable: boolean } {
  const cut = /^\/\/ ---cut---[^\n]*\n/m.exec(code)
  const start = cut ? cut.index + cut[0].length : 0
  const after = /^\/\/ ---cut-after---[^\n]*$/m.exec(code.slice(start))
  const shown = after ? code.slice(start, start + after.index) : code.slice(start)
  return { shown, start, inspectable: !/^\/\/ @filename:/m.test(code) }
}

/** The code of a document's checked examples, in order, as the compiler reads each. */
export function checkedExamples(markdownSource: string): readonly string[] {
  return markdown.parse(markdownSource, {}).filter(isCheckedExample).map((token) => token.content)
}
