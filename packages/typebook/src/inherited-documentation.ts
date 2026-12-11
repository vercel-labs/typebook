import {
  getJSDocCommentsAndTags,
  getJSDocTags,
  getNameOfDeclaration,
  type Declaration,
  type Node,
  type ParameterDeclaration,
  type TypeNode,
} from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Signature, type Symbol, type Type } from 'typescript/async'
import { authoredCommentText } from './jsdoc-links.ts'
import { declarationIdentity } from './api-index.ts'
import type { CompilerState } from './compiler.ts'
import { resolveHandle } from './resolve-handles.ts'
import { declaringType, hasHeritage, sideOf, type HeritageFacts, type MemberSide } from './heritage.ts'
import { callableSite, type CallableSite, type SignatureNode, type SignatureSite } from './signatures.ts'

/** A declaration's own summary: the prose of its JSDoc. An overload's is its own; the compiler's symbol documentation joins every overload's. */
export function ownSummary(node: Node): string {
  const comment = getJSDocCommentsAndTags(node).filter((part) => is.isJSDoc(part)).at(-1)
  return authoredCommentText(comment?.comment).trim()
}

/**
 * Whether a declaration's own JSDoc documents it for a reader: prose, or a
 * tag about a parameter, a type parameter, the return or an example. A
 * comment that only marks the declaration (`@override`, `@deprecated`) says
 * nothing about what it does.
 */
export function isDocumented(node: Node): boolean {
  return (
    ownSummary(node) !== '' ||
    getJSDocTags(node).some((tag) => is.isJSDocParameterTag(tag) || is.isJSDocReturnTag(tag) || is.isJSDocTemplateTag(tag) || tag.tagName.text === 'example')
  )
}

/** Whether any declaration of a callable is documented: one of its signatures, or the implementation they share. */
export function isDocumentedCallable(site: CallableSite): boolean {
  return [...site.signatures.map((signature) => signature.node), site.implementation].some((node) => node !== undefined && isDocumented(node))
}

/**
 * A documented declaration of a method that the declaration presenting the
 * method did not write: an ancestor's, or a contract's. It is one origin
 * however many ways the presenting declaration's heritage leads to it.
 */
export interface DocumentationOrigin {
  /**
   * How the presenting declaration comes to it: `extends` when some way to
   * it follows only `extends` clauses, so the method is inherited from it or
   * replaces it; `implements` when every way passes a contract, which the
   * method promises to fulfil and inherits nothing from.
   */
  readonly route: 'extends' | 'implements'
  /** The origin's own declaration of the method. */
  readonly member: SignatureNode
  /** Its signatures as written there, and the implementation they share. */
  readonly callable: CallableSite
  /** The type that holds it, when it has a name a reader can follow: as written, and its declaration (`declarationIdentity`) where it has one. */
  readonly type: { readonly name: string; readonly identity: string | undefined } | undefined
}

/**
 * Whose words a method's documentation is, on the page of the declaration
 * that presents it.
 *
 * - `own`: the presenting declaration writes the method and documents it.
 *   Nothing else is looked for.
 * - `adopted`: exactly one origin documents it, and every way to that origin
 *   shows the origin's signatures to be the same calls as the method's
 *   (`sameCall`): a method inherited as written, or an undocumented one that
 *   replaces or fulfils the same call. The origin's documentation reads as
 *   the method's: `documentedBy` is the origin's signature that documents
 *   each of the method's, in their order.
 * - `attributed`: its origins cannot be read as said of it: one that is not
 *   shown to be the same call, or several. Each is shown as its origin's,
 *   under the origin's own signatures, and none is chosen: not the first a
 *   clause names, and not the one the method is inherited from.
 * - `none`: nothing documents it.
 */
export type DocumentationSelection =
  | { readonly kind: 'own' }
  | {
      readonly kind: 'adopted'
      /** The origin's own declaration of the method. */
      readonly origin: SignatureNode
      /** Its signatures and the implementation whose documentation introduces them. */
      readonly callable: CallableSite
      readonly documentedBy: readonly (SignatureNode | undefined)[]
      /**
       * The type that holds the origin (as `DocumentationOrigin` has it), for
       * a row to say whose documentation it shows. Absent for a method
       * inherited as written, whose origin is where the method is from, and
       * for an origin without a name.
       */
      readonly type: DocumentationOrigin['type']
    }
  | { readonly kind: 'attributed'; readonly origins: readonly DocumentationOrigin[] }
  | { readonly kind: 'none' }

/** A method as a declaration presents it. */
export interface PresentedMethod {
  /** The compiler's name for its property, which the types it is inherited from and implements share. */
  readonly key: string
  /** Its declaration, wherever that is written. */
  readonly node: Node
  /** Its signatures as the presenting declaration has them. */
  readonly callable: CallableSite
}

/**
 * Whose words each method's documentation is on the page of the type that
 * `declarations` declare, for the methods of one `side`.
 *
 * A method the presenting type writes and documents is its own. Any other
 * is explained by its origins: the nearest documented declarations of it on
 * each way up from the presenting type. The ways are the heritage clauses,
 * `extends` and `implements` alike, of the presenting type and then of each
 * type they name in turn, for as long as a type only inherits the method or
 * writes it without documenting it. So:
 *
 * - a method inherited without another contract has its author's one
 *   explanation; additional contracts still participate in the selection;
 * - a contract that the presenting type, or an ancestor between it and the
 *   method's author, names in `implements` is an origin too. It explains
 *   the method on the pages of the type that names it and of the types
 *   that inherit from that one, and changes nothing on the page of the
 *   class that wrote the method;
 * - one declaration reached in several ways, as through a diamond, is one
 *   origin; two declarations are two, whatever their words.
 *
 * Nothing here depends on the order clauses are written in, except the
 * order origins are shown in.
 *
 * Only declarations are read, through the heritage facts the relationships
 * share: each type on the way is asked about once for a page, whichever of
 * its methods leads there.
 */
export async function documentationSelections(
  state: CompilerState,
  heritage: HeritageFacts,
  declarations: readonly Node[],
  side: MemberSide,
  methods: readonly PresentedMethod[],
): Promise<readonly DocumentationSelection[]> {
  const walk = new Walk(state, heritage)
  return Promise.all(
    methods.map(async (method): Promise<DocumentationSelection> => {
      const documented = isDocumentedCallable(method.callable)
      if (documented && writes(declarations, method.node)) return { kind: 'own' }
      const found = await walk.origins(declarations, side, method)
      const [only] = found
      // An origin of the same calls has the method's signatures: each its own, where the method is inherited as written, or one for the method's one.
      const documentedBy = (callable: CallableSite) => callable.signatures.map((signature) => signature.node)
      if (!only) {
        // Documented, and no clause leads to it: a member of a type without heritage clauses, as an alias of an intersection has.
        if (!documented || !isSignatureNode(method.node)) return { kind: 'none' }
        return { kind: 'adopted', origin: method.node, callable: method.callable, documentedBy: documentedBy(method.callable), type: undefined }
      }
      if (found.length === 1) {
        // Every way to the one origin has to show it: which clause is written first decides nothing.
        const same = await Promise.all(only.routes.map((route) => sameCall(state, route.steps)))
        if (same.every(Boolean)) {
          const type = only.inherited ? undefined : await namedType(state, only.member)
          return { kind: 'adopted', origin: only.member, callable: only.callable, documentedBy: documentedBy(only.callable), type }
        }
      }
      return { kind: 'attributed', origins: await Promise.all(found.map((origin) => walk.shown(origin))) }
    }),
  )
}

/** Whether one of a type's declarations writes the member: in its body, or in the object type an alias is. */
function writes(declarations: readonly Node[], member: Node): boolean {
  const holder = declaringType(member)
  return (member.parent !== undefined && declarations.includes(member.parent)) || (holder !== undefined && declarations.includes(holder))
}

function isSignatureNode(node: Node): node is SignatureNode {
  return is.isMethodDeclaration(node) || is.isMethodSignatureDeclaration(node)
}

/** One step up: from a type's method, as that type has it, to the method a heritage clause of the type leads to. */
interface Step {
  /** An extends step inherits; an implements step can instantiate the same declaration differently. */
  readonly clause: 'extends' | 'implements'
  /** The method the step starts from: its authored signatures, and those as the type whose clause is followed has them, asked for only when the authored ones differ from the upper's. */
  readonly lower: { readonly nodes: readonly (SignatureNode | undefined)[]; readonly callable: () => Promise<CallableSite | undefined> }
  /** The method the clause leads to, as the clause states it: with its type arguments in place. */
  readonly upper: CallableSite
}

/** One way from the presenting type to an origin. */
interface Route {
  readonly kind: DocumentationOrigin['route']
  readonly steps: readonly Step[]
}

/** A documented declaration the presenting type's heritage leads to, with every way to it. */
interface Found {
  readonly member: SignatureNode
  /** The first route's effective callable, used to decide whether its explanation can be adopted. */
  readonly callable: CallableSite
  /** It is the presented method's own declaration, which the presenting type inherits as written. */
  readonly inherited: boolean
  readonly routes: Route[]
}

/** The walks of one page: what they read of a property is read once. */
class Walk {
  readonly #state: CompilerState
  readonly #heritage: HeritageFacts
  readonly #callables = new Map<Symbol, Promise<CallableSite>>()

  constructor(state: CompilerState, heritage: HeritageFacts) {
    this.#state = state
    this.#heritage = heritage
  }

  /** A property's method as its author wrote it, with the compiler's signatures as the type that has the property states them. */
  #callable(property: Symbol, member: SignatureNode): Promise<CallableSite> {
    const known = this.#callables.get(property) ?? callableSite(this.#state, property, member, member, () => true)
    this.#callables.set(property, known)
    return known
  }

  async origins(declarations: readonly Node[], side: MemberSide, method: PresentedMethod): Promise<readonly Found[]> {
    const found = new Map<Node, Found>()
    const follow = async (holder: readonly Node[], holderSide: MemberSide, lower: Step['lower'], kind: Route['kind'], steps: readonly Step[], above: ReadonlySet<Node>): Promise<void> => {
      // In order, one clause after another: the order decides nothing but the order origins are shown in.
      for (const entry of await this.#heritage.of(holder, holderSide)) {
        const property = entry.properties.get(method.key)
        const handle = property && (property.valueDeclaration ?? property.declarations[0])
        const declared = await resolveHandle(this.#state.project, handle)
        const member = declared && isSignatureNode(declared) ? declared : undefined
        if (!property || !member) continue
        // Reuse the presenting callable only for inheritance. An implements clause
        // may reach the same declaration with different type arguments.
        const inherited = member === method.node
        const upper = inherited && entry.clause === 'extends' ? method.callable : await this.#callable(property, member)
        const route: Route = { kind: kind === 'implements' || entry.clause === 'implements' ? 'implements' : 'extends', steps: [...steps, { lower, upper, clause: entry.clause }] }
        // The type the entry names, where it has clauses of its own; otherwise the type that wrote the member.
        const named = await entry.holder()
        const next = named.length ? named : await this.#writer(member)
        if ((!named.length || writes(named, member)) && isDocumentedCallable(upper)) {
          const known = found.get(member)
          if (known) known.routes.push(route)
          else found.set(member, { member, callable: upper, inherited, routes: [route] })
          continue
        }
        const [first] = next
        if (!first || above.has(first)) continue
        // A type that only inherits the method, or writes it without documenting it: on through its own clauses, from the method as it has it.
        const through = sideOf(member)
        const view = async () => {
          const own = (await this.#heritage.membersOf(next, through)).get(method.key)
          return own && this.#callable(own, member)
        }
        await follow(next, through, { nodes: upper.signatures.map((signature) => signature.node), callable: view }, route.kind, route.steps, new Set([...above, first]))
      }
    }
    const presented: Step['lower'] = { nodes: method.callable.signatures.map((signature) => signature.node), callable: () => Promise.resolve(method.callable) }
    await follow(declarations, side, presented, 'extends', [], new Set(declarations))
    return [...found.values()]
  }

  /** The declarations of the type a member is written in, where that type could have heritage clauses. */
  async #writer(member: Node): Promise<readonly Node[]> {
    const named = await this.#heritage.holderOf(member)
    if (named.length) return named
    return member.parent && hasHeritage(member.parent) ? [member.parent] : []
  }

  /** Read the authored method itself, rather than a property instantiated by a heritage clause. */
  async #authored(member: SignatureNode): Promise<CallableSite> {
    const name = getNameOfDeclaration(member)
    const symbol = name && (await this.#state.checker.getSymbolAtLocation(name))
    return symbol
      ? this.#callable(symbol, member)
      : callableSite(this.#state, undefined, member, member, () => true)
  }

  /** An origin as it is shown: its signatures as written there, what introduces them, and the type that holds it. */
  async shown(found: Found): Promise<DocumentationOrigin> {
    const [callable, type] = await Promise.all([
      // An attributed explanation is shown in its author's type context, independent
      // of the route and type arguments through which this page found it.
      this.#authored(found.member),
      namedType(this.#state, found.member),
    ])
    return { route: found.routes.some((route) => route.kind === 'extends') ? 'extends' : 'implements', member: found.member, callable, type }
  }
}

/**
 * Whether one way from a method to an origin shows the origin's signatures
 * to be the same calls as the method's: every step of the way does.
 *
 * An extends step shows it when both ends are the same authored signatures,
 * as a type that inherits a method has them. An implements step compares
 * effective contracts even when they come from the same authored method.
 * For a compared step, each end must have one public signature, neither may
 * declare type parameters of its own,
 * both name the same parameters in the same order with the same optional
 * and rest shape (`@param` documents a parameter by its name), and the
 * compiler holds each parameter, an explicit `this` and the return to be
 * one and the same type on both ends (`sameType`). The two ends are compared
 * as one type has them: the method as the type whose clause is followed has
 * it, and the clause's method with the clause's type arguments in place.
 *
 * Names alone do not show it, and neither does one method being assignable
 * to the other: `read(key: string | number)` may replace `read(key: string)`
 * and is another call. Where a step cannot be shown, as for signatures with
 * type parameters of their own, which the compiler offers no way to relate,
 * the documentation stays its origin's. This decides how documentation is
 * shown; it does not show that two methods behave alike.
 */
async function sameCall(state: CompilerState, steps: readonly Step[]): Promise<boolean> {
  for (const step of steps) if (!(await sameStep(state, step))) return false
  return true
}

async function sameStep(state: CompilerState, { lower, upper, clause }: Step): Promise<boolean> {
  if (clause === 'extends' && lower.nodes.length === upper.signatures.length && lower.nodes.every((node, position) => node !== undefined && node === upper.signatures[position]!.node)) return true
  const [theirs, ...others] = upper.signatures
  if (lower.nodes.length !== 1 || others.length || !theirs?.node) return false
  const [mine, ...rest] = (await lower.callable())?.signatures ?? []
  if (!mine?.node || rest.length) return false
  if (mine.node.typeParameters?.length || theirs.node.typeParameters?.length) return false
  const [written, said] = [parameterShapes(mine.node), parameterShapes(theirs.node)]
  if (written.length !== said.length || !written.every((shape, position) => shape !== undefined && shape === said[position])) return false
  const [here, there] = await Promise.all([callContract(state, mine), callContract(state, theirs)])
  return (
    here.predicate === there.predicate &&
    here.parameters.length === there.parameters.length &&
    here.parameters.every((parameter, position) => sameType(parameter, there.parameters[position]!)) &&
    sameType(here.receiver, there.receiver) &&
    sameType(here.returned, there.returned)
  )
}

/** Each parameter as `@param` and a caller meet it: its name, whether it is the rest, whether it may be left out. Undefined for one without a name, as a destructured one. */
function parameterShapes(node: SignatureNode): readonly (string | undefined)[] {
  return node.parameters.map((parameter) =>
    is.isIdentifier(parameter.name) ? `${parameter.dotDotDotToken ? '...' : ''}${parameter.name.text}${parameter.questionToken || parameter.initializer ? '?' : ''}` : undefined,
  )
}

/** A type as one end of a step has it, with whether its author wrote it as `this`. */
interface TypeSite {
  readonly type: Type | undefined
  readonly writtenThis: boolean
}

/** What a call takes and gives, as the compiler has one signature. */
interface CallContract {
  readonly parameters: readonly TypeSite[]
  /** An explicit `this` parameter's type. */
  readonly receiver: TypeSite
  readonly returned: TypeSite
  /** For a predicate (`value is Entry`), what it is a predicate of; `returned` is then the type it asserts. */
  readonly predicate: string
}

async function callContract(state: CompilerState, site: SignatureSite): Promise<CallContract> {
  const { signature, node } = site
  const authored = (node?.parameters ?? []).filter((parameter) => !isThisParameter(parameter))
  const writtenThis = (type: TypeNode | undefined) => type !== undefined && is.isThisTypeNode(type)
  const [symbols, receiver, predicate] = await Promise.all([
    signature.getParameters(),
    signature.getThisParameter(),
    node?.type && is.isTypePredicateNode(node.type) ? state.checker.getTypePredicateOfSignature(signature) : undefined,
  ])
  const [types, receiverType, returned] = await Promise.all([
    symbols.length ? state.checker.getTypeOfSymbol(symbols) : [],
    receiver && state.checker.getTypeOfSymbol(receiver),
    predicate ? predicate.type : state.checker.getReturnTypeOfSignature(signature),
  ])
  return {
    parameters: types.map((type, position) => ({ type, writtenThis: writtenThis(authored[position]?.type) })),
    receiver: { type: receiverType, writtenThis: false },
    returned: { type: returned, writtenThis: !predicate && writtenThis(node?.type) },
    predicate: predicate ? `${predicate.kind}:${predicate.parameterIndex ?? 'this'}` : '',
  }
}

/**
 * Whether the compiler holds two types to be one type: within one state of
 * the program it has one type for each, so the same type is the same one.
 * Types that are merely assignable to each other are not shown to be the
 * same: `any` is assignable both ways to everything, wherever it is nested.
 * Two object types written out alike are two types, and stay unshown.
 *
 * `this` is the one type identity cannot see: each declaring type has its
 * own, which stands for whatever type the method is called on. Where both
 * authors wrote `this` for the whole type, both mean the receiver.
 */
function sameType(mine: TypeSite, theirs: TypeSite): boolean {
  if (mine.writtenThis || theirs.writtenThis) return mine.writtenThis && theirs.writtenThis
  if (!mine.type || !theirs.type) return mine.type === theirs.type
  return mine.type.id === theirs.type.id
}

function isThisParameter(parameter: ParameterDeclaration): boolean {
  return is.isIdentifier(parameter.name) && parameter.name.text === 'this'
}

/** The named declaration that holds a member, as a reader is told it. */
async function namedType(state: CompilerState, member: Node): Promise<DocumentationOrigin['type']> {
  const holder = declaringType(member)
  const name = holder && getNameOfDeclaration(holder as Declaration)
  if (!holder || !name) return undefined
  let symbol = await state.checker.getSymbolAtLocation(name)
  if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await state.checker.getAliasedSymbol(symbol)
  return { name: name.getText(holder.getSourceFile()), identity: symbol && declarationIdentity(symbol) }
}
