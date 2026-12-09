import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SearchResult } from '../../search/catalog.ts'
import { composeResults } from './groups.ts'

function result(name: string, owner: string | null): SearchResult {
  const destination = { kind: 'api' as const, label: name, url: `${name}.html` }
  let qualifiedName = name
  if (owner) qualifiedName = `${owner}.${name}`
  return {
    reference: { id: qualifiedName, title: name, items: [] },
    record: {
      kind: 'symbol',
      id: qualifiedName,
      title: name,
      name,
      qualifiedName,
      owner,
      summary: '',
      destination,
    },
    primary: destination,
    primaryWithin: null,
    related: [],
    excerpt: '',
    evidence: [],
  }
}

test('preserves the lead and collects interrupted subjects in first-match order', () => {
  const leading = result('SessionComposition', 'Session')
  const factory = result('Factory', 'Session')
  const load = result('load', 'Guidance.Catalog')
  const open = result('open', 'Session')
  const overview = result('Session', null)
  const composition = composeResults([leading, factory, load, overview, open])
  assert.equal(composition.leading, leading)
  assert.deepEqual(
    composition.groups.map((group) => [
      group.name,
      group.overview,
      group.results,
    ]),
    [
      ['Session', overview, [factory, open]],
      ['Guidance', null, [load]],
    ],
  )
})

test('empty and single-result compositions do not invent groups', () => {
  assert.deepEqual(composeResults([]), { leading: null, groups: [] })
  const only = result('Session', null)
  assert.deepEqual(composeResults([only]), { leading: only, groups: [] })
})
