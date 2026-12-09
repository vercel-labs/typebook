import { parseDocument } from 'yaml'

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

/** The text of the `# Heading` a document's body opens with, as authored. */
export function firstHeading(body: string): string | undefined {
  return /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
}
