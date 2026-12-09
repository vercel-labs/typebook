import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSearchClient } from './worker-client.ts'
import type {
  SearchWorkerRequest,
  SearchWorkerResponse,
} from './worker-protocol.ts'

class TestWorker extends EventTarget {
  static current: TestWorker
  readonly requests: SearchWorkerRequest[] = []
  terminated = false

  constructor() {
    super()
    TestWorker.current = this
  }

  postMessage(request: SearchWorkerRequest) {
    this.requests.push(request)
  }
  terminate() {
    this.terminated = true
  }
  respond(response: SearchWorkerResponse) {
    this.dispatchEvent(new MessageEvent('message', { data: response }))
  }
}

function fixture() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: TestWorker,
  })
  const client = createSearchClient({
    workerUrl: new URL('https://docs.test/search-worker.js'),
    catalogUrl: new URL('https://docs.test/search-catalog.json'),
  })
  return {
    client,
    worker: TestWorker.current,
    cleanup() {
      client.dispose()
      if (previous) Object.defineProperty(globalThis, 'Worker', previous)
      else Reflect.deleteProperty(globalThis, 'Worker')
    },
  }
}

test('concurrent searches retain their own response even when worker responses arrive out of order', async () => {
  const f = fixture()
  try {
    assert.deepEqual(f.worker.requests[0], {
      kind: 'initialize',
      catalogUrl: 'https://docs.test/search-catalog.json',
    })
    const first = f.client.search('SessionComposition')
    const second = f.client.search('cancel')
    f.worker.respond({ kind: 'results', id: 1, results: [] })
    await second
    const failure = assert.rejects(first, /First query failed/)
    f.worker.respond({
      kind: 'query-error',
      id: 0,
      message: 'First query failed',
    })
    await failure
    assert.equal(f.worker.terminated, false)
  } finally {
    f.cleanup()
  }
})

test('initialization failure rejects every pending query and future queries', async () => {
  const f = fixture()
  try {
    const first = assert.rejects(
      f.client.search('SessionComposition'),
      /Unsupported search catalog/,
    )
    const second = assert.rejects(
      f.client.search('SkillSource'),
      /Unsupported search catalog/,
    )
    f.worker.respond({ kind: 'failed', message: 'Unsupported search catalog' })
    await Promise.all([first, second])
    await assert.rejects(
      f.client.search('cancel'),
      /Unsupported search catalog/,
    )
    assert.equal(f.worker.terminated, true)
  } finally {
    f.cleanup()
  }
})

test('worker transport errors reject pending work and close the worker', async () => {
  for (const type of ['error', 'messageerror']) {
    const f = fixture()
    try {
      const query = assert.rejects(
        f.client.search('SkillSource'),
        /Search worker/,
      )
      f.worker.dispatchEvent(new Event(type))
      await query
      assert.equal(f.worker.terminated, true)
    } finally {
      f.cleanup()
    }
  }
})

test('disposal rejects pending work, is repeatable, and rejects future searches', async () => {
  const f = fixture()
  try {
    const query = assert.rejects(f.client.search('SkillSource'), /disposed/)
    f.client.dispose()
    f.client.dispose()
    await query
    await assert.rejects(f.client.search('SessionComposition'), /disposed/)
    assert.equal(f.worker.terminated, true)
    f.worker.respond({ kind: 'results', id: 0, results: [] })
  } finally {
    f.cleanup()
  }
})
