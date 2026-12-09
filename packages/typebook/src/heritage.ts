import { ModifierFlags, SyntaxKind, getCombinedModifierFlags, getNameOfDeclaration, type Declaration, type HeritageClause, type Node } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Symbol } from 'typescript/async'
import type { CompilerState } from './compiler.ts'

/**
 * The side of a declaration a member is on. Every type has an instance side.
 * A class also has a static side, the type of its constructor, which holds
 * its `static` members and inherits those of the class it extends.
 */
export type MemberSide = 'instance' | 'static'

/** One type a declaring type names in a heritage clause, as one of its sides meets it. */
export interface HeritageEntry {
  /**
   * The clause that names the type: `extends`, which the declaring type
   * inherits from, or `implements`, a contract it promises and inherits
   * nothing from. What a reader is told of a member (`RelationshipKind`) does
   * not say which: a class `implements` an abstract method it inherits too.
   */
  readonly clause: 'extends' | 'implements'
  /** The clause's entry, as written: `Base<string>`. */
  readonly entry: Node
  /**
   * The members of the type the entry names, by the compiler's property
   * name, with the entry's type arguments in place. For the static side they
   * are the members of the constructor a class extends.
   */
  readonly properties: ReadonlyMap<string, Symbol>
  /**
   * Every class or interface declaration of the type the entry names: where
   * its own heritage clauses are written. Empty where the entry names none,
   * as an alias, a value typed as a constructor, or a call that returns a
   * class does. Asked only by a reader that goes on from the entry.
   */
  readonly holder: () => Promise<readonly Node[]>
}

/**
 * What the compiler says of the types a declaring type's heritage clauses
 * name, kept for one declaration model's computation: the relationships its
 * members have and the documentation an undocumented method is read through
 * are both found in it, each declaring type and side asked about once.
 *
 * Nothing here outlives that computation, and nothing is asked ahead of
 * need: a declaring type is asked about when it is the one presented, or
 * when a member in question leads to it.
 */
export interface HeritageFacts {
  /**
   * The types named by the heritage clauses of `declarations`, which are
   * every declaration of one type, in the order the clauses name them. The
   * two sides never meet: the instance side has every `extends` and
   * `implements` entry, read as a type; the static side has one, the
   * constructor a class's `extends` names, since a contract and an
   * interface's bases describe instances.
   */
  readonly of: (declarations: readonly Node[], side: MemberSide) => Promise<readonly HeritageEntry[]>
  /**
   * Every declaration of the type that holds `member` (`declaringType`): one,
   * or each that merges into it, as a class does with an interface of its
   * name. Empty for a member whose holder has no name.
   */
  readonly holderOf: (member: Node) => Promise<readonly Node[]>
  /**
   * The members one side of the type that `declarations` declare has, by the
   * compiler's property name, in that type's own terms: its type parameters
   * stand for themselves. Empty for a type without a name.
   */
  readonly membersOf: (declarations: readonly Node[], side: MemberSide) => Promise<ReadonlyMap<string, Symbol>>
}

export function heritageFacts(state: CompilerState): HeritageFacts {
  // Each fact is asked once for a declaring type and a side, whichever of the type's declarations it is asked by.
  const remembered = <Value>(ask: (declarations: readonly Node[], side: MemberSide) => Promise<Value>) => {
    const answers = new Map<Node, Partial<Record<MemberSide, Promise<Value>>>>()
    return (declarations: readonly Node[], side: MemberSide): Promise<Value> => {
      const known = declarations.map((declaration) => answers.get(declaration)).find((sides) => sides !== undefined) ?? {}
      for (const declaration of declarations) answers.set(declaration, known)
      return (known[side] ??= ask(declarations, side))
    }
  }
  const holders = new Map<Node, Promise<readonly Node[]>>()
  return {
    of: remembered((declarations, side) => heritageOf(state, declarations, side)),
    membersOf: remembered((declarations, side) => ownMembers(state, declarations, side)),
    holderOf(member) {
      const holder = declaringType(member)
      if (!holder) return Promise.resolve([])
      const known = holders.get(holder) ?? mergedWith(state, holder)
      holders.set(holder, known)
      return known
    },
  }
}

async function heritageOf(state: CompilerState, declarations: readonly Node[], side: MemberSide): Promise<readonly HeritageEntry[]> {
  const entries = declarations.flatMap((declaration) =>
    hasHeritage(declaration)
      ? (declaration.heritageClauses ?? []).flatMap((clause) => {
          const kind = clause.token === SyntaxKind.ExtendsKeyword ? ('extends' as const) : ('implements' as const)
          if (side === 'static' && !(kind === 'extends' && is.isClassLikeDeclaration(declaration))) return []
          return clause.types.map((entry) => ({ clause: kind, entry }))
        })
      : [],
  )
  if (!entries.length) return []
  // An entry is a type: for a class's `extends`, the base class's instance type; for every other entry, the type it
  // names. The expression a class extends is a value, whose type is the base's static side.
  const types = await state.checker.getTypeAtLocation(
    entries.map(({ entry }) => (side === 'static' && is.isExpressionWithTypeArguments(entry) ? entry.expression : entry)),
  )
  return Promise.all(
    entries.map(async ({ clause, entry }, position) => {
      const properties = await state.checker.getPropertiesOfType(types[position]!)
      let holder: Promise<readonly Node[]> | undefined
      return { clause, entry, properties: new Map(properties.map((property) => [property.name, property])), holder: () => (holder ??= namedHolder(state, entry)) }
    }),
  )
}

/** A class, a class expression or an interface: what writes heritage clauses. */
export function hasHeritage(node: Node): node is Node & { readonly heritageClauses?: readonly HeritageClause[] } {
  return is.isClassLikeDeclaration(node) || is.isInterfaceDeclaration(node)
}

/** The name a heritage clause's entry is resolved and shown by: the last name of `Base<string>` or `library.Base`. */
export function entryName(entry: Node): Node | undefined {
  let name: Node | undefined
  if (is.isExpressionWithTypeArguments(entry)) name = entry.expression
  else if (is.isTypeReferenceNode(entry)) name = entry.typeName
  if (!name) return undefined
  if (is.isQualifiedName(name)) name = name.right
  else if (is.isPropertyAccessExpression(name)) name = name.name
  return is.isIdentifier(name) ? name : undefined
}

async function namedHolder(state: CompilerState, entry: Node): Promise<readonly Node[]> {
  const name = entryName(entry)
  let symbol = name && (await state.checker.getSymbolAtLocation(name))
  if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await state.checker.getAliasedSymbol(symbol)
  const declared: readonly (Node | undefined)[] = await Promise.all((symbol?.declarations ?? []).map((handle) => handle.resolve(state.project)))
  return declared.filter((declaration): declaration is Node => declaration !== undefined && hasHeritage(declaration))
}

async function ownMembers(state: CompilerState, declarations: readonly Node[], side: MemberSide): Promise<ReadonlyMap<string, Symbol>> {
  const name = declarations.map((declaration) => getNameOfDeclaration(declaration as Declaration)).find((declared) => declared !== undefined)
  if (!name) return new Map()
  // A name is a type, whose members are its instances', and for a class a value too, whose type holds the class's own.
  const symbol = side === 'static' ? await state.checker.getSymbolAtLocation(name) : undefined
  if (side === 'static' && !symbol) return new Map()
  const type = symbol ? await state.checker.getTypeOfSymbol(symbol) : await state.checker.getTypeAtLocation(name)
  return new Map((await state.checker.getPropertiesOfType(type)).map((property) => [property.name, property]))
}

/** Every declaration of the type `holder` declares, `holder` first. */
async function mergedWith(state: CompilerState, holder: Node): Promise<readonly Node[]> {
  const name = getNameOfDeclaration(holder as Declaration)
  return mergedDeclarations(state, name && (await state.checker.getSymbolAtLocation(name)), holder)
}

/** Every declaration of the type `node` declares, whose symbol is `symbol`: itself, then any that merge with it. */
export async function mergedDeclarations(state: CompilerState, symbol: Symbol | undefined, node: Node): Promise<readonly Node[]> {
  if ((symbol?.declarations.length ?? 0) <= 1) return [node]
  const merged: readonly (Node | undefined)[] = await Promise.all((symbol?.declarations ?? []).map((handle) => handle.resolve(state.project)))
  return [node, ...merged.filter((other): other is Node => other !== undefined && other !== node)]
}

/**
 * The named declaration that holds a member: its class or interface, or the
 * type alias whose own object type it is written in (alone, or as a part of
 * an intersection). A constructor's parameter property is its class's.
 * Undefined for a member of anything else, which has no name a reader could follow.
 */
export function declaringType(member: Node): Node | undefined {
  const holder = is.isParameterDeclaration(member) && member.parent && is.isConstructorDeclaration(member.parent) ? member.parent.parent : member.parent
  if (!holder) return undefined
  if (is.isClassDeclaration(holder) || is.isInterfaceDeclaration(holder)) return holder.name ? holder : undefined
  if (!is.isTypeLiteralNode(holder)) return undefined
  let type: Node = holder
  while (type.parent && (is.isIntersectionTypeNode(type.parent) || is.isParenthesizedTypeNode(type.parent))) type = type.parent
  return type.parent && is.isTypeAliasDeclaration(type.parent) && type.parent.type === type ? type.parent : undefined
}

/** The side a member's own declaration puts it on, in the type that declares it. */
export function sideOf(member: Node): MemberSide {
  return getCombinedModifierFlags(member as Declaration) & ModifierFlags.Static ? 'static' : 'instance'
}
