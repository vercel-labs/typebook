import { getJSDocCommentsAndTags, type EntityName, type JSDocComment, type Node } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async'

/**
 * Names used by link tags in a single authored comment. A lexical binding either
 * names its published declaration or is null when it has no API destination.
 * A spelling without a lexical binding may still be a qualified catalog name.
 */
export type JSDocBindings = Readonly<Record<string, string | null>>

/** The Markdown the author wrote, including link tags and their labels. */
export function authoredCommentText(comment: string | readonly JSDocComment[] | undefined): string {
  if (typeof comment === 'string' || !comment) return comment ?? ''
  return comment.map((part) => is.isJSDocText(part) ? part.text : part.getText(part.getSourceFile()).replace(/\r?\n[ \t]*\*[ \t]?/g, '\n')).join('')
}

/** A bare symbol in a see tag, as in `@see models.Entry`. */
export function seeName(node: Node): EntityName | undefined {
  if (!is.isJSDocSeeTag(node) || !node.nameExpression || !is.isJSDocNameReference(node.nameExpression)) return undefined
  return node.nameExpression.name
}

/**
 * Resolve only names actually used in link tags, at the nodes TypeScript bound.
 * `checker` belongs to the project the comment was written in, so a name means
 * what its author's imports made it mean. `published` says which published
 * declaration a symbol of that project is: the API's own project knows its
 * symbols (`publishedBy`), and any other names the declaration apart from its
 * state.
 */
export async function jsdocBindings(
  checker: Checker,
  owner: Node,
  published: (symbol: Symbol) => string | undefined | Promise<string | undefined>,
): Promise<JSDocBindings | undefined> {
  const names = new Map<string, EntityName>()
  const collect = (node: Node): void => {
    const name = is.isJSDocLink(node) || is.isJSDocLinkCode(node) || is.isJSDocLinkPlain(node) ? node.name : seeName(node)
    if (name) names.set(name.getText(node.getSourceFile()), name)
    node.forEachChild(collect)
  }
  if (is.isJSDoc(owner)) collect(owner)
  else getJSDocCommentsAndTags(owner).forEach(collect)
  if (!names.size) return undefined
  const entries = [...names]
  const symbols = await checker.getSymbolAtLocation(entries.map(([, name]) => name))
  const bindings = await Promise.all(entries.map(async ([text, name], i) => {
    const symbol = symbols[i]
    if (symbol) {
      const target = symbol.flags & SymbolFlags.Alias ? await checker.getAliasedSymbol(symbol) : symbol
      return [text, (await published(target)) ?? null] as const
    }
    // An imported namespace can lack this member. It still takes precedence
    // over a published module with the same spelling.
    let root = name
    while (is.isQualifiedName(root)) root = root.left
    if (root !== name && await checker.getSymbolAtLocation(root)) return [text, null] as const
    return undefined
  }))
  return Object.fromEntries(bindings.filter((binding) => binding !== undefined))
}
