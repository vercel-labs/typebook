import path from 'node:path/posix'
import { NodeFlags, type SourceFile } from 'typescript/ast'
import * as is from 'typescript/ast/is'

/**
 * A name a document imports in its frontmatter, as its `import` wrote it. The
 * local name is what the document's prose says; the imported name is what the
 * module exports. `import { define as useInstructions }` reads as
 * `useInstructions` and means the module's `define`.
 */
export interface ImportedBinding {
  readonly local: string
  /** The module's export: a name, `default`, or {@link wholeModule} for `import * as local`. */
  readonly imported: string
  /** The module specifier as written. */
  readonly from: string
}

/**
 * A document's imports by the name its prose uses. Any identifier may be such a
 * name, `constructor` and `__proto__` included, so they are looked up in a map
 * and never as an object's properties.
 */
export type DocumentImports = ReadonlyMap<string, ImportedBinding>

/** What a namespace import binds: every export of its module. */
export const wholeModule = '*'

/**
 * A frontmatter `imports` block as read: its bindings in the order written, or
 * why it has none to offer. Plain data, so an answer cache can hold it.
 */
export type ReadImports = { readonly bindings: readonly ImportedBinding[] } | { readonly problem: string }

const written = (binding: ImportedBinding): string => `${binding.imported === wholeModule ? 'everything' : binding.imported} from ${binding.from}`

/**
 * The bindings of a frontmatter `imports` block, read from its syntax tree as
 * TypeScript reads a module's imports: named, renamed, `default as`, default
 * and namespace imports, with or without `type`. A block is read whole or not
 * at all: one that does not parse has no bindings, and neither has one that
 * gives a name two meanings, which the parser accepts and no reader could
 * follow. Importing the same export under the same name twice says one thing.
 */
export function readImports(source: SourceFile): ReadImports {
  if (source.flags & NodeFlags.ThisNodeOrAnySubNodesHasError) return { problem: "the frontmatter's imports are not TypeScript import declarations" }
  const bindings = new Map<string, ImportedBinding>()
  const add = (binding: ImportedBinding): string | undefined => {
    const earlier = bindings.get(binding.local)
    if (earlier && (earlier.imported !== binding.imported || earlier.from !== binding.from))
      return `the frontmatter imports two things as ${binding.local}: ${written(earlier)}, and ${written(binding)}. Give each its own name`
    bindings.set(binding.local, binding)
    return undefined
  }
  for (const statement of source.statements) {
    if (!is.isImportDeclaration(statement) || !is.isStringLiteral(statement.moduleSpecifier)) continue
    const from = statement.moduleSpecifier.text
    const clause = statement.importClause
    const named = clause?.namedBindings
    const found: ImportedBinding[] = []
    if (clause?.name) found.push({ local: clause.name.text, imported: 'default', from })
    if (named && is.isNamespaceImport(named)) found.push({ local: named.name.text, imported: wholeModule, from })
    else if (named) for (const element of named.elements) found.push({ local: element.name.text, imported: (element.propertyName ?? element.name).text, from })
    for (const binding of found) {
      const problem = add(binding)
      if (problem) return { problem }
    }
  }
  return { bindings: [...bindings.values()] }
}

/** Bindings by the name the document uses for each. */
export function documentImports(bindings: readonly ImportedBinding[]): DocumentImports {
  return new Map(bindings.map((binding) => [binding.local, binding]))
}

/**
 * Where a document's import leads: a repository file for a path relative to the
 * document (a `.js` specifier names the `.ts` file it is built from), or the
 * specifier of a package.
 */
export function importedModule(document: string, from: string): { readonly file: string } | { readonly specifier: string } {
  if (!from.startsWith('.')) return { specifier: from }
  return { file: path.normalize(path.join(path.dirname(document), from)).replace(/\.js$/, '.ts') }
}
