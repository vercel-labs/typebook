import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  PublishedFile,
  PublishedGuide,
  PublishedSymbol,
  SearchCatalog,
} from './catalog.ts'
import { createDocumentationSearch } from './retrieval.ts'

function symbol(qualifiedName: string, summary = ''): PublishedSymbol {
  const parts = qualifiedName.split('.')
  const name = parts.pop()!
  let owner: string | null = null
  if (parts.length) owner = parts.join('.')
  return {
    id: qualifiedName,
    kind: 'symbol',
    name,
    qualifiedName,
    owner,
    title: name,
    summary,
    text: summary,
    destination: { kind: 'api', label: name, url: `api/${qualifiedName}.html` },
    source: {
      path: 'src/session.ts',
      identity: name,
      name: { start: 1, end: 5, startLine: 1, endLine: 1 },
      declaration: { start: 0, end: 30, startLine: 1, endLine: 5 },
      destination: {
        kind: 'definition',
        symbol: qualifiedName,
        label: 'src/session.ts',
        url: `files/src/session.ts.html#symbol-${qualifiedName}`,
      },
    },
  }
}

function guide(
  id: string,
  title: string,
  explains: readonly string[],
  text: string,
): PublishedGuide {
  return {
    id,
    kind: 'guide',
    navigationLabels: [],
    within: null,
    paragraphs: [text],
    title,
    explains,
    summary: text,
    text,
    destination: { kind: 'guide', label: title, url: `guides/${id}.html` },
  }
}

function file(path: string): PublishedFile {
  return {
    id: path,
    kind: 'file',
    path,
    title: path.split('/').at(-1)!,
    summary: '',
    text: '',
    destination: { kind: 'file', label: path, url: `files/${path}.html` },
  }
}

const composition = symbol(
  'Session.SessionComposition',
  'Supplies engine and product implementations for a session.',
)
const compositionGuide = guide(
  'composition-guide',
  'Session composition',
  [composition.id],
  'This guide shows how to replace a filesystem skill source with an in-memory catalog using SessionComposition.',
)
const records = [
  composition,
  compositionGuide,
  symbol(
    'Session.SessionComposition.product',
    'Creates a product for a session.',
  ),
  symbol('Session.SessionComposition.engine', 'Chooses the engine.'),
  symbol('Session.SessionCompositionFactory'),
  symbol('Session.createLocalSessionComposition'),
  symbol('Session.HarnessSession.cancel', 'Cancel the current session turn.'),
  symbol('Pi.PiSession.cancel', 'Cancel the Pi session turn.'),
  symbol('World.cancelConversation'),
  symbol('Guidance.SkillCatalogSnapshot'),
  symbol(
    'Guidance.SkillCatalogSnapshot.load',
    'Load a skill from the catalog.',
  ),
  symbol('Guidance.GuidanceMetadata'),
  symbol('Guidance.GuidanceSectionMetadata'),
  guide(
    'activation-guide',
    'Skill activation',
    [],
    'Adopting a skill catalog makes a version available; activation supplies instructions.',
  ),
  file('src/session/contracts.ts'),
  file('src/browser/contracts.ts'),
  file('src/browser/store.ts'),
]
const catalog: SearchCatalog = { version: 4, records }
const search = createDocumentationSearch(catalog)

function ids(query: string): readonly string[] {
  return search.search(query).map((result) => result.record.id)
}

test('exact symbol groups its dedicated guide, API, and source without duplicating the guide', () => {
  const results = search.search('SessionComposition')
  const result = results[0]!
  assert.equal(result.record.id, composition.id)
  assert.equal(result.primary.url, compositionGuide.destination.url)
  assert.deepEqual(
    result.related.map((destination) => destination.kind),
    ['api', 'definition'],
  )
  assert.ok(!results.some((result) => result.record.id === compositionGuide.id))
  assert.ok(result.evidence.some((evidence) => evidence.kind === 'exact'))
  assert.ok(result.evidence.some((evidence) => evidence.kind === 'subsequence'))
})

test('qualified members retain their own API destination and exact owner', () => {
  const result = search.search('SessionComposition.product')[0]!
  assert.equal(result.record.id, 'Session.SessionComposition.product')
  assert.equal(result.primary.kind, 'api')
  assert.equal(
    result.primary.url,
    'api/Session.SessionComposition.product.html',
  )
  assert.ok(
    result.related.some((destination) => destination.kind === 'definition'),
  )
  assert.deepEqual(ids('GuidanceMetadata.cancel'), [])
  assert.deepEqual(ids('UnobtainiumSessionComposition.product'), [])
  assert.deepEqual(ids('SessionComposition.zzqxvMember918'), [])
})

test('all same-name exact matches precede completions and preserve owners', () => {
  assert.deepEqual(ids('cancel').slice(0, 2).sort(), [
    'Pi.PiSession.cancel',
    'Session.HarnessSession.cancel',
  ])
  assert.equal(ids('cancel')[2], 'World.cancelConversation')
})

test('typing prefixes, abbreviations and trailing owner dots retain useful destinations', () => {
  for (const query of [
    'SessionComp',
    'SessionCompos',
    'SessCo',
    'SessComp',
    'SessionComps',
  ]) {
    assert.ok(ids(query).slice(0, 3).includes(composition.id), query)
  }
  assert.deepEqual([...ids('SessionComposition.')].sort(), [
    'Session.SessionComposition.engine',
    'Session.SessionComposition.product',
  ])
  assert.equal(ids('SCS')[0], 'Guidance.SkillCatalogSnapshot')
  assert.equal(
    ids('SkillCatalogSnapshot.lo')[0],
    'Guidance.SkillCatalogSnapshot.load',
  )
})

test('spelling runs independently of weak abbreviations and owner corrections are explicit', () => {
  assert.equal(ids('GuidanceeMtadata')[0], 'Guidance.GuidanceMetadata')
  assert.equal(ids('SessionCompositon')[0], composition.id)
  assert.equal(
    ids('SkillCatalogSnapshot.laod')[0],
    'Guidance.SkillCatalogSnapshot.load',
  )
  const corrected = search.search('SessionCompositon.product')[0]!
  assert.equal(corrected.record.id, 'Session.SessionComposition.product')
  assert.ok(
    corrected.evidence.some(
      (match) =>
        match.kind === 'corrected-owner' &&
        match.owner === 'Session.SessionComposition',
    ),
  )
})

test('paths preserve their directories and filename collisions remain distinct', () => {
  assert.deepEqual([...ids('contracts.ts')].sort(), [
    'src/browser/contracts.ts',
    'src/session/contracts.ts',
  ])
  assert.deepEqual(ids('src/browser/cont'), ['src/browser/contracts.ts'])
  assert.deepEqual(ids('src\\browser\\cont'), ['src/browser/contracts.ts'])
  assert.deepEqual(ids('src/session/store.ts'), [])
})

test('mixed identifier and guide intent preserves symbol context and prose evidence', () => {
  const result = search.search('SessionComposition guide')[0]!
  assert.equal(result.record.id, composition.id)
  assert.equal(result.primary.kind, 'guide')
  assert.ok(result.evidence.some((match) => match.kind === 'text'))
  assert.ok(!ids('SessionComposition guide').includes(compositionGuide.id))
  assert.equal(ids('sessioncomposition guide')[0], composition.id)
})

test('task prose uses all query terms and retains independent guides', () => {
  assert.equal(ids('replace skill source')[0], compositionGuide.id)
  assert.equal(ids('skill activation')[0], 'activation-guide')
  const cancel = ids('cancel session')
  assert.ok(cancel.includes('Session.HarnessSession.cancel'))
  assert.ok(cancel.includes('Pi.PiSession.cancel'))
  assert.ok(!cancel.includes('World.cancelConversation'))
})

test('grouping retains a high-ranked guide ahead of its lower-ranked symbol', () => {
  const related = {
    ...composition,
    summary: 'You can replace a skill source.',
    text: `${'General session background. '.repeat(50)} You can replace a skill source.`,
  }
  const dedicated = guide(
    'replace-guide',
    'Replace a skill source',
    [related.id],
    'Replace a skill source to supply an in-memory catalog.',
  )
  const unrelated = symbol('Other.Configuration', 'Replace a skill source.')
  const query = createDocumentationSearch({
    version: 4,
    records: [related, unrelated, dedicated],
  })
  const result = query.search('replace skill source')[0]!
  assert.equal(result.record.id, related.id)
  assert.equal(result.primary.url, dedicated.destination.url)
  assert.equal(result.excerpt, dedicated.text)
  assert.ok(
    result.related.some(
      (destination) => destination.url === related.destination.url,
    ),
  )
  assert.equal(query.search('replace skill source').length, 2)
})

test('excerpt prefers a passage matching multiple terms over an early generic mention', () => {
  const text = `Skills are discussed here. ${'Unrelated background. '.repeat(30)} Replace the filesystem skill source with an in-memory catalog.`
  const query = createDocumentationSearch({
    version: 4,
    records: [guide('passage', 'Guide', [], text)],
  })
  const result = query.search('replace skill source')[0]!
  assert.ok(result.excerpt.includes('Replace the filesystem skill source'))
  assert.ok(!result.excerpt.includes('Skills are discussed here'))
})

test('a prose match leads with its matching explanation even when the API scores higher', () => {
  const contract = symbol('Guidance.SkillSource', 'Replace the skill source.')
  const within = {
    kind: 'guide' as const,
    label: 'Composition',
    url: 'composition.html',
  }
  const explanation = {
    ...guide(
      'source-section',
      'Supply an in-memory catalog',
      [contract.id],
      `Replace the skill source with an in-memory catalog. ${'Further lifecycle details. '.repeat(40)}`,
    ),
    within,
  }
  const query = createDocumentationSearch({
    version: 4,
    records: [contract, explanation],
  })
  const result = query.search('replace skill source')[0]!
  assert.equal(result.primary.url, explanation.destination.url)
  assert.deepEqual(result.primaryWithin, within)
  assert.equal(
    result.excerpt,
    'Replace the skill source with an in-memory catalog.',
  )
  assert.ok(
    result.related.some(
      (destination) => destination.url === contract.destination.url,
    ),
  )
  assert.equal(
    query.search('Guidance.SkillSource')[0]!.primary.url,
    contract.destination.url,
  )
})

test('excerpt selects a complete matching sentence from a long paragraph', () => {
  const text = `${'Background information about setup. '.repeat(20)} Activation supplies instructions to the engine. ${'More background. '.repeat(30)}`
  const query = createDocumentationSearch({
    version: 4,
    records: [guide('long-guide', 'Guide', [], text)],
  })
  const result = query.search('activation')[0]!
  assert.ok(result.excerpt.includes('Activation supplies instructions'))
  assert.equal(
    result.excerpt,
    'Activation supplies instructions to the engine.',
  )
  assert.ok(result.excerpt.length <= 220)
})

test('symbols without published source links remain valid results', () => {
  const query = createDocumentationSearch({
    version: 4,
    records: [{ ...composition, source: null }],
  })
  assert.equal(query.search('SessionComposition')[0]!.primary.kind, 'api')
  assert.deepEqual(query.search('SessionComposition')[0]!.related, [])
  assert.deepEqual(query.search('   '), [])
})

test('results retain context and destinations without shipping the indexed document', () => {
  const search = createDocumentationSearch({ version: 4, records })
  const result = search.search('SessionComposition')[0]!
  assert.equal(result.record.id, composition.id)
  assert.equal('text' in result.record, false)
  assert.equal('source' in result.record, false)
  assert.equal('explains' in result.record, false)
  assert.equal('navigationLabels' in result.record, false)
  assert.ok(
    result.related.some((destination) => destination.kind === 'definition'),
  )
})

test('visible guide titles outrank incidental symbol abbreviations and body mentions', () => {
  const query = createDocumentationSearch({
    version: 4,
    records: [
      symbol('Tools.ViewerSnapshot', 'The viewer shows a snapshot.'),
      symbol('Tools.restoreViewer', 'Restore a viewer.'),
      guide('unrelated', 'Other tools', [], 'Viewer viewer viewer.'),
      guide(
        'viewer',
        'Inspection viewer',
        [],
        'Inspect a recorded conversation.',
      ),
    ],
  })
  const result = query.search('viewer')[0]!
  assert.equal(result.record.id, 'viewer')
  assert.ok(
    result.evidence.some(
      (item) => item.kind === 'title' && item.label === 'Inspection viewer',
    ),
  )
})

test('navigation labels retrieve their landing page without changing its editorial title', () => {
  const landing = {
    ...guide(
      'start',
      'Build a coding assistant of your own',
      [],
      'Run a reference application.',
    ),
    navigationLabels: ['Getting started'],
  }
  const query = createDocumentationSearch({
    version: 4,
    records: [
      landing,
      guide('later', 'Next steps', [], 'Getting started with more options.'),
    ],
  })
  const result = query.search('getting started')[0]!
  assert.equal(result.record.id, landing.id)
  assert.equal(result.record.title, landing.title)
  assert.equal(result.primary.url, landing.destination.url)
  assert.deepEqual(query.search('getting unknown'), [])
})

test('overview relationships group a broad concept while qualified members keep their destinations', () => {
  const session = symbol('Session')
  const overview = {
    ...guide(
      'sessions',
      'Session lifecycle',
      [session.id],
      'A session connects your product, engine and workspace.',
    ),
    navigationLabels: ['Session'],
  }
  const query = createDocumentationSearch({
    version: 4,
    records: [
      session,
      overview,
      symbol('Session.openSession'),
      symbol('Session.HarnessSession.cancel'),
    ],
  })
  const results = query.search('session')
  assert.equal(results[0]!.primary.url, overview.destination.url)
  assert.equal(
    results.filter((r) => r.primary.url === overview.destination.url).length,
    1,
  )
  assert.ok(results[0]!.related.some((d) => d.url === session.destination.url))
  assert.equal(results[0]!.excerpt, overview.text)
  assert.equal(
    query.search('HarnessSession.cancel')[0]!.record.id,
    'Session.HarnessSession.cancel',
  )
  assert.deepEqual(query.search('OtherSession.cancel'), [])
})

test('a complete concept label leads same-name members without relaxing qualified lookup', () => {
  const concept = symbol('Guidance')
  const member = symbol('Durability.WorldConversation.guidance')
  const overview = guide(
    'guidance',
    'Guidance',
    [concept.id],
    'Supply instructions and skills.',
  )
  const query = createDocumentationSearch({
    version: 4,
    records: [member, concept, overview],
  })
  assert.equal(
    query.search('guidance')[0]!.primary.url,
    overview.destination.url,
  )
  assert.equal(
    query.search('WorldConversation.guidance')[0]!.primary.url,
    member.destination.url,
  )
})

test('result owners resolve from the catalog independently of matched candidates', () => {
  const owner = symbol('Session')
  const parent = symbol('Session.HarnessSession')
  const member = symbol('Session.HarnessSession.cancel')
  const orphan = symbol('Guidance.SkillSource')
  const search = createDocumentationSearch({
    version: 4,
    records: [owner, parent, member, orphan],
  })
  const result = search.search('HarnessSession.cancel')[0]!
  assert.equal(result.record.kind, 'symbol')
  if (result.record.kind !== 'symbol') return
  const breadcrumb = result.reference.items[0]!
  assert.equal(breadcrumb.kind, 'api-breadcrumb')
  if (breadcrumb.kind !== 'api-breadcrumb') return
  assert.deepEqual(breadcrumb.parts[0]!.destination, parent.destination)
  const missing = search.search('SkillSource')[0]!
  assert.equal(missing.record.kind, 'symbol')
  if (missing.record.kind !== 'symbol') return
  const missingOwner = missing.reference.items[0]!
  assert.equal(missingOwner.kind, 'api-breadcrumb')
  if (missingOwner.kind !== 'api-breadcrumb') return
  assert.equal(missingOwner.parts[0]!.destination, null)
})
