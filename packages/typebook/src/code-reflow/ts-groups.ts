import { LanguageVariant, SyntaxKind, createScanner, tokenIsIdentifierOrKeyword } from 'typescript/ast'
import { sourceLines } from '../source-lines.ts'
import { indentColumns, type DocNode, type LineDoc } from './doc.ts'

interface Token {
  readonly kind: SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
}

interface RawBreak {
  readonly wsStart: number
  readonly wsEnd: number
  readonly flat: string
  readonly indentOffset: number
  readonly visualOnly?: boolean
}

interface RawGroup {
  readonly start: number
  readonly end: number
  readonly breaks: readonly RawBreak[]
}

interface GroupTree {
  readonly start: number
  readonly end: number
  readonly breaks: readonly RawBreak[]
  readonly children: GroupTree[]
}

/**
 * Builds per-authored-line Wadler-Lindig `DocNode` trees synchronously using the
 * TypeScript scanner (`typescript/ast`). Preserves every authored newline and UTF-16
 * slice offset so Shiki tokens, `twoslash` `NameMark`s, callouts, highlights,
 * import folding, and canonical Copy remain 100% intact.
 */
export function buildTsLineDocs(code: string): readonly LineDoc[] {
  const tokens = scanTokens(code)
  const lines = sourceLines(code)
  let tokCursor = 0

  return lines.map(({ start: lineStart, end: lineEnd }, lineIndex) => {
    const lineText = code.slice(lineStart, lineEnd)
    const leading = /^[\t ]*/.exec(lineText)?.[0] ?? ''
    const leadingColumns = indentColumns(leading)
    const commentMatch = /^[\t ]*(?:\/{2,}|\/\*+|\*(?!\/))[\t ]*/.exec(lineText)
    const continuationColumns = commentMatch ? indentColumns(commentMatch[0]) : leadingColumns

    while (tokCursor < tokens.length && tokens[tokCursor]!.end <= lineStart) tokCursor++
    const lineTokens: Token[] = []
    let scan = tokCursor
    while (scan < tokens.length && tokens[scan]!.start < lineEnd) {
      const tok = tokens[scan]!
      if (tok.start >= lineStart && tok.end <= lineEnd) lineTokens.push(tok)
      scan++
    }
    tokCursor = scan

    const rawGroups = commentMatch || lineTokens.length === 0 ? [] : extractLineGroups(code, lineStart, lineTokens)
    const forest = nestGroups(rawGroups)
    const nodes = emitRange(code, lineStart, lineEnd, forest, [], leadingColumns)
    return { lineIndex, baseIndent: leading, leadingColumns, continuationColumns, nodes }
  })
}

function scanTokens(text: string): Token[] {
  const tokens: Token[] = []
  const scanner = createScanner(true, LanguageVariant.Standard, text)
  const substitutions: number[] = []
  let depth = 0
  let previous: SyntaxKind = SyntaxKind.Unknown

  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && beginsExpression(previous)) {
      kind = scanner.reScanSlashToken()
    } else if (kind === SyntaxKind.CloseBraceToken && substitutions.at(-1) === depth - 1) {
      substitutions.pop()
      depth--
      kind = scanner.reScanTemplateToken(false)
    } else if (kind === SyntaxKind.OpenBraceToken) {
      depth++
    } else if (kind === SyntaxKind.CloseBraceToken) {
      depth--
    }
    if (kind === SyntaxKind.TemplateHead || kind === SyntaxKind.TemplateMiddle) substitutions.push(depth++)

    const start = scanner.getTokenStart()
    const end = scanner.getTokenEnd()
    tokens.push({ kind, start, end, text: text.slice(start, end) })
    const isProperty: boolean = previous === SyntaxKind.DotToken || previous === SyntaxKind.QuestionDotToken
    const isValueIdent: boolean =
      kind === SyntaxKind.Identifier ||
      kind === SyntaxKind.PrivateIdentifier ||
      (tokenIsIdentifierOrKeyword(kind) && (isProperty || !expressionKeywords.has(kind)))
    previous = isValueIdent ? SyntaxKind.Identifier : kind
  }
  return tokens
}

function beginsExpression(token: SyntaxKind): boolean {
  if (token === SyntaxKind.Identifier || token === SyntaxKind.PrivateIdentifier) return false
  if (token >= SyntaxKind.FirstLiteralToken && token <= SyntaxKind.LastTemplateToken) {
    return token === SyntaxKind.TemplateHead || token === SyntaxKind.TemplateMiddle
  }
  if (token === SyntaxKind.CloseParenToken || token === SyntaxKind.CloseBracketToken) return false
  return !valueKeywords.has(token)
}

const expressionKeywords = new Set([
  SyntaxKind.ReturnKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.DefaultKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.ExportKeyword,
  SyntaxKind.ExtendsKeyword,
  SyntaxKind.ImplementsKeyword,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
])

const valueKeywords = new Set([
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
])

function extractLineGroups(code: string, lineStart: number, tokens: readonly Token[]): RawGroup[] {
  const groups: RawGroup[] = []
  const matchingClose = computeBracketMatches(tokens)

  const parseSegment = (from: number, to: number): void => {
    if (from > to) return
    const items = splitTopLevel(tokens, matchingClose, from, to, isItemSep)
    if (items.length > 1) {
      // A line with an unmatched opener before `,`/`;` items (for example
      // `function f(a: A, b: B, options: {` whose `)` closes on a later line)
      // groups from that opener so parameters break cleanly at `(` and `,`.
      let unmatchedOpen = -1
      const [firstStart, firstEnd] = items[0]!
      for (let i = firstStart; i < firstEnd; i++) {
        const close = matchingClose.get(i)
        if (close !== undefined && close <= firstEnd) {
          i = close
          continue
        }
        const k = tokens[i]!.kind
        if (
          (k === SyntaxKind.OpenParenToken ||
            k === SyntaxKind.OpenBracketToken ||
            k === SyntaxKind.OpenBraceToken) &&
          !matchingClose.has(i)
        ) {
          unmatchedOpen = i
        }
      }
      const breaks: RawBreak[] = []
      const indentOffset = unmatchedOpen >= 0 ? 2 : 0
      if (unmatchedOpen >= 0) {
        const openWs = whitespaceAfter(code, tokens[unmatchedOpen]!.end, tokens[unmatchedOpen + 1]!.start)
        breaks.push({ wsStart: openWs.start, wsEnd: openWs.end, flat: openWs.flat, indentOffset })
      }
      for (let idx = 0; idx < items.length - 1; idx++) {
        const sepTok = findSeparatorToken(tokens, items[idx]![1], items[idx + 1]![0])
        if (sepTok >= 0) {
          const ws = whitespaceAfter(code, tokens[sepTok]!.end, tokens[sepTok + 1]!.start)
          breaks.push({ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat ? ' ' : '', indentOffset })
        }
      }
      if (breaks.length > 0) {
        groups.push({
          start: tokens[unmatchedOpen >= 0 ? unmatchedOpen : from]!.start,
          end: tokens[to]!.end,
          breaks,
        })
      }
      if (unmatchedOpen >= 0) {
        if (unmatchedOpen > firstStart) parseSegment(firstStart, unmatchedOpen - 1)
        parseSegment(unmatchedOpen + 1, firstEnd)
        for (let idx = 1; idx < items.length; idx++) parseSegment(items[idx]![0], items[idx]![1])
      } else {
        for (const [s, e] of items) parseSegment(s, e)
      }
      return
    }

    // 1. Ternary `cond ? whenTrue : whenFalse`
    const ternary = findTopLevelTernary(tokens, matchingClose, from, to)
    if (ternary && ternary.q > from && ternary.c > ternary.q) {
      const wsQ = whitespaceBefore(code, tokens[ternary.q - 1]!.end, tokens[ternary.q]!.start)
      const wsC = whitespaceBefore(code, tokens[ternary.c - 1]!.end, tokens[ternary.c]!.start)
      groups.push({
        start: tokens[from]!.start,
        end: tokens[to]!.end,
        breaks: [
          { wsStart: wsQ.start, wsEnd: wsQ.end, flat: wsQ.flat, indentOffset: 2 },
          { wsStart: wsC.start, wsEnd: wsC.end, flat: wsC.flat, indentOffset: 2 },
        ],
      })
      parseSegment(from, ternary.q - 1)
      parseSegment(ternary.q + 1, ternary.c - 1)
      parseSegment(ternary.c + 1, to)
      return
    }

    // 2. Arrow `=> body` (unless body starts with `{` or `(`, which breaks internally)
    const arrow = findTopLevelToken(tokens, matchingClose, from, to, SyntaxKind.EqualsGreaterThanToken)
    if (arrow > from && arrow < to) {
      const rhsStart = tokens[arrow + 1]!.kind
      if (rhsStart !== SyntaxKind.OpenBraceToken && rhsStart !== SyntaxKind.OpenParenToken) {
        const ws = whitespaceAfter(code, tokens[arrow]!.end, tokens[arrow + 1]!.start)
        groups.push({
          start: tokens[from]!.start,
          end: tokens[to]!.end,
          breaks: [{ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat, indentOffset: 2 }],
        })
      }
      parseSegment(from, arrow - 1)
      parseSegment(arrow + 1, to)
      return
    }

    // 3. Assignment `=` (e.g. `const prefix = ...`, `options: { ... } = { ... }`),
    // skipping `>=` which TS's scanner emits as adjacent `>` + `=`.
    const eq = findTopLevelToken(tokens, matchingClose, from, to, SyntaxKind.EqualsToken)
    if (
      eq > from &&
      eq < to &&
      !(tokens[eq - 1]!.kind === SyntaxKind.GreaterThanToken && tokens[eq - 1]!.end === tokens[eq]!.start)
    ) {
      const rhsStart = tokens[eq + 1]!.kind
      if (
        rhsStart !== SyntaxKind.OpenBraceToken &&
        rhsStart !== SyntaxKind.OpenBracketToken &&
        rhsStart !== SyntaxKind.OpenParenToken
      ) {
        const ws = whitespaceAfter(code, tokens[eq]!.end, tokens[eq + 1]!.start)
        groups.push({
          start: tokens[from]!.start,
          end: tokens[to]!.end,
          breaks: [{ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat, indentOffset: 2 }],
        })
      }
      parseSegment(from, eq - 1)
      parseSegment(eq + 1, to)
      return
    }

    // 4. Property/type colon `:` (`includeTimestamps: boolean`, `includeTimestamps: true`)
    const colon = findTopLevelColon(tokens, matchingClose, from, to)
    if (colon > from && colon < to) {
      const rhsStart = tokens[colon + 1]!.kind
      if (
        rhsStart !== SyntaxKind.OpenBraceToken &&
        rhsStart !== SyntaxKind.OpenBracketToken &&
        rhsStart !== SyntaxKind.OpenParenToken
      ) {
        const ws = whitespaceAfter(code, tokens[colon]!.end, tokens[colon + 1]!.start)
        groups.push({
          start: tokens[from]!.start,
          end: tokens[to]!.end,
          breaks: [{ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat, indentOffset: 2 }],
        })
      }
      parseSegment(from, colon - 1)
      parseSegment(colon + 1, to)
      return
    }

    // 5. Binary logical / union / intersection operators (`&&`, `||`, `??`, `|`, `&`)
    const binOps = findTopLevelTokens(tokens, matchingClose, from, to, binaryBreakKinds)
    if (binOps.length > 0) {
      const breaks = binOps.map((idx) => {
        const ws = whitespaceBefore(code, tokens[idx - 1]!.end, tokens[idx]!.start)
        return { wsStart: ws.start, wsEnd: ws.end, flat: ws.flat, indentOffset: 2 }
      })
      groups.push({ start: tokens[from]!.start, end: tokens[to]!.end, breaks })
      let prev = from
      for (const idx of binOps) {
        parseSegment(prev, idx - 1)
        prev = idx + 1
      }
      parseSegment(prev, to)
      return
    }

    // 6. Member chains (`.prop`, `?.prop`) and brackets / template literals within segment
    parsePrimaryAndBrackets(from, to)
  }

  const parsePrimaryAndBrackets = (from: number, to: number): void => {
    // Collect `.` / `?.` property-access chain breaks when there is non-whitespace before `.` on this line.
    const dotBreaks: RawBreak[] = []
    let chainStartIdx = -1
    let i = from
    while (i <= to) {
      const tok = tokens[i]!
      const close = matchingClose.get(i)
      if (close !== undefined) {
        if (tok.kind === SyntaxKind.TemplateHead) {
          handleTemplate(i, close)
        } else {
          handleBracket(i, close)
        }
        i = close + 1
        continue
      }
      if ((tok.kind === SyntaxKind.DotToken || tok.kind === SyntaxKind.QuestionDotToken) && i > from) {
        if (/[^\t ]/.test(code.slice(lineStart, tok.start))) {
          if (chainStartIdx < 0) chainStartIdx = from
          const ws = whitespaceBefore(code, tokens[i - 1]!.end, tok.start)
          dotBreaks.push({ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat, indentOffset: 2 })
        }
      }
      i++
    }
    if (dotBreaks.length > 0 && chainStartIdx >= 0) {
      groups.push({ start: tokens[chainStartIdx]!.start, end: tokens[to]!.end, breaks: dotBreaks })
    }
  }

  const handleTemplate = (headIdx: number, tailIdx: number): void => {
    const breaks: RawBreak[] = []
    const head = tokens[headIdx]!
    if (head.text.length > 3 && head.text.endsWith('${')) {
      breaks.push({ wsStart: head.end - 2, wsEnd: head.end - 2, flat: '', indentOffset: 2, visualOnly: true })
    }
    // Walk spans inside the template: head -> expr -> (TemplateMiddle -> expr)* -> TemplateTail
    let pos = headIdx + 1
    while (pos < tailIdx) {
      const exprStart = pos
      let depth = 0
      while (pos < tailIdx) {
        const k = tokens[pos]!.kind
        if (k === SyntaxKind.OpenBraceToken || k === SyntaxKind.TemplateHead) depth++
        else if (k === SyntaxKind.CloseBraceToken) depth--
        else if (depth === 0 && (k === SyntaxKind.TemplateMiddle || k === SyntaxKind.TemplateTail)) break
        pos++
      }
      if (pos > exprStart) parseSegment(exprStart, pos - 1)
      const lit = tokens[pos]
      if (lit && lit.kind === SyntaxKind.TemplateMiddle && lit.text.endsWith('${')) {
        breaks.push({ wsStart: lit.end - 2, wsEnd: lit.end - 2, flat: '', indentOffset: 2, visualOnly: true })
      }
      pos++
    }
    if (breaks.length > 0) {
      groups.push({ start: head.start, end: tokens[tailIdx]!.end, breaks })
    }
  }

  const handleBracket = (openIdx: number, closeIdx: number): void => {
    const open = tokens[openIdx]!
    const close = tokens[closeIdx]!
    if (closeIdx <= openIdx + 1) return

    const innerFrom = openIdx + 1
    const innerTo = closeIdx - 1
    const items = splitTopLevel(tokens, matchingClose, innerFrom, innerTo, isCommaOrSemi)

    if (open.kind === SyntaxKind.OpenBraceToken) {
      if (items.length > 0) {
        const breaks: RawBreak[] = []
        const openWs = whitespaceAfter(code, open.end, tokens[innerFrom]!.start)
        breaks.push({ wsStart: openWs.start, wsEnd: openWs.end, flat: openWs.flat ? ' ' : '', indentOffset: 2 })
        for (let idx = 0; idx < items.length - 1; idx++) {
          const itemEndTok = items[idx]![1]
          const nextTok = items[idx + 1]![0]
          const sepTok = findSeparatorToken(tokens, itemEndTok, nextTok)
          if (sepTok >= 0) {
            const ws = whitespaceAfter(code, tokens[sepTok]!.end, tokens[sepTok + 1]!.start)
            breaks.push({ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat ? ' ' : '', indentOffset: 2 })
          }
        }
        const lastTok = tokens[items[items.length - 1]![1]]!
        const beforeCloseEnd = isCommaOrSemi(lastTok.kind) ? lastTok.start : lastTok.end
        const closeWs = whitespaceBefore(code, beforeCloseEnd, close.start)
        breaks.push({ wsStart: closeWs.start, wsEnd: closeWs.end, flat: closeWs.flat ? ' ' : '', indentOffset: 0 })
        groups.push({ start: open.start, end: close.end, breaks })
      }
      for (const [s, e] of items) parseSegment(s, e)
      return
    }

    if (open.kind === SyntaxKind.OpenBracketToken) {
      if (items.length > 0) {
        groups.push(buildSoftDelimitedGroup(code, tokens, openIdx, closeIdx, items))
      }
      for (const [s, e] of items) parseSegment(s, e)
      return
    }

    if (open.kind === SyntaxKind.LessThanToken) {
      const hasInnerBreakable =
        items.length > 1 ||
        Boolean(findTopLevelTernary(tokens, matchingClose, innerFrom, innerTo)) ||
        findTopLevelTokens(tokens, matchingClose, innerFrom, innerTo, typeBinaryBreakKinds).length > 0 ||
        findTopLevelColon(tokens, matchingClose, innerFrom, innerTo) >= 0 ||
        findTopLevelToken(tokens, matchingClose, innerFrom, innerTo, SyntaxKind.EqualsToken) >= 0 ||
        findTopLevelToken(tokens, matchingClose, innerFrom, innerTo, SyntaxKind.ExtendsKeyword) >= 0
      if (hasInnerBreakable) {
        groups.push(buildSoftDelimitedGroup(code, tokens, openIdx, closeIdx, items))
      }
      for (const [s, e] of items) parseSegment(s, e)
      return
    }

    // `(...)`: check whether to skip single untyped arrow param or hugged single-arg call
    if (open.kind === SyntaxKind.OpenParenToken) {
      const nextAfterClose = tokens[closeIdx + 1]?.kind
      const isSingleUntypedArrowParam =
        nextAfterClose === SyntaxKind.EqualsGreaterThanToken &&
        closeIdx === openIdx + 2 &&
        tokenIsIdentifierOrKeyword(tokens[openIdx + 1]!.kind)

      const prevBeforeOpen = openIdx > 0 ? tokens[openIdx - 1]!.kind : SyntaxKind.Unknown
      const isCallSite =
        tokenIsIdentifierOrKeyword(prevBeforeOpen) &&
        !nonCallKeywords.has(prevBeforeOpen) &&
        (openIdx < 2 || tokens[openIdx - 2]!.kind !== SyntaxKind.FunctionKeyword)
      const firstInnerKind = tokens[innerFrom]!.kind
      const isHuggedCall =
        isCallSite &&
        items.length === 1 &&
        (firstInnerKind === SyntaxKind.OpenParenToken ||
          firstInnerKind === SyntaxKind.OpenBraceToken ||
          firstInnerKind === SyntaxKind.OpenBracketToken ||
          firstInnerKind === SyntaxKind.AsyncKeyword ||
          (tokenIsIdentifierOrKeyword(firstInnerKind) && tokens[innerFrom + 1]?.kind === SyntaxKind.EqualsGreaterThanToken))

      const hasInnerBreakable =
        items.length > 1 ||
        Boolean(findTopLevelTernary(tokens, matchingClose, innerFrom, innerTo)) ||
        findTopLevelTokens(tokens, matchingClose, innerFrom, innerTo, binaryBreakKinds).length > 0 ||
        findTopLevelColon(tokens, matchingClose, innerFrom, innerTo) >= 0 ||
        findTopLevelToken(tokens, matchingClose, innerFrom, innerTo, SyntaxKind.EqualsToken) >= 0

      if (!isSingleUntypedArrowParam && !isHuggedCall && hasInnerBreakable) {
        groups.push(buildSoftDelimitedGroup(code, tokens, openIdx, closeIdx, items))
      }
      for (const [s, e] of items) parseSegment(s, e)
    }
  }

  parseSegment(0, tokens.length - 1)
  return groups
}

function buildSoftDelimitedGroup(
  code: string,
  tokens: readonly Token[],
  openIdx: number,
  closeIdx: number,
  items: readonly (readonly [number, number])[],
): RawGroup {
  const open = tokens[openIdx]!
  const close = tokens[closeIdx]!
  const breaks: RawBreak[] = []
  const openWs = whitespaceAfter(code, open.end, tokens[openIdx + 1]!.start)
  breaks.push({ wsStart: openWs.start, wsEnd: openWs.end, flat: openWs.flat, indentOffset: 2 })
  for (let idx = 0; idx < items.length - 1; idx++) {
    const sepTok = findSeparatorToken(tokens, items[idx]![1], items[idx + 1]![0])
    if (sepTok >= 0) {
      const ws = whitespaceAfter(code, tokens[sepTok]!.end, tokens[sepTok + 1]!.start)
      breaks.push({ wsStart: ws.start, wsEnd: ws.end, flat: ws.flat ? ' ' : '', indentOffset: 2 })
    }
  }
  const lastTok = tokens[items[items.length - 1]![1]]!
  const beforeClose = isCommaOrSemi(lastTok.kind) ? lastTok.start : lastTok.end
  const closeWs = whitespaceBefore(code, beforeClose, close.start)
  breaks.push({ wsStart: closeWs.start, wsEnd: closeWs.end, flat: closeWs.flat, indentOffset: 0 })
  return { start: open.start, end: close.end, breaks }
}

function canOpenGeneric(tokens: readonly Token[], index: number): boolean {
  const prev = tokens[index - 1]
  if (!prev || prev.end !== tokens[index]!.start) return false
  return tokenIsIdentifierOrKeyword(prev.kind) && !nonGenericBeforeLt.has(prev.kind)
}

function isValidGenericSpan(tokens: readonly Token[], openIdx: number, closeIdx: number, matches: ReadonlyMap<number, number>): boolean {
  if (closeIdx <= openIdx + 1) return false
  // A `>` immediately followed by `=` is `>=`; a `>` immediately followed by an
  // identifier or literal (like `c>d` or `total>0`) is a comparison, not a generic.
  const close = tokens[closeIdx]!
  const after = tokens[closeIdx + 1]
  if (after && close.end === after.start) {
    if (
      after.kind === SyntaxKind.EqualsToken ||
      after.kind === SyntaxKind.Identifier ||
      after.kind === SyntaxKind.NumericLiteral ||
      after.kind === SyntaxKind.BigIntLiteral ||
      after.kind === SyntaxKind.StringLiteral
    ) {
      return false
    }
  }
  let sawExtends = false
  let i = openIdx + 1
  while (i < closeIdx) {
    const closeNested = matches.get(i)
    if (closeNested !== undefined && closeNested < closeIdx) {
      i = closeNested + 1
      continue
    }
    const tok = tokens[i]!
    const kind = tok.kind
    if (valueOnlyInsideGeneric.has(kind)) return false
    if (kind === SyntaxKind.ExtendsKeyword) sawExtends = true
    // Value ternary `a<b ? c : d>` has `?` without `extends` (unlike conditional types).
    if (kind === SyntaxKind.QuestionToken && !sawExtends && tokens[i + 1]?.kind !== SyntaxKind.ColonToken) return false
    // JSX attributes `<Foo a={1}>` put two bare identifiers side by side at top level.
    if (kind === SyntaxKind.Identifier && tokens[i + 1]?.kind === SyntaxKind.Identifier) return false
    i++
  }
  return true
}

function computeBracketMatches(tokens: readonly Token[]): Map<number, number> {
  const matches = new Map<number, number>()
  const stack: { idx: number; kind: SyntaxKind }[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    const kind = tok.kind
    if (
      kind === SyntaxKind.OpenParenToken ||
      kind === SyntaxKind.OpenBraceToken ||
      kind === SyntaxKind.OpenBracketToken ||
      kind === SyntaxKind.TemplateHead
    ) {
      stack.push({ idx: i, kind })
    } else if (kind === SyntaxKind.LessThanToken) {
      if (canOpenGeneric(tokens, i)) stack.push({ idx: i, kind })
    } else if (kind === SyntaxKind.GreaterThanToken && stack.at(-1)?.kind === SyntaxKind.LessThanToken) {
      const openIdx = stack.pop()!.idx
      if (isValidGenericSpan(tokens, openIdx, i, matches)) matches.set(openIdx, i)
    } else if (kind === SyntaxKind.CloseParenToken) {
      while (stack.at(-1)?.kind === SyntaxKind.LessThanToken) stack.pop()
      if (stack.at(-1)?.kind === SyntaxKind.OpenParenToken) matches.set(stack.pop()!.idx, i)
    } else if (kind === SyntaxKind.CloseBraceToken) {
      while (stack.at(-1)?.kind === SyntaxKind.LessThanToken) stack.pop()
      if (stack.at(-1)?.kind === SyntaxKind.OpenBraceToken) matches.set(stack.pop()!.idx, i)
    } else if (kind === SyntaxKind.CloseBracketToken) {
      while (stack.at(-1)?.kind === SyntaxKind.LessThanToken) stack.pop()
      if (stack.at(-1)?.kind === SyntaxKind.OpenBracketToken) matches.set(stack.pop()!.idx, i)
    } else if (kind === SyntaxKind.TemplateTail) {
      while (stack.at(-1)?.kind === SyntaxKind.LessThanToken) stack.pop()
      if (stack.at(-1)?.kind === SyntaxKind.TemplateHead) matches.set(stack.pop()!.idx, i)
    }
  }
  return matches
}

function splitTopLevel(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  from: number,
  to: number,
  isSep: (k: SyntaxKind) => boolean,
): [number, number][] {
  const result: [number, number][] = []
  let start = from
  let i = from
  while (i <= to) {
    const close = matches.get(i)
    if (close !== undefined && close <= to) {
      i = close + 1
      continue
    }
    if (isSep(tokens[i]!.kind)) {
      if (i > start) result.push([start, i - 1])
      start = i + 1
    }
    i++
  }
  if (start <= to) result.push([start, to])
  return result
}

function findTopLevelToken(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  from: number,
  to: number,
  target: SyntaxKind,
): number {
  let i = from
  while (i <= to) {
    const close = matches.get(i)
    if (close !== undefined && close <= to) {
      i = close + 1
      continue
    }
    if (tokens[i]!.kind === target) return i
    i++
  }
  return -1
}

function findTopLevelTokens(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  from: number,
  to: number,
  targets: ReadonlySet<SyntaxKind>,
): number[] {
  const found: number[] = []
  let i = from
  while (i <= to) {
    const close = matches.get(i)
    if (close !== undefined && close <= to) {
      i = close + 1
      continue
    }
    if (targets.has(tokens[i]!.kind) && i > from) found.push(i)
    i++
  }
  return found
}

function findTopLevelColon(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  from: number,
  to: number,
): number {
  let i = from
  while (i <= to) {
    const close = matches.get(i)
    if (close !== undefined && close <= to) {
      i = close + 1
      continue
    }
    if (tokens[i]!.kind === SyntaxKind.ColonToken) return i
    i++
  }
  return -1
}

function findTopLevelTernary(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  from: number,
  to: number,
): { q: number; c: number } | undefined {
  let q = -1
  let depth = 0
  let i = from
  while (i <= to) {
    const close = matches.get(i)
    if (close !== undefined && close <= to) {
      i = close + 1
      continue
    }
    const kind = tokens[i]!.kind
    if (kind === SyntaxKind.QuestionToken && i > from && tokens[i + 1]?.kind !== SyntaxKind.ColonToken) {
      if (q < 0) q = i
      else depth++
    } else if (kind === SyntaxKind.ColonToken && q >= 0) {
      if (depth === 0) return { q, c: i }
      depth--
    }
    i++
  }
  return undefined
}

function findSeparatorToken(tokens: readonly Token[], afterItemEnd: number, beforeNextStart: number): number {
  for (let i = afterItemEnd; i <= beforeNextStart; i++) {
    if (isCommaOrSemi(tokens[i]!.kind)) return i
  }
  return -1
}

const isCommaOrSemi = (k: SyntaxKind) => k === SyntaxKind.CommaToken || k === SyntaxKind.SemicolonToken
const isItemSep = (k: SyntaxKind) => k === SyntaxKind.SemicolonToken || k === SyntaxKind.CommaToken

const binaryBreakKinds = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.BarToken,
  SyntaxKind.AmpersandToken,
])

const typeBinaryBreakKinds = new Set([SyntaxKind.BarToken, SyntaxKind.AmpersandToken])

const valueOnlyInsideGeneric = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.SemicolonToken,
])

const nonGenericBeforeLt = new Set([
  ...expressionKeywords,
  SyntaxKind.IfKeyword,
  SyntaxKind.ForKeyword,
  SyntaxKind.WhileKeyword,
  SyntaxKind.SwitchKeyword,
  SyntaxKind.CatchKeyword,
  SyntaxKind.FunctionKeyword,
  SyntaxKind.ConstKeyword,
  SyntaxKind.LetKeyword,
  SyntaxKind.VarKeyword,
])

const nonCallKeywords = new Set([
  SyntaxKind.IfKeyword,
  SyntaxKind.ForKeyword,
  SyntaxKind.WhileKeyword,
  SyntaxKind.SwitchKeyword,
  SyntaxKind.CatchKeyword,
  SyntaxKind.ReturnKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.FunctionKeyword,
])

function nestGroups(groups: readonly RawGroup[]): GroupTree[] {
  const sorted = [...groups].sort((a, b) => a.start - b.start || b.end - a.end)
  const roots: GroupTree[] = []
  const stack: GroupTree[] = []
  for (const g of sorted) {
    while (stack.length > 0 && g.start >= stack[stack.length - 1]!.end) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent && g.end > parent.end) continue
    if (parent && parent.start === g.start && parent.end === g.end) continue
    if (!parent && roots.some((r) => r.start === g.start && r.end === g.end)) continue
    const node: GroupTree = { ...g, children: [] }
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

function emitRange(
  code: string,
  start: number,
  end: number,
  childGroups: readonly GroupTree[],
  directBreaks: readonly RawBreak[],
  enclosingIndent: number,
): DocNode[] {
  type Event =
    | { readonly kind: 'group'; readonly pos: number; readonly group: GroupTree }
    | { readonly kind: 'break'; readonly pos: number; readonly brk: RawBreak }

  const events: Event[] = []
  for (const g of childGroups) events.push({ kind: 'group', pos: g.start, group: g })
  for (const b of directBreaks) {
    const insideChild = childGroups.some((g) =>
      b.wsStart === b.wsEnd ? b.wsStart > g.start && b.wsStart < g.end : b.wsStart >= g.start && b.wsEnd <= g.end,
    )
    if (!insideChild) events.push({ kind: 'break', pos: b.wsStart, brk: b })
  }
  events.sort((a, b) => a.pos - b.pos || (a.kind === b.kind ? 0 : a.kind === 'break' ? -1 : 1))

  const out: DocNode[] = []
  let cursor = start
  let childIndent = enclosingIndent
  for (const ev of events) {
    if (ev.kind === 'group') {
      if (ev.group.start < cursor) continue
      if (ev.group.start > cursor) out.push({ kind: 'slice', start: cursor, end: ev.group.start })
      const children = emitRange(code, ev.group.start, ev.group.end, ev.group.children, ev.group.breaks, childIndent)
      out.push({ kind: 'group', children })
      cursor = ev.group.end
    } else {
      if (ev.brk.wsStart < cursor) continue
      if (ev.brk.wsStart > cursor) out.push({ kind: 'slice', start: cursor, end: ev.brk.wsStart })
      out.push({
        kind: 'break',
        origStart: ev.brk.wsStart,
        origEnd: ev.brk.wsEnd,
        flat: ev.brk.flat,
        indent: enclosingIndent + ev.brk.indentOffset,
        ...(ev.brk.visualOnly ? { visualOnly: true } : {}),
      })
      childIndent = enclosingIndent + ev.brk.indentOffset
      cursor = ev.brk.wsEnd
    }
  }
  if (cursor < end) out.push({ kind: 'slice', start: cursor, end })
  return out
}

function nextNonWs(code: string, start: number, end: number): number {
  let i = start
  while (i < end && (code[i] === ' ' || code[i] === '\t')) i++
  return i
}

function whitespaceAfter(code: string, start: number, maxEnd: number): { start: number; end: number; flat: string } {
  const end = nextNonWs(code, start, maxEnd)
  return { start, end, flat: code.slice(start, end) }
}

function whitespaceBefore(code: string, minStart: number, end: number): { start: number; end: number; flat: string } {
  let start = end
  while (start > minStart && (code[start - 1] === ' ' || code[start - 1] === '\t')) start--
  return { start, end, flat: code.slice(start, end) }
}
