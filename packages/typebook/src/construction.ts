import { ModifierFlags, getCombinedModifierFlags, type Declaration, type Node } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SignatureKind, type Symbol } from 'typescript/async'
import type { CompilerState } from './compiler.ts'
import { resolveHandles } from './resolve-handles.ts'
import { signatureNode, signatureSites, type SignatureNode, type SignatureSite } from './signatures.ts'

/**
 * Who can call a class's constructors: anyone, the class and its subclasses,
 * or only the class itself. TypeScript requires every overload of one
 * constructor to agree, and a class that writes no constructor keeps the
 * access of the one it inherits.
 */
export type ConstructorAccess = 'public' | 'protected' | 'private'

/** A class's construction contract. */
export interface ConstructionSite {
  readonly access: ConstructorAccess
  /** The class is abstract: its constructors run only for a subclass. */
  readonly abstract: boolean
  /** In overload order, without an implementation signature. Empty when private: that contract is the class's own business. */
  readonly constructors: readonly SignatureSite[]
}

/**
 * How the class is constructed, from the construct signatures the compiler
 * gives the class itself. Those are the effective contract in every case a
 * reader meets: the class's own overloads; an ancestor's, constructing this
 * class with the ancestor's type parameters substituted, when the class
 * writes none; and one without parameters when nobody wrote a constructor.
 *
 * The compiler reports a signature whoever may call it. Access is what the
 * authored constructor's modifiers say.
 */
export async function constructionOf(state: CompilerState, symbol: Symbol, declaration: Node): Promise<ConstructionSite> {
  const signatures = await state.checker.getSignaturesOfType(await state.checker.getTypeOfSymbol(symbol), SignatureKind.Construct)
  const nodes = (await resolveHandles(state.project, signatures.map((signature) => signature.declaration))).map(signatureNode)
  const access = accessOf(nodes.find((node) => node !== undefined))
  const abstract = signatures.some((signature) => signature.isAbstract)
  if (access === 'private') return { access, abstract, constructors: [] }
  return { access, abstract, constructors: await signatureSites(state, signatures, declaration, (node) => node.parent === declaration) }
}

function accessOf(node: SignatureNode | undefined): ConstructorAccess {
  const flags = node ? getCombinedModifierFlags(node) : ModifierFlags.None
  return flags & ModifierFlags.Private ? 'private' : flags & ModifierFlags.Protected ? 'protected' : 'public'
}

/**
 * The named declaration an authored constructor is written in: its class, the
 * interface that declares it (`ErrorConstructor`), or the value declared as
 * that constructor (`declare const Base: new (…) => T`). Undefined for one
 * written anywhere else, such as a class expression, which has no name a
 * reader could follow.
 */
export function constructorHolder(node: SignatureNode): Declaration | undefined {
  const holder = node.parent
  if (!holder) return undefined
  if (is.isClassDeclaration(holder) || is.isInterfaceDeclaration(holder)) return holder.name ? holder : undefined
  return is.isVariableDeclaration(holder) && (holder.type as Node | undefined) === node && is.isIdentifier(holder.name) ? holder : undefined
}
