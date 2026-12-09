/**
 * Property/model tests for `WorkerSearchClient` (`createSearchClient`).
 *
 * Behavior exercised:
 * - Concurrent searches, out-of-order `results` and non-fatal `query-error`
 *   responses, duplicate/unknown response IDs, fatal worker `failed` messages,
 *   transport `error` / `messageerror` events, synchronous `postMessage` send
 *   failures, repeatable `dispose()`, and post-terminal search/response isolation.
 *
 * Independent oracle:
 * - Captures the actual request IDs posted to the worker, asserts lifetime
 *   uniqueness without prescribing an ID allocation scheme (e.g. starting at 0
 *   or incrementing by 1), and correlates generated responses to those captured
 *   IDs while checking open-vs-stopped terminal permanence and single termination.
 *
 * Scope note:
 * - `reader/browser-tests/search.spec.ts` exercises latest-query UI behavior in
 *   the page component with an injected search callback; it does not establish
 *   real-worker end-to-end ordering or worker replacement/disposal.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertReaderProperty, fc } from '../../test/support/property.ts'
import type { SearchResult } from './catalog.ts'
import { createSearchClient } from './worker-client.ts'
import type {
  SearchWorkerRequest,
  SearchWorkerResponse,
} from './worker-protocol.ts'

const testFile = 'src/search/worker-client.property.test.ts'

class ControlledWorker extends EventTarget {
  static current: ControlledWorker
  readonly requests: SearchWorkerRequest[] = []
  terminateCalls = 0
  failNextPostMessage: Error | null = null

  constructor() {
    super()
    ControlledWorker.current = this
  }

  postMessage(request: SearchWorkerRequest): void {
    if (this.failNextPostMessage) {
      const error = this.failNextPostMessage
      this.failNextPostMessage = null
      throw error
    }
    this.requests.push(request)
  }

  terminate(): void {
    this.terminateCalls++
  }

  respond(response: SearchWorkerResponse): void {
    this.dispatchEvent(new MessageEvent('message', { data: response }))
  }
}

function fakeResult(tag: string): SearchResult {
  const destination = {
    kind: 'api' as const,
    label: tag,
    url: `api/${tag}.html`,
  }
  return {
    reference: { id: tag, title: tag, items: [] },
    record: {
      kind: 'symbol',
      id: tag,
      title: tag,
      name: tag,
      qualifiedName: tag,
      owner: null,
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

type SearchStep =
  | { readonly kind: 'search'; readonly query: string }
  | {
      readonly kind: 'searchWithSendFailure'
      readonly query: string
      readonly errorMessage: string
    }
  | {
      readonly kind: 'respondPendingResults'
      readonly pick: number
      readonly resultCount: number
    }
  | {
      readonly kind: 'respondPendingQueryError'
      readonly pick: number
      readonly message: string
    }
  | {
      readonly kind: 'respondUnknownOrStale'
      readonly target: 'settled' | 'unknown'
      readonly pick: number
      readonly responseKind: 'results' | 'query-error'
    }
  | { readonly kind: 'workerFailed'; readonly message: string }
  | { readonly kind: 'workerErrorEvent'; readonly message: string }
  | { readonly kind: 'workerMessageErrorEvent' }
  | { readonly kind: 'dispose' }

const queryArb = fc.string({ minLength: 1, maxLength: 16 })
const messageArb = fc.string({ minLength: 1, maxLength: 24 })

const searchStepArb: fc.Arbitrary<SearchStep> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('search' as const),
      query: queryArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('searchWithSendFailure' as const),
      query: queryArb,
      errorMessage: messageArb,
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('respondPendingResults' as const),
      pick: fc.nat({ max: 10 }),
      resultCount: fc.integer({ min: 0, max: 3 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('respondPendingQueryError' as const),
      pick: fc.nat({ max: 10 }),
      message: messageArb,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('respondUnknownOrStale' as const),
      target: fc.constantFrom<'settled' | 'unknown'>('settled', 'unknown'),
      pick: fc.nat({ max: 10 }),
      responseKind: fc.constantFrom<'results' | 'query-error'>(
        'results',
        'query-error',
      ),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('workerFailed' as const),
      message: messageArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('workerErrorEvent' as const),
      message: fc.oneof(fc.constant(''), messageArb),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.constant({ kind: 'workerMessageErrorEvent' as const }),
  },
  {
    weight: 2,
    arbitrary: fc.constant({ kind: 'dispose' as const }),
  },
)

type Outcome =
  | { readonly state: 'pending' }
  | { readonly state: 'resolved'; readonly results: readonly SearchResult[] }
  | { readonly state: 'rejected'; readonly message: string }
  | { readonly state: 'invalid-rejection'; readonly error: unknown }

interface TrackedRequest {
  readonly query: string
  outcome: Outcome
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

function withTestWorker<T>(run: () => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: ControlledWorker,
  })
  return run().finally(() => {
    if (previous) Object.defineProperty(globalThis, 'Worker', previous)
    else Reflect.deleteProperty(globalThis, 'Worker')
  })
}

function chooseUnseenId(seenIds: ReadonlySet<number>, seedOffset: number): number {
  let candidate = 10_000 + seedOffset
  while (seenIds.has(candidate)) candidate++
  return candidate
}

test('WorkerSearchClient preserves out-of-order per-query fidelity, fault isolation, and terminal stop permanence', async () => {
  const name =
    'WorkerSearchClient preserves out-of-order per-query fidelity, fault isolation, and terminal stop permanence'

  await assertReaderProperty(
    name,
    fc.asyncProperty(
      fc.array(searchStepArb, { minLength: 1, maxLength: 40 }),
      async (steps) => {
        await withTestWorker(async () => {
          const catalogUrl = new URL('https://docs.test/search-catalog.json')
          const client = createSearchClient({
            workerUrl: new URL('https://docs.test/search-worker.js'),
            catalogUrl,
          })
          const worker = ControlledWorker.current

          try {
            assert.deepEqual(worker.requests, [
              { kind: 'initialize', catalogUrl: catalogUrl.href },
            ])
            assert.equal(worker.terminateCalls, 0)

            let stoppedReason: string | null = null
            let expectedPostedCount = 1 // initialize message
            const seenIds = new Set<number>()
            const pending = new Map<number, TrackedRequest>()
            const settledIds: number[] = []

            const startSearch = (query: string): TrackedRequest => {
              const record: TrackedRequest = {
                query,
                outcome: { state: 'pending' },
              }
              client.search(query).then(
                (results) => {
                  record.outcome = { state: 'resolved', results }
                },
                (error: unknown) => {
                  // Record even an invalid rejection here. The property checks it
                  // after settlement, so fast-check owns its failure and replay.
                  record.outcome = error instanceof Error
                    ? { state: 'rejected', message: error.message }
                    : { state: 'invalid-rejection', error }
                },
              )
              return record
            }

            const assertAllPendingStillPending = (context: string) => {
              for (const [id, req] of pending) {
                assert.equal(
                  req.outcome.state,
                  'pending',
                  `${context}: unrelated request id=${id} settled unexpectedly`,
                )
              }
            }

            const assertStoppedCleanly = async (
              reason: string,
              context: string,
              extraPending: readonly TrackedRequest[] = [],
            ) => {
              const previousEntries = [...pending.entries()]
              pending.clear()
              await flushMicrotasks()
              assert.equal(
                worker.terminateCalls,
                1,
                `${context}: worker must terminate exactly once`,
              )
              for (const [id, req] of previousEntries) {
                settledIds.push(id)
                assert.deepEqual(
                  req.outcome,
                  { state: 'rejected', message: reason },
                  `${context}: pending request id=${id} must reject with terminal reason`,
                )
              }
              for (const req of extraPending) {
                assert.deepEqual(
                  req.outcome,
                  { state: 'rejected', message: reason },
                  `${context}: failing send request must reject with terminal reason`,
                )
              }
            }

            for (let i = 0; i < steps.length; i++) {
              const step = steps[i]!
              const label = `step[${i}]:${step.kind}`

              if (step.kind === 'search') {
                const record = startSearch(step.query)
                await flushMicrotasks()
                if (stoppedReason !== null) {
                  assert.deepEqual(
                    record.outcome,
                    { state: 'rejected', message: stoppedReason },
                    `${label}: search after stop must reject with original terminal reason`,
                  )
                  assert.equal(
                    worker.requests.length,
                    expectedPostedCount,
                    `${label}: search after stop must not post to worker`,
                  )
                } else {
                  expectedPostedCount++
                  assert.equal(worker.requests.length, expectedPostedCount, label)
                  const posted: SearchWorkerRequest | undefined = worker.requests.at(-1)
                  if (posted?.kind !== 'search') {
                    assert.fail(`${label}: expected posted search request, got ${JSON.stringify(posted)}`)
                  }
                  assert.equal(posted.query, step.query, `${label}: posted query mismatch`)
                  assert.equal(typeof posted.id, 'number', `${label}: posted id must be a number`)
                  assert.ok(Number.isFinite(posted.id), `${label}: posted id must be finite`)
                  assert.ok(!seenIds.has(posted.id), `${label}: duplicate posted id ${posted.id}`)
                  seenIds.add(posted.id)
                  pending.set(posted.id, record)
                  assertAllPendingStillPending(label)
                }
              } else if (step.kind === 'searchWithSendFailure') {
                if (stoppedReason === null) {
                  worker.failNextPostMessage = new Error(step.errorMessage)
                  const record = startSearch(step.query)
                  stoppedReason = step.errorMessage
                  await assertStoppedCleanly(stoppedReason, label, [record])
                  assert.equal(
                    worker.requests.length,
                    expectedPostedCount,
                    `${label}: failed postMessage must not append request`,
                  )
                } else {
                  // Already stopped: postMessage is not called and failNextPostMessage is irrelevant.
                  const record = startSearch(step.query)
                  await flushMicrotasks()
                  assert.deepEqual(record.outcome, {
                    state: 'rejected',
                    message: stoppedReason,
                  })
                }
              } else if (step.kind === 'respondPendingResults') {
                const ids = [...pending.keys()]
                if (ids.length === 0) continue
                const targetId = ids[step.pick % ids.length]!
                const target = pending.get(targetId)!
                const results = Array.from({ length: step.resultCount }, (_, n) =>
                  fakeResult(`r-${targetId}-${n}-${target.query}`),
                )
                worker.respond({ kind: 'results', id: targetId, results })
                await flushMicrotasks()
                if (stoppedReason === null) {
                  pending.delete(targetId)
                  settledIds.push(targetId)
                  assert.deepEqual(
                    target.outcome,
                    { state: 'resolved', results },
                    `${label}: target id=${targetId} must resolve with its own results`,
                  )
                  assertAllPendingStillPending(label)
                  assert.equal(worker.terminateCalls, 0, label)
                }
              } else if (step.kind === 'respondPendingQueryError') {
                const ids = [...pending.keys()]
                if (ids.length === 0) continue
                const targetId = ids[step.pick % ids.length]!
                const target = pending.get(targetId)!
                worker.respond({
                  kind: 'query-error',
                  id: targetId,
                  message: step.message,
                })
                await flushMicrotasks()
                if (stoppedReason === null) {
                  pending.delete(targetId)
                  settledIds.push(targetId)
                  assert.deepEqual(
                    target.outcome,
                    { state: 'rejected', message: step.message },
                    `${label}: query-error must reject only target id=${targetId}`,
                  )
                  assertAllPendingStillPending(label)
                  assert.equal(
                    worker.terminateCalls,
                    0,
                    `${label}: non-fatal query-error must keep worker alive`,
                  )
                }
              } else if (step.kind === 'respondUnknownOrStale') {
                const targetId =
                  step.target === 'settled' && settledIds.length > 0
                    ? settledIds[step.pick % settledIds.length]!
                    : chooseUnseenId(seenIds, step.pick)
                if (step.responseKind === 'results') {
                  worker.respond({
                    kind: 'results',
                    id: targetId,
                    results: [fakeResult(`stale-${targetId}`)],
                  })
                } else {
                  worker.respond({
                    kind: 'query-error',
                    id: targetId,
                    message: `stale error ${targetId}`,
                  })
                }
                await flushMicrotasks()
                assertAllPendingStillPending(label)
                assert.equal(
                  worker.terminateCalls,
                  stoppedReason === null ? 0 : 1,
                  label,
                )
              } else if (step.kind === 'workerFailed') {
                worker.respond({ kind: 'failed', message: step.message })
                if (stoppedReason === null) {
                  stoppedReason = step.message
                  await assertStoppedCleanly(stoppedReason, label)
                } else {
                  await flushMicrotasks()
                  assert.equal(worker.terminateCalls, 1, label)
                }
              } else if (step.kind === 'workerErrorEvent') {
                const event = Object.assign(
                  new Event('error', { cancelable: true }),
                  { message: step.message },
                )
                worker.dispatchEvent(event)
                if (stoppedReason === null) {
                  assert.equal(
                    event.defaultPrevented,
                    true,
                    `${label}: active worker error event must be preventDefault'd`,
                  )
                  stoppedReason = step.message || 'Search worker failed'
                  await assertStoppedCleanly(stoppedReason, label)
                } else {
                  await flushMicrotasks()
                  assert.equal(worker.terminateCalls, 1, label)
                }
              } else if (step.kind === 'workerMessageErrorEvent') {
                worker.dispatchEvent(new Event('messageerror'))
                if (stoppedReason === null) {
                  stoppedReason = 'Search worker response could not be read'
                  await assertStoppedCleanly(stoppedReason, label)
                } else {
                  await flushMicrotasks()
                  assert.equal(worker.terminateCalls, 1, label)
                }
              } else {
                client.dispose()
                if (stoppedReason === null) {
                  stoppedReason = 'Search client disposed'
                  await assertStoppedCleanly(stoppedReason, label)
                } else {
                  await flushMicrotasks()
                  assert.equal(
                    worker.terminateCalls,
                    1,
                    `${label}: repeated dispose must not re-terminate worker`,
                  )
                }
              }
            }

            // Final disposal must leave worker terminated exactly once and reject any remaining pending queries.
            client.dispose()
            if (stoppedReason === null) {
              stoppedReason = 'Search client disposed'
              await assertStoppedCleanly(stoppedReason, 'final-dispose')
            } else {
              await flushMicrotasks()
              assert.equal(worker.terminateCalls, 1, 'final-dispose')
            }
          } finally {
            client.dispose()
          }
        })
      },
    ),
    { seed: 2026112109, testFile, runs: 150 },
  )
})

test('WorkerSearchClient terminates worker and propagates error when initialize postMessage throws', async () => {
  const name =
    'WorkerSearchClient terminates worker and propagates error when initialize postMessage throws'

  await assertReaderProperty(
    name,
    fc.asyncProperty(messageArb, async (message) => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
      let created: ControlledWorker | undefined

      class FailingInitWorker extends ControlledWorker {
        constructor() {
          super()
          this.failNextPostMessage = new Error(message)
          created = this
        }
      }

      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        value: FailingInitWorker,
      })

      try {
        assert.throws(
          () =>
            createSearchClient({
              workerUrl: new URL('https://docs.test/search-worker.js'),
              catalogUrl: new URL('https://docs.test/search-catalog.json'),
            }),
          (error: unknown) =>
            error instanceof Error && error.message === message,
        )
        assert.ok(created)
        assert.equal(created.terminateCalls, 1)
      } finally {
        if (previous) Object.defineProperty(globalThis, 'Worker', previous)
        else Reflect.deleteProperty(globalThis, 'Worker')
      }
    }),
    { seed: 2026112110, testFile, runs: 50 },
  )
})
