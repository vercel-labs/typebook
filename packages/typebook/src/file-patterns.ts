/**
 * Path patterns, as an authored file list and the project's `files.include`
 * write them. `*` matches within one path segment and `**` matches any number
 * of directories; every other character is itself. A pattern chooses among
 * names it is given, and so never reads the filesystem.
 */
import { isSourcePath } from './source-paths.ts'

export function isFilePattern(entry: string): boolean {
  return entry.includes('*')
}

/**
 * A file list's directory as files are named: no trailing `/`, and the project
 * root, written `.`, as the empty path every published file is under.
 */
export function listDirectory(authored: string): string {
  const directory = authored.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  if (directory === '.' || directory === '') return ''
  if (authored.startsWith('/') || directory.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'))
    throw new Error(`A file list's directory is a path inside the project: ${authored}`)
  return directory
}

/**
 * Compile a pattern using the reader's canonical project-relative path syntax.
 * Wildcards affect matching, not the rules for naming a path.
 */
export function filePattern(pattern: string): ((file: string) => boolean) | undefined {
  if (!isSourcePath(pattern)) return undefined
  const segments = pattern.split('/')
  const expression = segments
    .map((segment, index) => {
      const last = index === segments.length - 1
      if (segment === '**') return last ? '.+' : '(?:[^/]+/)*'
      return segment.split(/\*+/).map(escapeExpression).join('[^/]*') + (last ? '' : '/')
    })
    .join('')
  const matches = new RegExp(`^${expression}$`)
  return (file) => matches.test(file)
}

/** The published files under `directory` (`listDirectory`'s) that `pattern` matches, by path. */
export function matchingFiles(pattern: string, directory: string, published: readonly string[]): readonly string[] {
  const matches = filePattern(pattern)
  if (!matches) throw new Error(`File list pattern must be a relative path inside ${directory || 'the project'}: ${pattern}`)
  const prefix = directory && `${directory}/`
  return published
    .filter((file) => file.startsWith(prefix) && matches(file.slice(prefix.length)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function escapeExpression(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}
