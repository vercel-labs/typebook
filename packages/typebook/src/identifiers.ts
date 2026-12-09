import { LanguageVariant, SyntaxKind, createScanner, tokenIsIdentifierOrKeyword } from 'typescript/ast'

/**
 * Where the names are in TypeScript or JavaScript source: each identifier's
 * range, outside comments, strings, template text and regular expressions, and
 * not a reserved word. Found with the compiler's scanner, without a program, so a
 * page can offer every name for inspection while the compiler is asked only
 * about the one a reader chooses.
 *
 * Without a parse, two readings are decided from the previous token, as a
 * parser would: whether a `/` begins a regular expression, and whether a `}`
 * resumes the template text whose substitution it closes. JSX text is read as
 * code (the standard language variant).
 */
export function identifierRanges(text: string): readonly (readonly [start: number, end: number])[] {
  const ranges: [number, number][] = []
  const scanner = createScanner(true, LanguageVariant.Standard, text)
  // Each open template substitution records the brace depth it began at.
  const substitutions: number[] = []
  let depth = 0
  let previous: SyntaxKind = SyntaxKind.Unknown
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan()) {
    if ((token === SyntaxKind.SlashToken || token === SyntaxKind.SlashEqualsToken) && beginsExpression(previous)) token = scanner.reScanSlashToken()
    else if (token === SyntaxKind.CloseBraceToken && substitutions.at(-1) === depth - 1) {
      substitutions.pop()
      depth--
      token = scanner.reScanTemplateToken(false)
    } else if (token === SyntaxKind.OpenBraceToken) depth++
    else if (token === SyntaxKind.CloseBraceToken) depth--
    if (token === SyntaxKind.TemplateHead || token === SyntaxKind.TemplateMiddle) substitutions.push(depth++)

    // A property may be named by a reserved word; a private name is offered without its `#`.
    const property: boolean = previous === SyntaxKind.DotToken || previous === SyntaxKind.QuestionDotToken
    const name: boolean = token === SyntaxKind.PrivateIdentifier || (tokenIsIdentifierOrKeyword(token) && (property || !reserved.has(scanner.getTokenText())))
    if (name) ranges.push([scanner.getTokenStart() + (token === SyntaxKind.PrivateIdentifier ? 1 : 0), scanner.getTokenEnd()])
    previous = name ? SyntaxKind.Identifier : token
  }
  return ranges
}

/**
 * Words that are not names a reader would inspect. The scanner reads every
 * contextual keyword (`get`, `source`, `assert`) as a keyword; those not here
 * are names wherever they occur.
 */
const reserved = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for ' +
    'function if import in instanceof new null return super switch this throw true try typeof var void while with ' +
    'as async await from implements interface let of package private protected public readonly static yield ' +
    'type keyof infer is satisfies declare abstract override accessor asserts unique namespace module ' +
    'any unknown never undefined string number boolean bigint symbol object'
  ).split(' '),
)

/** Whether a `/` after `token` begins a regular expression rather than divides. */
function beginsExpression(token: SyntaxKind): boolean {
  if (token === SyntaxKind.Identifier || token === SyntaxKind.PrivateIdentifier) return false
  if (token >= SyntaxKind.FirstLiteralToken && token <= SyntaxKind.LastTemplateToken) return token === SyntaxKind.TemplateHead || token === SyntaxKind.TemplateMiddle
  if (token === SyntaxKind.CloseParenToken || token === SyntaxKind.CloseBracketToken) return false
  return !valueKeywords.has(token)
}

/** Keywords that end a value, so a `/` after them divides. */
const valueKeywords = new Set([SyntaxKind.ThisKeyword, SyntaxKind.SuperKeyword, SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword, SyntaxKind.NullKeyword])
