import { LanguageVariant, SyntaxKind, createScanner, type Scanner } from 'typescript/ast'
import type { Definition } from './declarations.ts'
import { comparable, formatDisplay } from './display-text.ts'
import { plainFragment, replaceRange, type Fragment } from './fragments.ts'
import type { HoverBudget } from './hover-budget.ts'
import { memberStart, type InspectionLimit } from './inspection.ts'
import { readLevels, type Level, type Levels } from './reading-levels.ts'

export { maximumVerbosity } from './reading-levels.ts'

/** One verbosity level of the compiler's display for a declaration, at one length budget. */
export interface VerbosityDisplay {
  readonly verbosity: number
  /** Absent when the compiler has no display, or the display is cut at the complete-view budget (it is never shown). */
  readonly text: string | undefined
  /**
   * The server's `canIncreaseVerbosity`, as it said it. No view depends on
   * it. Its no is wrong where it matters: native TypeScript 7.1.0-beta says
   * no at verbosity 0 of `trace(id: string): Receipt`, at verbosity 1 of a
   * function returning an interface that holds a `Receipt`, and at verbosity
   * 3 of one that holds it three interfaces deep, and the next level unfolds
   * `Receipt` each time. Its yes is about the whole display, a parameter's
   * type included, which a signature's views do not show.
   */
  readonly canIncrease: boolean
  /** The compiler cut the display to stay within the budget (`hasElisions`). */
  readonly elided: boolean
}

/** A declaration's display at one verbosity, asked with the given length budget. */
export type VerbosityDisplays = (verbosity: number, budget: HoverBudget) => Promise<VerbosityDisplay>

/** A reading level beyond the compact definition. */
export interface ExpansionView {
  readonly level: number
  readonly fragment: Fragment
  /** Whether a further view may follow: a deeper level says more, or is cut where only its complete display can tell. */
  readonly next: boolean
  /**
   * Set on the last view when a deeper level says more and the reader does
   * not show it: it is not complete within the complete-view budget (`size`),
   * or it is past `maximumVerbosity` (`depth`). The view itself is complete.
   */
  readonly limit: InspectionLimit | null
}

/** The views found, and why none follows the last when that is known. */
export interface Expansion {
  readonly views: readonly ExpansionView[]
  /** Why no view follows the last (or, with none, the authored definition) although a deeper level says more. */
  readonly limit: InspectionLimit | null
}

/**
 * An interface's, class's, enum's or namespace's display without its body,
 * as `comparable` spells it: native level 0 of `interface HostedHarness { … }`
 * is `interface HostedHarness`. Where the author wrote the body, that is less
 * than the reader has, not more. Only such a header: `choose(): "yes"` also
 * starts what its author wrote, `choose(): 'yes' extends string ? 'yes' : 'no'`,
 * and is the type the compiler evaluated.
 */
const bareHeader = /^(?:(?:export|declare|abstract|const) )*(?:interface|class|enum|namespace|module) [^{]*$/

/**
 * A definition's levels, read against what its author wrote: a level says
 * more when its display, as the definition shows it (`project`), differs
 * from the authored text and from every view before it (`comparable`), and is
 * not the bare header of what the author wrote (`bareHeader`).
 */
function definitionLevels(definition: Definition, authored: string, display: VerbosityDisplays): Levels<Fragment> {
  return async (verbosity, budget, seen): Promise<Level<Fragment>> => {
    const shown = await display(verbosity, budget)
    if (shown.elided) return { says: 'part' }
    if (shown.text === undefined) return { says: 'nothing' }
    const fragment = project(definition, shown.text)
    if (!fragment) return { says: 'the same' }
    const key = comparable(fragment.text)
    if (seen.has(key) || (bareHeader.test(key) && authored.startsWith(`${key} `))) return { says: 'the same' }
    return { says: 'more', view: fragment, key }
  }
}

/**
 * The distinct views a reader reaches by pressing +, after the authored
 * definition: each native verbosity from 0 to `maximumVerbosity`, as the
 * original reader enumerated them (`typedoc/type-expansion.ts`), without the
 * levels that say no more than the reader already has (`definitionLevels`).
 * Native level 0 already resolves what the author wrote, so it is often the
 * first view. A function's signature keeps its authored invocation and
 * expands only the return contract; each signature of an overloaded function
 * is a definition of its own, with its own displays. Built from as many
 * levels as `level` needs and no more.
 *
 * Every view is complete, and what follows the last is read from compact
 * displays, by the rule name inspection shares (`readLevels`).
 */
export async function expansionViews(definition: Definition, level: number, display: VerbosityDisplays): Promise<Expansion> {
  const authored = comparable(definition.signature.text)
  const reading = await readLevels(definitionLevels(definition, authored, display), [authored], 0, level)
  const last = reading.views.length - 1
  const views = reading.views.map(
    (fragment, index): ExpansionView => ({ level: index + 1, fragment, next: index < last || reading.next, limit: index < last ? null : reading.limit }),
  )
  return { views, limit: reading.limit }
}

/**
 * Whether a definition offers expansion, asked when its page is built: from
 * compact displays only, at most one for each verbosity the reader shows
 * (`readLevels`), so building a page never asks for a complete view. A compact
 * display that says more than the author wrote is a view to offer. So is one
 * the compiler cut, since only the complete display the reader's expansion
 * asks for can say what it holds; if that is still cut, or says no more, the
 * expansion answers with no view, and a size bound where that is why.
 */
export async function hasExpansion(definition: Definition, display: VerbosityDisplays): Promise<boolean> {
  const authored = comparable(definition.signature.text)
  return (await readLevels(definitionLevels(definition, authored, display), [authored], 0, 0)).next
}

function project(definition: Definition, display: string): Fragment | undefined {
  const text = display.replace(/ \(\+\d+ overloads?\)$/, '')
  if (!definition.returnType) return plainFragment(formatDisplay(text))
  const expanded = returnType(text, definition.name)
  if (expanded === undefined) return undefined
  // The authored invocation keeps its links and highlighting context; the compiler's
  // return contract replaces the authored one.
  return replaceRange(definition.signature, definition.returnType.start, definition.returnType.end, plainFragment(formatDisplay(expanded)))
}

/**
 * The return type in a compiler display of `function name<…>(…): Type`. The
 * display is scanned as TypeScript tokens, so brackets inside types and string
 * literals cannot be mistaken for the end of the parameter list.
 */
export function returnType(display: string, name: string): string | undefined {
  let text = display
  if (text.startsWith('function ')) text = text.slice('function '.length)
  else if (text.startsWith('(method) ')) {
    text = text.slice('(method) '.length)
    const start = memberStart(text, name)
    if (start === undefined) return undefined
    text = text.slice(start)
  } else return undefined
  if (!text.startsWith(name)) return undefined
  const scanner = createScanner(true, LanguageVariant.Standard, text, name.length)
  let token = scanner.scan()
  if (token === SyntaxKind.QuestionToken && display.startsWith('(method) ')) token = scanner.scan()
  if (token === SyntaxKind.LessThanToken && !skipBalanced(scanner, SyntaxKind.LessThanToken, SyntaxKind.GreaterThanToken)) return undefined
  if (token === SyntaxKind.LessThanToken) token = scanner.scan()
  if (token !== SyntaxKind.OpenParenToken || !skipBalanced(scanner, SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken))
    return undefined
  if (scanner.scan() !== SyntaxKind.ColonToken) return undefined
  return text.slice(scanner.getTokenEnd()).trim()
}

/** Advances past the token that closes the one just scanned. The scanner reports `>>` as two tokens. */
function skipBalanced(scanner: Scanner, open: SyntaxKind, close: SyntaxKind): boolean {
  let depth = 1
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan()) {
    if (token === open) depth++
    else if (token === close) depth--
    if (depth === 0) return true
  }
  return false
}
