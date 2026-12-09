import path from 'node:path/posix'

/**
 * Site-relative page paths, matching the original reader's published URLs so the
 * two readers can be compared page by page and existing links keep working.
 */
export const pagePaths = {
  home: 'index.html',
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

/** A link from one page to another, relative so published pages work under any mount. */
export function relativeUrl(from: string, to: string): string {
  const [target, fragment] = splitFragment(to)
  if (target === '' && fragment !== undefined) return `#${fragment}`
  let relative = path.relative(path.dirname(`/${from}`), `/${target}`)
  if (target.endsWith('/')) relative += '/'
  if (relative === '') relative = path.basename(target)
  return fragment === undefined ? relative : `${relative}#${fragment}`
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
