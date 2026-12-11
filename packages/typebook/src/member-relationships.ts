import { ModifierFlags, getCombinedModifierFlags, getNameOfDeclaration, type Declaration, type Node } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Symbol } from 'typescript/async'
import { declarationIdentity } from './api-index.ts'
import type { CompilerState } from './compiler.ts'
import { resolveHandle } from './resolve-handles.ts'
import { declaringType, entryName, type HeritageFacts, type MemberSide } from './heritage.ts'

/**
 * How a member relates to a type its declaration extends or implements:
 *
 * - `from`: the member is not written in this declaration; it is that type's.
 * - `overrides`: a class writes the member in place of its base class's.
 * - `redeclares`: an interface writes again a member of an interface it extends.
 * - `implements`: the member fulfils that type's: an abstract member of the
 *   base class, or a member of a contract the class names in `implements`.
 */
export type RelationshipKind = 'from' | 'overrides' | 'redeclares' | 'implements'

/** One relationship as the compiler states it. The declaration model decides where it leads. */
export interface RelationshipSite {
  readonly kind: RelationshipKind
  /** The related type: the name of the declaration that holds the related member, or a contract as its clause names it. */
  readonly type: string
  /** That type's declaration (`declarationIdentity`), when it has one. */
  readonly identity: string | undefined
  /** The related type's own declaration of the member; absent when the type has the member without writing it, as a mapped type does. */
  readonly member: Node | undefined
}

/** A listed member: the compiler's name for its property, and the node that declares it. */
export interface RelatedMember {
  readonly key: string
  readonly node: Node
}

/**
 * Each member's relationships, in the order a reader is told them: where the
 * member comes from or what it replaces, then the contracts it implements in
 * the order the class names them. `members` are those of one `side`.
 *
 * `declarations` are the type's own: one, or every declaration that merges
 * into it. Only what they say counts (`heritage`). Base types are the ones
 * their `extends` clauses name, and a contract is a type their `implements`
 * clauses name: a class that merely has the members of an interface does not
 * implement it here, and a contract an ancestor named is told on the ancestor.
 *
 * The two sides never meet. Instance members meet the checker's instance
 * types, which hold no static members. Static members meet only the static
 * side of the class their class extends: a contract describes instances, so a
 * static member neither implements one nor is implemented by one.
 *
 * A relationship is told only when the related type has a name. A member that
 * comes from a class expression or a nested object type has none to give.
 */
export async function memberRelationships(
  state: CompilerState,
  heritage: HeritageFacts,
  declarations: readonly Node[],
  members: readonly RelatedMember[],
  side: MemberSide,
): Promise<readonly (readonly RelationshipSite[])[]> {
  const relationships = members.map((): RelationshipSite[] => [])
  if (!members.length) return relationships
  const entries = await heritage.of(declarations, side)
  const origins = members.map((member) => declaringType(member.node))
  const own = origins.map((origin) => origin !== undefined && declarations.includes(origin))
  if (!entries.length && own.every(Boolean)) return relationships

  // What each member meets, before any of it is named: its own origin, then each heritage type's member of its
  // name, in the order the clauses are written. That is the order a reader is told them.
  const met: Meeting[] = []
  for (const [member, origin] of origins.entries())
    if (origin && !own[member]) met.push({ member, kind: 'from', type: origin, related: members[member]!.node })
  for (const { clause, entry, properties } of entries) {
    // A base's member matters to a member written here; an inherited one already says where it is from.
    const candidates = members.map(({ key }, member) => (clause === 'implements' || own[member] ? properties.get(key) : undefined))
    const related = await Promise.all(candidates.map((property) => property && declarationOf(state, property)))
    for (const [member, property] of candidates.entries()) {
      if (!property) continue
      const node = related[member]
      if (clause === 'implements') {
        met.push({ member, kind: 'implements', type: entry, related: node })
        continue
      }
      const owner = node && declaringType(node)
      if (!owner) continue
      const written = members[member]!.node
      const kind = is.isInterfaceDeclaration(origins[member]!) ? 'redeclares' : isAbstract(node) && !isAbstract(written) ? 'implements' : 'overrides'
      met.push({ member, kind, type: owner, related: node })
    }
  }
  if (!met.length) return relationships

  // One request names every related type: a declaration by its own name, a contract by the name its clause wrote.
  const named = new Map<Node, { readonly type: string; readonly identity: string | undefined }>()
  const names = [...new Set(met.map(({ type }) => type))].flatMap((type) => {
    const name = typeName(type)
    return name ? [{ type, name }] : []
  })
  const symbols = names.length ? await state.checker.getSymbolAtLocation(names.map(({ name }) => name)) : []
  for (const [position, { type, name }] of names.entries()) {
    let symbol: Symbol | undefined = symbols[position]
    if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await state.checker.getAliasedSymbol(symbol)
    named.set(type, { type: name.getText(type.getSourceFile()), identity: symbol && declarationIdentity(symbol) })
  }

  for (const { member, kind, type, related } of met) {
    const name = named.get(type)
    if (!name) continue
    const known = relationships[member]!
    if (known.some((other) => other.kind === kind && (other.identity ?? other.type) === (name.identity ?? name.type))) continue
    known.push({ kind, ...name, member: related })
  }
  return relationships
}

/** A member's meeting with a type: its own origin, a base's member it replaces, or a contract's member it fulfils. */
interface Meeting {
  /** The member's place in the list. */
  readonly member: number
  readonly kind: RelationshipKind
  /** The declaration that holds the related member, or the contract's clause entry. */
  readonly type: Node
  readonly related: Node | undefined
}

async function declarationOf(state: CompilerState, property: Symbol): Promise<Node | undefined> {
  const handle = property.valueDeclaration ?? property.declarations[0]
  return resolveHandle(state.project, handle)
}

/** The name to resolve and show for a related type: a declaration's own, or the last name of a clause's entry. */
function typeName(type: Node): Node | undefined {
  return is.isExpressionWithTypeArguments(type) || is.isTypeReferenceNode(type) ? entryName(type) : getNameOfDeclaration(type as Declaration)
}

function isAbstract(member: Node): boolean {
  return (getCombinedModifierFlags(member as Declaration) & ModifierFlags.Abstract) !== 0
}
