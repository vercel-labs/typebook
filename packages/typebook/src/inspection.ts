import path from 'node:path/posix'
import MarkdownIt from 'markdown-it'
import { SyntaxKind } from 'typescript/ast'
import { renderReflowLines } from './code-reflow/render.ts'
import { comparable, displayTokens, formatDisplay, normalizeCompilerDisplay } from './display-text.ts'
import type { CodeHighlighterBase } from './highlight-core.ts'
import { hoverLengths, type HoverBudget } from './hover-budget.ts'
import { readLevels, type Levels } from './reading-levels.ts'
import type { ExpansionLimit } from './shared/expansion-limit.ts'
import { pagePaths } from './urls.ts'

/** What the compiler shows for a name at one verbosity and length budget. */
export interface NameDisplay {
  readonly verbosity: number
  /** The signature, as `hoverSignature` reads it out of the display. */
  readonly text: string
  /** What the compiler says the name is, `property` in `(property) Author.name: string`; a declaration's display says nothing. */
  readonly category?: string
  /** The overload count the display ends with, `(+1 overload)`, apart from the signature. */
  readonly annotation?: string
  /** The documentation the hover carries after its display, as Markdown. */
  readonly documentation: string
  /**
   * The server's `canIncreaseVerbosity`, as it said it. No level depends on
   * it: native TypeScript 7.1.0-beta says no at verbosity 0 of `trace` where
   * `trace(ids: readonly string[]): readonly Receipt[]` is declared, and
   * verbosity 1 unfolds the `Receipt`.
   */
  readonly canIncrease: boolean
  /** The compiler cut the display to stay within the budget (`hasElisions`). */
  readonly elided: boolean
}

/** One reading level of a name: its display, highlighted. */
export interface NameView {
  readonly level: number
  readonly html: string
  readonly text: string
  readonly annotation?: string
  /**
   * The compiler left members out of this display (`hasElisions`). Only level
   * 0 is ever shown so: the compact display of a name, when the compiler cut
   * it for length. A reader who expands is shown it whole, or told that it is
   * too large to show.
   */
  readonly partial: boolean
}

/**
 * Why no level follows the last one shown when a deeper one says more: `size`,
 * the next is not complete within the complete-view budget (or the one shown
 * is itself partial, and cannot be completed); `depth`, it is past
 * `maximumVerbosity`.
 */
export type InspectionLimit = ExpansionLimit

/** What a reader sees on inspecting a name, as far as the levels asked for. */
export interface NameInspection {
  readonly name: string
  /** The distinct reading levels found, from native verbosity 0 up to `maximumVerbosity`; all complete unless the first says `partial`. */
  readonly views: readonly NameView[]
  /** Whether a further level may follow the last: a deeper display says more, or is cut where only its complete display can tell. */
  readonly next: boolean
  /** At least two distinct expansions are available from the initial preview, including any already returned. */
  readonly multiple: boolean
  /** Set when the levels end at a bound rather than because nothing deeper says more. */
  readonly limit: InspectionLimit | null
  readonly documentation: string
  /** The page and line in Files where the name is declared, when that is in the sources. */
  readonly definition: string | undefined
}

/** A hover's markdown: its first fenced display, then documentation. */
export function parseHover(value: string): { readonly text: string; readonly documentation: string } | undefined {
  const match = /^(`{3,})typescript\n([\s\S]*?)\n\1\n?/.exec(value)
  if (!match) return undefined
  return { text: match[2]!, documentation: value.slice(match[0].length).trim() }
}

/** A name's display at one verbosity, asked with the given length budget. */
export type NameDisplays = (verbosity: number, budget: HoverBudget) => Promise<NameDisplay | undefined>

/**
 * The distinct reading levels of a name up to `level`, and what follows the
 * last of them.
 *
 * Level 0 is the compiler's compact display at verbosity 0, as an editor
 * shows the name. Selecting a name asks for that level alone, so it is shown
 * with the reader's formatting, `partial` when it is cut. The levels after it are
 * the ones a reader expands to, read as an API definition's are
 * (`readLevels`): each deeper verbosity that says more than the levels before
 * it, asked at the complete-view budget, and never shown cut. A level 0 that
 * is cut has its own complete display as the first of them.
 *
 * Whether there is a level to expand to is read from compact displays, at
 * most one for each verbosity to `maximumVerbosity`. So selecting a name asks
 * no complete display, and the compiler's word that nothing deeper differs
 * (`NameDisplay.canIncrease`) decides nothing.
 */
export async function nameInspection(
  name: string,
  level: number,
  display: NameDisplays,
  definition: () => Promise<{ readonly file: string; readonly line: number } | undefined>,
  highlighter: CodeHighlighterBase,
  sourceLink?: (uri: URL) => Promise<string | undefined>,
): Promise<NameInspection | undefined> {
  const compact = await display(0, 'compact')
  if (!compact) return undefined
  const levels: Levels<NameDisplay> = async (verbosity, budget, seen) => {
    const shown = verbosity === 0 && budget === 'compact' ? compact : await display(verbosity, budget)
    if (!shown) return { says: 'nothing' }
    if (shown.elided) return { says: 'part' }
    const key = comparable(shown.text)
    return seen.has(key) ? { says: 'the same' } : { says: 'more', view: shown, key }
  }
  // A whole level 0 is what the reader has, and the levels go on from verbosity 1.
  // Of one that is cut the reader has only part: its complete display is still to be read.
  // Two expansions warrant Fully expand. After the first expansion, only its successor needs checking.
  const lookahead = level === 0 ? 2 : 1
  const reading = compact.elided
    ? await readLevels(levels, [], 0, level, lookahead)
    : await readLevels(levels, [comparable(compact.text)], 1, level, lookahead)
  const target = await definition()
  return {
    name,
    views: [compact, ...reading.views].map((shown, index) => view(index, shown, name, highlighter)),
    next: reading.next,
    multiple: reading.views.length + reading.established >= 2,
    limit: reading.limit,
    documentation: await documentationHtml(compact.documentation, sourceLink),
    definition: target && `${pagePaths.sourceFile(target.file)}#L${target.line}`,
  }
}

function view(level: number, display: NameDisplay, name: string, highlighter: CodeHighlighterBase): NameView {
  const text = normalizeCompilerDisplay(formatDisplay(display.text))
  return {
    level,
    partial: display.elided,
    text,
    html: `<pre class="highlighted"><code>${displayMarkup(text, name, display.category, highlighter)}</code></pre>`,
    ...(display.annotation && { annotation: display.annotation }),
  }
}

/**
 * The compiler's categories for a name declared inside something else: a
 * member of a class, interface or object type (an `accessor` is a getter or a
 * setter), or a function's parameter. Native TypeScript 7.1.0-beta writes
 * these four for such names. The displays of its other categories are not
 * member syntax, as `Tone.Formal = "formal"` (`enum member`) and
 * `Kind extends string in describe<…>(…)` (`type parameter`), and are read as
 * written.
 */
const memberCategories: ReadonlySet<string> = new Set(['property', 'method', 'accessor', 'parameter'])

/** Where a member is declared, as the original reader supplied it (`code/type-syntax.ts`): a class body. */
const memberContext = { before: 'class Preview { ', after: '\n}' }

/**
 * A level's display, highlighted. A member's display is no statement: read by
 * itself, `Author.profile: { readonly handle: string }` gives a grammar no
 * property name, keyword or type to find, and comes out in one color. In a
 * class body it is a member, as it is where it is declared, so the member
 * takes the colors it has there. Only colors come from that context: the
 * markup's text is the formatted signature, character for character, and the owner
 * before the member is read as written. So is a member whose start is not
 * certain, and every other display.
 */
function displayMarkup(text: string, name: string, category: string | undefined, highlighter: CodeHighlighterBase): string {
  const start = category !== undefined && memberCategories.has(category) ? memberStart(text, name) : undefined
  if (typeof highlighter.stylesOf !== 'function') {
    if (start === undefined) return highlighter.html(text, 'typescript')
    const context = { text: memberContext.before + text.slice(start) + memberContext.after, language: 'typescript' }
    return highlighter.fragment(text, 'typescript', [], [{ start, end: text.length, offset: memberContext.before.length, context }])
  }
  const styles =
    start === undefined
      ? highlighter.stylesOf(text, 'typescript')
      : highlighter.fragmentStyles(text, 'typescript', [
          {
            start,
            end: text.length,
            offset: memberContext.before.length,
            context: { text: memberContext.before + text.slice(start) + memberContext.after, language: 'typescript' },
          },
        ])
  return renderReflowLines({
    code: text,
    language: 'typescript',
    highlighter,
    styles,
    marks: [],
    syntactic: true,
    wrapLines: true,
  }).join('\n')
}

const identifier = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u
const groupOpeners = new Set([SyntaxKind.LessThanToken, SyntaxKind.OpenParenToken, SyntaxKind.OpenBracketToken, SyntaxKind.OpenBraceToken])
const groupClosers = new Set([SyntaxKind.GreaterThanToken, SyntaxKind.CloseParenToken, SyntaxKind.CloseBracketToken, SyntaxKind.CloseBraceToken])
/** What follows a member's name: its type, `?` when it is optional, or a method's parameters or type parameters. */
const memberContinuations = new Set([SyntaxKind.ColonToken, SyntaxKind.QuestionToken, SyntaxKind.OpenParenToken, SyntaxKind.LessThanToken])

/**
 * Where a member's own declaration starts in its display: at its name, after
 * the owner the compiler qualifies it with, as `Author.` or `Box<Author>.`. A
 * parameter, and a member of an unnamed type, have no owner. The display opens
 * with a path of names, each owner with its type arguments; the member is the
 * path's last name, and is the name the reader inspected. A method's own type
 * arguments, `map<string>(`, follow its name and are part of it.
 *
 * Undefined when the display does not read that way, as
 * `Box<Author>['quoted-name']: string` does not, or names something else.
 */
export function memberStart(display: string, name: string): number | undefined {
  const scanned = displayTokens(display)
  const named = (index: number) => identifier.test(scanned[index]?.text ?? '')
  if (!named(0)) return undefined
  let member = 0
  for (;;) {
    const next = member + 1
    const afterArguments = scanned[next]?.kind === SyntaxKind.LessThanToken ? groupEnd(scanned, next) : next
    // Type arguments not followed by `.name` are the member's own; an unclosed group places nothing.
    if (afterArguments === undefined) return undefined
    if (scanned[afterArguments]?.kind !== SyntaxKind.DotToken || !named(afterArguments + 1)) break
    member = afterArguments + 1
  }
  const follows = scanned[member + 1]?.kind
  if (scanned[member]!.text !== name || follows === undefined || !memberContinuations.has(follows)) return undefined
  return scanned[member]!.start
}

/** The index after the group that opens at `open`, with the groups inside it; undefined when it does not close. */
function groupEnd(scanned: readonly { readonly kind: SyntaxKind }[], open: number): number | undefined {
  let depth = 0
  for (let index = open; index < scanned.length; index++) {
    const { kind } = scanned[index]!
    if (groupOpeners.has(kind)) depth++
    else if (groupClosers.has(kind) && --depth === 0) return index + 1
  }
  return undefined
}

/** Tokens after which a `...` stands where a type would, since a rest or spread needs an operand. */
const closers = new Set([
  SyntaxKind.SemicolonToken,
  SyntaxKind.CommaToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseParenToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.BarToken,
  SyntaxKind.AmpersandToken,
])

/**
 * Whether the compiler cut a display to stay within its length budget, so
 * that a larger budget may show more of it.
 *
 * The compiler says how many members it left out, `... 56 more ...` (or
 * `... (56 more ...)`, or `... (253 more) ...` among a module's exports), and
 * ends with `...` where it stopped writing. Those are cuts whatever the
 * budget.
 *
 * A `...` where one type would stand is not, by itself: the compiler writes
 * it for a type it is already inside, `children: readonly Readonly<...>[]`,
 * at any budget. A bare marker does not identify its cause. It is conservatively
 * taken for a cut in a display that fills `budget`, where length may have been
 * the reason; without a budget it is not taken for one.
 *
 * Read as tokens, so rest and spread syntax (`...args`, `[...T]`) and string
 * or template literals containing `...` are neither.
 */
export function hasElisions(text: string, budget?: HoverBudget): boolean {
  const scanned = displayTokens(text)
  const at = (index: number) => scanned[index]
  const more = (index: number) =>
    at(index)?.kind === SyntaxKind.NumericLiteral && at(index + 1)?.text === 'more' && at(index + 2)?.kind === SyntaxKind.DotDotDotToken
  let stands = false
  for (const [index, token] of scanned.entries()) {
    if (token.kind !== SyntaxKind.DotDotDotToken) continue
    const next = at(index + 1)
    if (!next || more(index + 1)) return true
    if (closers.has(next.kind)) stands = true
    if (next.kind !== SyntaxKind.OpenParenToken || at(index + 2)?.kind !== SyntaxKind.NumericLiteral || at(index + 3)?.text !== 'more') continue
    const after = at(index + 4)
    if (after?.kind === SyntaxKind.DotDotDotToken || (after?.kind === SyntaxKind.CloseParenToken && at(index + 5)?.kind === SyntaxKind.DotDotDotToken)) return true
  }
  return stands && budget !== undefined && text.length >= hoverLengths[budget]
}

/**
 * A display with module names that are this machine's absolute paths inside the
 * project written relative to the inspected file, as the compiler writes them at
 * verbosity 0 (`module "../../node_modules/zod/…"`); deeper levels name the
 * resolved file, there and where they re-export a module, `export { "/…" as coerce }`.
 * Only those positions are module names: a string literal type elsewhere is kept.
 * Where the project is installed is no part of a type.
 */
export function projectRelativePaths(display: string, directory: string, root: string): string {
  let result = ''
  let last = 0
  const scanned = displayTokens(display)
  for (const [index, token] of scanned.entries()) {
    if (token.kind !== SyntaxKind.StringLiteral || !path.isAbsolute(token.value)) continue
    const named = scanned[index - 1]?.kind === SyntaxKind.ModuleKeyword || scanned[index + 1]?.kind === SyntaxKind.AsKeyword
    if (!named) continue
    const inside = path.relative(root, token.value)
    if (inside.startsWith('..') || path.isAbsolute(inside)) continue
    const relative = path.relative(directory, token.value)
    const quote = token.text[0]!
    result += display.slice(last, token.start) + quote + (relative.startsWith('.') ? relative : `./${relative}`) + quote
    last = token.end
  }
  return result + display.slice(last)
}

/**
 * The signature in a hover display, as the original reader's
 * `signatureFromQuickInfo` read it out of the display parts. The compiler
 * prefixes the symbol's category in parentheses, `(alias) const …`; an alias
 * may end with the import or export that brought it, on a line of its own; an
 * overloaded function ends with `(+1 overload)`. The category and provenance
 * are not the signature and are left out of it; the category, which says what
 * the signature is of, and the overload count are kept apart.
 * The prefix is a parenthesized run of words followed by a name or keyword, so
 * a display that starts with a parenthesized type, `(x) => void`, is kept.
 */
export function hoverSignature(display: string): { readonly text: string; readonly category?: string; readonly annotation?: string } {
  let scanned = displayTokens(display)
  let start = 0
  let category: string | undefined
  const word = (index: number) => /^[A-Za-z_$][\w$]*$/.test(scanned[index]?.text ?? '')
  if (scanned[0]?.kind === SyntaxKind.OpenParenToken) {
    let close = 1
    while (word(close)) close++
    if (close > 1 && scanned[close]?.kind === SyntaxKind.CloseParenToken && word(close + 1)) {
      category = scanned.slice(1, close).map((token) => token.text).join(' ')
      start = scanned[close + 1]!.start
      scanned = scanned.slice(close + 1)
    }
  }
  let end = display.length
  if (category === 'alias') {
    let depth = 0
    for (const token of scanned) {
      if (depth === 0 && token.lineBreak && (token.kind === SyntaxKind.ImportKeyword || token.kind === SyntaxKind.ExportKeyword)) {
        end = token.start
        scanned = scanned.slice(0, scanned.indexOf(token))
        break
      }
      if (token.kind === SyntaxKind.OpenParenToken || token.kind === SyntaxKind.OpenBracketToken || token.kind === SyntaxKind.OpenBraceToken) depth++
      if (token.kind === SyntaxKind.CloseParenToken || token.kind === SyntaxKind.CloseBracketToken || token.kind === SyntaxKind.CloseBraceToken) depth--
    }
  }
  const tail = scanned.slice(-5)
  let annotation: string | undefined
  if (
    tail.length === 5 &&
    tail[0]!.kind === SyntaxKind.OpenParenToken &&
    tail[1]!.kind === SyntaxKind.PlusToken &&
    tail[2]!.kind === SyntaxKind.NumericLiteral &&
    (tail[3]!.text === 'overload' || tail[3]!.text === 'overloads') &&
    tail[4]!.kind === SyntaxKind.CloseParenToken
  ) {
    annotation = display.slice(tail[0]!.start, tail[4]!.end)
    end = tail[0]!.start
  }
  const text = display.slice(start, end).trimEnd()
  return { text, ...(category !== undefined && { category }), ...(annotation !== undefined && { annotation }) }
}

// Documentation comes from the compiler; raw HTML in it is shown as text.
const markdown = new MarkdownIt({ html: false, linkify: false })

// Parse compiler file links so that their labels survive even if Files cannot show the target.
const validLink = markdown.validateLink
markdown.validateLink = (url) => url.startsWith('file://') || validLink(url)

async function documentationHtml(documentation: string, sourceLink?: (uri: URL) => Promise<string | undefined>): Promise<string> {
  if (!documentation) return ''
  const linked = documentation.replace(/\{@link\s+([^}|\s]+)(?:\s*\|\s*([^}]+))?\}/g, (_match, target: string, label?: string) => `\`${label ?? target}\``)
  const tokens = markdown.parse(linked, {})
  for (const block of tokens) {
    let omitLink = false
    for (const token of block.children ?? []) {
      if (token.type === 'link_open') {
        const href = token.attrGet('href') ?? ''
        if (!href.startsWith('file://')) continue
        const uri = URL.parse(href)
        const published = uri && await sourceLink?.(uri)
        if (published) token.attrSet('href', published)
        else token.hidden = omitLink = true
      } else if (token.type === 'link_close') {
        token.hidden = omitLink
        omitLink = false
      } else if (token.type === 'image' && token.attrGet('src')?.startsWith('file://')) {
        token.type = 'text'
      }
    }
  }
  return markdown.renderer.render(tokens, markdown.options, {})
}
