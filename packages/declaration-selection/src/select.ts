/**
 * Resolves a selector against a {@link DeclarationIndex}.
 *
 * A selection is one authored declaration, or a failure that says why there is
 * not exactly one. Nothing is chosen by source order, and nothing is followed
 * that the file's author did not write inside the previous name: not a type
 * reference, and not an import.
 */
import { declarationIndexFormat, type DeclarationIndex, type DeclarationKind, type DeclarationScope, type IndexedAlias, type IndexedDeclaration, type OffsetRange, type UnsupportedCarrier } from './declaration-index.ts'
import { formatSelector, parseSelector, sameName, type Selector, type SelectorSyntaxFailure } from './selector.ts'

/** A place in the file: a UTF-16 offset, with the zero-based line and column it falls on. */
export interface SourcePosition {
  readonly offset: number
  readonly line: number
  readonly character: number
}

/** Half-open: `text.slice(start.offset, end.offset)`. */
export interface SourceRange {
  readonly start: SourcePosition
  readonly end: SourcePosition
}

/**
 * The one declaration a selector names. The three ranges serve different uses
 * and change under different edits: a link lands on `name`; a highlight covers
 * `declaration`; an excerpt shows `excerpt`.
 */
export interface Selection {
  readonly ok: true
  readonly file: string
  /** The selector in its canonical spelling. */
  readonly selector: string
  readonly kind: DeclarationKind
  readonly static?: true
  /** The written name token. */
  readonly name: SourceRange
  /** The complete authored construct, with its modifiers and decorators. */
  readonly declaration: SourceRange
  /** `declaration` and the documentation comment directly above it, when there is one. */
  readonly excerpt: SourceRange
}

/** A declaration a failed selector reached, for an author to find in the file. */
export interface Candidate {
  readonly kind: DeclarationKind
  readonly static?: true
  readonly name: SourceRange
  /** Set when this declaration could not have been shown even if it were the only one. */
  readonly unsupported?: UnsupportedCarrier
}

interface ResolutionFailure {
  readonly ok: false
  readonly file: string
  /** The selector in its canonical spelling. */
  readonly selector: string
}

/** The selector's own text could not be read; see {@link SelectorSyntaxFailure}. Nothing in the file was consulted. */
export interface InvalidSelectorFailure extends SelectorSyntaxFailure {
  readonly file: string
}

/** The file did not parse cleanly, so nothing in it is selected until it does. */
export interface FileSyntaxFailure extends ResolutionFailure {
  readonly reason: 'file-syntax'
  /** Where the parser reported trouble: at most a few places, possibly none. */
  readonly errors: readonly SourcePosition[]
}

/** No declaration has the name at `segment` inside the declarations the earlier names reached. */
export interface MissingFailure extends ResolutionFailure {
  readonly reason: 'missing'
  /** Which segment of the selector matched nothing, counting from zero. */
  readonly segment: number
  /** That segment, as a one-segment selector. */
  readonly name: string
  /** The canonical selector for the names before `segment`; absent when the first name is missing from the file. */
  readonly within?: string
  /** Names that are declared there, each as a one-segment selector. */
  readonly available: readonly string[]
  /** Longer selectors that do end in the missing name, one step further in. */
  readonly suggestions: readonly string[]
  /**
   * Declarations the earlier names reached whose type is a named reference
   * (`profile: Profile`). A selector follows what was written here and never the
   * reference, so the path ends at them.
   */
  readonly typeReferences: readonly TypeReferenceBoundary[]
  /** Members written there whose names a selector cannot spell, such as computed names. */
  readonly unselectableNames: readonly SourceRange[]
}

export interface TypeReferenceBoundary {
  readonly declaration: Candidate
  /** The referenced type's name as written. */
  readonly typeName: string
}

/** The selector reaches more than one declaration, and this version has no way to choose among them. */
export interface AmbiguousFailure extends ResolutionFailure {
  readonly reason: 'ambiguous'
  /** In source order. */
  readonly candidates: readonly Candidate[]
}

/** The selector reaches something written in this file that this version does not select. */
export type UnsupportedFailure = UnsupportedCarrierFailure | UnsupportedAliasFailure

/** The one declaration reached has no complete construct of its own to show. */
export interface UnsupportedCarrierFailure extends ResolutionFailure {
  readonly reason: 'unsupported'
  readonly construct: UnsupportedCarrier
  readonly declaration: Candidate
}

/** The name at `segment` is imported or re-exported here, and declared somewhere else. */
export interface UnsupportedAliasFailure extends ResolutionFailure {
  readonly reason: 'unsupported'
  readonly construct: 'import' | 'export'
  /** Which segment of the selector is the alias, counting from zero. */
  readonly segment: number
  /** That segment, as a one-segment selector. */
  readonly name: string
  /** Every alias written with that name, in source order. */
  readonly aliases: readonly AliasCandidate[]
}

export interface AliasCandidate {
  readonly name: SourceRange
  /** The module specifier as written, when the alias names one. */
  readonly from?: string
}

export type SelectionFailure = InvalidSelectorFailure | FileSyntaxFailure | MissingFailure | AmbiguousFailure | UnsupportedFailure

export type SelectionResult = Selection | SelectionFailure

/**
 * Finds the one declaration `selector` names in an indexed file.
 *
 * Each segment narrows to the declarations of that name written inside the
 * ones the previous segment reached. The search may pass through several
 * same-named containers (two `namespace Shapes` blocks), and must end at exactly
 * one declaration.
 *
 * Throws a `TypeError` when `index` was written by a different format of this package.
 */
export function selectDeclaration(index: DeclarationIndex, selector: string | Selector): SelectionResult {
  if (index.format !== declarationIndexFormat) throw new TypeError(`Declaration index format ${String(index.format)} is not format ${declarationIndexFormat}`)
  let segments: Selector
  if (typeof selector === 'string') {
    const parsed = parseSelector(selector)
    if (!parsed.ok) return { ...parsed, file: index.file }
    segments = parsed.segments
  } else {
    segments = selector
  }
  const outcome = new Outcome(index, segments)
  if (index.syntaxErrors) return outcome.fileSyntax(index.syntaxErrors)

  let scopes: readonly DeclarationScope[] = [index]
  let reached: readonly IndexedDeclaration[] = []
  for (const [step, name] of segments.entries()) {
    const named = scopes.flatMap((scope) => scope.declarations.filter((declaration) => sameName(declaration.name, name)))
    if (named.length === 0) return outcome.stopped(step, scopes, reached)
    scopes = reached = named
  }
  return outcome.reached(reached)
}

/** Builds the result of one selection: the fields every result shares, and positions for the offsets an index stores. */
class Outcome {
  readonly #index: DeclarationIndex
  readonly #segments: Selector
  readonly #failure: { readonly ok: false; readonly file: string; readonly selector: string }

  constructor(index: DeclarationIndex, segments: Selector) {
    this.#index = index
    this.#segments = segments
    this.#failure = { ok: false, file: index.file, selector: formatSelector(segments) }
  }

  fileSyntax(errors: readonly number[]): FileSyntaxFailure {
    return { ...this.#failure, reason: 'file-syntax', errors: errors.map((offset) => this.#position(offset)) }
  }

  /**
   * No declaration in `scopes` has the name at `step`. If that name is an
   * import or export written there, the result says so. Otherwise it says what
   * is written there, and whether the declarations `reached` so far end at a
   * type reference.
   */
  stopped(step: number, scopes: readonly DeclarationScope[], reached: readonly IndexedDeclaration[]): MissingFailure | UnsupportedAliasFailure {
    const before = this.#segments.slice(0, step)
    const missing = this.#segments[step]
    if (!missing) throw new RangeError(`A selector of ${this.#segments.length} segments has no segment ${step}`)
    const name = formatSelector([missing])
    const aliases = missing.kind === 'ordinary' ? scopes.flatMap((scope) => scope.aliases ?? []).filter((alias) => alias.name === missing.text) : []
    const [alias] = aliases
    if (alias) return { ...this.#failure, reason: 'unsupported', construct: alias.kind, segment: step, name, aliases: aliases.map((each) => this.#alias(each)) }
    const written = scopes.flatMap((scope) => scope.declarations)
    return {
      ...this.#failure,
      reason: 'missing',
      segment: step,
      name,
      ...(step === 0 ? {} : { within: formatSelector(before) }),
      available: distinct(written.map((declaration) => formatSelector([declaration.name]))),
      suggestions: distinct(written.filter((declaration) => declaration.declarations.some((inner) => sameName(inner.name, missing))).map((declaration) => formatSelector([...before, declaration.name, missing]))),
      typeReferences: reached.flatMap((declaration) => (declaration.typeReference === undefined ? [] : [{ declaration: this.#candidate(declaration), typeName: declaration.typeReference }])),
      unselectableNames: scopes.flatMap((scope) => scope.unselectableNames ?? []).map((range) => this.#range(range)),
    }
  }

  /** Every segment matched. Exactly one declaration, with a construct to show, is a selection. */
  reached(declarations: readonly IndexedDeclaration[]): Selection | AmbiguousFailure | UnsupportedCarrierFailure {
    const [declaration, ...others] = declarations
    if (!declaration) throw new RangeError('A selector has at least one segment, and each one matched')
    if (others.length > 0) return { ...this.#failure, reason: 'ambiguous', candidates: declarations.map((each) => this.#candidate(each)) }
    if ('unsupported' in declaration.extent) return { ...this.#failure, reason: 'unsupported', construct: declaration.extent.unsupported, declaration: this.#candidate(declaration) }
    return {
      ok: true,
      file: this.#index.file,
      selector: this.#failure.selector,
      kind: declaration.kind,
      ...(declaration.static ? { static: true as const } : {}),
      name: this.#range(declaration.nameRange),
      declaration: this.#range(declaration.extent.declaration),
      excerpt: this.#range(declaration.extent.excerpt),
    }
  }

  #position(offset: number): SourcePosition {
    // The last line that starts at or before the offset.
    const lineStarts = this.#index.lineStarts
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((lineStarts[middle] ?? 0) <= offset) low = middle
      else high = middle - 1
    }
    return { offset, line: low, character: offset - (lineStarts[low] ?? 0) }
  }

  #range([start, end]: OffsetRange): SourceRange {
    return { start: this.#position(start), end: this.#position(end) }
  }

  #candidate(declaration: IndexedDeclaration): Candidate {
    return {
      kind: declaration.kind,
      ...(declaration.static ? { static: true as const } : {}),
      name: this.#range(declaration.nameRange),
      ...('unsupported' in declaration.extent ? { unsupported: declaration.extent.unsupported } : {}),
    }
  }

  #alias(alias: IndexedAlias): AliasCandidate {
    return { name: this.#range(alias.nameRange), ...(alias.from === undefined ? {} : { from: alias.from }) }
  }
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)]
}
