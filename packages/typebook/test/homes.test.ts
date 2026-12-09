// Declaration homes on small catalogs. The cases are the original reader's
// `typedoc/supporting-types.test.ts` and `reference-pages.test.ts` fixtures,
// stated as the reference graph its TypeDoc conversion produced.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ApiCatalog, ApiDestination, ApiKind, CatalogModule, ReferenceGroup } from '../src/api-index.ts'
import type { GuideCatalog } from '../src/guide-catalog.ts'
import { declarationHomes, homeHref, type DeclarationHomes } from '../src/homes.ts'
import { documentationTree, type ApiCategories, type NavigationNode } from '../src/navigation.ts'
import type { DeclarationFacts, ReferenceRole, TypeReference } from '../src/references.ts'
import { pagePaths } from '../src/urls.ts'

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

interface Declared {
  readonly kind: ApiKind
  readonly file: string
  readonly uses?: readonly (readonly [target: string, role: ReferenceRole, options?: { derived?: boolean; factory?: boolean }])[]
}

interface Fixture {
  readonly modules: readonly {
    readonly name: string
    readonly category?: string
    readonly pages?: readonly ReferenceGroup[]
    /** Export names; each names `Module.name` unless `reexports` maps it to another canonical declaration. */
    readonly exports: readonly string[]
  }[]
  /** Canonical declarations by qualified name. */
  readonly declarations: Readonly<Record<string, Declared>>
  /** `Module.name` re-exports to canonical names, when they differ. */
  readonly reexports?: Readonly<Record<string, string>>
  readonly categories?: ApiCategories
  readonly aliases?: Readonly<Record<string, string>>
}

function homesOf(fixture: Fixture): { catalog: ApiCatalog; homes: DeclarationHomes } {
  const declarations: Record<string, ApiDestination> = {}
  const graph: Record<string, DeclarationFacts> = {}
  for (const [qualifiedName, declared] of Object.entries(fixture.declarations)) {
    const [module, name] = qualifiedName.split('.') as [string, string]
    declarations[qualifiedName] = {
      qualifiedName,
      module,
      name,
      kind: declared.kind,
      url: pagePaths.declaration(directories[declared.kind], module, name),
    }
    graph[qualifiedName] = {
      file: declared.file,
      summary: '',
      references: (declared.uses ?? []).map(
        ([target, role, options]): TypeReference => ({
          target,
          role,
          derived: options?.derived ?? false,
          factory: (options?.factory ?? false) && role === 'return',
        }),
      ),
    }
  }
  const names: Record<string, string> = {}
  const modules: CatalogModule[] = fixture.modules.map((module) => {
    for (const name of module.exports) names[`${module.name}.${name}`] = fixture.reexports?.[`${module.name}.${name}`] ?? `${module.name}.${name}`
    return {
      name: module.name,
      title: module.name,
      url: pagePaths.module(module.name),
      file: `api/${module.name}.ts`,
      category: module.category,
      prose: '',
      introduction: undefined,
      documents: [],
      pages: module.pages ?? [],
      exports: module.exports.map((name) => ({ name })),
    }
  })
  const catalog: ApiCatalog = { modules, declarations, names }
  return {
    catalog,
    homes: declarationHomes({ catalog, categories: fixture.categories ?? {}, graph: { declarations: graph }, aliases: fixture.aliases ?? {} }),
  }
}

function ownersOf(homes: DeclarationHomes): string[][] {
  return Object.entries(homes.owners)
    .map(([type, owner]) => [type.split('.')[1]!, owner.split('.')[1]!])
    .sort((a, b) => a[0]!.localeCompare(b[0]!))
}

test('supporting homes keep shared ties, cycles and categories apart, and chain to the outermost owner', () => {
  const { homes } = homesOf({
    modules: [
      {
        name: 'Session',
        exports: ['LocalOnly', 'Shared', 'CrossModule', 'Details', 'Packet', 'CycleA', 'CycleB', 'Unused', 'SeparateCategory', 'open', 'other'],
      },
      { name: 'Other', exports: ['consume'] },
    ],
    categories: {
      modules: {
        Session: {
          Opening: ['LocalOnly', 'Shared', 'CrossModule', 'Details', 'Packet', 'CycleA', 'CycleB', 'Unused', 'open', 'other'],
          Inspection: ['SeparateCategory'],
        },
      },
    },
    declarations: {
      'Session.LocalOnly': { kind: 'interface', file: 'Session.ts' },
      'Session.Shared': { kind: 'interface', file: 'Session.ts' },
      'Session.CrossModule': { kind: 'interface', file: 'Session.ts' },
      'Session.Details': { kind: 'interface', file: 'Session.ts' },
      'Session.Packet': { kind: 'interface', file: 'Session.ts', uses: [['Session.Details', 'property']] },
      'Session.CycleA': { kind: 'interface', file: 'Session.ts', uses: [['Session.CycleB', 'property']] },
      'Session.CycleB': { kind: 'interface', file: 'Session.ts', uses: [['Session.CycleA', 'property']] },
      'Session.Unused': { kind: 'interface', file: 'Session.ts' },
      'Session.SeparateCategory': { kind: 'interface', file: 'Session.ts' },
      'Session.open': {
        kind: 'function',
        file: 'Session.ts',
        uses: [
          ['Session.LocalOnly', 'parameter'],
          ['Session.Shared', 'parameter'],
          ['Session.CrossModule', 'parameter'],
          ['Session.SeparateCategory', 'parameter'],
          ['Session.Packet', 'return', { factory: true }],
        ],
      },
      'Session.other': { kind: 'function', file: 'Session.ts', uses: [['Session.Shared', 'parameter']] },
      'Other.consume': { kind: 'function', file: 'Other.ts', uses: [['Session.CrossModule', 'parameter']] },
    },
  })
  assert.deepEqual(ownersOf(homes), [
    ['CrossModule', 'open'],
    ['Details', 'Packet'],
    ['LocalOnly', 'open'],
    ['Packet', 'open'],
  ])
  const open = 'functions/Session.open.html'
  assert.deepEqual(homes.supporting['Session.open'], ['Session.LocalOnly', 'Session.CrossModule', 'Session.Packet', 'Session.Details'])
  assert.deepEqual(homes.homes['Session.Details'], { page: open, anchor: 'supporting-Details', placement: 'supporting' })
  assert.equal(homeHref(homes.homes['Session.LocalOnly']!, open), '#supporting-LocalOnly', 'a same-page home is an anchor')
  assert.equal(
    homeHref(homes.homes['Session.LocalOnly']!, 'functions/Session.other.html'),
    'Session.open.html#supporting-LocalOnly',
    'a home on another page keeps its anchor',
  )
  assert.equal(homes.homes['Session.Shared']?.placement, 'page', 'equally close users leave a shared type its own page')
  assert.equal(homes.homes['Session.CycleA']?.placement, 'page')
  assert.equal(homes.homes['Session.SeparateCategory']?.placement, 'page', 'ownership stays within a navigation group')
  assert.deepEqual(homes.redirects['interfaces/Session.LocalOnly.html'], {
    declaration: 'Session.LocalOnly',
    home: { page: open, anchor: 'supporting-LocalOnly', placement: 'supporting' },
  })
  assert.equal(homes.pages['interfaces/Session.LocalOnly.html'], undefined, 'a supporting type has no page of its own')
})

test('direct uses outrank derivations, factories share their result, and directory distance breaks a tie', () => {
  const { homes } = homesOf({
    modules: [
      {
        name: 'Session',
        exports: ['Acorn', 'start', 'startAgain', 'Branch', 'Leaf', 'Manifest', 'Receipt', 'Spore', 'Extension', 'Keys', 'Constraint'],
      },
    ],
    declarations: {
      'Session.Acorn': { kind: 'interface', file: 'src/near.ts' },
      'Session.Spore': { kind: 'interface', file: 'src/contracts.ts' },
      'Session.start': {
        kind: 'function',
        file: 'src/near.ts',
        uses: [
          ['Session.Acorn', 'parameter'],
          ['Session.Spore', 'parameter'],
          ['Session.Branch', 'return', { factory: true }],
        ],
      },
      'Session.startAgain': {
        kind: 'function',
        file: 'src/far.ts',
        uses: [
          ['Session.Acorn', 'parameter'],
          ['Session.Spore', 'parameter'],
          ['Session.Branch', 'return', { factory: true }],
        ],
      },
      'Session.Branch': {
        kind: 'interface',
        file: 'src/contracts.ts',
        uses: [
          ['Session.Leaf', 'property'],
          ['Session.Receipt', 'return'],
        ],
      },
      'Session.Leaf': {
        kind: 'type-alias',
        file: 'src/contracts.ts',
        uses: [
          ['Session.Acorn', 'property', { derived: true }],
          ['Session.Manifest', 'property'],
          ['Session.Receipt', 'property', { derived: true }],
        ],
      },
      'Session.Manifest': { kind: 'interface', file: 'src/contracts.ts' },
      'Session.Receipt': { kind: 'interface', file: 'src/contracts.ts' },
      'Session.Extension': { kind: 'type-alias', file: 'src/contracts.ts', uses: [['Session.Leaf', 'extension']] },
      'Session.Keys': { kind: 'type-alias', file: 'src/contracts.ts', uses: [['Session.Leaf', 'definition', { derived: true }]] },
      'Session.Constraint': { kind: 'type-alias', file: 'src/contracts.ts', uses: [['Session.Leaf', 'constraint']] },
    },
  })
  assert.deepEqual(ownersOf(homes), [
    ['Acorn', 'start'],
    ['Leaf', 'Branch'],
    ['Manifest', 'Leaf'],
    ['Receipt', 'Branch'],
  ])
  assert.equal(homes.homes['Session.Branch']?.placement, 'page', 'two factories return it: a shared boundary')
  assert.equal(homes.homes['Session.Spore']?.placement, 'page', 'its users are equally far away')
  assert.deepEqual(homes.supporting['Session.Branch'], ['Session.Leaf', 'Session.Manifest', 'Session.Receipt'])
  assert.equal(homes.homes['Session.Manifest']?.page, 'interfaces/Session.Branch.html', 'a nested owner passes it to the outermost page')
})

test('an equally close second direct user removes unique ownership, and links follow', () => {
  const declarations = (secondUser: boolean): Fixture['declarations'] => ({
    'Session.SessionOptions': { kind: 'interface', file: 'src/session/contracts.ts', uses: [['Session.ScriptedStep', 'property']] },
    'Session.SessionMetadata': {
      kind: 'interface',
      file: 'src/session/contracts.ts',
      uses: secondUser ? [['Session.ScriptedStep', 'property']] : [],
    },
    'Session.ScriptedStep': { kind: 'type-alias', file: 'src/session/contracts.ts' },
  })
  const fixture = (secondUser: boolean): Fixture => ({
    modules: [{ name: 'Session', exports: ['SessionOptions', 'SessionMetadata', 'ScriptedStep'] }],
    declarations: declarations(secondUser),
  })
  const before = homesOf(fixture(false)).homes
  assert.equal(homeHref(before.homes['Session.ScriptedStep']!, 'functions/Session.open.html'), '../interfaces/Session.SessionOptions.html#supporting-ScriptedStep')
  const after = homesOf(fixture(true)).homes
  assert.equal(after.homes['Session.ScriptedStep']?.placement, 'page')
  assert.equal(homeHref(after.homes['Session.ScriptedStep']!, 'functions/Session.open.html'), '../types/Session.ScriptedStep.html')
  assert.equal(after.redirects['types/Session.ScriptedStep.html'], undefined, 'its own page is a page again, not a redirect')
})

test('@page presents its declarations as sections; their supporting types and old URLs follow them', () => {
  const { catalog, homes } = homesOf({
    modules: [
      {
        name: 'Canvas',
        exports: ['State', 'Archive', 'ArchiveDetail', 'create', 'update', 'unrelated'],
        pages: [
          { title: 'Operations', exports: ['create', 'update'] },
          { title: 'Records', exports: ['Archive'] },
        ],
      },
    ],
    declarations: {
      'Canvas.State': { kind: 'interface', file: 'implementation.ts' },
      'Canvas.ArchiveDetail': { kind: 'interface', file: 'implementation.ts' },
      'Canvas.Archive': { kind: 'interface', file: 'implementation.ts', uses: [['Canvas.ArchiveDetail', 'property']] },
      'Canvas.create': { kind: 'function', file: 'implementation.ts', uses: [['Canvas.State', 'return', { factory: true }]] },
      'Canvas.update': { kind: 'function', file: 'implementation.ts', uses: [['Canvas.State', 'parameter']] },
      'Canvas.unrelated': { kind: 'function', file: 'implementation.ts' },
    },
    aliases: { 'types/Old.Archive.html': 'Canvas.Archive' },
  })
  const operations = 'modules/Canvas.Operations.html'
  assert.deepEqual(homes.pages[operations]?.declarations, ['Canvas.create', 'Canvas.update'])
  assert.deepEqual(homes.homes['Canvas.update'], { page: operations, anchor: 'update', placement: 'section' })
  assert.deepEqual(homes.redirects['functions/Canvas.update.html']?.home, homes.homes['Canvas.update'])
  assert.deepEqual(homes.homes['Canvas.ArchiveDetail'], {
    page: 'modules/Canvas.Records.html',
    anchor: 'supporting-ArchiveDetail',
    placement: 'supporting',
  })
  assert.deepEqual(homes.redirects['types/Old.Archive.html']?.home, homes.homes['Canvas.Archive'], 'an alias leads to the home')
  assert.equal(homes.homes['Canvas.State']?.placement, 'page', 'State is used by both sections, at equal distance')

  const guides: GuideCatalog = {
    home: { file: 'README.md', url: pagePaths.home, title: 'API reference', category: undefined, children: [] },
    documents: [],
    attached: [],
    onboarding: [],
    journeys: [],
    modules: {},
    pages: {},
  }
  const [category] = documentationTree(catalog, guides, {}, homes)
  const canvas = category?.children[0]
  const labels = (node: NavigationNode | undefined) => node?.children.map((child) => [child.label, child.url])
  assert.deepEqual(labels(canvas), [
    ['State', 'interfaces/Canvas.State.html'],
    ['Records', 'modules/Canvas.Records.html'],
    ['Operations', operations],
    ['unrelated', 'functions/Canvas.unrelated.html'],
  ], 'each @page appears once, where its first declaration was; a supporting type has no entry of its own')
})
