/**
 * The selector an author writes: a path of names, outermost first.
 *
 * ```ebnf
 * Selector = Root, { Member } ;
 * Root     = IdentifierName | PrivateIdentifier | "[", JsonString, "]" ;
 * Member   = ".", IdentifierName | ".", PrivateIdentifier | "[", JsonString, "]" ;
 * ```
 *
 * `Author.profile`, `testing["quoted-key"]` and `Counter.#count` are selectors.
 * Nothing between brackets is evaluated: it is one JSON string, decoded once.
 */
import { LanguageVariant, SyntaxKind, createScanner, tokenIsIdentifierOrKeyword } from 'typescript/ast'

/**
 * One name in a selector, and equally the name a declaration was written with.
 *
 * A private name and an ordinary name are different names even when their text
 * is the same: `class Counter { #count = 1; "#count" = 2 }` declares both, and
 * `Counter.#count` and `Counter["#count"]` select one each. `text` is the decoded
 * name as TypeScript reports it, so a private name keeps its `#`.
 */
export interface SelectorSegment {
  readonly kind: 'ordinary' | 'private'
  readonly text: string
}

/** A parsed selector: at least one segment. */
export type Selector = readonly SelectorSegment[]

/** What is wrong with a selector's text, at {@link SelectorSyntaxFailure.offset}. */
export type SelectorProblem =
  /** The selector is the empty string. */
  | 'empty'
  /** A name should start here: at the beginning, or after a `.`. */
  | 'expected-name'
  /** A `[` must be followed by a double-quoted JSON string. */
  | 'expected-quoted-name'
  /** The quoted name that starts here has no closing `"`. */
  | 'unterminated-quoted-name'
  /** The quoted name that starts here is not a JSON string. */
  | 'invalid-quoted-name'
  /** A quoted name must be followed by `]`. */
  | 'expected-closing-bracket'
  /** After a name, only `.`, `[` or the end may follow. */
  | 'unexpected-character'

export interface SelectorSyntaxFailure {
  readonly ok: false
  readonly reason: 'selector-syntax'
  /** The text as it was given. */
  readonly selector: string
  readonly problem: SelectorProblem
  /** Where in `selector` the problem is, in UTF-16 code units. */
  readonly offset: number
}

export type ParsedSelector = { readonly ok: true; readonly segments: Selector } | SelectorSyntaxFailure

/**
 * Reads a selector. Identifier and private names follow TypeScript's own
 * scanner, so Unicode names and keywords used as names are accepted.
 */
export function parseSelector(text: string): ParsedSelector {
  const fail = (problem: SelectorProblem, offset: number): SelectorSyntaxFailure => ({ ok: false, reason: 'selector-syntax', selector: text, problem, offset })
  if (text === '') return fail('empty', 0)
  const segments: SelectorSegment[] = []
  let position = 0
  while (position < text.length) {
    if (text[position] === '[') {
      const quoted = scanQuotedName(text, position)
      if (typeof quoted.end !== 'number') return fail(quoted.problem, quoted.offset)
      segments.push({ kind: 'ordinary', text: quoted.text })
      position = quoted.end
      continue
    }
    if (segments.length > 0) {
      if (text[position] !== '.') return fail('unexpected-character', position)
      position++
    }
    const name = scanName(text, position)
    if (!name) return fail('expected-name', position)
    segments.push(name.segment)
    position = name.end
  }
  return { ok: true, segments }
}

/**
 * Writes a selector in its one canonical spelling: a name that TypeScript reads
 * as an identifier follows a dot, and any other ordinary name is quoted in
 * brackets. `parseSelector(formatSelector(segments))` returns equal segments.
 *
 * Throws a `TypeError` for a selector no text could produce: no segments, or a
 * private segment whose text is not a private identifier.
 */
export function formatSelector(segments: Selector): string {
  if (segments.length === 0) throw new TypeError('A selector has at least one segment')
  let text = ''
  for (const segment of segments) {
    const written = scanName(segment.text, 0)
    const writable = written?.end === segment.text.length && written.segment.text === segment.text && written.segment.kind === segment.kind
    if (segment.kind === 'private') {
      if (!writable) throw new TypeError(`${JSON.stringify(segment.text)} is not a private name`)
      text += text ? `.${segment.text}` : segment.text
    } else if (writable) {
      text += text ? `.${segment.text}` : segment.text
    } else {
      text += `[${JSON.stringify(segment.text)}]`
    }
  }
  return text
}

/** Whether two names are the same name: same text, and both private or both ordinary. */
export function sameName(a: SelectorSegment, b: SelectorSegment): boolean {
  return a.kind === b.kind && a.text === b.text
}

/** The identifier, keyword or private name that starts at `start`, as TypeScript scans it. */
function scanName(text: string, start: number): { readonly segment: SelectorSegment; readonly end: number } | undefined {
  const scanner = createScanner(/* skipTrivia */ false, LanguageVariant.Standard, text, start)
  const token = scanner.scan()
  const end = scanner.getTokenEnd()
  if (end <= start) return undefined
  // A private name is tested first: `tokenIsIdentifierOrKeyword` also accepts it.
  if (token === SyntaxKind.PrivateIdentifier) {
    const name = scanner.getTokenValue()
    // A lone `#` scans as a private name with nothing after it.
    return name.length > 1 ? { segment: { kind: 'private', text: name }, end } : undefined
  }
  if (!tokenIsIdentifierOrKeyword(token)) return undefined
  return { segment: { kind: 'ordinary', text: scanner.getTokenValue() }, end }
}

type QuotedName =
  | { readonly text: string; readonly end: number }
  | { readonly problem: SelectorProblem; readonly offset: number; readonly end?: never }

/** The `["…"]` that starts at `open`. JSON decides what the string means; TypeScript's string rules are not used. */
function scanQuotedName(text: string, open: number): QuotedName {
  const quote = open + 1
  if (text[quote] !== '"') return { problem: 'expected-quoted-name', offset: quote }
  let close = quote + 1
  while (close < text.length && text[close] !== '"') close += text[close] === '\\' ? 2 : 1
  if (close >= text.length) return { problem: 'unterminated-quoted-name', offset: quote }
  let decoded: unknown
  try {
    decoded = JSON.parse(text.slice(quote, close + 1))
  } catch {
    return { problem: 'invalid-quoted-name', offset: quote }
  }
  if (typeof decoded !== 'string') return { problem: 'invalid-quoted-name', offset: quote }
  if (text[close + 1] !== ']') return { problem: 'expected-closing-bracket', offset: close + 1 }
  return { text: decoded, end: close + 2 }
}
