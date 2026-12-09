import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerQuery } from '../src/reader-answers.ts'
import type { DocumentationSite } from '../src/site.ts'
import type { SourceTree } from '../src/sources.ts'
import { maximumQueryPathLength, maximumUpdateExpansions, ProtocolError, parseUpdateAnswer, parseUpdateRequest, type PreparedPage } from '../src/reader-protocol.ts'

const prepared: PreparedPage = {
  status: 'prepared',
  revision: 2,
  page: 'documents/Guides.Session_lifecycle.html',
  visible: 'v2',
  inspection: 'none',
  title: 'Session lifecycle',
  main: '<p>…</p>',
  navigation: '<nav></nav>',
  outline: '<nav></nav>',
  declarations: [{ name: 'Session.openComposedSession', level: 1, restored: true, view: { level: 1, html: 'x', text: 'x', next: false } }],
}

test('a prepared page names the page it prepared, so the next request can name it again', () => {
  const answer = parseUpdateAnswer(JSON.parse(JSON.stringify(prepared)))
  assert.equal(answer.status, 'prepared')
  assert.ok(answer.status === 'prepared')
  // The S02 failure: the answer carried `url`, the page adopted `page: undefined`, and every later request failed.
  const next = parseUpdateRequest({ page: answer.page, visible: answer.visible, inspection: answer.inspection, declarations: [] })
  assert.equal(next.page, prepared.page)
})

test('a malformed message is refused with the field that is wrong', () => {
  const { page: _page, ...withoutPage } = prepared
  assert.throws(() => parseUpdateAnswer(withoutPage), (error: unknown) => error instanceof ProtocolError && /\.page is not a string/.test(error.message))
  assert.throws(() => parseUpdateRequest({ visible: 'v', inspection: 'i', declarations: [] }), ProtocolError)
  assert.throws(() => parseUpdateAnswer({ status: 'unheard-of' }), ProtocolError)
})

test('a moved page carries where it went and how member anchors map there', () => {
  const answer = parseUpdateAnswer({ status: 'moved', to: '../interfaces/Session.SessionOptions.html#supporting-ScriptedStep', hashes: { delayms: 'supporting-ScriptedStep-delayms' } })
  assert.deepEqual(answer, {
    status: 'moved',
    to: '../interfaces/Session.SessionOptions.html#supporting-ScriptedStep',
    hashes: { delayms: 'supporting-ScriptedStep-delayms' },
  })
})

test('oversized page and file paths are rejected before admission or rendering', async () => {
  const site = {
    page: () => assert.fail('oversized input reached page rendering'),
    isInspectable: () => assert.fail('oversized input reached source admission'),
  } as unknown as DocumentationSite
  const tree = {} as SourceTree
  const longest = 'x'.repeat(maximumQueryPathLength)
  const request = { page: longest, visible: 'v', inspection: 'i', declarations: [] }
  assert.equal(parseUpdateRequest(request).page, longest)
  assert.throws(() => parseUpdateRequest({ ...request, page: longest + 'x' }), /page path is too long/)
  const update = await answerQuery(site, tree, 'update', new URL('https://reader/_reader/update'), 'POST', async () =>
    JSON.stringify({ ...request, page: longest + 'x' }),
  )
  assert.equal(update.status, 400)
  for (const field of ['page', 'file']) {
    const url = new URL('https://reader/_reader/inspection?page=files/index.ts.html&file=index.ts&at=0')
    url.searchParams.set(field, longest + 'x')
    const inspection = await answerQuery(site, tree, 'inspection', url, 'GET', async () => '')
    assert.equal(inspection.status, 400, field)
  }
})


test('update batches reject repeated names, excessive counts, and invalid levels before rendering', () => {
  const request = (declarations: unknown[]) => ({ page: 'types/Result.html', visible: 'v', inspection: 'i', declarations })
  assert.throws(() => parseUpdateRequest(request([{ name: 'Result', level: 1 }, { name: 'Result', level: 2 }])), /Duplicate declaration/)
  assert.throws(() => parseUpdateRequest(request(Array.from({ length: maximumUpdateExpansions + 1 }, (_, index) => ({ name: `Type${index}`, level: 1 })))), /Too many expanded declarations/)
  for (const level of [-1, 0.5, 9, Infinity, NaN])
    assert.throws(() => parseUpdateRequest(request([{ name: 'Result', level }])), ProtocolError)
  assert.deepEqual(parseUpdateRequest(request([{ name: 'Result', level: 0 }, { name: 'Detail', level: 2 }])).declarations, [{ name: 'Result', level: 0 }, { name: 'Detail', level: 2 }])
})


test('malicious update batches are refused before the site is read', async () => {
  const site = { page: () => assert.fail('invalid input reached page rendering') } as unknown as DocumentationSite
  for (const declarations of [
    [{ name: 'Result', level: 1 }, { name: 'Result', level: 1 }],
    Array.from({ length: 5_000 }, (_, index) => ({ name: `Result${index}`, level: 1 })),
  ]) {
    const answer = await answerQuery(site, {} as SourceTree, 'update', new URL('https://reader/_reader/update'), 'POST', async () =>
      JSON.stringify({ page: 'types/Result.html', visible: 'old', inspection: 'old', declarations }),
    )
    assert.equal(answer.status, 400)
  }
})

test('an update restores only expanded declarations still on its page', async () => {
  const expanded: string[] = []
  const site = {
    page: async () => ({ fingerprint: 'new', value: { kind: 'page', title: 'Result', main: 'result', navigation: '', outline: '', declarations: ['Result', 'Compact'] } }),
    inspectionFor: async () => 'new',
    expansion: async (name: string) => {
      expanded.push(name)
      return { views: [{ level: 1, text: 'Result', html: 'Result', next: false }] }
    },
  } as unknown as DocumentationSite
  const answer = await answerQuery(site, { revision: 1 } as SourceTree, 'update', new URL('https://reader/_reader/update'), 'POST', async () =>
    JSON.stringify({ page: 'types/Result.html', visible: 'old', inspection: 'old', declarations: [
      { name: 'Result', level: 1 }, { name: 'RemovedOrMoved', level: 2 }, { name: 'Compact', level: 0 },
    ] }),
  )
  assert.equal(answer.status, 200)
  assert.deepEqual(expanded, ['Result'], 'removed and foreign declarations never reach expansion')
  const value = answer.value as PreparedPage
  assert.equal(value.status, 'prepared')
  assert.deepEqual(value.declarations.map(({ name, level, restored }) => ({ name, level, restored })), [
    { name: 'Result', level: 1, restored: true }, { name: 'RemovedOrMoved', level: 0, restored: false },
  ])
})
