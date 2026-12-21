import path from 'node:path/posix'
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import { isSourcePath } from './source-paths.ts'
import { isExternalUrl, pagePaths, relativeUrl, splitFragment } from './urls.ts'

type Element = DefaultTreeAdapterTypes.Element
type ChildNode = DefaultTreeAdapterTypes.ChildNode
type ParentNode = DefaultTreeAdapterTypes.ParentNode

export interface RewriteHtmlOptions {
  /** The published site-relative HTML route of this page (e.g. `index.html`, `demo/index.html`). */
  readonly pageUrl: string
  /** The source file path relative to the project root (e.g. `pages/landing.html`). */
  readonly sourceFile: string
  /** Configured passthrough output prefixes (without leading or trailing slash). */
  readonly passthroughPrefixes: readonly string[]
  /** Known published site-relative routes (for resolving clean directory links such as `/api/`). */
  readonly publishedUrls?: ReadonlySet<string> | undefined
}

const singleUrlAttributes = new Set(['href', 'src', 'poster', 'data-environment-control'])

/**
 * Rewrites site-root and source-relative URLs inside an authored HTML fragment
 * using `parse5` so links, images, videos, and passthrough assets stay valid
 * under both root and subpath mounts.
 */
export function rewriteHtmlFragmentUrls(markup: string, options: RewriteHtmlOptions): string {
  const fragment = parseFragment(markup)
  visit(fragment, options)
  return serialize(fragment)
}

function visit(node: ParentNode, options: RewriteHtmlOptions): void {
  for (const child of node.childNodes) {
    if (isElement(child)) {
      rewriteElement(child, options)
      if (child.tagName === 'template' && 'content' in child && child.content) {
        visit(child.content as ParentNode, options)
      }
      visit(child, options)
    }
  }
}

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node && Array.isArray((node as Element).attrs)
}

function rewriteElement(element: Element, options: RewriteHtmlOptions): void {
  for (const attr of element.attrs) {
    if (singleUrlAttributes.has(attr.name)) {
      const rewritten = rewriteSingleUrl(attr.value, options)
      if (rewritten !== undefined) attr.value = rewritten
    } else if (attr.name === 'srcset') {
      attr.value = rewriteSrcset(attr.value, options)
    }
  }
}

function rewriteSrcset(value: string, options: RewriteHtmlOptions): string {
  return value
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim()
      if (!trimmed) return candidate
      const match = /^(\S+)([\s\S]*)$/.exec(trimmed)
      if (!match) return candidate
      const rewritten = rewriteSingleUrl(match[1]!, options)
      return rewritten === undefined ? trimmed : `${rewritten}${match[2] ?? ''}`
    })
    .join(', ')
}

function rewriteSingleUrl(rawValue: string, options: RewriteHtmlOptions): string | undefined {
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || isExternalUrl(trimmed)) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined

  const [beforeHash, fragment] = splitFragment(trimmed)
  const queryIndex = beforeHash.indexOf('?')
  const rawPath = queryIndex < 0 ? beforeHash : beforeHash.slice(0, queryIndex)
  const query = queryIndex < 0 ? '' : beforeHash.slice(queryIndex)

  let route: string
  if (rawPath.startsWith('/')) {
    const stripped = rawPath.replace(/^\/+/, '')
    if (stripped === '' || stripped.endsWith('/')) {
      route = `${stripped}index.html`
    } else {
      const asDirectoryIndex = `${stripped}/index.html`
      if (options.publishedUrls?.has(asDirectoryIndex) && !options.publishedUrls.has(stripped)) {
        route = asDirectoryIndex
      } else {
        route = stripped
      }
    }
    if (!isSourcePath(route)) return undefined
  } else if (rawPath.startsWith('_media/') || rawPath.startsWith('_reader/') || rawPath.startsWith('_capture/') || rawPath.startsWith('_client/')) {
    if (!isSourcePath(rawPath)) return undefined
    route = rawPath
  } else if (rawPath.startsWith('./') || rawPath.startsWith('../')) {
    const sourceDir = path.dirname(options.sourceFile)
    const resolved = path.normalize(path.join(sourceDir, rawPath))
    if (!isSourcePath(resolved)) return undefined
    if (options.passthroughPrefixes.some((prefix) => resolved === prefix || resolved.startsWith(`${prefix}/`))) {
      route = resolved
    } else if (options.publishedUrls?.has(resolved)) {
      route = resolved
    } else {
      route = pagePaths.media(resolved)
    }
  } else {
    if (!isSourcePath(rawPath)) return undefined
    if (options.passthroughPrefixes.some((prefix) => rawPath === prefix || rawPath.startsWith(`${prefix}/`))) {
      route = rawPath
    } else if (options.publishedUrls?.has(rawPath)) {
      route = rawPath
    } else {
      return undefined
    }
  }

  const relative = relativeUrl(options.pageUrl, route)
  return `${relative}${query}${fragment === undefined ? '' : `#${fragment}`}`
}
