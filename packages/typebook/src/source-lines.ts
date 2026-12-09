/** A displayed TypeScript source line and its offsets in the original text. */
export interface SourceLine {
  readonly start: number
  readonly end: number
}

/** TypeScript counts CRLF once, and also counts CR, LF, U+2028 and U+2029 as line breaks. */
export function sourceLines(text: string): readonly SourceLine[] {
  const lines: SourceLine[] = []
  let start = 0
  for (const match of text.matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    lines.push({ start, end: match.index })
    start = match.index + match[0].length
  }
  lines.push({ start, end: text.length })
  return lines
}

/** Convert an LSP position to an original-text offset. LSP recognizes CR and LF, not Unicode separators. */
export function lspOffset(text: string, position: { readonly line: number; readonly character: number }): number | undefined {
  if (position.line < 0 || position.character < 0) return undefined
  let line = 0, start = 0
  for (const match of text.matchAll(/\r\n|[\r\n]/g)) {
    if (line === position.line) return position.character <= match.index - start ? start + position.character : undefined
    line++
    start = match.index + match[0].length
  }
  return line === position.line && position.character <= text.length - start ? start + position.character : undefined
}

/** The one-based displayed line containing an original-text offset. */
export function sourceLineAt(text: string, offset: number): number {
  const lines = sourceLines(text)
  let low = 0, high = lines.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (lines[middle]!.start <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}
