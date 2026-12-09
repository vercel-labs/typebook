/**
 * What one file declares by name, as plain data.
 *
 * An index is derived once from a syntax tree (`indexDeclarations`) and then
 * answers any number of selectors (`selectDeclaration`). It holds names, kinds,
 * containment and offsets: no syntax nodes, and no source text. It survives
 * `JSON.stringify`, so a host can fingerprint it, cache it, or send it elsewhere.
 *
 * Every offset is a UTF-16 code unit position in the text the tree was parsed
 * from. The index does not know which revision of the file that was; the host
 * that parsed the text does.
 */
import type { SelectorSegment } from './selector.ts'

/** The layout of {@link DeclarationIndex} this version of the package reads and writes. */
export const declarationIndexFormat = 1

/** A half-open span of UTF-16 code units: `text.slice(start, end)`. */
export type OffsetRange = readonly [start: number, end: number]

/** What an author would call the declaration. `static` is recorded beside it, for class members. */
export type DeclarationKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type-alias'
  | 'enum'
  | 'enum-member'
  | 'namespace'
  | 'variable'
  | 'parameter'
  | 'property'
  | 'method'
  | 'getter'
  | 'setter'
  | 'constructor'

/**
 * A binding that is written without a statement or parameter of its own, so
 * there is no complete construct to show for it: `i` in `for (const i of items)`,
 * or `error` in `catch (error)`.
 */
export type UnsupportedCarrier = 'for-header' | 'catch-clause'

/** The source a declaration occupies, or why this version cannot show it. */
export type DeclarationExtent =
  | {
      /**
       * The complete authored construct, from its first modifier or decorator.
       * A variable's construct is its whole statement, and a destructured
       * binding's is the statement or parameter that holds the pattern.
       */
      readonly declaration: OffsetRange
      /** `declaration`, extended back over the documentation comment directly above it, when there is one. */
      readonly excerpt: OffsetRange
    }
  | { readonly unsupported: UnsupportedCarrier }

/** Names written inside a file, or inside one of its declarations. */
export interface DeclarationScope {
  /** In source order. Several may share a name; a selector that reaches more than one is ambiguous. */
  readonly declarations: readonly IndexedDeclaration[]
  /** Names this scope imports or re-exports. They are declared elsewhere and are never selected. */
  readonly aliases?: readonly IndexedAlias[]
  /** Members written here whose names a selector cannot spell: computed names, and BigInt literal names. */
  readonly unselectableNames?: readonly OffsetRange[]
}

export interface IndexedDeclaration extends DeclarationScope {
  readonly name: SelectorSegment
  readonly kind: DeclarationKind
  readonly static?: true
  /** The written name token: the identifier, the literal with its quotes, or the `constructor` keyword. */
  readonly nameRange: OffsetRange
  readonly extent: DeclarationExtent
  /**
   * The type name written for this declaration when its whole type is a plain
   * reference (`profile: Profile`). Selection never follows it; a failed selector reports it
   * so the author can see where authored structure ended.
   */
  readonly typeReference?: string
}

export interface IndexedAlias {
  /** The name as this file uses or exports it. */
  readonly name: string
  readonly kind: 'import' | 'export'
  readonly nameRange: OffsetRange
  /** The module specifier as written, when the alias names one. */
  readonly from?: string
}

export interface DeclarationIndex extends DeclarationScope {
  readonly format: typeof declarationIndexFormat
  /** The host's name for the file. Every selection made from this index carries it. */
  readonly file: string
  /** The offset at which each line starts, as TypeScript counts lines. */
  readonly lineStarts: readonly number[]
  /**
   * Present when the file did not parse cleanly: where the parser reported
   * trouble (at most a few places). Such an index declares nothing, because
   * error recovery can attach later declarations to the wrong owner.
   */
  readonly syntaxErrors?: readonly number[]
}
