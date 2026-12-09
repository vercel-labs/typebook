import { ModifierFlags, getCombinedModifierFlags, type Declaration, type Node, type SourceFile } from 'typescript/ast'
import * as is from 'typescript/ast/is'

/**
 * A declaration named apart from any syntax tree or compiler state: the
 * repository file it is written in and the name it binds at that file's top
 * level. A compiler's own identity for a declaration (`declarationIdentity`)
 * and every offset mean something in one source state only. This names the same
 * declaration after an edit, however its module exports it: overloads and
 * merged declarations share the name, and nothing else in the module can bind it.
 */
export interface DeclarationIdentity {
  readonly file: string
  readonly name: string
}

/**
 * The identity of a declaration the compiler resolved, given the file of the
 * sources it is written in (`NativeCompiler.declarationOf`). Undefined for a
 * declaration outside the sources or below a module's top level: neither has
 * an identity of this kind.
 */
export function declarationIn(node: Node, file: string | undefined): DeclarationIdentity | undefined {
  const name = moduleBinding(node)
  return file === undefined || name === undefined ? undefined : { file, name }
}

/** The name an anonymous default export is known by; no declaration can bind it. */
export const defaultBinding = 'default'

/**
 * The name `node` binds at the top level of its module, or undefined when it
 * declares nothing there: a member, a namespace's content, a destructured
 * variable, an import or an export list. Every producer of a
 * {@link DeclarationIdentity} names declarations through this function, so a
 * parsed file and a node the checker resolves agree.
 */
export function moduleBinding(node: Node): string | undefined {
  if (is.isVariableDeclaration(node)) {
    const statement = node.parent.parent
    return is.isIdentifier(node.name) && is.isVariableStatement(statement) && is.isSourceFile(statement.parent) ? node.name.text : undefined
  }
  if (!is.isSourceFile(node.parent)) return undefined
  if (is.isFunctionDeclaration(node) || is.isClassDeclaration(node))
    return node.name?.text ?? (getCombinedModifierFlags(node) & ModifierFlags.Default ? defaultBinding : undefined)
  if (is.isInterfaceDeclaration(node) || is.isTypeAliasDeclaration(node) || is.isEnumDeclaration(node)) return node.name.text
  if (is.isModuleDeclaration(node)) return is.isIdentifier(node.name) ? node.name.text : undefined
  // `export default <expression>` declares the default itself; `export default name` only exports `name`.
  if (is.isExportAssignment(node)) return node.isExportEquals || is.isIdentifier(node.expression) ? undefined : defaultBinding
  return undefined
}

/** Every declaration at a module's top level with the name it binds, in source order. Overloads and merged declarations repeat a name. */
export function moduleDeclarations(source: SourceFile): readonly { readonly name: string; readonly node: Node }[] {
  return source.statements
    .flatMap((statement): readonly Node[] => (is.isVariableStatement(statement) ? statement.declarationList.declarations : [statement]))
    .flatMap((node) => {
      const name = moduleBinding(node)
      return name === undefined ? [] : [{ name, node }]
    })
}

/**
 * The top-level names a module exports from itself: by a modifier, in an export
 * list without a module (`export { a, b as c }`), or as its default
 * (`export default a`). What another module re-exports is the checker's to say.
 */
export function exportedBindings(source: SourceFile): ReadonlySet<string> {
  const exported = new Set<string>()
  for (const { name, node } of moduleDeclarations(source))
    if (is.isExportAssignment(node) || getCombinedModifierFlags(node as Declaration) & ModifierFlags.Export) exported.add(name)
  for (const statement of source.statements) {
    if (is.isExportAssignment(statement) && is.isIdentifier(statement.expression)) exported.add(statement.expression.text)
    if (!is.isExportDeclaration(statement) || statement.moduleSpecifier || !statement.exportClause || !is.isNamedExports(statement.exportClause)) continue
    for (const element of statement.exportClause.elements) {
      const local = element.propertyName ?? element.name
      if (is.isIdentifier(local)) exported.add(local.text)
    }
  }
  return exported
}
