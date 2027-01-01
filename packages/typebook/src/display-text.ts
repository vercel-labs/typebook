import { LanguageVariant, SyntaxKind, createScanner } from 'typescript/ast'
import { isKeywordTypeKind } from 'typescript/ast/is'

/** One token of a compiler display, or of a definition as its author wrote it. */
export interface DisplayToken {
  readonly kind: SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
  /** A literal's value, apart from how it is quoted. */
  readonly value: string
  /** The token starts a line. */
  readonly lineBreak: boolean
}

/** A display's tokens, as TypeScript scans them: a string literal is one token, and so is each written part of a template literal. */
export function displayTokens(text: string): DisplayToken[] {
  const scanner = createScanner(true, LanguageVariant.Standard, text)
  const result = []
  // Braces opened inside a template literal's `${…}` end in its next part, not as a token.
  const braces: ('template' | 'brace')[] = []
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.TemplateHead) braces.push('template')
    else if (kind === SyntaxKind.OpenBraceToken) braces.push('brace')
    else if (kind === SyntaxKind.CloseBraceToken && braces.pop() === 'template') {
      kind = scanner.reScanTemplateToken(false)
      if (kind === SyntaxKind.TemplateMiddle) braces.push('template')
    }
    result.push({ kind, start: scanner.getTokenStart(), end: scanner.getTokenEnd(), text: scanner.getTokenText(), value: scanner.getTokenValue(), lineBreak: scanner.hasPrecedingLineBreak() })
  }
  return result
}

/**
 * A compiler display laid out as the reader lays out a definition: indented
 * by two where the compiler indents by four, and without the `;` that ends a
 * line. Only between tokens: a line inside a template literal is its value.
 */
export function formatDisplay(text: string): string {
  const scanned = displayTokens(text)
  const indented = (line: string) => {
    const indent = /^ */.exec(line)![0].length
    return ' '.repeat(Math.floor(indent / 2)) + line.slice(indent)
  }
  // What stands between two tokens: the first of its lines ends the line before, unless the display starts there.
  const between = (gap: string, first: boolean) => gap.split('\n').map((line, index) => (index > 0 || first ? indented(line) : line)).join('\n')
  let result = ''
  let at = 0
  for (const [index, token] of scanned.entries()) {
    const next = scanned[index + 1]
    result += between(text.slice(at, token.start), at === 0)
    const endsLine = token.kind === SyntaxKind.SemicolonToken && (next === undefined || next.lineBreak)
    if (!endsLine) result += text.slice(token.start, token.end)
    at = token.end
  }
  return result + between(text.slice(at), at === 0)
}

const lineBreakRe = /[\r\n\u2028\u2029]/

/**
 * Adaptive compiler-newline policy (RFC 0006):
 * - Empty multi-line brace blocks (`{\n}`) collapse to `{}`.
 * - Single-member multi-line brace blocks whose trimmed interior contains no
 *   remaining line break and no `//` line comment (such as `output<T>`'s
 *   `{ _zod: { output: any } }` or `z.ZodObject<{ text: z.ZodString }, ...>`)
 *   collapse bottom-up onto one logical line so `LineDoc` keeps them compact on
 *   wide popovers and breaks them cleanly when narrow.
 * - Multi-member blocks (2+ lines, or wrapping a multi-member inner block) keep
 *   their compiler hardlines so schemas and progressive expansions grow stably
 *   downward. Unclosed `{` in truncated hovers are preserved verbatim.
 */
export function normalizeCompilerDisplay(source: string): string {
  const chunks: string[][] = [[]]
  const hasLineComment: boolean[] = [false]
  const delimiters: ('brace' | 'template')[] = []
  const push = (piece: string) => chunks[chunks.length - 1]!.push(piece)

  const scanTemplate = (start: number): number => {
    let i = start + 1
    while (i < source.length) {
      const c = source[i]!
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === '`') {
        i++
        break
      }
      if (c === '$' && source[i + 1] === '{') {
        i += 2
        delimiters.push('template')
        break
      }
      i++
    }
    push(source.slice(start, i))
    return i
  }

  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]

    if (ch === '/' && next === '/') {
      const start = i
      i += 2
      while (i < source.length && !lineBreakRe.test(source[i]!)) i++
      push(source.slice(start, i))
      hasLineComment[hasLineComment.length - 1] = true
      continue
    }

    if (ch === '/' && next === '*') {
      const start = i
      const close = source.indexOf('*/', i + 2)
      i = close === -1 ? source.length : close + 2
      push(source.slice(start, i))
      continue
    }

    if (ch === '"' || ch === "'") {
      const start = i
      i++
      while (i < source.length) {
        const c = source[i]!
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === ch) {
          i++
          break
        }
        if (lineBreakRe.test(c)) break
        i++
      }
      push(source.slice(start, i))
      continue
    }

    if (ch === '`') {
      i = scanTemplate(i)
      continue
    }

    if (ch === '{') {
      delimiters.push('brace')
      chunks.push([])
      hasLineComment.push(false)
      i++
      continue
    }

    if (ch === '}') {
      const kind = delimiters.pop()
      if (kind === 'template') {
        i = scanTemplate(i)
        continue
      }
      if (kind === 'brace') {
        const inner = chunks.pop()!.join('')
        const commentInside = hasLineComment.pop()!
        if (!commentInside && lineBreakRe.test(inner)) {
          const trimmed = inner.trim()
          if (trimmed.length === 0) push('{}')
          else if (!lineBreakRe.test(trimmed)) push(`{ ${trimmed} }`)
          else push(`{${inner}}`)
        } else {
          push(`{${inner}}`)
        }
        i++
        continue
      }
    }

    push(ch)
    i++
  }

  while (chunks.length > 1) {
    const tail = chunks.pop()!.join('')
    push(`{${tail}`)
  }
  return chunks[0]!.join('')
}

const groupEnds = new Map([
  [SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken],
  [SyntaxKind.OpenBracketToken, SyntaxKind.CloseBracketToken],
  [SyntaxKind.OpenBraceToken, SyntaxKind.CloseBraceToken],
  [SyntaxKind.LessThanToken, SyntaxKind.GreaterThanToken],
])
const groupClosers = new Set([...groupEnds.values(), SyntaxKind.TemplateMiddle, SyntaxKind.TemplateTail])
/** Where a type ends and something else is written, inside one pair of brackets: nothing looser than `|` joins types across these. */
const typeBoundaries = new Set([
  SyntaxKind.ColonToken,
  SyntaxKind.EqualsToken,
  SyntaxKind.EqualsGreaterThanToken,
  SyntaxKind.QuestionToken,
  SyntaxKind.ExtendsKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.IsKeyword,
  SyntaxKind.AsKeyword,
])
const strings = new Set([SyntaxKind.StringLiteral, SyntaxKind.NoSubstitutionTemplateLiteral])
/**
 * The tokens a type can end with: a name, a literal, a closing bracket, or a
 * keyword that is a type by itself. No other keyword: `keyof`, `readonly` and
 * `import` are each written before what they apply to, on whatever line that
 * starts.
 */
const typeEnds = new Set([
  SyntaxKind.Identifier,
  ...strings,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  ...groupClosers,
  SyntaxKind.NullKeyword,
  SyntaxKind.ThisKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
])
const endsType = (kind: SyntaxKind) => isKeywordTypeKind(kind) || typeEnds.has(kind)
/** The tokens that go on with the type before them, on whatever line they start. */
const typeJoins = new Set([SyntaxKind.BarToken, SyntaxKind.AmpersandToken, SyntaxKind.DotToken, ...typeBoundaries])

/**
 * A comparison key for suppressing repeated compiler displays. The compiler
 * respells types as it expands them; these spelling changes should not create
 * a reading level on their own:
 *
 * - layout: spaces, line breaks and indentation between tokens;
 * - what separates members and elements: `;`, `,`, or the line break an
 *   author ends a member with, and whether the last one has any;
 * - how a string is quoted: `'open'` and `"open"` are compared by value;
 * - the order of a union's members: `'open' | 'closed'` is `"closed" | "open"`,
 *   and an author's leading `|` adds none.
 *
 * TypeScript's scanner keeps literal contents separate from layout. Group
 * delimiters and operators remain in the key: evaluating `keyof { a: 1; b: 2 }`
 * to `"a" | "b"` changes it even though no new identifier appears.
 *
 * This is a token comparison, not a type parser or a semantic equivalence
 * check. Union alternatives are sorted within bracket, separator and
 * `typeBoundaries` segments. A newline separates members only after `endsType`
 * and before a token outside `typeJoins`. In particular, it must not separate
 * `keyof` or `import` from its operand. TypeScript owns the classification of
 * standalone keyword types; contextual and operator keywords are not assumed
 * to end a type.
 *
 * Known to compare as different although the type is the same:
 *
 * - `Array<T>` and `T[]`, `ReadonlyArray<T>` and `readonly T[]`: the
 *   compiler writes the second of each from verbosity 1.
 * - an optional `end?: () => void` and `end?: (() => void) | undefined`: the
 *   compiler adds `| undefined` to every optional it prints from verbosity
 *   1. They are one type unless the project sets
 *   `exactOptionalPropertyTypes`, which this comparison does not know.
 */
export function comparable(text: string): string {
  const scanned = displayTokens(text)
  let at = 0

  // What is written from `at` to the bracket that closes it, which is left for the caller.
  function spell(): string {
    const written: string[] = []
    let members: string[][] = []
    let member: string[] = []
    // A separator is written before what follows it, so the last one in a group is not.
    let separated = false
    const write = (spelled: string) => {
      if (separated && written.length) written.push(';')
      separated = false
      written.push(spelled)
    }
    const endUnion = () => {
      if (member.length) members.push(member)
      if (members.length) write(members.map((pieces) => pieces.join(' ')).sort().join(' | '))
      members = []
      member = []
    }
    while (at < scanned.length) {
      const token = scanned[at]!
      if (groupClosers.has(token.kind)) break
      const before = scanned[at - 1]
      if (token.lineBreak && before && endsType(before.kind) && !typeJoins.has(token.kind)) {
        endUnion()
        separated = true
      }
      at++
      if (token.kind === SyntaxKind.BarToken) {
        if (member.length) members.push(member)
        member = []
      } else if (token.kind === SyntaxKind.SemicolonToken || token.kind === SyntaxKind.CommaToken) {
        endUnion()
        separated = true
      } else if (typeBoundaries.has(token.kind)) {
        endUnion()
        write(token.text)
      } else if (token.kind === SyntaxKind.TemplateHead) member.push(template(token))
      else if (groupEnds.has(token.kind)) {
        const inside = spell()
        const close = scanned[at]?.kind === groupEnds.get(token.kind) ? scanned[at++]!.text : ''
        member.push(`${token.text} ${inside} ${close}`)
      } else member.push(strings.has(token.kind) ? JSON.stringify(token.value) : token.text)
    }
    endUnion()
    return written.join(' ')
  }

  // A template literal from its first part: each written part by its value, each `${…}` by what it holds.
  function template(head: DisplayToken): string {
    const parts = [JSON.stringify(head.value)]
    for (;;) {
      parts.push(`\${ ${spell()} }`)
      const part = scanned[at]
      if (part?.kind !== SyntaxKind.TemplateMiddle && part?.kind !== SyntaxKind.TemplateTail) break
      at++
      parts.push(JSON.stringify(part.value))
      if (part.kind === SyntaxKind.TemplateTail) break
    }
    return `\` ${parts.join(' ')} \``
  }

  const spelled: string[] = []
  // A closing bracket nothing opened is written as it stands.
  while (at < scanned.length) {
    spelled.push(spell())
    if (at < scanned.length) spelled.push(scanned[at++]!.text)
  }
  return spelled.join(' ')
}
