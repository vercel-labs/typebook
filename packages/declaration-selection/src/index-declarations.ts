/**
 * Derives a {@link DeclarationIndex} from a parsed file.
 *
 * This is the only module that touches syntax nodes. It copies names and
 * offsets out of the tree and keeps no reference to it, so the caller may
 * release the tree as soon as `indexDeclarations` returns.
 *
 * Three rules decide what the index contains:
 *
 * - **What introduces a name** is an explicit list of node kinds
 *   (`declarationKinds`). A name that TypeScript can report for some other node,
 *   such as the arrow function assigned to a property, introduces nothing.
 * - **What a name is inside** is the nearest enclosing declaration in that list.
 *   Blocks, calls, arrow functions and anonymous classes add no step.
 * - **Which literals are structure.** A member of an object literal or type
 *   literal is a declaration only when the literal is the initializer or type of
 *   a variable, parameter, property or type alias, with no function in between
 *   (`ownsLiterals` below). `const config = { port: 1 }` declares `config.port`;
 *   the `{ name }` a function returns declares nothing.
 */
import {
  LanguageVariant,
  ModifierFlags,
  NodeFlags,
  SyntaxKind,
  createScanner,
  getJSDocTags,
  getLeadingCommentRanges,
  isBindingElement,
  isBindingPattern,
  isConstructorDeclaration,
  isExportDeclaration,
  isExportSpecifier,
  isExternalModuleReference,
  isImportClause,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportSpecifier,
  isNamespaceExport,
  isNamespaceImport,
  isParameterDeclaration,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignatureDeclaration,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeReferenceNode,
  isVariableDeclaration,
  type BindingElement,
  type ClassDeclaration,
  type ConstructorDeclaration,
  type EnumDeclaration,
  type EnumMember,
  type FunctionDeclaration,
  type GetAccessorDeclaration,
  type InterfaceDeclaration,
  type MethodDeclaration,
  type MethodSignatureDeclaration,
  type ModuleDeclaration,
  type Node,
  type ParameterDeclaration,
  type PropertyAssignment,
  type PropertyDeclaration,
  type PropertySignatureDeclaration,
  type SetAccessorDeclaration,
  type ShorthandPropertyAssignment,
  type SourceFile,
  type TypeAliasDeclaration,
  type VariableDeclaration,
} from 'typescript/ast'
import {
  declarationIndexFormat,
  type DeclarationExtent,
  type DeclarationIndex,
  type DeclarationKind,
  type DeclarationScope,
  type IndexedAlias,
  type IndexedDeclaration,
  type OffsetRange,
  type UnsupportedCarrier,
} from './declaration-index.ts'
import type { SelectorSegment } from './selector.ts'

export interface IndexOptions {
  /**
   * The host's name for the file, carried into every selection. Defaults to the
   * name the tree was parsed under.
   */
  readonly file?: string
}

/**
 * Lists what `sourceFile` declares by name. The result is plain data and holds
 * nothing from the tree; see {@link DeclarationIndex}.
 *
 * A file with syntax errors yields an index that declares nothing and says so.
 */
export function indexDeclarations(sourceFile: SourceFile, options: IndexOptions = {}): DeclarationIndex {
  const provenance = { format: declarationIndexFormat, file: options.file ?? sourceFile.fileName, lineStarts: [...sourceFile.getLineStarts()] } as const
  if (sourceFile.flags & NodeFlags.ThisNodeOrAnySubNodesHasError) return { ...provenance, declarations: [], syntaxErrors: syntaxErrorOffsets(sourceFile) }
  const scope = new ScopeBuilder()
  const outline = new Outline(sourceFile)
  sourceFile.forEachChild((child) => outline.visit(child, scope, false))
  return { ...provenance, ...scope.finish() }
}

/** The nodes that introduce a name, each with the public interface it is read through. */
type DeclarationNode =
  | FunctionDeclaration
  | ClassDeclaration
  | InterfaceDeclaration
  | TypeAliasDeclaration
  | EnumDeclaration
  | EnumMember
  | ModuleDeclaration
  | VariableDeclaration
  | ParameterDeclaration
  | BindingElement
  | PropertyDeclaration
  | PropertySignatureDeclaration
  | PropertyAssignment
  | ShorthandPropertyAssignment
  | MethodDeclaration
  | MethodSignatureDeclaration
  | GetAccessorDeclaration
  | SetAccessorDeclaration
  | ConstructorDeclaration

/** A binding element's kind is refined by `declaredKind`. */
const declarationKinds: { readonly [Kind in DeclarationNode['kind']]: DeclarationKind } = {
  [SyntaxKind.FunctionDeclaration]: 'function',
  [SyntaxKind.ClassDeclaration]: 'class',
  [SyntaxKind.InterfaceDeclaration]: 'interface',
  [SyntaxKind.TypeAliasDeclaration]: 'type-alias',
  [SyntaxKind.EnumDeclaration]: 'enum',
  [SyntaxKind.EnumMember]: 'enum-member',
  [SyntaxKind.ModuleDeclaration]: 'namespace',
  [SyntaxKind.VariableDeclaration]: 'variable',
  [SyntaxKind.Parameter]: 'parameter',
  [SyntaxKind.BindingElement]: 'variable',
  [SyntaxKind.PropertyDeclaration]: 'property',
  [SyntaxKind.PropertySignature]: 'property',
  [SyntaxKind.PropertyAssignment]: 'property',
  [SyntaxKind.ShorthandPropertyAssignment]: 'property',
  [SyntaxKind.MethodDeclaration]: 'method',
  [SyntaxKind.MethodSignature]: 'method',
  [SyntaxKind.GetAccessor]: 'getter',
  [SyntaxKind.SetAccessor]: 'setter',
  [SyntaxKind.Constructor]: 'constructor',
}

function isDeclarationNode(node: Node): node is DeclarationNode {
  // The parameter of an index signature, `[key: string]`, names no binding an author could show.
  if (node.kind === SyntaxKind.Parameter && node.parent.kind === SyntaxKind.IndexSignature) return false
  return Object.hasOwn(declarationKinds, node.kind)
}

/**
 * Nodes whose parameters and body are code. A literal inside one is a value
 * being built or a shape being described, even when the function sits in a
 * named declaration's initializer.
 */
const functionBoundaries: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.Constructor,
  SyntaxKind.CallSignature,
  SyntaxKind.ConstructSignature,
  SyntaxKind.IndexSignature,
  SyntaxKind.FunctionType,
  SyntaxKind.ConstructorType,
  SyntaxKind.ClassStaticBlockDeclaration,
])

/** The children of a declaration that hold literals it owns: its type and its initializer. */
function ownedLiteralHolders(node: DeclarationNode): readonly (Node | undefined)[] {
  if (isVariableDeclaration(node) || isParameterDeclaration(node) || isPropertyDeclaration(node)) return [node.type, node.initializer]
  if (isBindingElement(node) || isPropertyAssignment(node)) return [node.initializer]
  if (isPropertySignatureDeclaration(node) || isTypeAliasDeclaration(node)) return [node.type]
  return []
}

interface WrittenName {
  readonly segment: SelectorSegment
  readonly range: OffsetRange
}

/** A name no selector can spell: a computed name, or a BigInt literal. */
interface UnselectableName {
  readonly unselectable: OffsetRange
}

class ScopeBuilder {
  readonly declarations: IndexedDeclaration[] = []
  readonly aliases: IndexedAlias[] = []
  readonly unselectableNames: OffsetRange[] = []

  /** Empty lists are left out, so an index reads the same before and after JSON. */
  finish(): DeclarationScope {
    return {
      declarations: this.declarations,
      ...(this.aliases.length ? { aliases: this.aliases } : {}),
      ...(this.unselectableNames.length ? { unselectableNames: this.unselectableNames } : {}),
    }
  }
}

class Outline {
  readonly #file: SourceFile
  readonly #text: string

  constructor(file: SourceFile) {
    this.#file = file
    this.#text = file.text
  }

  /**
   * Records what `node` and its descendants declare into `scope`.
   * `ownsLiterals` says whether an object or type literal reached from here
   * belongs to the declaration that `scope` is collecting for.
   */
  visit(node: Node, scope: ScopeBuilder, ownsLiterals: boolean): void {
    // Documentation comments, and the types TypeScript re-reads out of them in JavaScript files, are not authored structure.
    if (node.kind === SyntaxKind.JSDoc || node.flags & NodeFlags.Reparsed) return
    const alias = this.#alias(node)
    if (alias) scope.aliases.push(alias)
    if (isDeclarationNode(node) && (ownsLiterals || !isLiteralMember(node))) {
      const name = this.#writtenName(node)
      if (name && 'segment' in name) {
        scope.declarations.push(this.#declaration(node, name))
        return
      }
      if (name) scope.unselectableNames.push(name.unselectable)
    }
    // Anything else adds no step to a path. Its literals stay with the enclosing declaration unless it is a function.
    const inherited = ownsLiterals && !functionBoundaries.has(node.kind)
    node.forEachChild((child) => this.visit(child, scope, inherited))
  }

  #declaration(node: DeclarationNode, name: WrittenName): IndexedDeclaration {
    const inner = new ScopeBuilder()
    const holders = ownedLiteralHolders(node)
    node.forEachChild((child) => this.visit(child, inner, holders.includes(child)))
    const typeReference = this.#typeReference(node)
    return {
      name: name.segment,
      kind: declaredKind(node),
      ...(isStatic(node) ? { static: true as const } : {}),
      nameRange: name.range,
      extent: this.#extent(node),
      ...(typeReference === undefined ? {} : { typeReference }),
      ...inner.finish(),
    }
  }

  /** The name a declaration is written with. A pattern or an anonymous declaration has none. */
  #writtenName(node: DeclarationNode): WrittenName | UnselectableName | undefined {
    if (isConstructorDeclaration(node)) return { segment: { kind: 'ordinary', text: 'constructor' }, range: this.#constructorKeyword(node) }
    const name = node.name
    if (!name) return undefined
    switch (name.kind) {
      case SyntaxKind.Identifier:
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral:
      // TypeScript reports a numeric name as the property key it denotes: `0x10` is `16`.
      case SyntaxKind.NumericLiteral:
        return { segment: { kind: 'ordinary', text: name.text }, range: this.#range(name) }
      case SyntaxKind.PrivateIdentifier:
        return { segment: { kind: 'private', text: name.text }, range: this.#range(name) }
      case SyntaxKind.ComputedPropertyName:
      case SyntaxKind.BigIntLiteral:
        return { unselectable: this.#range(name) }
      default:
        return undefined
    }
  }

  #range(node: Node): OffsetRange {
    return [node.getStart(this.#file), node.end]
  }

  /** The `constructor` keyword, which follows any modifiers. */
  #constructorKeyword(node: ConstructorDeclaration): OffsetRange {
    const scanner = createScanner(/* skipTrivia */ true, LanguageVariant.Standard, this.#text, node.modifiers?.at(-1)?.end ?? node.pos)
    scanner.scan()
    return [scanner.getTokenStart(), scanner.getTokenEnd()]
  }

  #extent(node: DeclarationNode): DeclarationExtent {
    const carrier = carrierOf(node)
    if (typeof carrier === 'string') return { unsupported: carrier }
    const start = carrier.getStart(this.#file)
    return { declaration: [start, carrier.end], excerpt: [this.#documentationStart(carrier, start) ?? start, carrier.end] }
  }

  /**
   * Where the documentation comment attached to a construct starts: the last
   * comment TypeScript counts as leading it, when that is a documentation
   * comment about the declaration with no blank line before `start`. A comment
   * that follows the previous token on that token's line belongs to that token.
   *
   * `getStart(file, true)` is not used: it reaches back to the first of all the
   * documentation comments above a node, which can be the file's own.
   */
  #documentationStart(carrier: Node, start: number): number | undefined {
    const comment = getLeadingCommentRanges(this.#text, carrier.pos)?.at(-1)
    if (comment?.kind !== SyntaxKind.MultiLineCommentTrivia) return undefined
    const written = this.#text.slice(comment.pos, comment.end)
    // `/**/` is an empty ordinary comment.
    if (!written.startsWith('/**') || written.length < 5) return undefined
    const documentsFile = getJSDocTags(carrier).some((tag) =>
      tag.pos >= comment.pos && tag.end <= comment.end &&
      (tag.tagName.text === 'packageDocumentation' || tag.tagName.text === 'module'),
    )
    if (documentsFile) return undefined
    if (lineBreaks(this.#text, comment.end, start) > 1) return undefined
    return comment.pos
  }

  /**
   * The name a variable, parameter, property or type alias gives as its whole
   * type (`profile: Profile`). A generic reference is left out: its arguments
   * may hold literals that are this declaration's own structure.
   */
  #typeReference(node: DeclarationNode): string | undefined {
    const declared = isVariableDeclaration(node) || isParameterDeclaration(node) || isPropertyDeclaration(node) || isPropertySignatureDeclaration(node) || isTypeAliasDeclaration(node)
    const type = declared ? node.type : undefined
    return type && isTypeReferenceNode(type) && !type.typeArguments ? this.#text.slice(...this.#range(type.typeName)) : undefined
  }

  #alias(node: Node): IndexedAlias | undefined {
    if (isImportClause(node)) return node.name && this.#aliasNamed(node.name, 'import')
    if (isNamespaceImport(node) || isImportSpecifier(node) || isImportEqualsDeclaration(node)) return this.#aliasNamed(node.name, 'import')
    if (isExportSpecifier(node) || isNamespaceExport(node)) return this.#aliasNamed(node.name, 'export')
    return undefined
  }

  #aliasNamed(name: Node & { readonly text: string }, kind: IndexedAlias['kind']): IndexedAlias {
    const from = moduleSpecifier(name)
    return { name: name.text, kind, nameRange: this.#range(name), ...(from === undefined ? {} : { from }) }
  }
}

/** A member of an object literal or type literal, which is a declaration only when its literal is owned. */
function isLiteralMember(node: Node): boolean {
  return node.parent.kind === SyntaxKind.ObjectLiteralExpression || node.parent.kind === SyntaxKind.TypeLiteral
}

function isStatic(node: DeclarationNode): boolean {
  return 'modifierFlags' in node && (node.modifierFlags & ModifierFlags.Static) !== 0
}

/** A destructured binding is a variable or a parameter, depending on what holds its pattern. */
function declaredKind(node: DeclarationNode): DeclarationKind {
  return isBindingElement(node) && isParameterDeclaration(bindingHolder(node)) ? 'parameter' : declarationKinds[node.kind]
}

/** The variable declaration or parameter whose pattern a binding element is written in; any other node is its own holder. */
function bindingHolder(node: Node): Node {
  let holder = node
  while (isBindingElement(holder) || isBindingPattern(holder)) holder = holder.parent
  return holder
}

/**
 * The construct that is shown for a declaration. A variable is shown as its
 * statement, so `const` and `export` are kept; a destructured binding as
 * whatever holds its pattern; one name of `namespace A.B.C` as that statement.
 */
function carrierOf(node: Node): Node | UnsupportedCarrier {
  const holder = bindingHolder(node)
  if (isVariableDeclaration(holder)) {
    if (holder.parent.kind === SyntaxKind.CatchClause) return 'catch-clause'
    const statement = holder.parent.parent
    // A declaration list is written in a variable statement or in the header of a `for` statement.
    return statement.kind === SyntaxKind.VariableStatement ? statement : 'for-header'
  }
  let carrier = holder
  while (carrier.kind === SyntaxKind.ModuleDeclaration && carrier.parent.kind === SyntaxKind.ModuleDeclaration) carrier = carrier.parent
  return carrier
}

/** The module an import or export alias names, as written. */
function moduleSpecifier(name: Node): string | undefined {
  for (let node = name.parent; node.kind !== SyntaxKind.SourceFile; node = node.parent) {
    if (isImportDeclaration(node) || isExportDeclaration(node)) return node.moduleSpecifier && isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined
    if (isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference
      return isExternalModuleReference(reference) && isStringLiteral(reference.expression) ? reference.expression.text : undefined
    }
  }
  return undefined
}

/** Line breaks in `text` between two offsets, counting `\r\n` once. */
function lineBreaks(text: string, from: number, to: number): number {
  return text.slice(from, to).match(/\r\n|[\n\r\u2028\u2029]/g)?.length ?? 0
}

const reportedSyntaxErrors = 5

/** Where the parser flagged trouble, earliest first. */
function syntaxErrorOffsets(file: SourceFile): number[] {
  const offsets = new Set<number>()
  const visit = (node: Node): void => {
    if (node.flags & NodeFlags.ThisNodeHasError) offsets.add(Math.min(node.getStart(file), node.end))
    node.forEachChild(visit)
  }
  file.forEachChild(visit)
  return [...offsets].sort((a, b) => a - b).slice(0, reportedSyntaxErrors)
}
