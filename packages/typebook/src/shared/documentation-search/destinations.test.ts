import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SearchResult } from '../../search/catalog.ts'
import { relatedContent } from './destinations.ts'

const api = {
  kind: 'api',
  label: 'Session.SessionComposition',
  url: 'interfaces/Session.SessionComposition.html',
} as const
const owner = {
  kind: 'api',
  label: 'Session',
  url: 'modules/Session.html',
} as const
const guide = {
  kind: 'guide',
  label: 'Session composition',
  url: 'guide.html',
} as const
const source = {
  kind: 'definition',
  symbol: 'SessionComposition',
  label: 'src/session/composition.ts',
  url: 'files/composition.ts.html#symbol-SessionComposition',
} as const
const result: SearchResult = {
  record: {
    kind: 'symbol',
    id: 'composition',
    title: 'SessionComposition',
    name: 'SessionComposition',
    qualifiedName: api.label,
    owner: 'Session',
    summary: '',
    destination: api,
  },
  reference: {
    id: 'composition',
    title: 'SessionComposition',
    items: [
      {
        kind: 'api-breadcrumb',
        parts: [
          { label: 'Session', destination: owner },
          { label: 'SessionComposition', destination: api },
        ],
      },
      guide,
      source,
    ],
  },
  primary: guide,
  primaryWithin: null,
  related: [api, source],
  excerpt: '',
  evidence: [],
}

test('search resolves reference URLs for its mount point and omits the primary destination', () => {
  const content = relatedContent(result, (url) => `/docs/${url}`)
  assert.deepEqual(content.items, [
    {
      kind: 'api-breadcrumb',
      parts: [
        {
          label: 'Session',
          destination: { ...owner, url: `/docs/${owner.url}` },
        },
        {
          label: 'SessionComposition',
          destination: { ...api, url: `/docs/${api.url}` },
        },
      ],
    },
    { ...source, url: `/docs/${source.url}` },
  ])
  assert.equal(result.reference.items[1], guide)
})

test('changing the primary result projects the same reference without reconstructing relationships', () => {
  const content = relatedContent({ ...result, primary: api }, (url) => url)
  assert.deepEqual(content.items, [
    {
      kind: 'api-breadcrumb',
      parts: [{ label: 'Session', destination: owner }],
    },
    guide,
    source,
  ])
})
