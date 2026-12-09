import path from 'node:path/posix'

/** What a module's entry file says about the module in its `@packageDocumentation` comment. */
export interface ModuleComment {
  /** The comment's prose, before its first block tag, as Markdown. */
  readonly prose: string
  readonly title: string | undefined
  readonly category: string | undefined
  /** `@introduction`: a document path relative to the project root. */
  readonly introduction: string | undefined
  /** `@document`: document paths, resolved from the entry file's directory. */
  readonly documents: readonly string[]
}

/**
 * Reads the first leading JSDoc comment that declares `@packageDocumentation`.
 * The entry file is authored as documentation, so its comment is parsed as text
 * and needs no compiler.
 */
export function moduleComment(entryFile: string, text: string): ModuleComment {
  const comment = leadingComments(text).find((candidate) => /@packageDocumentation\b/.test(candidate)) ?? ''
  const lines = commentLines(comment)
  const firstTag = lines.findIndex((line) => /^@\w/.test(line.trim()))
  const prose = (firstTag < 0 ? lines : lines.slice(0, firstTag)).join('\n').trim()
  const tags = (name: string) =>
    lines.flatMap((line) => {
      const match = new RegExp(`^@${name}(?:\\s+(.*))?$`).exec(line.trim())
      return match?.[1] ? [match[1].trim()] : []
    })
  return {
    prose,
    title: tags('title')[0],
    category: tags('category')[0],
    introduction: tags('introduction')[0],
    documents: tags('document').map((file) => path.normalize(path.join(path.dirname(entryFile), file))),
  }
}

/** `/** … *\/` comments before the first statement. */
export function leadingComments(text: string): readonly string[] {
  const comments: string[] = []
  const pattern = /\s*(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/y
  for (let match = pattern.exec(text); match; match = pattern.exec(text))
    if (match[1]!.startsWith('/**')) comments.push(match[1]!)
  return comments
}

/** The body lines of a JSDoc comment without its delimiters and leading asterisks. */
export function commentLines(comment: string): readonly string[] {
  return comment
    .replace(/^\/\*\*/, '')
    .replace(/\*\/$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\* ?/, ''))
}

/** The first paragraph of a JSDoc comment's prose: what a summary row says about it. */
export function summaryOf(comment: string): string {
  const lines = commentLines(comment)
  const firstTag = lines.findIndex((line) => /^@\w/.test(line.trim()))
  const prose = (firstTag < 0 ? lines : lines.slice(0, firstTag)).join('\n').trim()
  return prose.split(/\n\s*\n/)[0]?.trim() ?? ''
}
