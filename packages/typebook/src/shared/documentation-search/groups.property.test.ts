/**
 * Property tests for `composeResults` (search result grouping & pagination).
 *
 * Behavior exercised:
 * - Grouping ranked search results into a leading destination plus ordered
 *   subject, guide, and file groups, including prefix slicing as used by
 *   compact search (`12`) and full-page "Show more results" (`30`, `60`, ...).
 *
 * Independent oracle:
 * - Generates domain-level semantic items (top-level symbol overview, nested
 *   symbol member, guide, source file) that each carry their independently known
 *   expected group identity and role (`overview` vs `result`) before `composeResults`
 *   is called.
 * - Asserts exact semantic group membership, conservation (zero loss or duplication),
 *   first-match group ordering, within-group rank preservation, and paging prefix
 *   monotonicity.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertReaderProperty, fc } from '../../../test/support/property.ts'
import type { SearchResult } from '../../search/catalog.ts'
import { composeResults, type ResultComposition, type ResultGroup } from './groups.ts'

const testFile = 'src/shared/documentation-search/groups.property.test.ts'

const rootNames = ['Session', 'Reader', 'Compiler', 'Search', 'GuideApi'] as const
const memberNames = ['open', 'close', 'run', 'load', 'refresh', 'Factory', 'Options'] as const

type GeneratedSpec =
  | { readonly kind: 'overview'; readonly root: string }
  | { readonly kind: 'member'; readonly root: string; readonly sub: string | null; readonly member: string }
  | { readonly kind: 'guide'; readonly slug: string }
  | { readonly kind: 'file'; readonly path: string }

interface AnnotatedEntry {
  readonly result: SearchResult
  readonly expectedGroup: { readonly kind: ResultGroup['kind']; readonly name: string }
  readonly expectedRole: 'overview' | 'result'
}

const specArb: fc.Arbitrary<GeneratedSpec> = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('overview' as const),
      root: fc.constantFrom(...rootNames),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('member' as const),
      root: fc.constantFrom(...rootNames),
      sub: fc.option(fc.constantFrom('Catalog', 'State', 'Runtime'), { nil: null }),
      member: fc.constantFrom(...memberNames),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('guide' as const),
      slug: fc.stringMatching(/^[a-z]{1,8}(-[a-z]{1,6})?$/),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('file' as const),
      path: fc
        .tuple(
          fc.constantFrom('src', 'docs', 'examples'),
          fc.stringMatching(/^[a-z]{1,8}\.ts$/),
        )
        .map(([dir, file]) => `${dir}/${file}`),
    }),
  },
)

/** Builds unique `SearchResult`s alongside their independently known semantic group and role. */
function buildAnnotatedEntries(specs: readonly GeneratedSpec[]): AnnotatedEntry[] {
  const seenIds = new Set<string>()
  const entries: AnnotatedEntry[] = []

  for (const spec of specs) {
    if (spec.kind === 'overview') {
      const id = `symbol:${spec.root}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const destination = { kind: 'api' as const, label: spec.root, url: `${spec.root}.html` }
      entries.push({
        expectedGroup: { kind: 'subject', name: spec.root },
        expectedRole: 'overview',
        result: {
          reference: { id, title: spec.root, items: [] },
          record: {
            kind: 'symbol',
            id,
            title: spec.root,
            name: spec.root,
            qualifiedName: spec.root,
            owner: null,
            summary: '',
            destination,
          },
          primary: destination,
          primaryWithin: null,
          related: [],
          excerpt: '',
          evidence: [],
        },
      })
    } else if (spec.kind === 'member') {
      const owner = spec.sub ? `${spec.root}.${spec.sub}` : spec.root
      const qualifiedName = `${owner}.${spec.member}`
      const id = `symbol:${qualifiedName}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const destination = { kind: 'api' as const, label: spec.member, url: `${qualifiedName}.html` }
      entries.push({
        expectedGroup: { kind: 'subject', name: spec.root },
        expectedRole: 'result',
        result: {
          reference: { id, title: spec.member, items: [] },
          record: {
            kind: 'symbol',
            id,
            title: spec.member,
            name: spec.member,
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
        },
      })
    } else if (spec.kind === 'guide') {
      const id = `guide:${spec.slug}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const destination = { kind: 'guide' as const, label: spec.slug, url: `guides/${spec.slug}.html` }
      entries.push({
        expectedGroup: { kind: 'guides', name: 'Guides' },
        expectedRole: 'result',
        result: {
          reference: { id, title: spec.slug, items: [] },
          record: {
            kind: 'guide',
            id,
            title: spec.slug,
            summary: '',
            destination,
          },
          primary: destination,
          primaryWithin: null,
          related: [],
          excerpt: '',
          evidence: [],
        },
      })
    } else {
      const id = `file:${spec.path}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const title = spec.path.split('/').at(-1)!
      const destination = { kind: 'file' as const, label: spec.path, url: `files/${spec.path}.html` }
      entries.push({
        expectedGroup: { kind: 'files', name: 'Files' },
        expectedRole: 'result',
        result: {
          reference: { id, title, items: [] },
          record: {
            kind: 'file',
            id,
            title,
            path: spec.path,
            summary: '',
            destination,
          },
          primary: destination,
          primaryWithin: null,
          related: [],
          excerpt: '',
          evidence: [],
        },
      })
    }
  }

  return entries
}

function flattenComposition(composition: ResultComposition): SearchResult[] {
  const items: SearchResult[] = []
  if (composition.leading) items.push(composition.leading)
  for (const group of composition.groups) {
    if (group.overview) items.push(group.overview)
    items.push(...group.results)
  }
  return items
}

test('composeResults preserves semantic group membership, overview placement, conservation, and first-match ordering', async () => {
  const name =
    'composeResults preserves semantic group membership, overview placement, conservation, and first-match ordering'

  await assertReaderProperty(
    name,
    fc.property(fc.array(specArb, { minLength: 0, maxLength: 60 }), (specs) => {
      const entries = buildAnnotatedEntries(specs)
      const results = entries.map((e) => e.result)
      const annotationOf = new Map(entries.map((e, rank) => [e.result, { ...e, rank }]))
      const composition = composeResults(results)

      if (entries.length === 0) {
        assert.deepEqual(composition, { leading: null, groups: [] })
        return
      }

      assert.equal(composition.leading, entries[0]!.result)

      // Exact conservation: every unique input result appears once, no duplicates or losses.
      const emitted = flattenComposition(composition)
      assert.equal(emitted.length, results.length)
      assert.equal(new Set(emitted).size, results.length)
      for (const item of results) {
        assert.ok(emitted.includes(item), `missing result ${item.record.id}`)
      }

      // Independently compute expected groups from the semantic specs of non-leading entries.
      const expectedOrder: string[] = []
      const expectedOverview = new Map<string, SearchResult | null>()
      const expectedMembers = new Map<string, SearchResult[]>()
      for (const entry of entries.slice(1)) {
        const key = `${entry.expectedGroup.kind}:${entry.expectedGroup.name}`
        if (!expectedMembers.has(key)) {
          expectedOrder.push(key)
          expectedOverview.set(key, null)
          expectedMembers.set(key, [])
        }
        if (entry.expectedRole === 'overview') expectedOverview.set(key, entry.result)
        else expectedMembers.get(key)!.push(entry.result)
      }

      assert.deepEqual(
        composition.groups.map((g) => `${g.kind}:${g.name}`),
        expectedOrder,
        'group sequence must match first-match order of semantic groups',
      )

      let previousEarliest = 0
      for (const group of composition.groups) {
        const key = `${group.kind}:${group.name}`
        assert.equal(group.overview, expectedOverview.get(key), `group ${key} overview mismatch`)
        assert.deepEqual(group.results, expectedMembers.get(key), `group ${key} member/rank mismatch`)

        if (group.overview) {
          const info = annotationOf.get(group.overview)!
          assert.deepEqual(info.expectedGroup, { kind: group.kind, name: group.name })
          assert.equal(info.expectedRole, 'overview')
        }
        for (const item of group.results) {
          const info = annotationOf.get(item)!
          assert.deepEqual(info.expectedGroup, { kind: group.kind, name: group.name })
          assert.equal(info.expectedRole, 'result')
        }

        const ranks = [
          ...(group.overview ? [annotationOf.get(group.overview)!.rank] : []),
          ...group.results.map((r) => annotationOf.get(r)!.rank),
        ]
        const earliest = Math.min(...ranks)
        assert.ok(earliest > previousEarliest, `group ${key} out of first-match order`)
        previousEarliest = earliest
      }
    }),
    { seed: 2026112111, testFile, runs: 200 },
  )
})

test('expanding visible search result limits preserves leading result, group order prefix, and within-group result prefixes', async () => {
  const name =
    'expanding visible search result limits preserves leading result, group order prefix, and within-group result prefixes'

  await assertReaderProperty(
    name,
    fc.property(
      fc.array(specArb, { minLength: 2, maxLength: 80 }),
      fc.integer({ min: 1, max: 40 }),
      fc.integer({ min: 1, max: 40 }),
      (specs, firstLimit, extra) => {
        const results = buildAnnotatedEntries(specs).map((e) => e.result)
        if (results.length < 2) return
        const limit1 = Math.min(firstLimit, results.length)
        const limit2 = Math.min(limit1 + extra, results.length)

        const page1 = composeResults(results.slice(0, limit1))
        const page2 = composeResults(results.slice(0, limit2))

        // Leading destination never jumps when showing more results.
        assert.equal(page2.leading, page1.leading)

        // Existing groups stay in identical prefix order; new groups append at the end.
        const keys1 = page1.groups.map((g) => `${g.kind}:${g.name}`)
        const keys2 = page2.groups.map((g) => `${g.kind}:${g.name}`)
        assert.deepEqual(keys2.slice(0, keys1.length), keys1)

        // Within every earlier group, already-shown overview and results stay intact as a prefix.
        for (let i = 0; i < page1.groups.length; i++) {
          const g1 = page1.groups[i]!
          const g2 = page2.groups[i]!
          if (g1.overview) assert.equal(g2.overview, g1.overview)
          assert.deepEqual(g2.results.slice(0, g1.results.length), g1.results)
        }
      },
    ),
    { seed: 2026112112, testFile, runs: 200 },
  )
})
