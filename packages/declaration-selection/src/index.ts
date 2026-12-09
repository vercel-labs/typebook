/**
 * Select a declaration in a TypeScript file by the names it was written inside.
 *
 * ```ts
 * const index = indexDeclarations(sourceFile, { file: 'src/index.ts' })
 * const selection = selectDeclaration(index, 'Author.profile')
 * ```
 *
 * The caller parses the file and owns the tree; this package reads it once and
 * returns plain data. Selection follows authored structure only: it never
 * follows a type reference or an import.
 */
export { declarationIndexFormat } from './declaration-index.ts'
export type { DeclarationExtent, DeclarationIndex, DeclarationKind, DeclarationScope, IndexedAlias, IndexedDeclaration, OffsetRange, UnsupportedCarrier } from './declaration-index.ts'
export { describeSelectionFailure } from './describe-failure.ts'
export { indexDeclarations } from './index-declarations.ts'
export type { IndexOptions } from './index-declarations.ts'
export { selectDeclaration } from './select.ts'
export type {
  AliasCandidate,
  AmbiguousFailure,
  Candidate,
  FileSyntaxFailure,
  InvalidSelectorFailure,
  MissingFailure,
  Selection,
  SelectionFailure,
  SelectionResult,
  SourcePosition,
  SourceRange,
  TypeReferenceBoundary,
  UnsupportedAliasFailure,
  UnsupportedCarrierFailure,
  UnsupportedFailure,
} from './select.ts'
export { formatSelector, parseSelector } from './selector.ts'
export type { ParsedSelector, Selector, SelectorProblem, SelectorSegment, SelectorSyntaxFailure } from './selector.ts'
