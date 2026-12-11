import path from 'node:path/posix'
import type { ApiCatalog, CatalogModule } from './api-index.ts'
import type { ApiCategories } from './navigation.ts'
import type { ReferenceGraph, TypeReference } from './references.ts'
import { pagePaths, relativeUrl, slug, urlSegment } from './urls.ts'

/** Where a declaration's definition is presented. Every link to it goes here. */
export interface Home {
  readonly page: string
  /** The definition's anchor on that page; absent when the page is the declaration's own. */
  readonly anchor: string | undefined
  /**
   * `page`: its own page. `section`: one of the declarations an authored `@page`
   * groups. `supporting`: a supporting definition on the page of the declaration
   * that uses it.
   */
  readonly placement: 'page' | 'section' | 'supporting'
}

/** A page that presents declarations: one declaration's own page, or an authored group. */
export interface ReferencePage {
  readonly url: string
  readonly title: string
  readonly module: string
  readonly group: boolean
  /** The declarations it presents in order, each followed on the page by its supporting definitions. */
  readonly declarations: readonly string[]
}

export interface DeclarationHomes {
  readonly homes: Readonly<Record<string, Home>>
  readonly pages: Readonly<Record<string, ReferencePage>>
  /** For each presented declaration, the supporting definitions shown after it, outermost first. */
  readonly supporting: Readonly<Record<string, readonly string[]>>
  /** Each supporting declaration's direct owner. */
  readonly owners: Readonly<Record<string, string>>
  /** Grouped declaration to the URL of its `@page`. */
  readonly groups: Readonly<Record<string, string>>
  /** Old and alias URLs to the declaration they named and the home that replaced them. */
  readonly redirects: Readonly<Record<string, Redirect>>
}

export interface Redirect {
  /** The declaration the address named; absent when it named a module. */
  readonly declaration: string | undefined
  readonly home: Home
}

export interface HomeInputs {
  readonly catalog: ApiCatalog
  readonly categories: ApiCategories
  readonly graph: ReferenceGraph
  /** `referenceAliases`: published URLs that name a declaration, `Module.name`. */
  readonly aliases: Readonly<Record<string, string>>
}

const packageIndex = 'Package API'
const directUses: ReadonlySet<TypeReference['role']> = new Set(['parameter', 'return', 'property'])

/** The package export listing indexes the API; it is not a concept that owns records. */
export function isPackageIndex(module: CatalogModule): boolean {
  return module.category === packageIndex
}

/**
 * One home for every declaration, decided once so links, navigation, module
 * rows, outlines and redirects agree. The rules are the original reader's
 * (`typedoc/supporting-types.ts` and `reference-pages.ts`):
 *
 * - An `@page` export block presents its declarations as sections of one page.
 * - A type alias or interface is a supporting definition of the sibling in its
 *   navigation group that uses it directly as a parameter, return or property
 *   type, or by any use when none is direct. Of several such siblings, the one
 *   whose source file is uniquely closest by directory owns it.
 * - A type returned directly by more than one factory is a shared API boundary;
 *   a type that reaches its owner through its own references is mutually
 *   recursive with it. Neither is owned.
 * - An owner that is itself supporting passes its definitions on, so they are
 *   all shown on the page that presents the outermost owner.
 */
export function declarationHomes({ catalog, categories, graph, aliases }: HomeInputs): DeclarationHomes {
  const facts = graph.declarations
  const incoming = new Map<string, { readonly owner: string; readonly reference: TypeReference }[]>()
  const dependencies = new Map<string, Set<string>>()
  for (const [owner, declaration] of Object.entries(facts))
    for (const reference of declaration.references) {
      const uses = incoming.get(reference.target) ?? []
      uses.push({ owner, reference })
      incoming.set(reference.target, uses)
      const targets = dependencies.get(owner) ?? new Set<string>()
      targets.add(reference.target)
      dependencies.set(owner, targets)
    }
  const reaches = (from: string, target: string, visited: Set<string>): boolean => {
    if (from === target) return true
    if (visited.has(from)) return false
    visited.add(from)
    return [...(dependencies.get(from) ?? [])].some((next) => reaches(next, target, visited))
  }

  const owners = new Map<string, string>()
  for (const module of catalog.modules) {
    if (isPackageIndex(module)) continue
    for (const section of moduleSections(module, catalog, categories)) {
      const siblings = new Set(section)
      for (const type of siblings) {
        if (owners.has(type)) continue
        const kind = catalog.declarations[type]?.kind
        if (kind !== 'interface' && kind !== 'type-alias') continue
        const uses = incoming.get(type) ?? []
        const direct = uses.filter((use) => !use.reference.derived && directUses.has(use.reference.role))
        const factories = new Set(direct.filter((use) => use.reference.factory).map((use) => use.owner))
        if (factories.size > 1) continue
        const candidates = [...new Set((direct.length ? direct : uses).filter((use) => siblings.has(use.owner)).map((use) => use.owner))]
        if (!candidates.length) continue
        const file = facts[type]?.file
        const distances = candidates.map((owner) => ({ owner, distance: sourceDistance(file, facts[owner]?.file) }))
        const closest = Math.min(...distances.map((candidate) => candidate.distance))
        const preferred = distances.filter((candidate) => candidate.distance === closest)
        const owner = preferred[0]?.owner
        if (preferred.length !== 1 || !owner) continue
        if (reaches(type, owner, new Set())) continue
        owners.set(type, owner)
      }
    }
  }

  const groups = new Map<string, { readonly url: string; readonly title: string; readonly module: string; readonly declarations: string[] }>()
  const groupOf = new Map<string, string>()
  for (const module of catalog.modules)
    for (const group of module.pages) {
      const url = pagePaths.module(`${module.name}.${urlSegment(group.title)}`)
      const declarations: string[] = []
      for (const name of group.exports) {
        const qualified = catalog.names[`${module.name}.${name}`]
        if (!qualified || groupOf.has(qualified)) continue
        groupOf.set(qualified, url)
        declarations.push(qualified)
      }
      if (declarations.length) groups.set(url, { url, title: group.title, module: module.name, declarations })
    }

  const ownedBy = new Map<string, string[]>()
  for (const [type, owner] of owners) ownedBy.set(owner, [...(ownedBy.get(owner) ?? []), type])
  const supporting: Record<string, readonly string[]> = {}
  const collect = (owner: string, into: string[]) => {
    for (const type of ownedBy.get(owner) ?? []) {
      if (groupOf.has(type)) continue
      into.push(type)
      collect(type, into)
    }
  }

  const homes: Record<string, Home> = {}
  const pages: Record<string, ReferencePage> = {}
  const anchorsOn = new Map<string, Set<string>>()
  const claim = (page: string, preferred: string, fallback: string) => {
    const used = anchorsOn.get(page) ?? new Set<string>()
    anchorsOn.set(page, used)
    let anchor = used.has(preferred) ? fallback : preferred
    for (let count = 1; used.has(anchor); count++) anchor = `${fallback}-${count}`
    used.add(anchor)
    return anchor
  }
  const present = (name: string, page: string) => {
    const shown: string[] = []
    collect(name, shown)
    supporting[name] = shown
    for (const type of shown) {
      const destination = catalog.declarations[type]!
      homes[type] = {
        page,
        anchor: claim(page, `supporting-${destination.name}`, `supporting-${destination.module.replaceAll('/', '-')}-${destination.name}`),
        placement: 'supporting',
      }
    }
  }
  for (const group of groups.values()) {
    pages[group.url] = { url: group.url, title: group.title, module: group.module, group: true, declarations: group.declarations }
    for (const name of group.declarations) {
      const destination = catalog.declarations[name]!
      homes[name] = { page: group.url, anchor: claim(group.url, slug(destination.name), slug(`${destination.module}-${destination.name}`)), placement: 'section' }
    }
    for (const name of group.declarations) present(name, group.url)
  }
  for (const destination of Object.values(catalog.declarations)) {
    const name = destination.qualifiedName
    if (groupOf.has(name) || owners.has(name)) continue
    pages[destination.url] = { url: destination.url, title: destination.name, module: destination.module, group: false, declarations: [name] }
    homes[name] = { page: destination.url, anchor: undefined, placement: 'page' }
    present(name, destination.url)
  }
  // Every owner chain ends at a group section or a page, which presented its supporting
  // definitions above. A declaration left without a home would be a bug in that walk;
  // it still gets its own page rather than disappearing.
  for (const destination of Object.values(catalog.declarations)) {
    if (homes[destination.qualifiedName]) continue
    pages[destination.url] = { url: destination.url, title: destination.name, module: destination.module, group: false, declarations: [destination.qualifiedName] }
    homes[destination.qualifiedName] = { page: destination.url, anchor: undefined, placement: 'page' }
    supporting[destination.qualifiedName] = []
  }

  const redirects: Record<string, Redirect> = {}
  for (const destination of Object.values(catalog.declarations)) {
    const home = homes[destination.qualifiedName]
    if (home && home.placement !== 'page') redirects[destination.url] = { declaration: destination.qualifiedName, home }
  }
  for (const [url, reference] of Object.entries(aliases)) {
    if (pages[url] || redirects[url]) continue
    const module = catalog.modules.find((candidate) => candidate.name === reference)
    if (module) {
      if (module.url !== url) redirects[url] = { declaration: undefined, home: { page: module.url, anchor: undefined, placement: 'page' } }
      continue
    }
    const target = catalog.names[reference] ?? (catalog.declarations[reference] ? reference : undefined)
    const home = target && homes[target]
    if (target && home) redirects[url] = { declaration: target, home }
  }

  return {
    homes,
    pages,
    supporting,
    owners: Object.fromEntries(owners),
    groups: Object.fromEntries(groupOf),
    redirects,
  }
}

/**
 * The module's navigation groups, as canonical declaration names: each authored
 * category, then the exports no category lists. A module without categories is
 * one group, as TypeDoc presents it.
 */
export function moduleSections(module: CatalogModule, catalog: ApiCatalog, categories: ApiCategories): readonly (readonly string[])[] {
  const resolve = (name: string) => catalog.names[`${module.name}.${name}`]
  const authored = Object.values(categories.modules?.[module.name] ?? {})
  const omitted = (categories.omit ?? []).filter((omit) => omit.module === module.name).map((omit) => omit.name)
  const listed = new Set([...authored.flat(), ...omitted])
  const sections = authored.map((names) => names.flatMap((name) => resolve(name) ?? []))
  const remaining = module.exports.flatMap((entry) => (listed.has(entry.name) ? [] : (resolve(entry.name) ?? [])))
  if (remaining.length) sections.push(remaining)
  return sections.filter((section) => section.length)
}

/** Same file is closest; otherwise one more than the directories between them. */
function sourceDistance(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return Infinity
  if (a === b) return 0
  return 1 + path.relative(path.dirname(a), path.dirname(b)).split('/').filter(Boolean).length
}

/** A link from `from` to a home: same-page homes are anchors, so following them keeps the reader on the page. */
export function homeHref(home: Home, from: string): string {
  if (home.page === from) return home.anchor ? `#${home.anchor}` : relativeUrl(from, home.page)
  return relativeUrl(from, home.anchor ? `${home.page}#${home.anchor}` : home.page)
}

/** The site path of a home, with its anchor. */
export function homeUrl(home: Home): string {
  return home.anchor ? `${home.page}#${home.anchor}` : home.page
}
