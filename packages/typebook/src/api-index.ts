import path from 'node:path'
import { NodeFlags, getLeadingCommentRanges, getNameOfDeclaration, type Declaration, type Node, type SourceFile } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { SymbolFlags, type Symbol } from 'typescript/async'
import type { CompilerState } from './compiler.ts'
import { resolveHandle, resolveHandles } from './resolve-handles.ts'
import type { DocumentationConfiguration } from './configuration.ts'
import { moduleBinding } from './module-bindings.ts'
import { moduleComment } from './module-comment.ts'
import type { SymbolIconKind } from './shared/symbol-icon/definition.ts'
import type { SourceTree } from './sources.ts'
import { pagePaths } from './urls.ts'

export type ApiKind = Extract<
  SymbolIconKind,
  'function' | 'class' | 'interface' | 'type-alias' | 'enum' | 'variable' | 'constant' | 'namespace'
>

const directories: Record<ApiKind, string> = {
  function: 'functions',
  class: 'classes',
  interface: 'interfaces',
  'type-alias': 'types',
  enum: 'enums',
  variable: 'variables',
  constant: 'variables',
  namespace: 'modules',
}

/** Where a declaration's name is written. */
export interface DeclarationSite {
  readonly file: string
  readonly position: number
}

/** The public shape of the API: what navigation, guides and pages link to. */
export interface ApiCatalog {
  readonly modules: readonly CatalogModule[]
  readonly declarations: Readonly<Record<string, ApiDestination>>
  /** `Module.name` for every module export, mapped to its canonical qualified name. */
  readonly names: Readonly<Record<string, string>>
}

export interface CatalogModule {
  readonly name: string
  readonly title: string
  readonly url: string
  readonly file: string
  readonly category: string | undefined
  /** The module's own prose, from its `@packageDocumentation` comment. */
  readonly prose: string
  readonly introduction: string | undefined
  /** Documents the module attaches with `@document`. */
  readonly documents: readonly string[]
  /** `@page` groups: named export blocks presented together on one page. */
  readonly pages: readonly ReferenceGroup[]
  readonly exports: readonly { readonly name: string }[]
}

export interface ReferenceGroup {
  readonly title: string
  /** Export names, in the order the block lists them. */
  readonly exports: readonly string[]
}

/** A declaration's page. */
export interface ApiDestination {
  readonly qualifiedName: string
  readonly module: string
  readonly name: string
  readonly kind: ApiKind
  readonly url: string
}

/**
 * The catalog keeps only what readers navigate by. Compiler identities and
 * positions shift with every edit to a file; the catalog changes only when the
 * API's names, kinds or pages do, so its consumers stay valid across other edits.
 */
export function apiCatalog(index: ApiIndex): ApiCatalog {
  return {
    modules: index.modules.map(({ name, title, url, file, category, prose, introduction, documents, pages, exports }) => ({
      name,
      title,
      url,
      file,
      category,
      prose,
      introduction,
      documents,
      pages,
      exports: exports.map((entry) => ({ name: entry.name })),
    })),
    declarations: Object.fromEntries(
      Object.entries(index.declarations).map(([key, { qualifiedName, module, name, kind, url }]) => [
        key,
        { qualifiedName, module, name, kind, url },
      ]),
    ),
    names: index.names,
  }
}

export interface ModuleExport {
  readonly name: string
  readonly kind: ApiKind
  /** Re-exported by name rather than through `export *`; canonical pages prefer direct exports. */
  readonly alias: boolean
  /** The compiler's identity for the declaration, within one source state. */
  readonly declaration: string
  readonly site: DeclarationSite
  /** The name the declaration binds at the top level of `site.file`, when it is declared there (`moduleBinding`). */
  readonly binding: string | undefined
}

export interface ApiModule extends Omit<CatalogModule, 'exports'> {
  readonly exports: readonly ModuleExport[]
}

export interface ApiDeclaration extends ApiDestination {
  readonly declaration: string
  readonly site: DeclarationSite
  readonly binding: string | undefined
}

/** Every documented export, the one page that owns each declaration, and where it is written. */
export interface ApiIndex extends ApiCatalog {
  readonly modules: readonly ApiModule[]
  readonly declarations: Readonly<Record<string, ApiDeclaration>>
  /** Compiler declaration identity to canonical qualified name. */
  readonly owners: Readonly<Record<string, string>>
}

/** A declaration's identity in one source state: its file and node index. */
export function declarationIdentity(symbol: Symbol): string | undefined {
  const handle = symbol.valueDeclaration ?? symbol.declarations[0]
  return handle && `${handle.path}#${handle.index}`
}

/**
 * The published declaration a symbol names, for symbols of the API's own
 * project in the state `index` was computed from: its canonical qualified name.
 */
export function publishedBy(index: ApiIndex): (symbol: Symbol) => string | undefined {
  return (symbol) => {
    const identity = declarationIdentity(symbol)
    return identity === undefined ? undefined : index.owners[identity]
  }
}

export async function apiIndex(
  state: CompilerState,
  tree: SourceTree,
  configuration: DocumentationConfiguration,
): Promise<ApiIndex> {
  const modules = await Promise.all(configuration.entries.map((entry) => apiModule(state, tree, entry)))
  const candidates = new Map<string, { module: ApiModule; entry: ModuleExport }[]>()
  for (const module of modules)
    for (const entry of module.exports) {
      const list = candidates.get(entry.declaration) ?? []
      list.push({ module, entry })
      candidates.set(entry.declaration, list)
    }

  const declarations: Record<string, ApiDeclaration> = {}
  const owners: Record<string, string> = {}
  for (const [identity, list] of candidates) {
    // Prefer an `export *` owner over a named re-export, then entry order.
    const owner = list.find((candidate) => !candidate.entry.alias) ?? list[0]!
    const qualifiedName = `${owner.module.name}.${owner.entry.name}`
    declarations[qualifiedName] = {
      qualifiedName,
      module: owner.module.name,
      name: owner.entry.name,
      kind: owner.entry.kind,
      url: pagePaths.declaration(directories[owner.entry.kind], owner.module.name, owner.entry.name),
      declaration: identity,
      site: owner.entry.site,
      binding: owner.entry.binding,
    }
    owners[identity] = qualifiedName
  }
  const names: Record<string, string> = {}
  for (const module of modules)
    for (const entry of module.exports) names[`${module.name}.${entry.name}`] = owners[entry.declaration]!
  return { modules, declarations, names, owners }
}

async function apiModule(
  state: CompilerState,
  tree: SourceTree,
  entry: DocumentationConfiguration['entries'][number],
): Promise<ApiModule> {
  const file = path.join(tree.root, entry.file)
  const symbol = await state.checker.getSymbolOfSourceFile(file)
  if (!symbol) throw new Error(`API entry point is not a module: ${entry.file}`)
  const [exported, source] = await Promise.all([state.checker.getExportsOfModule(symbol), state.program.getSourceFile(file)])
  const exports = await Promise.all(exported.map((candidate) => moduleExport(state, tree, candidate)))
  const comment = moduleComment(entry.file, tree.text(entry.file))
  return {
    name: entry.module,
    title: comment.title ?? entry.title ?? entry.module,
    file: entry.file,
    url: pagePaths.module(entry.module),
    category: comment.category,
    prose: comment.prose,
    introduction: comment.introduction,
    documents: comment.documents,
    pages: source ? referenceGroups(source) : [],
    exports: exports.filter((value) => value !== undefined),
  }
}

/**
 * `/** @page Title *\/` on an explicit named export block presents those exports
 * together on one page, as in the original reader's `reference-pages.ts`. The
 * comment is the JSDoc immediately before the block.
 */
function referenceGroups(source: SourceFile): readonly ReferenceGroup[] {
  const groups = new Map<string, string[]>()
  for (const statement of source.statements) {
    if (!is.isExportDeclaration(statement) || !statement.exportClause || !is.isNamedExports(statement.exportClause)) continue
    const comment = (getLeadingCommentRanges(source.text, statement.pos) ?? [])
      .map((range) => source.text.slice(range.pos, range.end))
      .filter((text) => text.startsWith('/**'))
      .at(-1)
    const title = comment && /@page[ \t]+([^\r\n*]+)/.exec(comment)?.[1]?.trim()
    if (!title) continue
    const names = groups.get(title) ?? []
    for (const element of statement.exportClause.elements) if (!names.includes(element.name.text)) names.push(element.name.text)
    groups.set(title, names)
  }
  return [...groups].map(([title, exports]) => ({ title, exports }))
}

async function moduleExport(state: CompilerState, tree: SourceTree, exported: Symbol): Promise<ModuleExport | undefined> {
  const alias = Boolean(exported.flags & SymbolFlags.Alias)
  const target = alias ? await state.checker.getAliasedSymbol(exported) : exported
  const identity = declarationIdentity(target)
  const handle = target.valueDeclaration ?? target.declarations[0]
  if (!identity || !handle) return undefined
  const declaration = await resolveHandle(state.project, handle)
  if (!declaration) return undefined
  const kind = apiKind(target.flags, declaration, alias && target.flags & SymbolFlags.Class ? await typeOnly(state, exported) : false)
  if (!kind) return undefined
  const source = declaration.getSourceFile()
  const name: Node = getNameOfDeclaration(declaration as Declaration) ?? declaration
  return {
    name: exported.name,
    kind,
    alias,
    declaration: identity,
    site: { file: tree.relative(source.fileName), position: name.getStart(source) },
    binding: moduleBinding(declaration),
  }
}

function apiKind(flags: SymbolFlags, declaration: Node, typeOnly: boolean): ApiKind | undefined {
  if (flags & SymbolFlags.Function) return 'function'
  if (flags & SymbolFlags.Class) return typeOnly ? 'interface' : 'class'
  if (flags & SymbolFlags.Enum) return 'enum'
  if (flags & SymbolFlags.Variable) {
    const list = is.isVariableDeclaration(declaration) ? declaration.parent : undefined
    return list && is.isVariableDeclarationList(list) && list.flags & NodeFlags.Const ? 'constant' : 'variable'
  }
  if (flags & SymbolFlags.Interface) return 'interface'
  if (flags & SymbolFlags.TypeAlias) return 'type-alias'
  if (flags & (SymbolFlags.ValueModule | SymbolFlags.NamespaceModule)) return 'namespace'
  return undefined
}

/** A class exported only as a type is documented as the interface its consumers see. */
async function typeOnly(state: CompilerState, exported: Symbol): Promise<boolean> {
  const specifiers = await resolveHandles(state.project, exported.declarations)
  return specifiers.some(
    (node) =>
      node !== undefined &&
      is.isExportSpecifier(node) &&
      (node.isTypeOnly || (is.isExportDeclaration(node.parent.parent) && node.parent.parent.isTypeOnly)),
  )
}
