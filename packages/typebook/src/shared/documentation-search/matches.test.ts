import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SearchResult } from '../../search/catalog.ts'
import { matchSegments, passageSegments } from './matches.ts'

const destination = {
  kind: 'api',
  label: 'Session.SessionComposition',
  url: 'api.html',
} as const
const result: SearchResult = {
  reference: { id: 'fixture', title: 'Fixture', items: [] },
  record: {
    kind: 'symbol',
    id: 'composition',
    title: 'SessionComposition',
    name: 'SessionComposition',
    qualifiedName: 'Session.SessionComposition',
    owner: 'Session',
    summary: '',
    destination,
  },
  primary: { kind: 'guide', label: 'Assemble a harness', url: 'guide.html' },
  primaryWithin: null,
  related: [destination],
  excerpt: '',
  evidence: [{ kind: 'exact', field: 'name' }],
}

test('a guide relationship does not transfer symbol positions to the guide title', () => {
  assert.deepEqual(
    matchSegments(result, result.primary.label, 'SessionComposition'),
    [{ text: 'Assemble a harness', matched: false }],
  )
  assert.deepEqual(
    matchSegments(result, result.record.title, 'SessionComposition'),
    [{ text: 'SessionComposition', matched: true }],
  )
})

test('spelling-only evidence does not manufacture matched characters', () => {
  assert.deepEqual(
    matchSegments(
      { ...result, evidence: [{ kind: 'spelling', distance: 1 }] },
      result.record.title,
      'SessionCompositoin',
    ),
    [{ text: 'SessionComposition', matched: false }],
  )
})

test('passage marks preserve original wording and underline whole matched terms', () => {
  const text = 'Use the Source, not resources, to load a source.'
  const segments = passageSegments(
    { ...result, evidence: [{ kind: 'text', terms: ['source'] }] },
    text,
  )
  assert.equal(segments.map((segment) => segment.text).join(''), text)
  assert.deepEqual(
    segments
      .filter((segment) => segment.matched)
      .map((segment) => segment.text),
    ['Source', 'source'],
  )
  assert.deepEqual(passageSegments(result, text), [{ text, matched: false }])
})
