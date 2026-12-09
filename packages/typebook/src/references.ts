import path from 'node:path'
import {
  ModifierFlags,
  SyntaxKind,
  getCombinedModifierFlags,
  getJSDocCommentsAndTags,
  getNameOfDeclaration,
  type Declaration,
  type Identifier,
  type Node,
  type NodeArray,
  type ParameterDeclaration,
  type SourceFile,
  type TypeNode,
  type TypeParameterDeclaration,
} from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Symbol } from 'typescript/async'
import { declarationIdentity, type ApiIndex } from './api-index.ts'
import type { CompilerState } from './compiler.ts'
import { declarationAt, referencedName } from './declarations.ts'
import { authoredCommentText } from './jsdoc-links.ts'
import type { SourceTree } from './sources.ts'

/**
 * How a declaration uses a type it names, as the original reader's
 * `reference-graph.ts` classified TypeDoc reflections: a parameter, a return
 * type, a property, an `extends`/top-level intersection, a type-parameter
 * constraint, or part of the definition itself.
 */
export type ReferenceRole = 'parameter' | 'return' | 'property' | 'extension' | 'definition' | 'constraint'

export interface TypeReference {
  /** Canonical qualified name of the declaration named. */
  readonly target: string
  readonly role: ReferenceRole
  /**
   * Named only to derive another type: inside `T['key']`, `typeof value` or
   * `keyof T`. A derivation does not use the whole record.
   */
  readonly derived: boolean
  /** The owner returns it directly from its own signature: the owner is a factory for it. */
  readonly factory: boolean
}

/** What ownership and module rows need to know about one documented declaration. */
export interface DeclarationFacts {
  /** Where it is written, relative to the source tree. */
  readonly file: string
  /** The first paragraph of its documentation, as Markdown. */
  readonly summary: string
  /** Distinct uses of other documented declarations. */
  readonly references: readonly TypeReference[]
}

/**
 * Every documented declaration's written type references and summary. The
 * value holds no positions, so edits that only move text leave it, and the
 * ownership computed from it, unchanged.
 */
export interface ReferenceGraph {
  readonly declarations: Readonly<Record<string, DeclarationFacts>>
}

interface NameUse {
  readonly owner: string
  readonly name: Identifier
  readonly role: ReferenceRole
  readonly derived: boolean
  readonly factory: boolean
}

export async function referenceGraph(state: CompilerState, tree: SourceTree, index: ApiIndex): Promise<ReferenceGraph> {
  const declarations = Object.values(index.declarations)
  const files = [...new Set(declarations.map((declaration) => declaration.site.file))]
  const sources = new Map(
    await Promise.all(
      files.map(async (file) => [file, await state.program.getSourceFile(path.join(tree.root, file))] as const),
    ),
  )
  const uses: NameUse[] = []
  const facts = new Map<string, { file: string; summary: string }>()
  for (const declaration of declarations) {
    const source = sources.get(declaration.site.file)
    if (!source) continue
    const node = declarationAt(source, declaration.site.position)
    facts.set(declaration.qualifiedName, { file: declaration.site.file, summary: summary(node) })
    walkDeclaration(node, (name, role, derived, factory) =>
      uses.push({ owner: declaration.qualifiedName, name, role, derived, factory: factory && role === 'return' }),
    )
  }
  const symbols: readonly (Symbol | undefined)[] = uses.length
    ? await state.checker.getSymbolAtLocation(uses.map((use) => use.name))
    : []
  const targets = await Promise.all(
    symbols.map(async (symbol) => {
      if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await state.checker.getAliasedSymbol(symbol)
      const identity = symbol && declarationIdentity(symbol)
      return identity ? index.owners[identity] : undefined
    }),
  )
  const references = new Map<string, Map<string, TypeReference>>()
  for (const [position, use] of uses.entries()) {
    const target = targets[position]
    if (!target || target === use.owner) continue
    const reference: TypeReference = { target, role: use.role, derived: use.derived, factory: use.factory }
    const owned = references.get(use.owner) ?? new Map<string, TypeReference>()
    owned.set(JSON.stringify(reference), reference)
    references.set(use.owner, owned)
  }
  return {
    declarations: Object.fromEntries(
      [...facts].map(([name, { file, summary }]) => [name, { file, summary, references: [...(references.get(name)?.values() ?? [])] }]),
    ),
  }
}

/** The first paragraph of the declaration's own JSDoc, keeping `{@link}` tags for the renderer. */
function summary(node: Node): string {
  const comment = getJSDocCommentsAndTags(node).filter((part) => is.isJSDoc(part)).at(-1)
  const text = comment && is.isJSDoc(comment) ? authoredCommentText(comment.comment) : ''
  return text.trim().split(/\n\s*\n/)[0]?.trim() ?? ''
}

type Add = (name: Identifier, role: ReferenceRole, derived: boolean, factory: boolean) => void

interface SignatureLike {
  readonly typeParameters?: NodeArray<TypeParameterDeclaration> | undefined
  readonly parameters: NodeArray<ParameterDeclaration>
  readonly type?: TypeNode | undefined
}

/**
 * The declaration's API surface: signatures, written types and heritage, never
 * implementation bodies or initializers, as TypeDoc's reflections expose it.
 */
function walkDeclaration(node: Node, add: Add): void {
  const type = (child: Node | undefined, role: ReferenceRole, derived: boolean, factory = false): void => {
    if (!child) return
    const name = referencedName(child)
    if (name) add(name, role, derived || is.isTypeQueryNode(child), factory)
    if (is.isIndexedAccessTypeNode(child)) {
      type(child.objectType, role, true)
      type(child.indexType, role, true)
      return
    }
    if (is.isTypeOperatorNode(child)) {
      type(child.type, role, derived || child.operator === SyntaxKind.KeyOfKeyword, factory)
      return
    }
    if (is.isTypeLiteralNode(child)) {
      members(child.members, role, derived)
      return
    }
    if (is.isFunctionTypeNode(child) || is.isConstructorTypeNode(child)) {
      signature(child, derived, false)
      return
    }
    if (is.isTypeQueryNode(child)) {
      for (const argument of child.typeArguments ?? []) type(argument, role, true)
      return
    }
    child.forEachChild((grandchild) => {
      if (grandchild !== name) type(grandchild, role, derived, factory)
      return undefined
    })
  }
  const typeParameters = (list: readonly TypeParameterDeclaration[] | undefined) => {
    for (const parameter of list ?? []) {
      type(parameter.constraint, 'constraint', false)
      type(parameter.defaultType, 'constraint', false)
    }
  }
  const signature = (node: SignatureLike, derived: boolean, factory: boolean) => {
    typeParameters(node.typeParameters)
    for (const parameter of node.parameters) type(parameter.type, 'parameter', derived)
    type(node.type, 'return', derived, factory)
  }
  // A property keeps the parameter role inside a parameter's type, as in the original.
  const members = (list: readonly Node[], role: ReferenceRole, derived: boolean, callFactory = false) => {
    for (const member of list) {
      if (!isApiMember(member)) continue
      if (is.isPropertySignatureDeclaration(member) || is.isPropertyDeclaration(member))
        type(member.type, role === 'parameter' ? 'parameter' : 'property', derived)
      else if (is.isCallSignatureDeclaration(member) || is.isConstructSignatureDeclaration(member))
        signature(member, derived, callFactory)
      else if (
        is.isMethodSignatureDeclaration(member) ||
        is.isMethodDeclaration(member) ||
        is.isConstructorDeclaration(member) ||
        is.isIndexSignatureDeclaration(member)
      )
        signature(member, derived, false)
      else if (is.isGetAccessorDeclaration(member)) type(member.type, 'return', derived)
      else if (is.isSetAccessorDeclaration(member)) for (const parameter of member.parameters) type(parameter.type, 'parameter', derived)
    }
  }
  const heritage = (clauses: readonly Node[] | undefined) => {
    for (const clause of clauses ?? []) if (is.isHeritageClause(clause)) for (const base of clause.types) type(base, 'extension', false)
  }

  if (is.isFunctionDeclaration(node)) signature(node, false, true)
  else if (is.isTypeAliasDeclaration(node)) {
    typeParameters(node.typeParameters)
    const definition = node.type
    // A top-level intersection extends the records it names.
    if (is.isIntersectionTypeNode(definition))
      for (const part of definition.types) type(part, is.isTypeReferenceNode(part) ? 'extension' : 'definition', false)
    else if (is.isFunctionTypeNode(definition) || is.isConstructorTypeNode(definition)) signature(definition, false, true)
    else if (is.isTypeLiteralNode(definition)) members(definition.members, 'definition', false, true)
    else type(definition, 'definition', false)
  } else if (is.isInterfaceDeclaration(node) || is.isClassDeclaration(node)) {
    typeParameters(node.typeParameters)
    heritage(node.heritageClauses)
    members(node.members, 'definition', false)
  } else if (is.isVariableDeclaration(node)) {
    const initializer = node.initializer
    if (node.type && is.isFunctionTypeNode(node.type)) signature(node.type, false, true)
    else if (node.type) type(node.type, 'definition', false)
    else if (initializer && (is.isArrowFunction(initializer) || is.isFunctionExpression(initializer)))
      signature(initializer, false, true)
  }
}

/** TypeDoc's `excludePrivate`: private and `#private` members are not part of the API. */
function isApiMember(node: Node): boolean {
  const name = getNameOfDeclaration(node as Declaration)
  if (name && is.isPrivateIdentifier(name)) return false
  return (getCombinedModifierFlags(node as Declaration) & ModifierFlags.Private) === 0
}
