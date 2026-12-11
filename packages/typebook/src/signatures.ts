import {
  ModifierFlags,
  getCombinedModifierFlags,
  getNameOfDeclaration,
  type Declaration,
  type Node,
  type ParameterDeclaration,
  type TypeNode,
  type TypeParameterDeclaration,
} from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SignatureKind, SymbolFlags, TypeFlags, TypeFormatFlags, TypePredicateKind, type Signature, type Symbol, type Type } from 'typescript/async'
import type { CompilerState } from './compiler.ts'
import { resolveHandles } from './resolve-handles.ts'

/**
 * An authored declaration of something that can be called: a function, a
 * method or a constructor, as a declaration with a body or as a signature in
 * an interface, an object type or an overload list.
 */
export type SignatureNode = Declaration & {
  readonly typeParameters?: readonly TypeParameterDeclaration[]
  readonly parameters: readonly ParameterDeclaration[]
  readonly type?: TypeNode
}

/**
 * One parameter of an effective signature: its authored declaration, with the
 * compiler's text for its type (`effectiveType`) where that is no longer the
 * type its author wrote because inheritance substituted a base's type
 * parameter (`value: T` through `extends Box<string>`). A parameter nobody
 * wrote has only the compiler's name (`...name` for a rest parameter) and type.
 */
export type ParameterSite =
  | { readonly name: string; readonly node: ParameterDeclaration; readonly effectiveType: string | undefined }
  | { readonly name: string; readonly node: undefined; readonly effectiveType: string }

/** One type parameter a signature declares, with the compiler's text for it where inheritance substituted its constraint or default. */
export interface TypeParameterSite {
  readonly node: TypeParameterDeclaration
  /** `Result extends Entry`, where its author wrote `Result extends Value`; undefined where the authored text stands. */
  readonly effective: string | undefined
}

/**
 * One way to call something, as the compiler states it for the declaration
 * that presents it: the authored signature it comes from, and the places
 * where the compiler's text replaces what its author wrote.
 */
export interface SignatureSite {
  /** The compiler's signature, for what a consumer may still ask of it (`returnText`). */
  readonly signature: Signature
  /**
   * The authored signature: the presenting declaration's own, or the
   * ancestor's it inherits. Absent for a signature nobody wrote, such as a
   * class's default constructor.
   */
  readonly node: SignatureNode | undefined
  readonly typeParameters: readonly TypeParameterSite[]
  readonly parameters: readonly ParameterSite[]
  /** The compiler's text for the written return type where inheritance substituted it; undefined where the authored one, or none, stands. */
  readonly returns: string | undefined
}

/**
 * A function or a method as the compiler and its authors state it: its public
 * signatures in overload order, and what its declarations say beside them.
 */
export interface CallableSite {
  readonly signatures: readonly SignatureSite[]
  /** It has one declaration, which is its signature and its implementation at once. */
  readonly declaredOnce: boolean
  /** The implementation its overloads share, which no caller can call as written; absent for ambient and interface overloads. */
  readonly implementation: SignatureNode | undefined
}

/**
 * The compiler's signatures as sites. A signature written in the presenting
 * declaration (`own`) is its author's throughout. An inherited one takes the
 * compiler's text only where an authored type names a type parameter of a
 * declaration around it: `fallback: Value` reads `fallback: Entry` on a shelf
 * of entries, while the polymorphic `this` type and the signature's own type
 * parameters stay as written. The compiler instantiates every member of a generic class, on the
 * class's own page too, so type identity alone cannot tell the two apart.
 */
export async function signatureSites(
  state: CompilerState,
  signatures: readonly Signature[],
  enclosing: Node,
  own: (node: SignatureNode) => boolean,
): Promise<readonly SignatureSite[]> {
  const declarations = await resolveHandles(state.project, signatures.map((signature) => signature.declaration))
  return Promise.all(
    signatures.map((signature, index) => signatureSite(state, signature, signatureNode(declarations[index]), enclosing, own)),
  )
}

async function signatureSite(
  state: CompilerState,
  signature: Signature,
  node: SignatureNode | undefined,
  enclosing: Node,
  own: (node: SignatureNode) => boolean,
): Promise<SignatureSite> {
  if (node && (signature.target === undefined || own(node)))
    return {
      signature,
      node,
      typeParameters: (node.typeParameters ?? []).map((parameter) => ({ node: parameter, effective: undefined })),
      parameters: node.parameters.map((parameter) => ({ name: parameterName(parameter), node: parameter, effectiveType: undefined })),
      returns: undefined,
    }
  const outer = node ? outerTypeParameters(node) : new Set<string>()
  const [typeParameters, parameters, returns] = await Promise.all([
    typeParameterSites(state, signature, node, outer, enclosing),
    parameterSites(state, signature, node, outer, enclosing),
    node?.type && mentions(node.type, outer) ? effectiveReturn(state, signature, node.type, enclosing) : undefined,
  ])
  return { signature, node, typeParameters, parameters, returns }
}

/**
 * The compiler keeps one parameter for each one written, after an explicit
 * `this`. A parameter nobody wrote, which a class extending an untyped value
 * has, is told in the compiler's words.
 */
async function parameterSites(
  state: CompilerState,
  signature: Signature,
  node: SignatureNode | undefined,
  outer: ReadonlySet<string>,
  enclosing: Node,
): Promise<readonly ParameterSite[]> {
  const explicitThis = (node?.parameters ?? []).filter(isThisParameter)
  const written = (node?.parameters ?? []).filter((parameter) => !isThisParameter(parameter))
  const symbols = await signature.getParameters()
  const substituted = written.map((parameter) => parameter.type !== undefined && mentions(parameter.type, outer))
  const types = symbols.length > written.length || substituted.some(Boolean) ? await state.checker.getTypeOfSymbol(symbols) : []
  const sites = await Promise.all(
    symbols.map(async (symbol, position): Promise<ParameterSite> => {
      const parameter = written[position]
      if (!parameter) {
        const rest = signature.hasRestParameter && position === symbols.length - 1
        return { name: rest ? `...${symbol.name}` : symbol.name, node: undefined, effectiveType: await typeText(state, types[position]!, enclosing) }
      }
      if (!substituted[position]) return { name: symbol.name, node: parameter, effectiveType: undefined }
      const optional = parameter.questionToken !== undefined || parameter.initializer !== undefined
      const type = optional ? await withoutUndefined(state, types[position]!) : types[position]!
      return { name: symbol.name, node: parameter, effectiveType: await typeText(state, type, enclosing) }
    }),
  )
  const receivers = await Promise.all(explicitThis.map(async (parameter): Promise<ParameterSite> => {
    // The receiver is separate from getParameters(), but its outer type arguments
    // are substituted by the same effective signature as the ordinary parameters.
    const receiver = parameter.type && mentions(parameter.type, outer) ? await signature.getThisParameter() : undefined
    return { name: 'this', node: parameter, effectiveType: receiver ? await typeText(state, await state.checker.getTypeOfSymbol(receiver), enclosing) : undefined }
  }))
  return [...receivers, ...sites]
}

async function typeParameterSites(
  state: CompilerState,
  signature: Signature,
  node: SignatureNode | undefined,
  outer: ReadonlySet<string>,
  enclosing: Node,
): Promise<readonly TypeParameterSite[]> {
  const written = node?.typeParameters ?? []
  const substituted = written.map(
    (parameter) => (parameter.constraint !== undefined && mentions(parameter.constraint, outer)) || (parameter.defaultType !== undefined && mentions(parameter.defaultType, outer)),
  )
  if (!substituted.some(Boolean)) return written.map((parameter) => ({ node: parameter, effective: undefined }))
  const types = await signature.getTypeParameters()
  return Promise.all(
    written.map(async (parameter, position): Promise<TypeParameterSite> => {
      const type = types[position]
      if (!substituted[position] || !type) return { node: parameter, effective: undefined }
      const [constraint, fallback] = await Promise.all([
        parameter.constraint ? state.checker.getConstraintOfTypeParameter(type) : undefined,
        parameter.defaultType ? state.checker.getDefaultFromTypeParameter(type) : undefined,
      ])
      const bound = constraint ? ` extends ${await typeText(state, constraint, enclosing)}` : ''
      const initial = fallback ? ` = ${await typeText(state, fallback, enclosing)}` : ''
      return { node: parameter, effective: `${parameter.name.text}${bound}${initial}` }
    }),
  )
}

/** The compiler's text for a substituted return: a type, or a predicate (`value is Entry`) as its author wrote one. */
async function effectiveReturn(state: CompilerState, signature: Signature, written: TypeNode, enclosing: Node): Promise<string> {
  const predicate = is.isTypePredicateNode(written) ? await state.checker.getTypePredicateOfSignature(signature) : undefined
  if (!predicate) return returnText(state, signature, enclosing)
  const asserts = predicate.kind === TypePredicateKind.AssertsThis || predicate.kind === TypePredicateKind.AssertsIdentifier
  const type = predicate.type ? ` is ${await typeText(state, predicate.type, enclosing)}` : ''
  return `${asserts ? 'asserts ' : ''}${predicate.parameterName ?? 'this'}${type}`
}

/** The compiler's text for the type a signature returns: what a return its author left to inference is. */
export async function returnText(state: CompilerState, signature: Signature, enclosing: Node): Promise<string> {
  return typeText(state, await state.checker.getReturnTypeOfSignature(signature), enclosing)
}

function typeText(state: CompilerState, type: Type, enclosing: Node): Promise<string> {
  return state.checker.typeToString(type, enclosing, TypeFormatFlags.NoTruncation)
}

/**
 * An optional parameter's type without the `undefined` its `?` already says:
 * `value?: string`, where the compiler holds `string | undefined`. The type is
 * kept whole where removing it would also remove a `null` the type includes,
 * or leave nothing.
 */
async function withoutUndefined(state: CompilerState, type: Type): Promise<Type> {
  if (await state.checker.isTypeAssignableTo(await state.checker.getNullType(), type)) return type
  const narrowed = await state.checker.getNonNullableType(type)
  return narrowed.flags & TypeFlags.Never ? type : narrowed
}

function parameterName(parameter: ParameterDeclaration): string {
  return is.isIdentifier(parameter.name) ? parameter.name.text : ''
}

function isThisParameter(parameter: ParameterDeclaration): boolean {
  return is.isIdentifier(parameter.name) && parameter.name.text === 'this'
}

/** The type parameters in scope where a signature is written, by name, without the ones it declares itself. */
function outerTypeParameters(node: SignatureNode): ReadonlySet<string> {
  const names = new Set<string>()
  for (let ancestor: Node | undefined = node.parent; ancestor; ancestor = ancestor.parent)
    for (const parameter of (ancestor as { readonly typeParameters?: readonly TypeParameterDeclaration[] }).typeParameters ?? []) names.add(parameter.name.text)
  for (const parameter of node.typeParameters ?? []) names.delete(parameter.name.text)
  return names
}

/** Whether a written type names one of the type parameters. */
function mentions(type: Node, names: ReadonlySet<string>): boolean {
  if (!names.size) return false
  let found = false
  const visit = (node: Node): undefined => {
    if (found) return undefined
    if (is.isTypeReferenceNode(node) && is.isIdentifier(node.typeName) && names.has(node.typeName.text)) found = true
    else node.forEachChild(visit)
    return undefined
  }
  visit(type)
  return found
}

export function signatureNode(node: Node | undefined): SignatureNode | undefined {
  return node &&
    (is.isFunctionDeclaration(node) ||
      is.isMethodDeclaration(node) ||
      is.isMethodSignatureDeclaration(node) ||
      is.isConstructorDeclaration(node) ||
      is.isConstructSignatureDeclaration(node) ||
      is.isConstructorTypeNode(node) ||
      is.isCallSignatureDeclaration(node) ||
      is.isFunctionTypeNode(node))
    ? node
    : undefined
}

/**
 * How a function or a method is called and what its declarations say: the
 * call signatures the compiler gives the symbol, which leave out an
 * implementation that overloads precede, and that implementation.
 * `declaration` is the one at hand, which stands in if the compiler has no
 * signature to give.
 */
export async function callableSite(
  state: CompilerState,
  symbol: Symbol | undefined,
  declaration: SignatureNode,
  enclosing: Node,
  own: (node: SignatureNode) => boolean,
): Promise<CallableSite> {
  const found = symbol ? await callSignatures(state, symbol) : []
  const signatures = await signatureSites(state, found.length ? found : [await state.checker.getSignatureFromDeclaration(declaration)], enclosing, own)
  if (!symbol || symbol.declarations.length === 1) return { signatures, declaredOnce: true, implementation: undefined }
  const written = (await resolveHandles(state.project, symbol.declarations)).map(signatureNode).filter((node) => node !== undefined)
  const implementation = written.find((node) => hasBody(node) && !signatures.some((signature) => signature.node === node))
  return { signatures, declaredOnce: written.length === 1, implementation }
}

/** The call signatures the compiler gives a function's or a method's symbol, in overload order. */
export async function callSignatures(state: CompilerState, symbol: Symbol): Promise<readonly Signature[]> {
  const declared = await state.checker.getTypeOfSymbol(symbol)
  // An optional method's type is its signatures or `undefined`.
  const type = symbol.flags & SymbolFlags.Optional ? await state.checker.getNonNullableType(declared) : declared
  return state.checker.getSignaturesOfType(type, SignatureKind.Call)
}

function hasBody(node: SignatureNode): boolean {
  return (node as { readonly body?: Node }).body !== undefined
}

/**
 * Where an authored signature stands among the public signatures its holder
 * writes for its name: its place among the overloads, which leave out the
 * implementation they share. Undefined where the holder writes no such list.
 */
export function overloadPosition(node: SignatureNode): number | undefined {
  const holder = node.parent
  if (!holder) return undefined
  const siblings: readonly Node[] | undefined = is.isClassDeclaration(holder) || is.isInterfaceDeclaration(holder) || is.isTypeLiteralNode(holder)
    ? holder.members
    : is.isSourceFile(holder) || is.isModuleBlock(holder)
      ? holder.statements
      : undefined
  if (!siblings) return undefined
  const source = node.getSourceFile()
  const name = getNameOfDeclaration(node)?.getText(source)
  const written = siblings
    .map(signatureNode)
    .filter((sibling): sibling is SignatureNode => sibling !== undefined && sibling.kind === node.kind && getNameOfDeclaration(sibling)?.getText(source) === name && isStatic(sibling) === isStatic(node))
  const overloads = written.length > 1 ? written.filter((sibling) => !hasBody(sibling)) : written
  const position = overloads.indexOf(node)
  return position < 0 ? undefined : position
}

function isStatic(node: SignatureNode): boolean {
  return (getCombinedModifierFlags(node) & ModifierFlags.Static) !== 0
}
