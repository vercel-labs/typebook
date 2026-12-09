// Getting started's journeys: each page belongs to one, which scopes its chapter list
// and its Previous and Continue links; a project that declares none reads as before.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { parseFragment } from 'parse5'
import { all, attribute, hasClass, text as readText } from './support/rendered-pages.ts'
import { links as linkedAddresses } from '../src/build.ts'
import { chapterCatalog, onboardingJourneys } from '../src/configuration.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { renderChapters, type ChapterListJourney } from '../src/render/shell.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

const pages = [
  { id: 'index', title: 'Start here', step: 'The journey' },
  { id: 'run', title: 'Run the app', step: '01' },
  { id: 'files', title: 'Inside the files', step: 'Reference', navigation: false },
  { id: 'plugin', title: 'Start here', step: 'The journey' },
  { id: 'habit', title: 'Write a habit', step: '01' },
  { id: 'example', title: 'A worked example', step: 'Worked example', navigation: false },
]
const journeys = [
  { id: 'app', title: 'Build an app', pages: ['index', 'run', 'files'] },
  { id: 'plugin', title: 'Build a plugin', pages: ['plugin', 'habit', 'example'] },
]

test('a project that declares no journeys has one, holding every page in order', () => {
  assert.deepEqual(onboardingJourneys({ pages }, 'onboarding.json'), [
    { id: 'getting-started', title: 'Getting started', pages: ['index', 'run', 'files', 'plugin', 'habit', 'example'] },
  ])
})

test('every page belongs to exactly one declared journey', () => {
  assert.deepEqual(onboardingJourneys({ pages, journeys }, 'onboarding.json'), journeys)
  const declared = (...changed: typeof journeys) => () => onboardingJourneys({ pages, journeys: changed }, 'onboarding.json')
  const [app, plugin] = journeys as [(typeof journeys)[number], (typeof journeys)[number]]
  assert.throws(declared(app), /onboarding\.json: plugin, habit, example are in no journey/)
  assert.throws(declared(app, { ...plugin, pages: [...plugin.pages, 'run'] }), /page run is in journeys app and plugin/)
  assert.throws(declared(app, { ...plugin, pages: [...plugin.pages, 'absent'] }), /journey plugin names absent, which is not a page/)
  assert.throws(declared(app, { ...plugin, id: 'app' }), /journey app is declared twice/)
  assert.throws(declared(app, plugin, { id: 'empty', title: 'Empty', pages: [] }), /journey empty has no pages/)
  assert.throws(declared(app, { ...plugin, title: '' }), /each journey needs an id and a title/)
})

const chapter = (id: string, title: string, step: string, navigation = true) => ({ url: `getting-started/${id}.html`, title, page: { step, navigation } })
const app: ChapterListJourney = {
  id: 'app',
  title: 'Build an app',
  chapters: [chapter('index', 'Start here', 'The journey'), chapter('run', 'Run the app', '01'), chapter('files', 'Inside the files', 'Reference', false)],
}
const plugin: ChapterListJourney = {
  id: 'plugin',
  title: 'Build a plugin',
  chapters: [chapter('plugin', 'Start here', 'The journey'), chapter('habit', 'Write a habit', '01'), chapter('example', 'A worked example', 'Worked example', false)],
}
const links = (markup: string) => all(parseFragment(markup), node => node.tagName === 'a').map(link => {
  const step = all(link, node => hasClass(node, 'step'))[0]
  const stepText = step ? readText(step) : undefined
  return [attribute(link, 'href'), stepText, readText(link).slice(stepText?.length ?? 0)]
})

test('one journey lists its chapters as before, with no picker', () => {
  const { text } = renderChapters([app], app, 'getting-started/run.html')
  assert.match(text, /^<nav class="chapter-list" aria-label="Getting started">/)
  assert.deepEqual(links(text), [['index.html', 'The journey', 'Start here'], ['run.html', '01', 'Run the app']])
  assert.match(text, /<a href="run.html" aria-current="page">/)
  assert.match(text, /<div class="reader-settings">/)
  assert.doesNotMatch(text, /journey-picker|data-journey/)
})

test('several journeys: the current one heads its own chapters and opens the others', () => {
  const { text } = renderChapters([app, plugin], plugin, 'getting-started/habit.html')
  const [picker, list] = text.split('<nav class="chapter-list"') as [string, string]
  assert.match(picker, /^<div class="journey-picker"><button class="journey-trigger" type="button" popovertarget="journey-menu" aria-label="Journey: Build a plugin">/)
  assert.match(picker, /<ul id="journey-menu" class="journey-menu" popover="auto" aria-label="Journeys">/)
  // Each journey leads to its first page; the current one is marked.
  assert.deepEqual(links(picker), [['index.html', undefined, 'Build an app'], ['plugin.html', undefined, 'Build a plugin']])
  assert.match(picker, /<a href="plugin.html" data-journey="plugin" aria-current="true">/)
  assert.match(list, /^ aria-label="Build a plugin" data-journey="plugin">/)
  assert.deepEqual(links(list), [['plugin.html', 'The journey', 'Start here'], ['habit.html', '01', 'Write a habit']])
})

test('a page chapters link to appears in its own journey while it is open', () => {
  const { text } = renderChapters([app, plugin], plugin, 'getting-started/example.html')
  const list = text.slice(text.indexOf('<nav class="chapter-list"'))
  assert.deepEqual(links(list).map(([, , title]) => title), ['Start here', 'Write a habit', 'A worked example'])
  assert.match(list, /<a href="example.html" aria-current="page"><span class="step">Worked example<\/span>/)
})

let base: string
let highlighter: CodeHighlighter
const sites: DocumentationSite[] = []

before(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'typebook-journeys-'))
  highlighter = await CodeHighlighter.create()
})
after(async () => {
  for (const site of sites) await site.close()
  rmSync(base, { recursive: true, force: true })
})

test('a journey can declare its own chapters, numbered in reading order', () => {
  const catalog = chapterCatalog({
    journeys: [
      { id: 'use', title: 'Use the library', chapters: ['index', 'tone', { id: 'faq', title: 'Questions', navigation: false }] },
      { id: 'contribute', title: 'Contribute', chapters: [{ id: 'contribute/index', step: 'Overview' }, 'contribute/setup', { id: 'contribute/tests', step: '05' }, 'contribute/review'] },
    ],
  }, 'chapters.json')
  assert.deepEqual(catalog.journeys, [
    { id: 'use', title: 'Use the library', pages: ['index', 'tone', 'faq'] },
    { id: 'contribute', title: 'Contribute', pages: ['contribute/index', 'contribute/setup', 'contribute/tests', 'contribute/review'] },
  ])
  // Each journey counts from 01. A word takes no number; a stated number is where the count goes on from.
  assert.deepEqual(catalog.pages.map((page) => [page.id, page.step]), [
    ['index', '01'], ['tone', '02'], ['faq', undefined],
    ['contribute/index', 'Overview'], ['contribute/setup', '01'], ['contribute/tests', '05'], ['contribute/review', '06'],
  ])
  // A stated first step is not repeated by the chapter after it.
  assert.deepEqual(chapterCatalog({ journeys: [{ id: 'a', title: 'A', chapters: [{ id: 'one', step: '01' }, 'two', { id: 'three', step: '1' }, 'four'] }] }, 'chapters.json').pages.map((page) => page.step), ['01', '02', '1', '2'])
})

test('both forms can share a catalog, under the one rule that a chapter is in exactly one journey', () => {
  const mixed = { pages: [{ id: 'index', title: 'Start here' }], journeys: [{ id: 'app', title: 'App', pages: ['index'] }, { id: 'plugin', title: 'Plugin', chapters: ['plugin/index'] }] }
  assert.deepEqual(chapterCatalog(mixed, 'chapters.json').journeys.map((journey) => journey.pages), [['index'], ['plugin/index']])
  const declared = (...journeys: object[]) => () => chapterCatalog({ journeys } as never, 'chapters.json')
  assert.throws(declared({ id: 'a', title: 'A', chapters: ['one'] }, { id: 'b', title: 'B', chapters: ['one'] }), /chapters\.json: chapter one is declared twice/)
  assert.throws(declared({ id: 'a', title: 'A', chapters: ['one'], pages: ['one'] }), /journey a lists both pages and chapters/)
  assert.throws(declared({ id: 'a', title: 'A', chapters: [] }), /journey a has no pages/)
  for (const id of ['../outside', '/absolute', 'tests.md', 'a//b', ''])
    assert.throws(declared({ id: 'a', title: 'A', chapters: [id] }), /a chapter's id is its Markdown file's path without \.md/, id)
  assert.throws(() => chapterCatalog({ pages: [{ id: 'index' }], journeys: [{ id: 'a', title: 'A', chapters: ['index'] }] }, 'chapters.json'), /chapter index is declared twice/)
})

function project(name: string, onboarding: object): DocumentationSite {
  const root = path.join(base, name)
  mkdirSync(root)
  execFileSync('git', ['init', '-q', root])
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  put('documentation/typebook.json', JSON.stringify({ name: 'Journeys', onboarding: 'onboarding.json', documentationRoots: [{ path: 'documentation/onboarding', section: 'getting-started' }] }))
  put('documentation/typedoc.json', JSON.stringify({ readme: '../README.md', entryPoints: [] }))
  put('documentation/onboarding.json', JSON.stringify(onboarding))
  put('README.md', '# Journeys\n')
  for (const page of pages) put(`documentation/onboarding/${page.id}.md`, `# ${page.title}\n\nSee [the example](example.md).\n`)
  const site = new DocumentationSite(new SourceTree(root), highlighter)
  sites.push(site)
  return site
}

async function place(site: DocumentationSite, id: string) {
  const answer = (await site.page(`getting-started/${id}.html`)).value
  assert.ok(answer?.kind === 'page', `${id} has a page`)
  const way = (rel: string) => {
    const link = all(parseFragment(answer.main), node => node.tagName === 'a' && attribute(node, 'rel') === rel)[0]
    if (!link) return undefined
    const label = all(link, node => node.tagName === 'small')[0]!
    return [attribute(link, 'href'), readText(label), link.childNodes.filter(node => node !== label).map(readText).join('')]
  }
  return { previous: way('prev'), next: way('next'), main: answer.main, navigation: answer.navigation }
}

test('Previous and Continue stay within the page’s journey', async () => {
  const site = project('several', { pages, journeys })
  // The last chapter of one journey returns to the API reference instead of entering the next.
  const runPlace = await place(site, 'run')
  assert.deepEqual(runPlace.next, ['../index.html', 'Return →', 'API reference'])
  assert.match(runPlace.main, /^<p class="chapter-eyebrow">.*<axiomatic-layout><nav class="chapter-nav" aria-label="Chapter navigation" data-axm="Switcher" data-axm-allocation="equal" data-axm-attachment="distinct">.*data-axm="Stack" data-axm-attachment="tight" data-axm-enclosure="card".*<\/nav><\/axiomatic-layout>$/s)
  const entry = await place(site, 'plugin')
  assert.equal(entry.previous, undefined, 'a journey’s first page follows nothing')
  assert.doesNotMatch(entry.main, /axiomatic-layout|<span><\/span>/)
  assert.deepEqual(entry.next, ['habit.html', 'Continue →', 'Write a habit'])
  assert.deepEqual((await place(site, 'habit')).previous, ['plugin.html', '← Previous', 'Start here'])
  assert.match(entry.navigation, /<nav class="chapter-list" aria-label="Build a plugin" data-journey="plugin">/)
  assert.doesNotMatch(entry.navigation, /Run the app/)
  // A page the chapters link to keeps its journey's list, and is no step in its sequence.
  const example = await place(site, 'example')
  assert.match(example.navigation, /data-journey="plugin"/)
  assert.equal(example.previous, undefined)
  assert.deepEqual(example.next, ['../index.html', 'Return →', 'API reference'])
  // An address under Getting started with no page shows the first journey.
  const absent = (await site.page('getting-started/absent.html')).value
  assert.ok(absent?.kind === 'page' && !absent.found)
  assert.match(absent.navigation, /data-journey="app"/)
})

test('a build reaches every journey: each is an ordinary link on every Getting started page', async () => {
  const site = project('reached', { pages, journeys })
  // The build follows a page's links from Getting started's entry (build.ts), and only links.
  const entry = 'getting-started/index.html'
  assert.ok(linkedAddresses(entry, (await place(site, 'index')).navigation).includes('getting-started/plugin.html'))
  assert.ok(linkedAddresses('getting-started/habit.html', (await place(site, 'habit')).navigation).includes(entry))
})

test('without declared journeys the sequence runs through every chapter', async () => {
  const site = project('one', { pages })
  assert.deepEqual((await place(site, 'run')).next, ['plugin.html', 'Continue →', 'Start here'])
  assert.deepEqual((await place(site, 'plugin')).previous, ['run.html', '← Previous', 'Run the app'])
  assert.doesNotMatch((await place(site, 'plugin')).navigation, /journey-picker|data-journey/)
})


test('a chapter loads its API catalog for imported inline names without link directives', async () => {
  const site = project('imported-names', { pages, journeys })
  const root = path.join(base, 'imported-names')
  writeFileSync(path.join(root, 'documentation/tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['api.ts'] }))
  writeFileSync(path.join(root, 'documentation/api.ts'), 'export function defineInstruction(text: string): string { return text }\n')
  writeFileSync(path.join(root, 'documentation/typedoc.json'), JSON.stringify({ tsconfig: './tsconfig.json', readme: '../README.md', entryPoints: ['./api.ts'] }))
  writeFileSync(path.join(root, 'documentation/onboarding/habit.md'), "---\nimports: |\n  import { defineInstruction } from '../api.ts'\n---\n# Write a habit\n\nUse `defineInstruction`.\n")
  const answer = (await site.page('getting-started/habit.html')).value
  assert.ok(answer?.kind === 'page')
  assert.match(answer.main, /href="..\/functions\/api.defineInstruction.html"/)
  assert.doesNotMatch(answer.main, /data-destination="unresolved"/)
})

test('journey chapters in directories: titles from their headings, links and the way on within the journey', async () => {
  const site = project('nested', {
    journeys: [
      { id: 'app', title: 'Build an app', chapters: ['index', 'run'] },
      { id: 'plugin', title: 'Build a plugin', chapters: ['plugin/index', { id: 'plugin/habit', title: 'Habits' }] },
    ],
  })
  const root = path.join(base, 'nested')
  mkdirSync(path.join(root, 'documentation/onboarding/plugin'))
  writeFileSync(path.join(root, 'documentation/onboarding/plugin/index.md'), '---\ntopic: plugins\n---\n# Start a plugin\n\nThen [write a habit](habit.md), or go back to [the app](../run.md).\n')
  writeFileSync(path.join(root, 'documentation/onboarding/plugin/habit.md'), '# Write a habit that lasts\n')
  // A direct link to a nested chapter selects its journey; its title is its heading.
  const entry = await place(site, 'plugin/index')
  assert.match(entry.navigation, /<nav class="chapter-list" aria-label="Build a plugin" data-journey="plugin">/)
  assert.deepEqual(links(entry.navigation).filter(([, step]) => step), [['index.html', '01', 'Start a plugin'], ['habit.html', '02', 'Habits']])
  assert.match(entry.navigation, /<a href="..\/index.html" data-journey="app">/)
  assert.equal(entry.previous, undefined)
  assert.deepEqual(entry.next, ['habit.html', 'Continue →', 'Habits'])
  assert.deepEqual((await place(site, 'plugin/habit')).previous, ['index.html', '← Previous', 'Start a plugin'])
  assert.deepEqual((await place(site, 'plugin/habit')).next, ['../../index.html', 'Return →', 'API reference'])
  const page = (await site.page('getting-started/plugin/index.html')).value
  assert.ok(page?.kind === 'page')
  assert.match(page.main, /<a href="habit.html" data-destination="guide">write a habit<\/a>/)
  assert.match(page.main, /<a href="..\/run.html" data-destination="guide">the app<\/a>/)
  // The other journey is unchanged by the directory: its chapters keep their addresses.
  assert.deepEqual((await place(site, 'index')).next, ['run.html', 'Continue →', 'Run the app'])
  assert.match((await place(site, 'index')).navigation, /<a href="plugin\/index.html" data-journey="plugin">/)

  // Renaming a chapter's heading renames it in navigation.
  writeFileSync(path.join(root, 'documentation/onboarding/plugin/index.md'), '# Begin a plugin\n')
  site.tree.refresh(['documentation/onboarding/plugin/index.md'])
  assert.ok(links((await place(site, 'plugin/habit')).navigation).some(([, , title]) => title === 'Begin a plugin'))
})

test('a generated chapter states its title; an authored one without a heading is listed by its id', async () => {
  await assert.rejects(project('generated', { journeys: [{ id: 'a', title: 'A', chapters: [{ id: 'made', generator: 'made.ts' }] }] }).page('getting-started/made.html'), /generated chapter made needs a title/)
  const site = project('untitled', { journeys: [{ id: 'a', title: 'A', chapters: ['index', 'notes'] }] })
  writeFileSync(path.join(base, 'untitled/documentation/onboarding/notes.md'), 'No heading yet.\n')
  assert.ok(links((await place(site, 'index')).navigation).some(([, step, title]) => step === '02' && title === 'notes'))
})

test('the Greetings example: two journeys, one in a directory, every chapter reachable with its links resolved', async () => {
  const root = path.join(base, 'greetings')
  cpSync(path.resolve(import.meta.dirname, '../../../examples/journeys'), root, { recursive: true })
  execFileSync('git', ['init', '-q', root])
  const site = new DocumentationSite(new SourceTree(root), highlighter)
  sites.push(site)
  const chapters = [
    ['index', 'use', '01', 'Send a greeting'],
    ['tone', 'use', '02', 'Choose a tone'],
    ['contribute/index', 'contribute', '01', 'Set up the repository'],
    ['contribute/tests', 'contribute', '02', 'Run the tests'],
  ] as const
  for (const [id, journey, step, title] of chapters) {
    const answer = (await site.page(`getting-started/${id}.html`)).value
    assert.ok(answer?.kind === 'page' && answer.found, id)
    assert.match(answer.navigation, new RegExp(`<nav class="chapter-list" aria-label="[^"]+" data-journey="${journey}">`), id)
    const current = all(parseFragment(answer.navigation), node => node.tagName === 'a' && attribute(node, 'aria-current') === 'page')[0]
    assert.ok(current, id)
    assert.equal(readText(current), step + title, id)
    assert.doesNotMatch(answer.main, /data-destination="unresolved"/, id)
  }
  assert.deepEqual((await place(site, 'tone')).next, ['../index.html', 'Return →', 'API reference'])
  assert.deepEqual((await place(site, 'contribute/tests')).previous, ['index.html', '← Previous', 'Set up the repository'])
})
