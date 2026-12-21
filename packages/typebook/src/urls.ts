import path from 'node:path/posix'
import { isSourcePath } from './source-paths.ts'

/**
 * Site-relative page paths, matching the original reader's published URLs so the
 * two readers can be compared page by page and existing links keep working.
 */
export const pagePaths = {
  home: 'index.html',
  apiHome: 'api/index.html',
  guide: (segments: readonly string[]) => `documents/${segments.map(urlSegment).join('.')}.html`,
  module: (module: string) => `modules/${module}.html`,
  declaration: (directory: string, module: string, name: string) => `${directory}/${module}.${name}.html`,
  sourceFile: (file: string) => `files/${file}.html`,
  media: (file: string) => `_media/${file}`,
  search: 'search.html',
  files: 'files/index.html',
  gettingStarted: 'getting-started/index.html',
  onboarding: (id: string) => (id === 'index' ? 'getting-started/index.html' : `getting-started/${id}.html`),
  directory: (directory: string) => (directory ? `files/${directory}/index.html` : 'files/index.html'),
} as const

export function urlSegment(label: string): string {
  return label.replaceAll(' ', '_')
}

/** Whether `url` is an absolute external URL with a scheme such as `https:` or `http:`. */
export function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** A link from one page to another, relative so published pages work under any mount. */
export function relativeUrl(from: string, to: string): string {
  if (isExternalUrl(to)) return to
  const [target, fragment] = splitFragment(to)
  if (target === '' && fragment !== undefined) return `#${fragment}`
  let relative = path.relative(path.dirname(`/${from}`), `/${target}`)
  if (target.endsWith('/')) relative += '/'
  if (relative === '') relative = path.basename(target)
  return fragment === undefined ? relative : `${relative}#${fragment}`
}

/**
 * Normalizes a configured navigation href into either an external `http(s):`
 * URL or a canonical site-relative route (e.g. `/manifesto/` → `manifesto/index.html`).
 */
export function normalizeSectionHref(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} must be a non-empty URL or site-relative route`)
  if (isExternalUrl(trimmed)) return trimmed
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//'))
    throw new Error(`${label} must be a site-relative route or http(s) URL; got ${JSON.stringify(value)}`)
  const [rawPath, fragment] = splitFragment(trimmed)
  if (rawPath.includes('?')) throw new Error(`${label} must not contain a query string; got ${JSON.stringify(value)}`)
  const stripped = rawPath.replace(/^\/+/, '')
  const route = stripped === '' || stripped.endsWith('/') ? `${stripped}index.html` : stripped
  if (!isSourcePath(route)) throw new Error(`${label} must stay within the site root without "." or ".." segments; got ${JSON.stringify(value)}`)
  return fragment === undefined ? route : `${route}#${fragment}`
}

/** Reserved site route prefixes that authored page permalinks cannot shadow. */
const reservedRoutePrefixes = ['_reader/', '_media/', '_capture/', '_client/']

/**
 * Normalizes a frontmatter `permalink` (e.g. `/manifesto/index.html`, `/why/`,
 * or `why/index.html`) into a canonical site-relative HTML path.
 */
export function normalizePermalink(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//') || trimmed.includes('?') || trimmed.includes('#'))
    throw new Error(`${label} must be a site-relative HTML path without scheme, query, or fragment; got ${JSON.stringify(value)}`)
  const stripped = trimmed.replace(/^\/+/, '')
  let route: string
  if (stripped === '' || stripped.endsWith('/')) {
    route = `${stripped}index.html`
  } else {
    const base = path.basename(stripped)
    route = base.includes('.') ? stripped : `${stripped}/index.html`
  }
  if (!isSourcePath(route) || !route.endsWith('.html'))
    throw new Error(`${label} must resolve to an .html path within the site root; got ${JSON.stringify(value)}`)
  if (reservedRoutePrefixes.some((prefix) => route.startsWith(prefix)))
    throw new Error(`${label} cannot use reserved prefix ${route.split('/')[0]}/; got ${JSON.stringify(value)}`)
  return route
}

/**
 * Resolves a declared page or site asset (`scripts`, `stylesheets`,
 * `environmentControl`) into a subpath-safe site route (or external `http(s):`
 * URL). Leading `/` root-relative paths and escaping `..` traversals are rejected.
 */
export function resolveAssetRoute(
  value: string,
  fromDirectory: string,
  passthroughPrefixes: readonly string[],
  label: string,
): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} must be a non-empty asset path`)
  if (isExternalUrl(trimmed)) return trimmed
  if (trimmed.startsWith('/') || trimmed.startsWith('//'))
    throw new Error(`${label} must be relative or site-relative without a leading "/" so subpath mounts work; got ${JSON.stringify(value)}`)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed))
    throw new Error(`${label} must be a relative asset path or http(s) URL; got ${JSON.stringify(value)}`)
  if (trimmed.includes('?') || trimmed.includes('#'))
    throw new Error(`${label} must not contain a query string or fragment; got ${JSON.stringify(value)}`)
  if (trimmed.startsWith('_media/') || trimmed.startsWith('_reader/') || trimmed.startsWith('_client/')) {
    if (!isSourcePath(trimmed))
      throw new Error(`${label} must not contain "." or ".." segments; got ${JSON.stringify(value)}`)
    return trimmed
  }
  if (trimmed.startsWith('./') || trimmed.startsWith('../')) {
    const resolved = path.normalize(path.join(fromDirectory, trimmed))
    if (!isSourcePath(resolved))
      throw new Error(`${label} resolves outside the project root; got ${JSON.stringify(value)}`)
    return pagePaths.media(resolved)
  }
  if (!isSourcePath(trimmed))
    throw new Error(`${label} must be a valid project-relative path; got ${JSON.stringify(value)}`)
  if (passthroughPrefixes.some((prefix) => trimmed.startsWith(`${prefix}/`))) return trimmed
  return pagePaths.media(trimmed)
}

export function splitFragment(url: string): [string, string | undefined] {
  const index = url.indexOf('#')
  if (index < 0) return [url, undefined]
  return [url.slice(0, index), url.slice(index + 1)]
}

/**
 * A member's anchor where its declaration is presented: its own on the
 * declaration's page, and under the definition's anchor where the declaration
 * is a section or a supporting definition of another page.
 */
export function memberAnchor(definition: string | undefined, member: string): string {
  return definition ? `${definition}-${member}` : member
}

/** TypeDoc-compatible heading anchors. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}
