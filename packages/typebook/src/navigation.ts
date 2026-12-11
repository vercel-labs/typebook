import type { ApiCatalog, CatalogModule } from './api-index.ts'
import { documentByFile, type GuideCatalog, type GuideDocument } from './guide-catalog.ts'
import { homeUrl, isPackageIndex, type DeclarationHomes } from './homes.ts'

/** One row of the Documentation tree. Branches without a page are group headings. */
export interface NavigationNode {
  readonly key: string
  readonly label: string
  readonly url: string | undefined
  /** Declaration names use code typography. */
  readonly code: boolean
  readonly children: readonly NavigationNode[]
}

export interface ApiCategories {
  /** Top-level groups in reading order; groups not listed follow in their original order. */
  readonly categoryOrder?: readonly string[]
  readonly modules?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>
  /** Module names or project-relative guide files. `*` places all unlisted entries. */
  readonly orders?: Readonly<Record<string, readonly string[]>>
  readonly omit?: readonly { readonly module: string; readonly name: string; readonly kind: string }[]
}

const uncategorized = 'None'

/**
 * Categories group modules; each module lists its introduction, its authored
 * groups, then the remaining exports. Project documents follow under their own
 * category. Authored orders can arrange these groups and mix modules with
 * guides. Every entry leads to its home: a supporting definition is reached
 * through the page that presents it, so it has no entry of its own outside the
 * package index, and an authored `@page` appears once in place of the
 * declarations it presents.
 */
export function documentationTree(
  index: ApiCatalog,
  guides: GuideCatalog,
  categories: ApiCategories,
  homes: DeclarationHomes,
): NavigationNode[] {
  const grouped = new Set<string>()
  for (const [module, groups] of Object.entries(categories.modules ?? {}))
    for (const names of Object.values(groups))
      for (const name of names) {
        const canonical = index.names[`${module}.${name}`]
        if (canonical) grouped.add(canonical)
      }

  const byCategory = new Map<string, CatalogModule[]>()
  for (const module of index.modules) {
    const category = module.category ?? uncategorized
    byCategory.set(category, [...(byCategory.get(category) ?? []), module])
  }
  for (const document of guides.documents) {
    const category = document.category ?? uncategorized
    if (!byCategory.has(category)) byCategory.set(category, [])
  }
  const tree: NavigationNode[] = []
  for (const [category, modules] of byCategory) {
    const order = categories.orders?.[category] ?? []
    const moduleNames = new Set(modules.map((module) => module.name))
    const subpathsByParent = new Map<string, CatalogModule[]>()
    const topModules: CatalogModule[] = []
    for (const module of modules) {
      const parentName = parentModuleName(module.name, moduleNames)
      if (parentName !== undefined) {
        subpathsByParent.set(parentName, [...(subpathsByParent.get(parentName) ?? []), module])
      } else {
        topModules.push(module)
      }
    }
    const buildModuleTree = (module: CatalogModule, parentKey: string, parentTitle?: string): NavigationNode => {
      const base = moduleNode(module, index, guides, categories, homes, grouped, parentKey, parentTitle)
      const subpaths = inAuthoredOrder(subpathsByParent.get(module.name) ?? [], (sub) => sub.name, order)
      if (!subpaths.length) return base
      return {
        ...base,
        children: [
          ...base.children,
          ...subpaths.map((sub) => buildModuleTree(sub, base.key, module.title)),
        ],
      }
    }
    const entries = topModules.map((module) => ({
      name: module.name,
      node: buildModuleTree(module, category),
    }))
    for (const document of guides.documents)
      if ((document.category ?? uncategorized) === category)
        entries.push({ name: document.file, node: guideNode(document, category) })
    const children = inAuthoredOrder(entries, (entry) => entry.name, order).map((entry) => entry.node)
    tree.push({ key: category, label: category, url: undefined, code: false, children })
  }
  return inAuthoredOrder(tree, (node) => node.key, categories.categoryOrder ?? [])
}

/** Longest slash-delimited prefix of `name` that also exists as a module in the same category. */
function parentModuleName(name: string, siblings: ReadonlySet<string>): string | undefined {
  let slash = name.lastIndexOf('/')
  while (slash > 0) {
    const candidate = name.slice(0, slash)
    if (siblings.has(candidate)) return candidate
    slash = candidate.lastIndexOf('/')
  }
  return undefined
}

/** Strips a redundant `"<Parent> · "` or `"<Parent>/"` prefix when nesting a subpath module under its parent. */
function nestedModuleLabel(title: string, parentTitle: string | undefined): string {
  if (!parentTitle) return title
  for (const sep of [' · ', ' / ', '/']) {
    const prefix = `${parentTitle}${sep}`
    if (title.startsWith(prefix) && title.length > prefix.length) return title.slice(prefix.length)
  }
  return title
}

/** Stable ties keep newly added and otherwise unlisted entries in their default order. */
function inAuthoredOrder<T>(entries: readonly T[], name: (entry: T) => string, order: readonly string[]): T[] {
  const rest = order.indexOf('*')
  const rank = (entry: T) => {
    const position = order.indexOf(name(entry))
    return position < 0 ? (rest < 0 ? order.length : rest) : position
  }
  return [...entries].sort((a, b) => rank(a) - rank(b))
}

function moduleNode(
  module: CatalogModule,
  index: ApiCatalog,
  guides: GuideCatalog,
  categories: ApiCategories,
  homes: DeclarationHomes,
  grouped: ReadonlySet<string>,
  parent: string,
  parentTitle?: string,
): NavigationNode {
  const key = `${parent}$${module.title}`
  const introduction = module.introduction ? documentByFile(guides, module.introduction) : undefined
  const documents = (guides.modules[module.name] ?? []).flatMap((file) => documentByFile(guides, file) ?? [])
  const authored = categories.modules?.[module.name] ?? {}
  const listed = new Set(Object.values(authored).flat())
  const showsSupporting = isPackageIndex(module)

  // An authored page appears once in the module, in place of the first declaration it presents.
  const pages = new Set<string>()
  const entries = (names: readonly string[], parent: string): NavigationNode[] => {
    const nodes: NavigationNode[] = []
    for (const name of names) {
      const qualified = index.names[`${module.name}.${name}`]
      if (qualified) {
        const group = homes.groups[qualified]
        if (group) {
          const page = homes.pages[group]
          if (page && !pages.has(group)) {
            pages.add(group)
            nodes.push({ key: `${parent}$${page.title}`, label: page.title, url: page.url, code: false, children: [] })
          }
          continue
        }
        const home = homes.homes[qualified]
        if (!home || (home.placement === 'supporting' && !showsSupporting)) continue
        nodes.push({ key: `${parent}$${name}`, label: name, url: homeUrl(home), code: true, children: [] })
        continue
      }
      // Authored categories also name the module's documents, by title.
      const document = documents.find((candidate) => candidate.title === name)
      if (document && document.file !== introduction?.file) nodes.push(guideNode(document, parent))
    }
    return nodes
  }

  const children: NavigationNode[] = []
  if (introduction) children.push(guideNode(introduction, key))
  for (const document of documents)
    if (document.file !== introduction?.file && !listed.has(document.title)) children.push(guideNode(document, key))
  for (const [group, names] of Object.entries(authored)) {
    const members = entries(names, `${key}$${group}`)
    if (members.length) children.push({ key: `${key}$${group}`, label: group, url: undefined, code: false, children: members })
  }
  const omitted = new Set(
    (categories.omit ?? []).filter((omit) => omit.module === module.name).map((omit) => omit.name),
  )
  const remaining = module.exports
    .map((entry) => entry.name)
    .filter((name) => {
      const canonical = index.names[`${module.name}.${name}`]
      return canonical !== undefined && !listed.has(name) && !grouped.has(canonical) && !omitted.has(name)
    })
  children.push(...entries(remaining, key))
  return { key, label: nestedModuleLabel(module.title, parentTitle), url: module.url, code: false, children }
}

function guideNode(document: GuideDocument, parent: string): NavigationNode {
  const key = `${parent}$${document.title}`
  return {
    key,
    label: document.navigationTitle ?? document.title,
    url: document.url,
    code: false,
    children: document.children.map((child) => guideNode(child, key)),
  }
}

/** The branch keys leading to a page, so its path can be open and marked current. */
export function pathTo(tree: readonly NavigationNode[], url: string): readonly string[] {
  for (const node of tree) {
    if (node.url === url) return [node.key]
    const below = pathTo(node.children, url)
    if (below.length) return [node.key, ...below]
  }
  return []
}
