import path from 'node:path'
import {
  LanguageVariant,
  ModifierFlags,
  NodeFlags,
  SyntaxKind,
  createScanner,
  getCombinedModifierFlags,
  getJSDocCommentsAndTags,
  getJSDocTags,
  getNameOfDeclaration,
  type Declaration,
  type GetAccessorDeclaration,
  type Identifier,
  type JSDocTag,
  type Node,
  type ParameterDeclaration,
  type SourceFile,
  type TypeParameterDeclaration,
  type VariableDeclaration,
} from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, TypeFormatFlags, type Symbol, type Type } from 'typescript/async'
import { declarationIdentity, publishedBy, type ApiDeclaration, type ApiIndex, type ApiKind, type DeclarationSite } from './api-index.ts'
import type { CompilerState } from './compiler.ts'
import { constructionOf, constructorHolder, type ConstructionSite, type ConstructorAccess } from './construction.ts'
import { FragmentBuilder, deleteRanges, plainFragment, type Fragment, type LinkTarget } from './fragments.ts'
import type { HighlightContext } from './highlight.ts'
import { heritageFacts, mergedDeclarations, sideOf, type HeritageFacts, type MemberSide } from './heritage.ts'
import { documentationSelections, ownSummary, type DocumentationOrigin, type DocumentationSelection, type PresentedMethod } from './inherited-documentation.ts'
import { memberRelationships, type RelationshipKind, type RelationshipSite } from './member-relationships.ts'
import { authoredCommentText, jsdocBindings, seeName, type JSDocBindings } from './jsdoc-links.ts'
import { isDefaultLibraryPath, resolveHandle, resolveHandles } from './resolve-handles.ts'
import { constructorAddress, legacyMemberAddress, memberAddress, overloadAddress, type AddressedRow, type RowMember } from './row-addresses.ts'
import { callSignatures, callableSite, overloadPosition, returnText, type CallableSite, type SignatureNode, type SignatureSite } from './signatures.ts'
import { sourceLanguage } from './source-files.ts'
import type { SourceTree } from './sources.ts'
import type { AuthoredSource } from './declaration-source.ts'

export type { Fragment } from './fragments.ts'
export type { MemberSide } from './heritage.ts'

export interface TypeParameterModel {
  readonly name: string
  /** Where its description is on the page; a function's type parameters have one, a method's or a constructor's do not. */
  readonly anchor: string | undefined
  readonly fragment: Fragment
  readonly documentation: string
}

export interface ParameterModel {
  readonly name: string
  readonly fragment: Fragment
  readonly documentation: string
}

/**
 * How a member relates to a type its declaration extends or implements
 * (`RelationshipKind` says what each kind means), named as a reader names it.
 *
 * `documentation` is not about the member's place among those types: it
 * names the type whose documentation of a method is read as the method's
 * own (`DocumentationSelection`, `adopted`), where no other relationship of
 * the method already names that type. When the origin is published, this gives the reader
 * a link to where that documentation was written.
 */
export interface MemberRelationship {
  readonly kind: RelationshipKind | 'documentation'
  /** The related type: `Parent`, or a contract as the `implements` clause names it. */
  readonly type: string
  /** That type's member, where the documentation presents it; absent for a type it does not present. */
  readonly target: LinkTarget | undefined
}

type Range = { readonly start: number; readonly end: number }

export interface AuthoredProse {
  readonly documentation: string
  readonly context: DocumentationContext | undefined
}

/** The source file for relative links and the author's bindings for JSDoc symbol references. */
export interface DocumentationContext {
  readonly file: string
  readonly jsdocBindings?: JSDocBindings
}

/**
 * One public signature of a function, a method or a constructor, documented
 * where its author wrote it. Its documentation is its own: an overload's
 * summary, parameters, return and examples are not its siblings'.
 *
 * A declaration that inherits the signature presents it as its own contract
 * (its own name, the ancestor's type parameters substituted), while the
 * prose, examples and source stay the ancestor's, as written there.
 */
export interface CallableModel {
  /**
   * Its address. A member's row and a constructor's are addressed within
   * their declaration (`memberAddress`, `constructorAddress`), relative to its
   * home (`memberAnchor`): `read`, `read-2`, `static-read`; `constructor`,
   * `constructor-2`. A function's signature is a definition, whose id is its
   * own on any page: `index-read`, `index-read-2`.
   */
  readonly anchor: string
  /** Its name in an outline: the callable's, or with its parameters where overloads share the page (`callableLabels`). */
  readonly label: string
  /**
   * The signature as a reader writes or reads it: a function's laid-out
   * invocation, a method as its author typed it, and for a constructor
   * `new Name(…): Name` where callers can write that, or the declaration a
   * subclass calls through `super` (`protected constructor(…)`).
   */
  readonly signature: Fragment
  /** The range of the return contract that expansion replaces, when this signature can be read independently. */
  readonly returnType: Range | undefined
  /** For an expandable method overload, the name occurrence that supplies its return display. */
  readonly hoverSite?: DeclarationSite
  /** What its author says about this signature alone. Empty where what introduces its callable speaks for it: one written once, or one signature whose implementation says nothing. */
  readonly documentation: string
  /** The type parameters the signature itself declares; a constructor's are its class's, and are not repeated here. */
  readonly typeParameters: readonly TypeParameterModel[]
  readonly parameters: readonly ParameterModel[]
  /**
   * What it returns and what `@returns` says of that: for a function,
   * always; for a method, where its author wrote the type or documented it.
   * Absent for a constructor.
   */
  readonly returns: { readonly fragment: Fragment; readonly documentation: string } | undefined
  /** Each `@example` of the authored signature, as Markdown (`exampleMarkdown`); never rewritten for a declaration that inherits it. */
  readonly examples: readonly string[]
  /**
   * For a method, its member's relationships, with `from` leading to this
   * overload where its origin presents it. For a constructor, `from` the
   * declaration whose constructor the class inherits. Empty for a function.
   */
  readonly relationships: readonly MemberRelationship[]
  /** Where it is written; absent when nobody wrote it, or the standard library did. */
  readonly source: { readonly file: string; readonly line: number } | undefined
  /**
   * Where its documentation was written, which its summary, parameters,
   * return and examples are all read in: its own declaration, or the origin's
   * whose documentation it adopts. Absent when nobody wrote any, or the
   * standard library did.
   */
  readonly context: DocumentationContext | undefined
}

/**
 * A class has two sides (`MemberSide`), and a member is on one of them:
 * `static` members are the class's own, the rest its instances'. The two
 * sides may each hold a member of one name, so everything that identifies a
 * member says which side it is on: `anchor` does, and whatever is derived from it.
 */
interface MemberBase {
  /** Its name as a reader sees it: `run`, or for a member keyed by a symbol the key as written, `[key]`. */
  readonly name: string
  /** Its address within its declaration (`memberAddress`): `run`, or `static-run` on a class's static side. */
  readonly anchor: string
  readonly side: MemberSide
  /** The compact definition already shows this member as written: it is in the declaration's own body. */
  readonly shownInDefinition: boolean
}

/** A property of an interface, type alias or class, as its author wrote it. */
export interface PropertyModel extends MemberBase {
  readonly kind: 'property'
  readonly readonly: boolean
  readonly fragment: Fragment
  readonly summary: readonly AuthoredProse[]
  /** Where the member comes from or what it replaces, then the contracts it implements; empty for most members. */
  readonly relationships: readonly MemberRelationship[]
}

/**
 * What a method's declarations say: what introduces it, and each of its
 * public signatures. Written once, it is introduced by its own
 * documentation. Written as signatures with a separate implementation, each
 * signature has its own, and what the implementation says introduces them
 * all (`callableProse`).
 */
export interface MethodDocumentation {
  readonly documentation: string
  /** Where that introduction was written; absent when there is none, or the standard library wrote it. */
  readonly context: DocumentationContext | undefined
  /** In overload order. */
  readonly signatures: readonly CallableModel[]
}

/**
 * A method of an interface, type alias or class. Its signatures are never
 * empty, and the first has the member's own anchor.
 *
 * Whose words its documentation is was decided where its origins are known
 * (`DocumentationSelection`). Its own, or an origin's that it adopts, is
 * what introduces it and what its signatures say. Documentation that
 * cannot be read as said of it is `attributed` to the origins that wrote
 * it, and then nothing else is said of the method here.
 */
export interface MethodModel extends MemberBase, MethodDocumentation {
  readonly kind: 'method'
  /** Each origin's documentation of the method, in the order the clauses that lead to them are written; empty for a method whose documentation is its own, adopted or absent. */
  readonly attributed: readonly AttributedDocumentation[]
}

/**
 * An origin's documentation of a method, told as the origin's: its
 * signatures as written there, each with its own documentation and a `from`
 * relationship that leads to it, after what introduces them all. None of it
 * is said of the signatures of the method that shows it.
 */
export interface AttributedDocumentation extends MethodDocumentation {
  /** Whether the declaration that presents the method inherits from the origin's type (`extends`), or only promises it as a contract (`implements`). */
  readonly route: DocumentationOrigin['route']
  /** The origin's method; absent when the origin has no name a reader could follow. */
  readonly origin: MemberRelationship | undefined
}

export type MemberModel = PropertyModel | MethodModel

/** How a class is constructed, and by whom. */
export interface ConstructionModel {
  readonly access: ConstructorAccess
  /** The class is abstract: `new` is refused for it, and its constructors run for a subclass. */
  readonly abstract: boolean
  /** In overload order. Empty when the constructor is private, which is the class's own business. */
  readonly constructors: readonly CallableModel[]
}

/** Everything an API page shows about one declaration, in the program's current state. */
export interface DeclarationModel {
  readonly qualifiedName: string
  readonly module: string
  readonly name: string
  readonly kind: ApiKind
  readonly anchor: string
  /** The compact definition: authored names and generics, laid out for reading. A function's is its first signature's. */
  readonly signature: Fragment
  /**
   * What introduces the declaration. A function written once is introduced by
   * its own documentation; signatures with a separate implementation, by what
   * that implementation says of them all (`callableProse`).
   */
  readonly summary: readonly AuthoredProse[]
  /** The scope of the declaration's own @see tags. */
  readonly seeAlsoContext?: DocumentationContext | undefined
  /** A function's public signatures in overload order, each a definition of its own; empty for every other declaration. */
  readonly signatures: readonly CallableModel[]
  readonly members: readonly MemberModel[]
  /** A class's construction contract; absent for every other declaration. */
  readonly construction: ConstructionModel | undefined
  readonly source: { readonly file: string; readonly line: number; readonly mapped?: true }
  /** The declaration's `@see` references, each as authored Markdown, in order. */
  readonly seeAlso: readonly string[]
  /**
   * What its fragments are read in for highlighting: the authored declarations
   * they were copied from, and a class body for a member the compiler wrote.
   */
  readonly contexts: readonly HighlightContext[]
}

/**
 * Something on a page whose reading level a reader changes by itself: a
 * declaration's compact definition, one function signature, or one method overload.
 */
export interface Definition {
  /** An overloaded method is read at its exact name occurrence, which may be in an ancestor. */
  readonly hoverSite?: DeclarationSite
  /**
   * Its name to the reader's client and in the expansion protocol
   * (`definitionAddress`, `methodDefinitionAddress`): the declaration's qualified
   * name, optionally followed by the function overload number or method row anchor.
   */
  readonly address: string
  /** The declared name, as the compiler's displays write it. */
  readonly name: string
  readonly signature: Fragment
  /** For a callable signature, the range of the return type that expansion replaces. */
  readonly returnType: Range | undefined
}

/** The definitions presented on behalf of a declaration, including its independently readable overloads. */
export function definitions(model: DeclarationModel): readonly Definition[] {
  if (!model.signatures.length) {
    const result: Definition[] = [{ address: model.qualifiedName, name: model.name, signature: model.signature, returnType: undefined }]
    for (const member of model.members) {
      if (member.kind !== 'method') continue
      for (const { anchor, signature, returnType, hoverSite } of member.signatures) {
        if (hoverSite) result.push({ address: methodDefinitionAddress(model.qualifiedName, anchor), name: member.name, signature, returnType, hoverSite })
      }
    }
    return result
  }
  return model.signatures.map(({ signature, returnType }, position) => ({
    address: definitionAddress(model.qualifiedName, position),
    name: model.name,
    signature,
    returnType,
  }))
}

// Availability and each successive display ask for the same overload. Index the
// immutable declaration model once so those reads do not rebuild all sibling definitions.
const definitionsByModel = new WeakMap<DeclarationModel, ReadonlyMap<string, Definition>>()

export function definitionAt(model: DeclarationModel, address: string): Definition | undefined {
  let indexed = definitionsByModel.get(model)
  if (!indexed) {
    indexed = new Map(definitions(model).map((definition) => [definition.address, definition]))
    definitionsByModel.set(model, indexed)
  }
  return indexed.get(address)
}

/** Every documented signature a declaration's page shows: a function's, its constructors', its methods', and each origin's that a method attributes its documentation to. */
export function callables(model: DeclarationModel): readonly CallableModel[] {
  return [
    ...model.signatures,
    ...(model.construction?.constructors ?? []),
    ...model.members.flatMap((member) => (member.kind === 'method' ? [...member.signatures, ...member.attributed.flatMap((origin) => origin.signatures)] : [])),
  ]
}

/** The address of every row a declaration's page gives it, relative to the declaration's home: constructors, then members, a method by each signature. */
export function rowAnchors(model: DeclarationModel): readonly string[] {
  return addressedRows(model).map((row) => row.address)
}

/**
 * Every row a declaration's page gives it, in the same order, each with its
 * legacy address (`legacyMemberAddress`). A member had one row then: a
 * method's is where its first signature is now, and its other signatures,
 * like a constructor's, had none.
 */
export function addressedRows(model: DeclarationModel): readonly AddressedRow[] {
  return [
    ...(model.construction?.constructors ?? []).map((constructor) => ({ address: constructor.anchor, legacy: undefined })),
    ...model.members.flatMap((member): readonly AddressedRow[] => {
      const legacy = legacyMemberAddress(member)
      if (member.kind === 'property') return [{ address: member.anchor, legacy }]
      return member.signatures.map((signature, position) => ({ address: signature.anchor, legacy: position === 0 ? legacy : undefined }))
    }),
  ]
}

/**
 * Where the name of a function's signature at `position` is written: the
 * place the compiler is asked about that overload. The signatures are the
 * ones its model presents, in the same order.
 */
export async function signatureNameSite(
  state: CompilerState,
  tree: SourceTree,
  declaration: ApiDeclaration,
  position: number,
): Promise<{ readonly file: string; readonly position: number } | undefined> {
  const source = await state.program.getSourceFile(path.join(tree.root, declaration.site.file))
  if (!source) return undefined
  const node = declarationAt(source, declaration.site.position)
  const symbol = await state.checker.getSymbolAtLocation(getNameOfDeclaration(node) ?? node)
  const signature = symbol && (await callSignatures(state, symbol))[position]
  const written = await resolveHandle(state.project, signature?.declaration)
  const name = written && getNameOfDeclaration(written)
  if (!written || !name) return undefined
  const file = written.getSourceFile()
  return { file: tree.relative(file.fileName), position: name.getStart(file) }
}

/**
 * A definition's address: `index.read` for a declaration and for a
 * function's first signature, so a function keeps its address when it gains
 * an overload; `index.read:2` for its second.
 */
export function definitionAddress(qualifiedName: string, position: number): string {
  return position === 0 ? qualifiedName : `${qualifiedName}:${position + 1}`
}

/** The owning declaration and its method's overload row, independent of the page where they appear. */
export function methodDefinitionAddress(owner: string, anchor: string): string {
  return `${owner}#${anchor}`
}

/** The declaration an address names and the place of its signature, read back from `definitionAddress`. */
export function addressedDefinition(address: string): { readonly declaration: string; readonly position: number } {
  const overload = /^(.+):([1-9]\d*)$/.exec(address)
  return overload && Number(overload[2]) > 1 ? { declaration: overload[1]!, position: Number(overload[2]) - 1 } : { declaration: address, position: 0 }
}

const lineWidth = 80

export async function declarationModel(
  state: CompilerState,
  tree: SourceTree,
  index: ApiIndex,
  declaration: ApiDeclaration,
  authoredSource: AuthoredSourceAt = () => undefined,
): Promise<DeclarationModel> {
  const source = await state.program.getSourceFile(path.join(tree.root, declaration.site.file))
  if (!source) throw new Error(`Not in the program: ${declaration.site.file}`)
  const node = declarationAt(source, declaration.site.position)
  const anchor = `${declaration.module.replaceAll('/', '-')}-${declaration.name}`.toLowerCase()
  const name: Node = getNameOfDeclaration(node) ?? node
  const line = lineOf(source.text, node.getStart(source))
  const callable = isCallable(node) ? node : undefined
  const header = callable ? undefined : headerOf(source, node)

  const symbol = await state.checker.getSymbolAtLocation(name)
  // What the declaration itself writes: its own node, and for a type any declaration that merges with it.
  const declarations = hasTypeMembers(node) ? await mergedDeclarations(state, symbol, node) : [node]
  const listing: Listing | undefined =
    hasTypeMembers(node) && header
      ? {
          definition: { file: source.fileName, ...header },
          declaration: node,
          writtenHere: (member) => declarations.some((declared) => declared.getSourceFile() === member.getSourceFile() && member.pos >= declared.pos && member.end <= declared.end),
        }
      : undefined
  // A class's name is two things: a type, whose members are its instances', and a value, the constructor, whose
  // type holds the class's static members and those it inherits. Only a class is asked for the second.
  const [instanceMembers, staticMembers, constructionSite, functionSite] = await Promise.all([
    listing ? state.checker.getTypeAtLocation(name).then((type) => memberSites(state, type, 'instance', listing)) : [],
    listing && symbol && is.isClassDeclaration(node) ? state.checker.getTypeOfSymbol(symbol).then((type) => memberSites(state, type, 'static', listing)) : [],
    is.isClassDeclaration(node) && symbol ? constructionOf(state, symbol, node) : undefined,
    callable ? callableSite(state, symbol, callable, callable, () => true) : undefined,
  ])
  const sides: readonly { readonly side: MemberSide; readonly members: readonly MemberSite[] }[] = [
    { side: 'instance', members: instanceMembers },
    { side: 'static', members: staticMembers },
  ]
  const members = sides.flatMap((side) => side.members)
  // What the compiler says of the types this declaration's heritage names, and of any an undocumented method
  // leads to: its members' relationships and the documentation they are read through are both found in it.
  const heritage = heritageFacts(state)
  const selections = new Map<MemberSite, DocumentationSelection>()
  await Promise.all(
    sides.map(async ({ side, members: listed }) => {
      const methods = listed.filter(isMethodSite)
      const selected = methods.length ? await documentationSelections(state, heritage, declarations, side, methods) : []
      for (const [position, method] of methods.entries()) selections.set(method, selected[position]!)
    }),
  )

  // A function's type parameters are described on its page; their names, wherever its signatures write them, lead there.
  const typeParameterAnchors = new Map<string, string>()
  const described = (functionSite?.signatures ?? []).flatMap((site, position) =>
    site.typeParameters.map((parameter) => ({ name: parameter.node.name, anchor: typeParameterAnchor(anchor, position, parameter.node.name.text) })),
  )
  const describedSymbols = described.length ? await state.checker.getSymbolAtLocation(described.map((parameter) => parameter.name)) : []
  for (const [position, parameter] of described.entries()) {
    const identity = describedSymbols[position] && declarationIdentity(describedSymbols[position])
    if (identity) typeParameterAnchors.set(identity, parameter.anchor)
  }
  // Every type name written in the definition, its members and its signatures links to the
  // declaration, or type parameter, that documents it; the page decides where that
  // declaration lives. One batched compiler request resolves them all.
  const ranges: SourceRange[] = header ? [{ source, range: header }] : []
  const signatureRanges = (sites: readonly SignatureSite[]) => {
    for (const site of sites) if (site.node) ranges.push({ source: site.node.getSourceFile(), range: signatureHead(site.node) })
  }
  signatureRanges(functionSite?.signatures ?? [])
  signatureRanges(constructionSite?.constructors ?? [])
  for (const member of members) {
    if (member.callable) signatureRanges(member.callable.signatures)
    else if ('signature' in member.written) ranges.push({ source: member.source, range: member.written.signature })
    else if (member.written.getterType) ranges.push({ source: member.source, range: member.written.getterType })
    const selection = selections.get(member)
    if (selection?.kind === 'attributed') for (const origin of selection.origins) signatureRanges(origin.callable.signatures)
  }
  const targets = new Map<SourceFile, Map<number, LinkSite>>()
  for (const link of await resolveReferences(state, ranges)) {
    const parameter = link.identity && typeParameterAnchors.get(link.identity)
    const declared = link.identity && index.owners[link.identity]
    const target: LinkTarget | undefined = parameter
      ? { kind: 'anchor', id: parameter }
      : declared
        ? { kind: 'declaration', name: declared }
        : undefined
    if (!target) continue
    const file = targets.get(link.source) ?? new Map<number, LinkSite>()
    file.set(link.start, { end: link.end, target })
    targets.set(link.source, file)
  }
  const contexts = new Contexts()
  const copyFrom = (file: SourceFile, owner: Node, range: Node | Range, keepLayout = false) =>
    copyText(file, contexts.of(file, owner), range, targets.get(file) ?? new Map(), keepLayout)
  const copy = (range: Node | Range, keepLayout = false) => copyFrom(source, 'kind' in range ? range : node, range, keepLayout)
  const libraries = new Map<SourceFile, Promise<boolean>>()
  const building: Building = {
    state,
    tree,
    index,
    copyFrom,
    authoredSource,
    library: (file) => {
      const known = libraries.get(file) ?? state.program.isSourceFileDefaultLibrary(file)
      libraries.set(file, known)
      return known
    },
  }
  const see = seeAlso(source, node)
  const base = {
    qualifiedName: declaration.qualifiedName,
    module: declaration.module,
    name: declaration.name,
    kind: declaration.kind,
    anchor,
    source: authoredSource(declaration.site.file, declaration.site.position) ?? { file: declaration.site.file, line },
    seeAlso: see,
    seeAlsoContext: see.length ? await documentationContext(building, node) : undefined,
  }

  if (functionSite) {
    const parts = await Promise.all(
      functionSite.signatures.map((site, position) =>
        signatureParts(building, site, site.node ?? node, { returns: 'always', typeParameterAnchor: (parameter) => typeParameterAnchor(anchor, position, parameter) }),
      ),
    )
    const prose = await callableProse(building, functionSite, parts)
    const labels = callableLabels(declaration.name, parts)
    const signatures = parts.map(({ documented }, position): CallableModel => {
      const { signature, returnType } = layoutCallable(declaration.name, fragments(documented.typeParameters), fragments(documented.parameters), documented.returns?.fragment)
      return { ...documented, anchor: overloadAddress(anchor, position), label: labels[position]!, signature, returnType, documentation: prose.summaries[position]!, relationships: [] }
    })
    const summary = prose.introduction ? [{ documentation: prose.introduction, context: prose.context }] : []
    return { ...base, summary, signature: signatures[0]!.signature, signatures, members: [], construction: undefined, contexts: contexts.list }
  }

  const summary = await symbolProse(building, node, symbol)
  const signature = is.isVariableDeclaration(node) ? await variableSignature(state, node, copy(header!)) : copy(header!, true)
  // Each side relates to its own heritage; the answers are in the members' order, instance side first.
  const relationships = (await Promise.all(sides.map(({ side, members: listed }) => memberRelationships(state, heritage, declarations, listed, side)))).flat()
  // The declarations whose documentation a page shows as another's or reads as a method's own, which a row leads to.
  const documentationOrigins = [...selections.values()].flatMap((selection) => (selection.kind === 'attributed' ? selection.origins.map((origin) => origin.member) : selection.kind === 'adopted' && selection.type ? [selection.origin] : []))
  const relatedNodes = [...new Set([...relationships.flatMap((items) => items.flatMap(({ member }) => member ? [member] : [])), ...documentationOrigins])]
  const listedRelated = new Set((await Promise.all(relatedNodes.map(async (node) =>
    await isListedMember(state, node) ? node : undefined,
  ))).filter((node) => node !== undefined))
  /** The address a related member's row has in the declaration that lists it: on the side its own declaration puts it, by its own key (`memberAddress`). */
  const relatedRow = (key: string, related: Node, position = 0) => memberAddress(rowMember(key, related, sideOf(related)), position)
  /** A relationship as a reader follows it; `from` leads to the signature at `position` where its origin presents it. */
  const relationship = (key: string, site: RelationshipSite, position = 0): MemberRelationship => {
    const { kind, type, identity, member: related } = site
    const declared = identity && index.owners[identity]
    if (!declared) return { kind, type, target: undefined }
    // Link to a member only when the target lists it; otherwise lead to the related type.
    if (!related || !listedRelated.has(related)) return { kind, type, target: { kind: 'declaration', name: declared } }
    return { kind, type, target: { kind: 'declaration', name: declared, member: relatedRow(key, related, kind === 'from' ? position : 0) } }
  }
  /** Where documentation of a method was written: the origin's own declaration of the method, at the signature at `position`. */
  const originRelationship = (
    kind: 'from' | 'documentation',
    key: string,
    origin: { readonly member: Node; readonly type: DocumentationOrigin['type'] },
    position = 0,
  ): MemberRelationship | undefined => {
    if (!origin.type) return undefined
    const declared = origin.type.identity && index.owners[origin.type.identity]
    if (!declared) return { kind, type: origin.type.name, target: undefined }
    if (!listedRelated.has(origin.member)) return { kind, type: origin.type.name, target: { kind: 'declaration', name: declared } }
    return { kind, type: origin.type.name, target: { kind: 'declaration', name: declared, member: relatedRow(key, origin.member, position) } }
  }
  // A member reads as TypeScript writes one on its side: a class's own member has `static` first. Its author's
  // text usually says so. A member a class inherits from an interface that describes a constructor
  // (`declare const Base: BaseConstructor`) is written there as an ordinary member, and is a static member of
  // the class all the same.
  const staticFirst = (member: MemberSite, written: Fragment): Fragment => {
    if (member.side === 'instance' || sideOf(member.node) === 'static') return written
    const builder = new FragmentBuilder()
    builder.fragment(contexts.member(`static ${written.text}`, 'static '.length))
    builder.fragment(written)
    return builder.build()
  }
  // A property is its author's text, or the compiler's where its type is inferred. Where the compiler wrote a
  // static one, it is read in a class body, and an accessor keeps the type its author wrote for reading it.
  const propertyFragment = (member: MemberSite): Fragment => {
    const { written } = member
    if ('signature' in written) return staticFirst(member, copyFrom(member.source, member.node, written.signature))
    const text = written.head + written.type
    if (member.side === 'instance') return plainFragment(text)
    if (!written.getterType) return staticFirst(member, contexts.member(text))
    const builder = new FragmentBuilder()
    builder.fragment(contexts.member(text, written.head.length))
    builder.fragment(copyFrom(member.source, member.node, written.getterType))
    return staticFirst(member, builder.build())
  }
  const memberModels = await Promise.all(
    members.map(async (member, position): Promise<MemberModel> => {
      const address = rowMember(member.key, member.node, member.side)
      const shared = { name: member.name, anchor: memberAddress(address), side: member.side, shownInDefinition: member.shownInDefinition }
      if (!member.callable)
        return {
          ...shared,
          kind: 'property',
          readonly: member.readonly,
          fragment: propertyFragment(member),
          summary: await symbolProse(building, member.node, member.symbol, { heritage, side: member.side }),
          relationships: relationships[position]!.map((site) => relationship(member.key, site)),
        }
      const { callable: site } = member
      const selection: DocumentationSelection = selections.get(member) ?? { kind: 'none' }
      // The selection says what documents each signature: its own JSDoc; the origin's signature it adopts; or, where
      // its origins are attributed, nothing here, whatever the declaration the signature was inherited from says.
      const documentedBy = (overload: number) => (selection.kind === 'attributed' ? null : selection.kind === 'adopted' ? selection.documentedBy[overload] : undefined)
      const parts = await Promise.all(site.signatures.map((signature, overload) => signatureParts(building, signature, node, { returns: 'stated', documentedBy: documentedBy(overload) })))
      const prose =
        selection.kind === 'attributed'
          ? { introduction: '', context: undefined, summaries: parts.map(() => '') }
          : selection.kind === 'adopted'
            ? await callableProse(building, selection.callable, parts)
            : await callableProse(building, site, parts)
      const labels = callableLabels(member.name, parts)
      // Adopted documentation says where it was written, unless a relationship of the method already names that type.
      const adopted = selection.kind === 'adopted' && selection.type ? { member: selection.origin, type: selection.type } : undefined
      const alreadyNamed = adopted && relationships[position]!.some((related) => (related.identity ?? related.type) === (adopted.type.identity ?? adopted.type.name))
      const adoptedFrom = adopted && !alreadyNamed ? originRelationship('documentation', member.key, adopted) : undefined
      const attributed =
        selection.kind === 'attributed'
          ? await Promise.all(
              selection.origins.map((origin) =>
                attributedDocumentation(building, member.name, origin, {
                  from: (overload) => originRelationship('from', member.key, origin, overload),
                  address: (overload) => relatedRow(member.key, origin.member, overload),
                }),
              ),
            )
          : []
      return {
        ...shared,
        kind: 'method',
        attributed,
        documentation: prose.introduction,
        context: prose.context,
        signatures: parts.map(({ documented }, overload): CallableModel => {
          const selected = site.signatures[overload]!
          const signature = staticFirst(member, methodSignature(copyFrom, selected, documented, member.node as SignatureNode))
          return {
            ...documented,
            anchor: memberAddress(address, overload),
            label: labels[overload]!,
            signature,
            ...methodReturnReading(tree, site, selected, documented, signature),
            documentation: prose.summaries[overload]!,
            relationships: [...relationships[position]!.map((related) => relationship(member.key, related, overload)), ...(adoptedFrom ? [adoptedFrom] : [])],
          }
        }),
      }
    }),
  )
  const construction =
    constructionSite && is.isClassDeclaration(node)
      ? await constructionModel(building, index, { source, node, name: declaration.name }, constructionSite)
      : undefined
  return { ...base, summary, signature, signatures: [], members: memberModels, construction, contexts: contexts.list }
}

/** A function's type parameter's address: `index-listof-0-type-parameter-item` for one of its first signature, as the original reader's pages had it. */
function typeParameterAnchor(anchor: string, position: number, name: string): string {
  return `${anchor}-${position}-type-parameter-${name.toLowerCase()}`
}

/**
 * Where the text at `position` of the emitted declaration `file` was authored,
 * when its declaration map says (`declarationSource`); undefined for a file
 * that is itself the authored one.
 */
export type AuthoredSourceAt = (file: string, position: number) => AuthoredSource | undefined

/** The file and line a node is written at: its authored source where its file is an emitted declaration with a map. */
function writtenAt(tree: SourceTree, source: SourceFile, node: Node, authoredSource: AuthoredSourceAt): { readonly file: string; readonly line: number } {
  const file = tree.relative(source.fileName)
  const start = node.getStart(source)
  const authored = authoredSource(file, start)
  return authored ? { file: authored.file, line: authored.line } : { file, line: lineOf(source.text, start) }
}

/** Copies authored text of `range` in `file`, read in the context of the declaration `owner` is written in. */
type CopyFrom = (file: SourceFile, owner: Node, range: Node | Range) => Fragment

/** What building one declaration's model shares between its signatures. */
interface Building {
  readonly index: ApiIndex
  readonly state: CompilerState
  readonly tree: SourceTree
  readonly copyFrom: CopyFrom
  readonly authoredSource: AuthoredSourceAt
  /** Whether a file is the standard library's, asked once for each file. */
  readonly library: (file: SourceFile) => Promise<boolean>
}

/** What a signature's author and the compiler say about it, before its kind decides how the signature itself reads. */
interface SignatureParts {
  readonly documented: Pick<CallableModel, 'typeParameters' | 'parameters' | 'returns' | 'examples' | 'source' | 'context'>
  /** The prose of the JSDoc that documents it; where it is shown is its callable's to say (`callableProse`). */
  readonly summary: string
}

/**
 * A signature's documented parts. Authored text is copied with its links;
 * the compiler's text stands where inheritance substituted a type
 * (`signatureSites`) or the author left one to inference.
 *
 * `returns` says when the return is part of the documentation: `always` on a
 * function's page, which states every return type; `stated` for a method,
 * where its author wrote the type or said something about it; `never` for a
 * constructor.
 *
 * `documentedBy` says whose JSDoc documents the signature, where that is
 * decided apart from what the signature is (`DocumentationSelection`). An
 * origin's signature, whose documentation the method adopts: the signature
 * stays as the presenting declaration has it, and what is said of it, its
 * parameters by their names, its return and its examples is read from that
 * signature's JSDoc, in its context. Or nobody's (`null`), for a method
 * whose documentation is attributed to its origins: the signature is shown,
 * and what is said of it is shown as theirs, even where the declaration the
 * signature was inherited from is one of them.
 */
async function signatureParts(
  building: Building,
  site: SignatureSite,
  enclosing: Node,
  options: { readonly returns: 'always' | 'stated' | 'never'; readonly typeParameterAnchor?: (name: string) => string; readonly documentedBy?: SignatureNode | null | undefined },
): Promise<SignatureParts> {
  const { state, tree, copyFrom, authoredSource } = building
  const written = site.node
  const file = written?.getSourceFile()
  // A declaration or a signature has documentation of its own. A constructor or function type
  // (`const Base: new (…) => T`) is part of a value's declaration, whose documentation is the value's.
  const own = written && !is.isConstructorTypeNode(written) && !is.isFunctionTypeNode(written) ? written : undefined
  const documenting = options.documentedBy === null ? undefined : (options.documentedBy ?? own)
  const tags = documenting ? getJSDocTags(documenting) : []
  const typeParameters = site.typeParameters.map(({ node, effective }): TypeParameterModel => {
    const name = node.name.text
    const anchor = options.typeParameterAnchor?.(name)
    const fragment = effective === undefined ? copyFrom(node.getSourceFile(), node, node) : plainFragment(effective)
    const template = tags.find((tag) => is.isJSDocTemplateTag(tag) && tag.typeParameters.some((candidate) => candidate.name.text === name))
    return { name, anchor, fragment: anchor ? linkedName(fragment, name, anchor) : fragment, documentation: commentText(template) }
  })
  const parameters = await Promise.all(
    site.parameters.map((parameter): ParameterModel | Promise<ParameterModel> => {
      const { name, node, effectiveType } = parameter
      if (!node) return { name, fragment: plainFragment(`${name}: ${effectiveType}`), documentation: '' }
      const source = node.getSourceFile()
      return parameterModel(state, source, node, tags, (range) => copyFrom(source, node, range), effectiveType)
    }),
  )
  const stated = commentText(tags.find((tag) => is.isJSDocReturnTag(tag)))
  const returned =
    options.returns === 'never'
      ? undefined
      : site.returns !== undefined
        ? plainFragment(site.returns)
        : written?.type && file
          ? copyFrom(file, written, written.type)
          : options.returns === 'always' || stated
            ? plainFragment(await returnText(state, site.signature, enclosing))
            : undefined
  return {
    documented: {
      typeParameters,
      parameters,
      returns: returned && { fragment: returned, documentation: stated },
      examples: tags.filter((tag) => tag.tagName.text === 'example').map(exampleMarkdown),
      source: written && file && !(await building.library(file)) ? writtenAt(tree, file, written, authoredSource) : undefined,
      context: documenting && (await documentationContext(building, documenting)),
    },
    summary: documenting ? ownSummary(documenting) : '',
  }
}

/**
 * A symbol can collect documentation from several declarations. Each author's
 * prose carries its own imports and relative paths all the way to rendering.
 */
async function declaredProse(building: Building, node: Node, symbol: Symbol | undefined): Promise<readonly AuthoredProse[]> {
  const declarations = await mergedDeclarations(building.state, symbol, node)
  const parts: AuthoredProse[] = []
  for (const written of declarations) {
    const documentation = ownSummary(written) || (is.isParameterDeclaration(written)
      ? commentText(getJSDocTags(written).find(is.isJSDocParameterTag))
      : '')
    if (documentation) parts.push({ documentation, context: await documentationContext(building, written) })
  }
  return parts
}

/** The checker can supply a base property's documentation for an undocumented override. */
async function symbolProse(
  building: Building,
  node: Node,
  symbol: Symbol | undefined,
  property?: { readonly heritage: HeritageFacts; readonly side: MemberSide },
): Promise<readonly AuthoredProse[]> {
  const own = await declaredProse(building, node, symbol)
  if (own.length || !symbol) return own
  const documentation = (await building.state.checker.getDocumentationCommentOfSymbol(symbol)).trim()
  if (!documentation) return []
  if (property) {
    const origins = new Map<Node, readonly AuthoredProse[]>()
    const visited = new Set<Node>([node])
    const follow = async (from: Node): Promise<void> => {
      const holders = await property.heritage.holderOf(from)
      for (const base of await property.heritage.of(holders, property.side)) {
        const member = base.properties.get(symbol.name)
        const handle = member?.valueDeclaration ?? member?.declarations[0]
        const written = await resolveHandle(building.state.project, handle)
        if (!member || !written || visited.has(written)) continue
        visited.add(written)
        const supplied = (await building.state.checker.getDocumentationCommentOfSymbol(member)).trim()
        if (supplied !== documentation) continue
        const parts = await declaredProse(building, written, member)
        if (parts.length) origins.set(written, parts)
        else await follow(written)
      }
    }
    await follow(node)
    // Identical words can use different imports. Only a unique author gives
    // the inherited words a scope in which a link can be followed.
    if (origins.size === 1) return [...origins.values()][0]!
  }
  return [{ documentation, context: await documentationContext(building, node) }]
}

/** Where the documentation of `documenting` was written; undefined for the standard library's, which has no place here. */
async function documentationContext(building: Building, documenting: Node): Promise<DocumentationContext | undefined> {
  const file = documenting.getSourceFile()
  if (await building.library(file)) return undefined
  const bindings = await jsdocBindings(building.state.checker, documenting, publishedBy(building.index))
  return { file: writtenAt(building.tree, file, documenting, building.authoredSource).file, ...(bindings && { jsdocBindings: bindings }) }
}

/**
 * What introduces a function or a method, where that was written, and what
 * belongs to each of its signatures alone.
 *
 * Written once, its own summary introduces it and retains its inline links.
 * For signatures with a separate implementation the compiler joins their comments;
 * instead each signature keeps the prose of its own JSDoc, and what the
 * implementation says, of a signature no caller can write, introduces them
 * all. One signature whose implementation says nothing reads as a callable
 * written once: what it says introduces it.
 */
async function callableProse(
  building: Building,
  site: CallableSite,
  parts: readonly SignatureParts[],
): Promise<{ readonly introduction: string; readonly context: DocumentationContext | undefined; readonly summaries: readonly string[] }> {
  const [first] = parts
  if (site.declaredOnce) return { introduction: first?.summary ?? '', context: first?.documented.context, summaries: parts.map(() => '') }
  const shared = site.implementation ? ownSummary(site.implementation) : ''
  if (first && parts.length === 1 && !shared) return { introduction: first.summary, context: first.documented.context, summaries: [''] }
  const context = shared && site.implementation ? await documentationContext(building, site.implementation) : undefined
  return { introduction: shared, context, summaries: parts.map((part) => part.summary) }
}

/**
 * An origin's documentation of a method as the origin's own: each of its
 * signatures as written there, with what its JSDoc says, the relationship
 * (`from`) that leads to it, and the address it has in the origin's
 * declaration. The rows are the origin's, shown inside the method's: none
 * is a row of the page that shows them.
 */
async function attributedDocumentation(
  building: Building,
  name: string,
  origin: DocumentationOrigin,
  row: { readonly from: (overload?: number) => MemberRelationship | undefined; readonly address: (overload: number) => string },
): Promise<AttributedDocumentation> {
  const parts = await Promise.all(origin.callable.signatures.map((signature) => signatureParts(building, signature, origin.member, { returns: 'stated' })))
  const prose = await callableProse(building, origin.callable, parts)
  const labels = callableLabels(name, parts)
  return {
    route: origin.route,
    origin: row.from(),
    documentation: prose.introduction,
    context: prose.context,
    signatures: parts.map(({ documented }, overload): CallableModel => {
      const leads = row.from(overload)
      return {
        ...documented,
        anchor: row.address(overload),
        label: labels[overload]!,
        signature: methodSignature(building.copyFrom, origin.callable.signatures[overload]!, documented, origin.member),
        returnType: undefined,
        documentation: prose.summaries[overload]!,
        relationships: leads ? [leads] : [],
      }
    }),
  }
}

/**
 * Each signature's name in an outline: the callable's own when it has one
 * signature; with overloads, its parameter names too (`read(key)`,
 * `read(keys)`), and their types where the names alone would repeat
 * (`convert(value: string)`, `convert(value: number)`).
 */
function callableLabels(name: string, signatures: readonly SignatureParts[]): readonly string[] {
  if (signatures.length === 1) return [name]
  const parameters = signatures.map(({ documented }) => documented.parameters)
  const named = parameters.map((list) => `${name}(${list.map((parameter) => parameter.name).join(', ')})`)
  return named.map((label, position) =>
    named.indexOf(label) === named.lastIndexOf(label) ? label : `${name}(${parameters[position]!.map((parameter) => parameter.fragment.text).join(', ')})`,
  )
}

function fragments(models: readonly { readonly fragment: Fragment }[]): readonly Fragment[] {
  return models.map((model) => model.fragment)
}

/**
 * The hover at an authored overload name describes the signature in its declaring
 * type. It can supply a new reading only while the row still has that return:
 * a receiver-substituted return would otherwise expand back to its ancestor's.
 */
function methodReturnReading(
  tree: SourceTree,
  method: CallableSite,
  selected: SignatureSite,
  documented: SignatureParts['documented'],
  signature: Fragment,
): Pick<CallableModel, 'returnType' | 'hoverSite'> {
  const returned = documented.returns?.fragment.text
  if (method.signatures.length < 2 || selected.returns !== undefined || !selected.node?.type || !returned || !signature.text.endsWith(returned)) {
    return { returnType: undefined }
  }
  const name = getNameOfDeclaration(selected.node)
  // At a quoted or computed name the native compiler can describe all overloads
  // together, leaving no display for just this row.
  if (!name || !is.isIdentifier(name)) return { returnType: undefined }
  const source = name.getSourceFile()
  return {
    returnType: { start: signature.text.length - returned.length, end: signature.text.length },
    hoverSite: { file: tree.relative(source.fileName), position: name.getStart(source) },
  }
}

/**
 * A method as its row writes it: its author's text, to the end of its return
 * type, where nothing was substituted. An inherited signature that takes the
 * compiler's text somewhere keeps its author's modifiers and name, and is
 * joined again from its parts on one line, as its author's text is shown.
 */
function methodSignature(copyFrom: CopyFrom, site: SignatureSite, documented: SignatureParts['documented'], member: SignatureNode): Fragment {
  const node = site.node ?? member
  const source = node.getSourceFile()
  const authored = authoredSignature(source, node)
  const substituted = site.returns !== undefined || site.parameters.some((parameter) => parameter.effectiveType !== undefined) || site.typeParameters.some((parameter) => parameter.effective !== undefined)
  if (authored && !substituted) return copyFrom(source, node, authored)
  const name = getNameOfDeclaration(node) ?? node
  const head = new FragmentBuilder()
  head.fragment(copyFrom(source, node, { start: node.getStart(source), end: name.end }))
  if ((node as { readonly questionToken?: Node }).questionToken) head.text('?')
  return layoutCallable(head.build(), fragments(documented.typeParameters), fragments(documented.parameters), documented.returns?.fragment, Infinity).signature
}

/**
 * A class's construction contract as its page shows it. The compiler's
 * signatures say what constructing this class takes (`constructionOf`); each
 * authored constructor says, in its own words, what that is for.
 */
async function constructionModel(
  building: Building,
  index: ApiIndex,
  declared: { readonly source: SourceFile; readonly node: Node & { readonly typeParameters?: readonly TypeParameterDeclaration[] }; readonly name: string },
  site: ConstructionSite,
): Promise<ConstructionModel> {
  const { state, copyFrom } = building
  // `new Name(…)` is shown only where a caller can write it.
  const callable = site.access === 'public' && !site.abstract
  const typeParameters = callable ? (declared.node.typeParameters ?? []).map((parameter) => copyFrom(declared.source, declared.node, parameter)) : []
  const [origins, parts, constructed] = await Promise.all([
    constructorOrigins(state, index, declared.node, site.constructors),
    Promise.all(site.constructors.map((constructor) => signatureParts(building, constructor, declared.node, { returns: 'never' }))),
    // The type constructed, as the compiler names it here: `Derived`, `Box<T>`.
    callable ? Promise.all(site.constructors.map((constructor) => returnText(state, constructor.signature, declared.node))) : [],
  ])
  const labels = callableLabels('constructor', parts)
  const constructors = parts.map(({ documented, summary }, position): CallableModel => {
    const parameters = fragments(documented.parameters)
    return {
      ...documented,
      anchor: constructorAddress(position),
      label: labels[position]!,
      signature: (callable
        ? layoutCallable(`new ${declared.name}`, typeParameters, parameters, plainFragment(constructed[position]!))
        : layoutCallable(site.access === 'protected' ? 'protected constructor' : 'constructor', [], parameters)
      ).signature,
      returnType: undefined,
      documentation: summary,
      relationships: origins[position]!,
    }
  })
  return { access: site.access, abstract: site.abstract, constructors }
}

/**
 * For each constructor, the declaration it is inherited `from`
 * (`constructorHolder`), leading to that constructor's own row where the
 * documentation presents its class. None for a constructor the class writes
 * itself, or one nobody wrote.
 */
async function constructorOrigins(
  state: CompilerState,
  index: ApiIndex,
  declaration: Node,
  constructors: readonly SignatureSite[],
): Promise<readonly (readonly MemberRelationship[])[]> {
  const holders = constructors.map(({ node }) => (node && node.parent !== declaration ? constructorHolder(node) : undefined))
  const named = [...new Set(holders.filter((holder) => holder !== undefined))]
  const names = named.map((holder) => getNameOfDeclaration(holder)!)
  const symbols = names.length ? await state.checker.getSymbolAtLocation(names) : []
  return constructors.map(({ node }, position) => {
    const holder = holders[position]
    if (!holder || !node) return []
    const at = named.indexOf(holder)
    const identity = symbols[at] && declarationIdentity(symbols[at])
    const documented = identity && index.owners[identity]
    const overload = is.isConstructorDeclaration(node) ? overloadPosition(node) : undefined
    const target: LinkTarget | undefined = documented
      ? { kind: 'declaration', name: documented, ...(overload !== undefined && { member: constructorAddress(overload) }) }
      : undefined
    return [{ kind: 'from', type: names[at]!.getText(holder.getSourceFile()), target }]
  })
}

/**
 * An `@example` as Markdown: as authored where it has a code fence of its own.
 * One written as bare code, as JSDoc examples often are, is fenced as
 * TypeScript, so its lines stay lines.
 */
function exampleMarkdown(tag: JSDocTag): string {
  const text = authoredCommentText(tag.comment).trim()
  return /^\s*(?:```|~~~)/m.test(text) ? text : `\`\`\`ts\n${text}\n\`\`\``
}

/** A parameter as its row shows it, with what its callable's `@param` says about it. */
async function parameterModel(
  state: CompilerState,
  source: SourceFile,
  parameter: ParameterDeclaration,
  tags: readonly JSDocTag[],
  copy: (range: Node) => Fragment,
  effectiveType?: string,
): Promise<ParameterModel> {
  const name = parameter.name.getText(source)
  // The tags may be an ancestor's, written in another file than the parameter.
  const tag = tags.find((candidate) => is.isJSDocParameterTag(candidate) && candidate.name.getText(candidate.getSourceFile()) === name)
  return { name, fragment: await parameterFragment(state, source, parameter, copy, effectiveType), documentation: commentText(tag) }
}

/**
 * What fragments are read in for highlighting. Authored text is read in the
 * declaration it was copied from: each top-level statement once. A function's
 * context ends where its body begins; the body is implementation and never
 * shown. A member the compiler wrote is read in a class body.
 */
class Contexts {
  readonly list: HighlightContext[] = []
  readonly #indexes = new Map<string, number>()

  of(source: SourceFile, node: Node): { readonly index: number; readonly start: number } {
    let statement = node
    while (statement.parent && !is.isSourceFile(statement.parent)) statement = statement.parent
    const start = statement.getStart(source)
    const end = is.isFunctionDeclaration(statement) && statement.body ? statement.body.getStart(source) : statement.end
    const key = `${source.fileName}#${start}`
    let index = this.#indexes.get(key)
    if (index === undefined) {
      index = this.list.length
      this.list.push({ text: source.text.slice(start, end), language: sourceLanguage(source.fileName) })
      this.#indexes.set(key, index)
    }
    return { index, start }
  }

  /**
   * The first `length` characters of a member the compiler wrote (all of it by
   * default), read where a member is declared: in a class body. By itself,
   * `static count: number` is a statement, and gives a grammar no keyword,
   * property name or type to find. The type inspector reads a member's display
   * the same way (`inspection.ts`).
   */
  member(text: string, length = text.length): Fragment {
    const before = 'class Preview { '
    const index = this.list.length
    this.list.push({ text: `${before}${text}\n}`, language: 'typescript' })
    return { text: text.slice(0, length), links: [], origins: [{ start: 0, end: length, context: index, offset: before.length }] }
  }
}

/**
 * `const name: Type`, with the compiler's type when the author left it to
 * inference. That type keeps the compiler's default truncation: a value's
 * inferred type can be a large library object, and its page shows the definition.
 */
async function variableSignature(state: CompilerState, node: VariableDeclaration, authored: Fragment): Promise<Fragment> {
  const keyword = is.isVariableDeclarationList(node.parent) && node.parent.flags & NodeFlags.Const ? 'const' : 'let'
  const builder = new FragmentBuilder()
  builder.text(`${keyword} `)
  builder.fragment(authored)
  if (!node.type) {
    const type = await state.checker.getTypeAtLocation(node.name)
    builder.text(`: ${await state.checker.typeToString(type, node)}`)
  }
  return builder.build()
}

interface MemberSite {
  /** The compiler's name for the property, which the types it is inherited from and implements share. */
  readonly key: string
  readonly name: string
  /** The side of the declaration that has this member, wherever the member is written. */
  readonly side: MemberSide
  readonly kind: 'property' | 'method'
  readonly readonly: boolean
  readonly symbol: Symbol
  readonly source: SourceFile
  readonly node: Node
  /** The member as its author typed it, without initializer or body; or, where its type is inferred, as the compiler writes it. */
  readonly written: { readonly signature: Range } | InferredMember
  /** A method's signatures and what its declarations say beside them; absent for a property. */
  readonly callable: CallableSite | undefined
  readonly shownInDefinition: boolean
}

function isMethodSite(member: MemberSite): member is MemberSite & PresentedMethod {
  return member.callable !== undefined
}

/** A member whose type its author left to inference, as the compiler writes it. */
interface InferredMember {
  /** What comes before its type: `name: `, with a static member's modifiers before it. */
  readonly head: string
  readonly type: string
  /** For a static accessor, the type its author wrote for reading it; absent for every other member. */
  readonly getterType: Node | undefined
}

/** What listing a declaration's members needs to know of the declaration. */
interface Listing {
  /** Where its compact definition is written, which shows the members inside it. */
  readonly definition: { readonly file: string; readonly start: number; readonly end: number }
  readonly declaration: Node
  /** Whether a signature is the declaration's own text, which nothing substitutes (`signatureSites`). */
  readonly writtenHere: (node: Node) => boolean
}

/**
 * Declarations whose type members are part of their API page. Values, even
 * object-valued ones, show only their definition: their members are the
 * members of whatever library object they hold.
 */
function hasTypeMembers(node: Node): boolean {
  return is.isInterfaceDeclaration(node) || is.isTypeAliasDeclaration(node) || is.isClassDeclaration(node)
}

/**
 * A member as its declaration names it. The compiler names a unique-symbol
 * key with the symbol's id (`__@key@123`), which depends on checking order;
 * readers see the key as written, `[key]`.
 */
function memberName(name: string, node: Node, source: SourceFile): string {
  if (!name.startsWith('__@')) return name
  const declared = getNameOfDeclaration(node as Declaration)
  return declared ? source.text.slice(declared.getStart(source), declared.end) : name.replace(/@\d+$/, '')
}

/**
 * A member as its row is addressed (`memberAddress`): on `side`, by its key.
 * The compiler names a member keyed by a symbol with that symbol's id
 * (`__@key@123`), which is not an identity that lasts; such a member's key
 * is what `node`, its declaration in the type that lists it, writes: `[key]`.
 * A member whose name merely begins that way is written with a name, and is
 * addressed by it.
 */
function rowMember(key: string, node: Node, side: MemberSide): RowMember {
  const declared = getNameOfDeclaration(node as Declaration)
  const symbol = key.startsWith('__@') && declared !== undefined && is.isComputedPropertyName(declared)
  return { side, name: symbol ? memberName(key, node, node.getSourceFile()) : key, symbol }
}

/**
 * A member's name as a signature writes it. A name that is no plain
 * identifier is its author's text, `'kebab-op'` or `[key]`: the compiler's
 * own name for one drops the quotes, or is an id (`memberName`).
 */
function writtenName(name: string, node: Node, source: SourceFile): string {
  const declared = getNameOfDeclaration(node as Declaration)
  return declared && !is.isIdentifier(declared) ? source.text.slice(declared.getStart(source), declared.end) : memberName(name, node, source)
}

/**
 * The public members of one side of a declaration, in the order the compiler
 * reports them (declaration order, then inherited): `type` is its instance
 * type, or for a class's static side the type of its constructor. Members
 * declared by TypeScript's own libraries, such as those of an alias for `Map`
 * or the constructor of a class that extends `Array`, belong to that
 * library's API.
 */
async function memberSites(state: CompilerState, type: Type, side: MemberSide, { definition, declaration, writtenHere }: Listing): Promise<readonly MemberSite[]> {
  const properties = await state.checker.getPropertiesOfType(type)
  const handles = properties.map((property) => property.valueDeclaration ?? property.declarations[0])
  // Check default-library membership once per unique handle path via cached
  // program metadata BEFORE resolving ASTs, so extending DOM or built-in types
  // (e.g. HTMLElement with 350+ members in lib.dom.d.ts) never fetches those
  // default-library ASTs over IPC.
  const uniquePaths = [...new Set(handles.flatMap((handle) => (handle ? [handle.path] : [])))]
  const defaultLibrary = new Map(
    await Promise.all(uniquePaths.map(async (filePath) => [filePath, await isDefaultLibraryPath(state.project, filePath)] as const)),
  )
  const kept = properties.map((property, index) => {
    const handle = handles[index]
    return handle && !defaultLibrary.get(handle.path) ? { property, handle } : undefined
  })
  const resolved = await resolveHandles(state.project, kept.map((entry) => entry?.handle))
  const sites = await Promise.all(
    kept.map(async (entry, index): Promise<MemberSite | undefined> => {
      if (!entry) return undefined
      const { property } = entry
      const node = resolved[index]
      if (!node || !isPublicMember(node)) return undefined
      // A constructor's type also has what a namespace merged with the class exports. Those are declarations of
      // their own; the class's members are what a class or an object type writes.
      if (side === 'static' && !isWrittenMember(node)) return undefined
      const source = node.getSourceFile()
      const signature = authoredSignature(source, node)
      const method = is.isMethodSignatureDeclaration(node) || is.isMethodDeclaration(node) ? node : undefined
      const [readonly, written, callable] = await Promise.all([
        state.checker.isReadonlySymbol(property),
        signature ? { signature } : inferredMember(state, property, node, source, side),
        method && callableSite(state, property, method, declaration, writtenHere),
      ])
      return {
        key: property.name,
        name: memberName(property.name, node, source),
        side,
        kind: method ? 'method' : 'property',
        readonly,
        symbol: property,
        source,
        node,
        written,
        callable,
        shownInDefinition:
          source.fileName === definition.file && node.getStart(source) >= definition.start && node.end <= definition.end,
      }
    }),
  )
  return sites.filter((site) => site !== undefined)
}

/** Written in a class body or an object type, as a member is. */
function isWrittenMember(node: Node): boolean {
  const holder = node.parent
  return holder !== undefined && is.isObjectTypeDeclaration(holder)
}

/** `private`, `protected` and `#name` members are implementation, in any modifier order. */
function isPublicMember(node: Node): boolean {
  const name = getNameOfDeclaration(node as Declaration)
  if (name && is.isPrivateIdentifier(name)) return false
  return (getCombinedModifierFlags(node as Declaration) & (ModifierFlags.Private | ModifierFlags.Protected)) === 0
}

/** Member rows omit private members and declarations supplied by the standard library. */
async function isListedMember(state: CompilerState, node: Node): Promise<boolean> {
  return isPublicMember(node) && !(await state.program.isSourceFileDefaultLibrary(node.getSourceFile()))
}

/**
 * The authored member up to its type: a property's initializer and a method's
 * body are implementation and stay on the source page.
 */
function authoredSignature(source: SourceFile, node: Node): Range | undefined {
  const start = node.getStart(source)
  if (is.isMethodSignatureDeclaration(node)) return { start, end: (node.type ?? node).end }
  if (is.isMethodDeclaration(node)) return { start, end: node.type?.end ?? node.body?.getStart(source) ?? node.end }
  if ((is.isPropertySignatureDeclaration(node) || is.isPropertyDeclaration(node)) && node.type)
    return { start, end: node.type.end }
  return undefined
}

/**
 * A member whose type its author left to inference, with the compiler's type.
 * A static member keeps the modifiers that say what it is: `static`, and
 * `readonly` where its declaration writes it.
 */
async function inferredMember(state: CompilerState, property: Symbol, node: Node, source: SourceFile, side: MemberSide): Promise<InferredMember> {
  const [type, getterType] = await Promise.all([
    state.checker.getTypeOfSymbolAtLocation(property, node).then((type) => state.checker.typeToString(type, node, TypeFormatFlags.NoTruncation)),
    side === 'static' ? writtenGetterType(state, property, node) : undefined,
  ])
  const optional = property.flags & SymbolFlags.Optional ? '?' : ''
  const flags = getCombinedModifierFlags(node as Declaration)
  const modifiers = flags & ModifierFlags.Static ? `static ${flags & ModifierFlags.Readonly ? 'readonly ' : ''}` : ''
  return { head: `${modifiers}${writtenName(property.name, node, source)}${optional}: `, type, getterType }
}

/**
 * The type an accessor's author wrote for reading it: its getter's return
 * type, whichever of a getter and setter is written first.
 */
async function writtenGetterType(state: CompilerState, property: Symbol, node: Node): Promise<Node | undefined> {
  if (is.isGetAccessorDeclaration(node)) return node.type
  if (!is.isSetAccessorDeclaration(node)) return undefined
  const declarations = await resolveHandles(state.project, property.declarations)
  return declarations.find((declaration): declaration is GetAccessorDeclaration => declaration !== undefined && is.isGetAccessorDeclaration(declaration))?.type
}

function isCallable(node: Node): node is SignatureNode {
  return is.isFunctionDeclaration(node) || is.isMethodDeclaration(node) || is.isMethodSignatureDeclaration(node)
}

/** An authored signature without its body: what a reader is shown of it, and where its type names are looked for. */
function signatureHead(node: SignatureNode): Range {
  const source = node.getSourceFile()
  const body = (node as { readonly body?: Node }).body
  return { start: node.getStart(source), end: node.type?.end ?? body?.getStart(source) ?? node.end }
}

/** The declaration whose name starts at `position`. */
export function declarationAt(source: SourceFile, position: number): Declaration {
  let found: Node | undefined
  const visit = (node: Node): undefined => {
    if (position < node.pos || position >= node.end) return undefined
    const name = getNameOfDeclaration(node as Declaration)
    if (name && name.getStart(source) === position) found = node
    node.forEachChild(visit)
    return undefined
  }
  source.forEachChild(visit)
  if (!found) throw new Error(`No declaration at ${source.fileName}:${position}`)
  return found as Declaration
}

/**
 * The part of a declaration that defines it: no implementation bodies, and no
 * `export`/`declare`/`default`, which describe the module rather than the declaration.
 */
function headerOf(source: SourceFile, node: Node): Range {
  const start = afterModuleModifiers(source.text, node.getStart(source))
  if (is.isClassDeclaration(node)) {
    const open = node.getChildren(source).find((child) => child.kind === SyntaxKind.OpenBraceToken)
    if (open) return { start, end: open.getStart(source) }
  }
  if (is.isVariableDeclaration(node)) return { start, end: (node.type ?? node.name).end }
  return { start, end: node.end }
}

function afterModuleModifiers(text: string, start: number): number {
  const modifiers = /^(?:(?:export|declare|default)\s+)*/.exec(text.slice(start, start + 40))
  return start + (modifiers?.[0].length ?? 0)
}

interface SourceRange {
  readonly source: SourceFile
  readonly range: Node | Range
}

interface ReferenceSite {
  readonly source: SourceFile
  readonly start: number
  readonly end: number
  readonly identity: string | undefined
}

/**
 * Every type name and `typeof` operand written in the ranges, resolved through
 * aliases to the declaration it names, with one batched compiler request.
 */
async function resolveReferences(state: CompilerState, ranges: readonly SourceRange[]): Promise<readonly ReferenceSite[]> {
  const names: { readonly source: SourceFile; readonly name: Identifier }[] = []
  for (const { source, range } of ranges) {
    const start = 'kind' in range ? range.getStart(source) : range.start
    const end = range.end
    const visit = (node: Node): undefined => {
      if (node.end <= start || node.pos >= end) return undefined
      const name = referencedName(node)
      if (name && name.getStart(source) >= start) names.push({ source, name })
      node.forEachChild(visit)
      return undefined
    }
    if ('kind' in range) visit(range)
    else source.forEachChild(visit)
  }
  if (!names.length) return []
  const symbols = await state.checker.getSymbolAtLocation(names.map(({ name }) => name))
  return Promise.all(
    names.map(async ({ source, name }, position) => {
      let symbol: Symbol | undefined = symbols[position]
      if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await state.checker.getAliasedSymbol(symbol)
      return { source, start: name.getStart(source), end: name.end, identity: symbol && declarationIdentity(symbol) }
    }),
  )
}

export function referencedName(node: Node): Identifier | undefined {
  let name: Node | undefined
  if (is.isTypeReferenceNode(node)) name = node.typeName
  else if (is.isExpressionWithTypeArguments(node)) name = node.expression
  else if (is.isTypeQueryNode(node)) name = node.exprName
  if (!name) return undefined
  if (is.isQualifiedName(name)) name = name.right
  else if (is.isPropertyAccessExpression(name)) name = name.name
  return is.isIdentifier(name) ? name : undefined
}

/**
 * `name: Type` as the parameter's author wrote the type, or the compiler's
 * type where the author left it to inference. `effectiveType` is the
 * compiler's text for a type that is no longer the authored one, which an
 * inherited constructor's parameter has once its class's type arguments are known.
 */
async function parameterFragment(
  state: CompilerState,
  source: SourceFile,
  parameter: ParameterDeclaration,
  copy: (range: Node) => Fragment,
  effectiveType?: string,
): Promise<Fragment> {
  const builder = new FragmentBuilder()
  if (parameter.dotDotDotToken) builder.text('...')
  builder.text(parameter.name.getText(source))
  if (parameter.questionToken || parameter.initializer) builder.text('?')
  builder.text(': ')
  if (effectiveType !== undefined) builder.text(effectiveType)
  else if (parameter.type) builder.fragment(copy(parameter.type))
  else {
    const type = await state.checker.getTypeAtLocation(parameter)
    builder.text(await state.checker.typeToString(type, parameter, TypeFormatFlags.NoTruncation))
  }
  return builder.build()
}

/**
 * A signature from its parts, after `head`: a name, or a method's authored
 * modifiers and name. Short signatures stay on one line. Ones longer than
 * `width` place each type parameter and parameter on its own line, so the
 * return type always reads last. A signature that states no return, as a
 * constructor's declaration (`constructor(…)`), is written without one.
 */
function layoutCallable(
  head: string | Fragment,
  typeParameters: readonly Fragment[],
  parameters: readonly Fragment[],
  returns?: Fragment,
  width = lineWidth,
): { signature: Fragment; returnType: Range | undefined } {
  const name = typeof head === 'string' ? plainFragment(head) : head
  const single =
    name.text.length +
    (typeParameters.length ? 2 + joinedLength(typeParameters) : 0) +
    2 +
    joinedLength(parameters) +
    (returns ? 2 + returns.text.length : 0)
  const multiline = single > width
  const builder = new FragmentBuilder()
  builder.fragment(name)
  const list = (items: readonly Fragment[], open: string, close: string) => {
    builder.text(open)
    for (const [position, item] of items.entries()) {
      if (multiline) builder.text('\n  ')
      builder.fragment(item)
      if (position < items.length - 1) builder.text(multiline ? ',' : ', ')
    }
    if (multiline && items.length) builder.text('\n')
    builder.text(close)
  }
  if (typeParameters.length) list(typeParameters, '<', '>')
  list(parameters, '(', ')')
  if (!returns) return { signature: builder.build(), returnType: undefined }
  builder.text(': ')
  const start = builder.length
  builder.fragment(returns)
  return { signature: builder.build(), returnType: { start, end: builder.length } }
}

/** A type parameter's own name leads to its description on the page. */
function linkedName(fragment: Fragment, name: string, anchor: string): Fragment {
  if (!fragment.text.startsWith(name)) return fragment
  return { ...fragment, links: [{ start: 0, end: name.length, target: { kind: 'anchor', id: anchor } }, ...fragment.links] }
}

function joinedLength(items: readonly Fragment[]): number {
  return items.reduce((total, item) => total + item.text.length, 0) + Math.max(0, items.length - 1) * 2
}

interface LinkSite {
  readonly end: number
  readonly target: LinkTarget
}

/**
 * Authored text for a range, without comments. Unless the declaration's own
 * layout is kept, whitespace runs collapse to one space, and a line break that
 * separated two type members becomes `;`, so one-line members still read as
 * separate members. Resolved names become links, and every copied character
 * remembers where it came from.
 */
function copyText(
  source: SourceFile,
  context: { readonly index: number; readonly start: number },
  range: Node | Range,
  targets: ReadonlyMap<number, LinkSite>,
  keepLayout: boolean,
): Fragment {
  const start = 'kind' in range ? range.getStart(source) : range.start
  const end = range.end
  const comments = commentRanges(source.text, start, end)
  const separators = keepLayout ? new Set<number>() : memberSeparators(source, range, start, end)
  const builder = new FragmentBuilder()
  let pendingSpace = false
  for (let position = start; position < end; ) {
    if (separators.delete(position)) builder.text(';')
    const comment = comments.find((candidate) => candidate.start === position)
    if (comment) {
      position = comment.end
      pendingSpace = !keepLayout
      continue
    }
    const character = source.text[position]!
    if (!keepLayout && /\s/.test(character)) {
      pendingSpace = true
      position++
      continue
    }
    if (pendingSpace) {
      const text = builder.current
      if (text && !/[(<[]$/.test(text) && !/[)>\],;]/.test(character)) builder.text(' ')
      pendingSpace = false
    }
    const target = targets.get(position)
    if (target) {
      const linkStart = builder.length
      for (let index = position; index < target.end; index++) builder.copy(source.text[index]!, context.index, index - context.start)
      builder.link(linkStart, builder.length, target.target)
      position = target.end
      continue
    }
    builder.copy(character, context.index, position - context.start)
    position++
  }
  const fragment = builder.build()
  return keepLayout ? tidyLayout(fragment) : fragment
}

/**
 * Where a type member ends without its own `;` or `,`: in the authored layout its
 * line break separated it from the next member.
 */
function memberSeparators(source: SourceFile, range: Node | Range, start: number, end: number): Set<number> {
  const positions = new Set<number>()
  const visit = (node: Node): undefined => {
    if (node.end <= start || node.pos >= end) return undefined
    const members = is.isTypeLiteralNode(node) || is.isInterfaceDeclaration(node) ? node.members : undefined
    for (const member of members?.slice(0, -1) ?? [])
      if (!/[;,]/.test(source.text[member.end - 1] ?? '') && member.end > start && member.end < end) positions.add(member.end)
    node.forEachChild(visit)
    return undefined
  }
  if ('kind' in range) visit(range)
  else source.forEachChild(visit)
  return positions
}

function commentRanges(text: string, start: number, end: number): Range[] {
  const scanner = createScanner(false, LanguageVariant.Standard, text, start, end - start)
  const ranges: Range[] = []
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan())
    if (token === SyntaxKind.SingleLineCommentTrivia || token === SyntaxKind.MultiLineCommentTrivia)
      ranges.push({ start: scanner.getTokenStart(), end: scanner.getTokenEnd() })
  return ranges
}

/**
 * The authored layout without what removed comments leave behind: trailing
 * spaces, lines left empty, and final line breaks. Links and origins follow the
 * text they belong to.
 */
function tidyLayout(fragment: Fragment): Fragment {
  const removed: Range[] = []
  let offset = 0
  for (const line of fragment.text.split('\n')) {
    const lineEnd = offset + line.length
    if (line.trim() === '') removed.push({ start: offset, end: Math.min(lineEnd + 1, fragment.text.length) })
    else {
      const trailing = /[ \t]+$/.exec(line)
      if (trailing) removed.push({ start: lineEnd - trailing[0].length, end: lineEnd })
    }
    offset = lineEnd + 1
  }
  const tidy = deleteRanges(fragment, removed)
  const kept = tidy.text.replace(/\n+$/, '').length
  return deleteRanges(tidy, [{ start: kept, end: tidy.text.length }])
}

/** `@see` references as authored, read from the declaration's own JSDoc text so Markdown links stay whole. */
function seeAlso(source: SourceFile, node: Node): readonly string[] {
  const comment = getJSDocCommentsAndTags(node).filter((part) => is.isJSDoc(part)).at(-1)
  return (comment?.tags ?? []).filter(is.isJSDocSeeTag).map((tag) => {
    const text = tag.getText(source).slice('@see'.length).replace(/\r?\n[ \t]*\*[ \t]?/g, '\n').trim()
    return seeName(tag)?.getText(source) === text ? `{@link ${text}}` : text
  })
}

function commentText(tag: JSDocTag | undefined): string {
  return stripTagHyphen(authoredCommentText(tag?.comment))
}

/** A tag's description without the hyphen that may separate it from the name: `@param name - description`. */
function stripTagHyphen(text: string): string {
  return text.replace(/^\s*-\s*/, '').trim()
}

function lineOf(text: string, position: number): number {
  let line = 1
  for (let index = text.indexOf('\n'); index >= 0 && index < position; index = text.indexOf('\n', index + 1)) line++
  return line
}
