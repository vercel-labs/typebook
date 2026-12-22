import { parseDocument } from 'yaml'
import { normalizePermalink } from './urls.ts'

export const pageLayouts = ['reader', 'editorial', 'lab', 'stage', 'chromeless'] as const
export type PageLayout = (typeof pageLayouts)[number]

export interface Authored {
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly body: string
  /** Line of the body's first line within the file, for source destinations. */
  readonly bodyLine: number
}

/** Front matter is YAML between `---` fences; invalid YAML is reported with its file and position. */
export function splitFrontmatter(text: string, file: string): Authored {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { frontmatter: {}, body: normalized, bodyLine: 1 }
  const end = normalized.indexOf('\n---\n', 3)
  const closing = end < 0 && normalized.endsWith('\n---') ? normalized.length - 4 : end
  if (closing < 0) throw new Error(`${file}: front matter has no closing ---`)
  const document = parseDocument(normalized.slice(4, closing + 1), { uniqueKeys: true, prettyErrors: true })
  if (document.errors.length)
    throw new Error(`${file}: invalid front matter\n${document.errors.map((error) => error.message).join('\n')}`)
  const value: unknown = document.toJS()
  if (value !== null && (typeof value !== 'object' || Array.isArray(value)))
    throw new Error(`${file}: front matter must be a mapping`)
  const body = normalized.slice(closing + 5)
  return {
    frontmatter: (value ?? {}) as Record<string, unknown>,
    body,
    bodyLine: normalized.slice(0, closing + 5).split('\n').length,
  }
}

export function frontmatterString(authored: Authored, key: string): string | undefined {
  const value = authored.frontmatter[key]
  return typeof value === 'string' ? value : undefined
}

/** A mapping of labels to strings, such as `children` or `link`. */
export function frontmatterMapping(authored: Authored, key: string): Readonly<Record<string, string>> {
  const value = authored.frontmatter[key]
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`front matter ${key} must be a mapping`)
  const mapping: Record<string, string> = {}
  for (const [label, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') throw new Error(`front matter ${key}.${label} must be a string`)
    mapping[label] = entry
  }
  return mapping
}

export function frontmatterList(authored: Authored, key: string): readonly string[] {
  const value = authored.frontmatter[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string'))
    throw new Error(`front matter ${key} must be a list of strings`)
  return value as string[]
}

/** The page layout mode declared in front matter; defaults to `'reader'`. */
export function frontmatterLayout(authored: Authored, file: string): PageLayout {
  const value = authored.frontmatter['layout']
  if (value === undefined || value === null) return 'reader'
  if (typeof value === 'string' && (pageLayouts as readonly string[]).includes(value)) return value as PageLayout
  throw new Error(`${file}: front matter layout must be one of ${pageLayouts.join(', ')}; got ${JSON.stringify(value)}`)
}

/** An optional explicit site-relative HTML permalink declared in front matter. */
export function frontmatterPermalink(authored: Authored, file: string): string | undefined {
  const value = authored.frontmatter['permalink']
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`${file}: front matter permalink must be a string`)
  return normalizePermalink(value, `${file}: front matter permalink`)
}

/**
 * An optional `environmentControl` module path declared in front matter.
 * Returns `undefined` when omitted (inherit site default), `null` when
 * explicitly disabled (`false` or `null`), or the authored module specifier.
 */
export function frontmatterEnvironmentControl(authored: Authored, file: string): string | null | undefined {
  if (!Object.hasOwn(authored.frontmatter, 'environmentControl')) return undefined
  const value = authored.frontmatter['environmentControl']
  if (value === undefined) return undefined
  if (value === null || value === false) return null
  if (typeof value === 'string' && value.trim()) return value.trim()
  throw new Error(`${file}: front matter environmentControl must be a non-empty string or false`)
}

/** The text of the `# Heading` a document's body opens with, as authored. */
export function firstHeading(body: string): string | undefined {
  return /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
}
