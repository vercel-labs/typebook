/** File-scoped selection at the reader boundary; the package owns the grammar. */
import { describeSelectionFailure, type Selection, type SelectionResult, type SourceRange } from '@typebook/declaration-selection'
import { sourceLines } from './source-lines.ts'

export type DeclarationLookup = (file: string, selector: string) => Selection
export const selectionKey = (file: string, selector: string): string => JSON.stringify([file, selector])

export function requireSelection(result: SelectionResult): Selection {
  if (!result.ok) throw new Error(describeSelectionFailure(result))
  return result
}

/** Split only outside JSON-quoted member names. Keep the quotes for the selector parser. */
export function selectionWords(text: string, separator: RegExp = /\s/): string[] {
  const words: string[] = []
  let start = 0, quoted = false, escaped = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (separator.test(char)) {
      if (at > start) words.push(text.slice(start, at))
      start = at + 1
    }
  }
  if (quoted) throw new Error(`Unclosed quoted name: ${text}`)
  if (start < text.length) words.push(text.slice(start))
  return words
}

/** A private member's # belongs to the selector, after the first delimiter. */
export function sourceAddress(reference: string): [string, string | undefined] {
  const at = reference.indexOf('#')
  return at < 0 ? [reference, undefined] : [reference.slice(0, at), reference.slice(at + 1)]
}

export function declarationTarget(base: string | undefined, target: string): string | undefined {
  if (target.startsWith('region=')) return undefined
  const selector = target.startsWith('declaration=') ? target.slice(12) : base === undefined ? undefined : `${base}${target.startsWith('[') ? '' : '.'}${target}`
  if (selector?.endsWith(':markers')) throw new Error('Declaration targets have no region markers')
  return selector
}

/** Exact substring and origin offsets, including when the declaration begins midway through a line. */
export function declarationExcerpt(text: string, selection: Selection) {
  const { start, end } = selection.excerpt
  const original = text.slice(start.offset, end.offset)
  const lines = sourceLines(original)
  // Rendering uses LF; inspection positions keep the original UTF-16 offsets.
  const code = lines.map(({ start, end }) => original.slice(start, end)).join('\n')
  const offsets = lines.map((line) => start.offset + line.start)
  return { code, offsets, lines: offsets.map((_, index) => start.line + index), line: start.line + 1 }
}

export function rangeLines(range: SourceRange): number[] {
  const last = range.end.line - (range.end.character === 0 ? 1 : 0)
  return Array.from({ length: last - range.start.line + 1 }, (_, index) => range.start.line + index)
}
