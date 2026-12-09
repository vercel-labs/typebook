import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  PublishedSymbol,
  PublishedGuide,
  PublishedFile,
} from './catalog.ts'
import { DocumentationRelationships } from './relationships.ts'
import {
  documentationLinks,
  documentationDestinations,
} from './related-documentation.ts'

const owner: PublishedSymbol = {
  id: 'symbol:Guidance',
  kind: 'symbol',
  title: 'Guidance',
  name: 'Guidance',
  qualifiedName: 'Guidance',
  owner: null,
  summary: 'Guidance contracts',
  text: 'Prose stays in the index',
  source: null,
  destination: { kind: 'api', label: 'Guidance', url: 'modules/Guidance.html' },
}
const symbol: PublishedSymbol = {
  ...owner,
  id: 'symbol:Guidance.SkillSource',
  title: 'SkillSource',
  name: 'SkillSource',
  qualifiedName: 'Guidance.SkillSource',
  owner: 'Guidance',
  destination: {
    kind: 'api',
    label: 'Guidance.SkillSource',
    url: 'interfaces/Guidance.SkillSource.html',
  },
  source: {
    path: 'src/skills.ts',
    identity: 'SkillSource',
    name: { start: 10, end: 21, startLine: 2, endLine: 2 },
    declaration: { start: 0, end: 40, startLine: 1, endLine: 4 },
    destination: {
      kind: 'definition',
      symbol: 'SkillSource',
      label: 'src/skills.ts',
      url: 'files/skills.ts.html#symbol-SkillSource',
    },
  },
}
const guide: PublishedGuide = {
  id: 'guide:composition#skills',
  kind: 'guide',
  title: 'Supply a Skill source',
  summary: 'Use a catalog',
  text: 'Long guide body',
  within: { kind: 'guide', label: 'Composition', url: 'guide.html' },
  paragraphs: ['Long guide body'],
  navigationLabels: [],
  explains: [symbol.id],
  destination: {
    kind: 'guide',
    label: 'Supply a Skill source',
    url: 'guide.html#skills',
  },
}
const file: PublishedFile = {
  id: 'file:skills.ts',
  kind: 'file',
  title: 'skills.ts',
  path: 'src/skills.ts',
  summary: '',
  text: '',
  destination: {
    kind: 'file',
    label: 'src/skills.ts',
    url: 'files/skills.ts.html',
  },
}
const index = new DocumentationRelationships([owner, symbol, guide, file])

test('a canonical index reference resolves owner, API, guide section and named definition', () => {
  const reference = index.reference(symbol.id)
  assert.deepEqual(documentationDestinations(reference), [
    symbol.destination,
    guide.destination,
    symbol.source!.destination,
  ])
  const content = documentationLinks(reference, guide.destination)
  assert.deepEqual(content.items, [
    {
      kind: 'api-breadcrumb',
      parts: [
        { label: 'Guidance', destination: owner.destination },
        { label: 'SkillSource', destination: symbol.destination },
      ],
    },
    symbol.source!.destination,
  ])
})

test('API and source contexts suppress only their own destination and retain useful owner context', () => {
  const reference = index.reference(symbol.id)
  assert.deepEqual(documentationLinks(reference, symbol.destination).items, [
    {
      kind: 'api-breadcrumb',
      parts: [{ label: 'Guidance', destination: owner.destination }],
    },
    guide.destination,
    symbol.source!.destination,
  ])
  assert.deepEqual(
    documentationLinks(reference, symbol.source!.destination).items,
    [reference.items[0], guide.destination],
  )
  assert.equal(documentationLinks(reference, file.destination).items.length, 3)
})

test('guide references resolve the reverse relationship while files remain file destinations', () => {
  const reference = index.reference(guide.id)
  assert.deepEqual(documentationDestinations(reference), [
    guide.destination,
    symbol.destination,
    symbol.source!.destination,
  ])
  assert.equal(documentationLinks(reference, guide.destination).items.length, 2)
  assert.deepEqual(documentationLinks(index.reference(file.id), null).items, [
    file.destination,
  ])
  assert.deepEqual(
    documentationLinks(index.reference(file.id), file.destination).items,
    [],
  )
})

test('the same reference survives transport without indexed prose or source ranges', () => {
  const reference = index.reference(symbol.id)
  const transported = JSON.parse(JSON.stringify(reference))
  assert.deepEqual(
    documentationLinks(transported, guide.destination),
    documentationLinks(reference, guide.destination),
  )
  assert.doesNotMatch(
    JSON.stringify(reference),
    /Long guide body|Prose stays|startLine|paragraphs/,
  )
})

test('unpublished owners remain text and unknown identities fail rather than guessing a URL', () => {
  const incomplete = new DocumentationRelationships([symbol])
  const breadcrumb = incomplete.reference(symbol.id).items[0]!
  assert.equal(breadcrumb.kind, 'api-breadcrumb')
  if (breadcrumb.kind !== 'api-breadcrumb') return
  assert.deepEqual(breadcrumb.parts[0], {
    label: 'Guidance',
    destination: null,
  })
  assert.throws(
    () => index.reference('missing'),
    /Unknown documentation reference: missing/,
  )
})
