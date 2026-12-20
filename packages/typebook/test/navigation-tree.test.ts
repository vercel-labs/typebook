import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Reads } from '../src/answers.ts'
import { readConfiguration } from '../src/configuration.ts'
import { guideCatalog, type GuideCatalog } from '../src/guide-catalog.ts'
import { documentationTree, pathTo, type ApiCategories, type NavigationNode } from '../src/navigation.ts'
import { identifierBreaks, renderNavigation } from '../src/render/shell.ts'
import { navigationLabels } from '../src/search-catalog.ts'
import { SourceTree } from '../src/sources.ts'
import type { CatalogModule } from '../src/api-index.ts'

test('authored navigation orders mix guides and modules while keeping unlisted additions', () => {
  const module = (name: string, category: string): CatalogModule => ({
    name, title: name, category, file: `src/${name}.ts`, url: `modules/${name}.html`,
    prose: '', introduction: undefined, documents: [], pages: [], exports: [],
  })
  const guide = (name: string, category: string) => ({
    file: `docs/${name}.md`, title: name, category, url: `documents/${name}.html`, children: [],
  })
  const guides: GuideCatalog = {
    home: guide('home', 'None'),
    documents: [guide('start', 'Authoring'), guide('code', 'Authoring'), guide('config', 'Site setup'),
      guide('architecture', 'How it works'), guide('contribute', 'Contributing'), guide('new-guide', 'Authoring')],
    attached: [], onboarding: [], journeys: [], modules: {}, pages: {},
  }
  const tree = (categories: ApiCategories) => documentationTree(
    { modules: [module('answers', 'Implementation API'), module('reference', 'Authoring'), module('extra', 'Authoring')], declarations: {}, names: {} },
    guides, categories, { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
  )
  const authoring = (nodes: NavigationNode[]) => nodes.find((node) => node.key === 'Authoring')!.children.map((node) => node.label)
  const defaultTree = tree({})
  assert.deepEqual(authoring(defaultTree), ['reference', 'extra', 'start', 'code', 'new-guide'])
  assert.deepEqual(authoring(tree({ orders: { Authoring: ['extra'] } })), ['extra', 'reference', 'start', 'code', 'new-guide'], 'existing module orders keep their meaning')
  const arranged = tree({
    categoryOrder: ['Authoring', 'Site setup', 'How it works', 'Implementation API'],
    orders: { Authoring: ['docs/code.md', '*', 'reference'] },
  })
  assert.deepEqual(arranged.map((node) => node.label), ['Authoring', 'Site setup', 'How it works', 'Implementation API', 'Contributing'], 'unlisted categories remain reachable')
  assert.deepEqual(authoring(arranged), ['code', 'extra', 'start', 'new-guide', 'reference'], 'the wildcard preserves unlisted order and includes new guides')
  assert.deepEqual(pathTo(arranged, 'modules/reference.html'), pathTo(defaultTree, 'modules/reference.html'), 'reordering does not change navigation identity or destination')
  assert.deepEqual(authoring(tree({ orders: { Authoring: ['*', 'reference'] } })), ['extra', 'start', 'code', 'new-guide', 'reference'])
})

test('compact guide labels preserve full titles, destinations and navigation identity', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-guide-labels-'))
  try {
    mkdirSync(path.join(root, 'documentation'))
    writeFileSync(path.join(root, 'documentation/typebook.json'), '{}')
    writeFileSync(path.join(root, 'documentation/typedoc.json'), JSON.stringify({ projectDocuments: ['../guide.md'] }))
    writeFileSync(path.join(root, 'guide.md'), '---\ncategory: Authoring\nnavigationTitle: Code examples\nchildren:\n  Details: ./details.md\n---\n# Show code from your project\n')
    writeFileSync(path.join(root, 'details.md'), '---\nnavigationTitle: "  "\n---\n# Select a named region\n')
    const source = new SourceTree(root)
    const reads = new Reads()
    const catalog = guideCatalog(source, readConfiguration(source, reads), reads)
    const document = catalog.documents[0]!
    const navigation = (label: string | undefined) => documentationTree(
      { modules: [], declarations: {}, names: {} },
      { ...catalog, documents: [{ ...document, navigationTitle: label }] },
      {},
      { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
    )
    const tree = navigation(document.navigationTitle)
    assert.equal(document.title, 'Show code from your project')
    assert.equal(tree[0]!.children[0]!.label, 'Code examples')
    assert.equal(tree[0]!.children[0]!.children[0]!.label, 'Select a named region', 'blank labels fall back to the full title')
    assert.deepEqual(pathTo(tree, document.url), pathTo(navigation(undefined), document.url), 'changing a label preserves the stored navigation path')
    assert.ok(navigationLabels(tree).get(document.url)?.includes('Code examples'), 'search can find the short label too')
    assert.match(renderNavigation(tree, document.url, new Set(pathTo(tree, document.url))).text, /aria-current="page"><span>Code examples<\/span>/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a declaration name offers word boundaries without changing its text', () => {
  const broken = (name: string) => identifierBreaks(name).text
  assert.equal(broken('assertSdkCompactionDisabled'), 'assert<wbr>Sdk<wbr>Compaction<wbr>Disabled')
  assert.equal(broken('createPiAISDKStream'), 'create<wbr>Pi<wbr>AISDKStream', 'an acronym stays whole')
  assert.equal(broken('PiSession'), 'Pi<wbr>Session')
  assert.equal(broken('Session.openComposedSession'), 'Session.<wbr>open<wbr>Composed<wbr>Session')
  assert.equal(broken('MAX_LEVEL'), 'MAX_<wbr>LEVEL')
  assert.equal(broken('v2Options'), 'v2<wbr>Options')
  assert.equal(broken('z'), 'z')
  assert.equal(broken('a<b>'), 'a&lt;b&gt;', 'escaped as text')
  assert.equal(broken('assertSdkCompactionDisabled').replaceAll('<wbr>', ''), 'assertSdkCompactionDisabled')
})

test('the tree writes declaration names with their breaks, and other labels as written', () => {
  const node = (label: string, code: boolean, children: NavigationNode[] = [], url?: string): NavigationNode => ({ key: label, label, code, url, children })
  const tree = [node('Engine implementations', false, [node('Pi', false, [node('assertSdkCompactionDisabled', true, [], 'functions/Pi.assertSdkCompactionDisabled.html')], 'modules/Pi.html')])]
  const markup = renderNavigation(tree, 'functions/Pi.assertSdkCompactionDisabled.html', new Set(['Engine implementations', 'Pi'])).text
  assert.match(markup, /aria-current="page"><code>assert<wbr>Sdk<wbr>Compaction<wbr>Disabled<\/code><\/a>/)
  assert.match(markup, /<a href="\.\.\/modules\/Pi\.html"><span>Pi<\/span><\/a>/, 'a linked branch keeps its label')
  assert.match(markup, /<span>Engine implementations<\/span>/)
  assert.doesNotMatch(markup, /<summary[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/, 'navigation summaries never nest interactive links')
})

test('subpath modules nest under their parent package module in the same category and trim redundant prefixes', () => {
  const mod = (name: string, title: string, category: string): CatalogModule => ({
    name, title, category, file: `src/${name}.ts`, url: `modules/${name}.html`,
    prose: '', introduction: undefined, documents: [], pages: [], exports: [],
  })
  const emptyGuides: GuideCatalog = {
    home: { file: 'README.md', title: 'Home', category: 'None', url: 'index.html', children: [] },
    documents: [], attached: [], onboarding: [], journeys: [], modules: {}, pages: {},
  }
  const tree = documentationTree(
    {
      modules: [
        mod('layout', 'Layout', 'API'),
        mod('layout/more', 'Layout · More', 'API'),
        mod('layout/inline', 'Layout · Inline', 'API'),
        mod('interaction', 'Interaction', 'API'),
        mod('interaction/playwright', 'Interaction · Playwright', 'API'),
      ],
      declarations: {},
      names: {},
    },
    emptyGuides,
    { orders: { API: ['layout', 'layout/inline', 'layout/more', 'interaction'] } },
    { homes: {}, pages: {}, supporting: {}, owners: {}, groups: {}, redirects: {} },
  )
  const api = tree.find((node) => node.key === 'API')!
  assert.deepEqual(api.children.map((node) => node.label), ['Layout', 'Interaction'])
  assert.deepEqual(api.children[0]!.children.map((node) => node.label), ['Inline', 'More'])
  assert.deepEqual(api.children[1]!.children.map((node) => node.label), ['Playwright'])
  assert.deepEqual(pathTo(tree, 'modules/layout/more.html'), ['API', 'API$Layout', 'API$Layout$Layout · More'])
})
