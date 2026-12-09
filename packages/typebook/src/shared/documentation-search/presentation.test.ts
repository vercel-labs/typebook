import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SearchResult } from '../../search/catalog.ts'
import { nameRefinement, supportingText } from './presentation.ts'

const destination = {
  kind: 'api',
  label: 'Session',
  url: 'modules/Session.html',
} as const
const result: SearchResult = {
  reference: { id: 'fixture', title: 'Fixture', items: [] },
  record: {
    kind: 'symbol',
    id: 'Session',
    title: 'Session',
    name: 'Session',
    qualifiedName: 'Session',
    owner: null,
    destination,
    summary: 'Coordinates a conversation.',
  },
  primary: destination,
  primaryWithin: null,
  related: [],
  evidence: [{ kind: 'exact', field: 'name' }],
  excerpt: 'A matching passage from the lifecycle guide.',
}

test('recognition uses the authored description while prose discovery uses the matching passage', () => {
  assert.equal(supportingText(result), result.record.summary)
  assert.equal(
    supportingText({
      ...result,
      evidence: [{ kind: 'text', terms: ['lifecycle'] }],
    }),
    result.excerpt,
  )
  assert.equal(
    supportingText({ ...result, record: { ...result.record, summary: '' } }),
    result.excerpt,
  )
})

test('refinement is offered only for an approximate name, never a scoped or prose query', () => {
  const approximate = {
    ...result,
    evidence: [{ kind: 'spelling', distance: 1 }],
  } satisfies SearchResult
  assert.equal(nameRefinement(approximate, 'sesion'), 'Session')
  assert.equal(nameRefinement(approximate, 'Session'), null)
  assert.equal(nameRefinement(approximate, 'Session.cancel'), null)
  assert.equal(nameRefinement(approximate, 'cancel session'), null)
  assert.equal(nameRefinement(result, 'sess'), null)
  assert.equal(
    nameRefinement(
      { ...approximate, evidence: [{ kind: 'text', terms: ['sesion'] }] },
      'sesion',
    ),
    null,
  )
})
