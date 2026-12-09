import { LanguageVariant, SyntaxKind as K, createScanner } from 'typescript/ast'
import { isSourceRegionMarker } from './onboarding/source-regions.ts'
import { sourceLines } from './source-lines.ts'

/**
 * Leading import declarations, in whole displayed lines. As in the earlier
 * reader, dynamic imports and the file's body stay visible. The scanner keeps
 * strings and comments from being mistaken for declaration boundaries; no type
 * query is needed to offer this reading control.
 */
export interface ImportLines {
  readonly start: number
  readonly end: number
  readonly count: number
  readonly collapsed: 'import …' | 'import { … }'
}

export function leadingImportLines(source: string): ImportLines | undefined {
  const scanner = createScanner(true, LanguageVariant.Standard, source)
  const tokens: { kind: K; start: number; end: number; text: string }[] = []
  let exhausted = false
  // Only read the import prefix. Scanning the body requires parser-directed
  // template/JSX rescans, and the scanner alone can stop advancing there.
  const token = (index: number) => {
    while (index >= tokens.length && !exhausted) {
      const kind = scanner.scan()
      if (kind === K.EndOfFile) { exhausted = true; break }
      const start = scanner.getTokenStart(), end = scanner.getTokenEnd()
      tokens.push({ kind, start, end, text: scanner.getTokenText() })
      // Malformed input must also finish. Keep the boundary token so a body
      // sharing an import's last line still prevents that line from folding.
      if (end <= start) exhausted = true
    }
    return tokens[index]
  }
  const lines = sourceLines(source)
  const lineAt = (at: number) => lines.findIndex((line) => at >= line.start && at <= line.end)
  let cursor = 0, count = 0, end = -1
  // Contextual keywords (assert, module, async, ...) are valid binding names.
  const bindingName = (kind: K) => kind === K.Identifier || kind > K.LastReservedWord
  let collapsed: ImportLines['collapsed'] = 'import …'
  const first = token(0)
  const start = first?.kind === K.ImportKeyword ? lineAt(first.start) : -1
  if (start < 0) return undefined
  // Keep any text before the first import on its own line visible.
  if (source.slice(lines[start]!.start, token(0)!.start).trim()) return undefined
  const balanced = (open: K, close: K): boolean => {
    if (token(cursor)?.kind !== open) return false
    let depth = 0
    while (token(cursor) !== undefined) {
      const kind = token(cursor++)!.kind
      if (kind === open) depth++
      if (kind === close && --depth === 0) return true
    }
    return false
  }
  while (token(cursor)?.kind === K.ImportKeyword) {
    cursor++
    const next = token(cursor)?.kind
    if (next === K.OpenParenToken || next === K.DotToken) break
    if (next !== K.StringLiteral) {
      // Named bindings may contain string-literal names. Skip their braces
      // before looking for the module specifier or an import-equals require.
      while (token(cursor) !== undefined && token(cursor)?.kind !== K.EqualsToken &&
        !(token(cursor)?.kind === K.FromKeyword && token(cursor + 1)?.kind === K.StringLiteral)) {
        if (token(cursor)?.kind === K.OpenBraceToken) {
          if (count === 0) collapsed = 'import { … }'
          if (!balanced(K.OpenBraceToken, K.CloseBraceToken)) return undefined
        } else if (bindingName(token(cursor)!.kind) || token(cursor)!.kind === K.AsteriskToken || token(cursor)!.kind === K.CommaToken) cursor++
        else return undefined
      }
      if (token(cursor)?.kind === K.EqualsToken) {
        cursor++
        if (token(cursor)?.text === 'require' && token(cursor + 1)?.kind === K.OpenParenToken) {
          cursor++
          if (!balanced(K.OpenParenToken, K.CloseParenToken)) break
        } else {
          if (!token(cursor) || !bindingName(token(cursor++)!.kind)) break
          while (token(cursor)?.kind === K.DotToken) {
            cursor++
            if (!token(cursor) || !bindingName(token(cursor++)!.kind)) return undefined
          }
        }
      } else {
        cursor++ // from
        if (token(cursor++)?.kind !== K.StringLiteral) break
      }
    } else cursor++
    if ((token(cursor)?.kind === K.WithKeyword || token(cursor)?.text === 'assert') && token(cursor + 1)?.kind === K.OpenBraceToken) {
      cursor++
      if (!balanced(K.OpenBraceToken, K.CloseBraceToken)) break
    }
    if (token(cursor)?.kind === K.SemicolonToken) cursor++
    const last = lineAt(token(cursor - 1)!.end)
    // Never hide a statement sharing the import's last line.
    if (token(cursor) && lineAt(token(cursor)!.start) === last) break
    end = last
    count++
  }
  if (!count) return undefined
  // Excerpts normally remove markers first. Files and explicit marker examples
  // retain them, including boundaries between two import declarations.
  if (lines.slice(start, end + 1).some((line) => isSourceRegionMarker(source.slice(line.start, line.end)))) return undefined
  return { start, end, count, collapsed }
}
