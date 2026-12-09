import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InspectionReading, type ReadingView } from './reading-sequence.ts'
import { expansionControls } from '../expansion-controls/expansion-state.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

test('verified availability exposes both controls before expansions are downloaded', async () => {
  const calls: string[] = []
  const reading = new InspectionReading(
    ['initial'],
    { next: 'one', multiple: true },
    async (address) => {
      calls.push(address)
      if (address === 'one') return { view: 'expanded', next: 'two' }
      return { view: 'full', next: null }
    },
    async () => {},
    () => {},
  )
  assert.deepEqual(
    expansionControls(0, reading.availability)
      .filter((c) => !c.hidden)
      .map((c) => c.action),
    ['-1', '1', 'last'],
  )
  await reading.select('1')
  assert.equal(reading.view, 'expanded')
  assert.deepEqual(calls, ['one'])
  await reading.select('last')
  assert.equal(reading.view, 'full')
  assert.equal(reading.availability.next, false)
  await reading.select('-1')
  assert.equal(reading.view, 'expanded')
  await reading.select('first')
  assert.equal(reading.view, 'initial')
  await reading.select('last')
  assert.equal(reading.view, 'full')
  assert.deepEqual(calls, ['one', 'two'])
})

test('a partial preview gains Fully expand and Reset when a later answer establishes another level', async () => {
  const calls: string[] = []
  const reading = new InspectionReading(
    ['partial'],
    { next: 'one', multiple: false },
    async (address) => {
      calls.push(address)
      if (address === 'one') return { view: 'complete', next: 'two', multiple: true }
      return { view: 'nested', next: null }
    },
    async () => {},
    () => {},
  )
  await reading.select('last')
  assert.deepEqual(calls, [], 'a partial preview alone cannot offer Fully expand')
  await reading.select('1')
  assert.equal(reading.view, 'complete')
  await reading.select('last')
  assert.equal(reading.view, 'nested')
  await reading.select('first')
  assert.equal(reading.view, 'partial')
  await reading.select('last')
  assert.equal(reading.view, 'nested')
  assert.deepEqual(calls, ['one', 'two'])
})

test('a failed full expansion preserves the visible view and retries from retained work', async () => {
  let attempts = 0
  const one = deferred<ReadingView<string>>()
  const two = deferred<ReadingView<string>>()
  const reading = new InspectionReading(
    ['initial'],
    { next: 'one', multiple: true },
    async (address) => {
      if (address === 'one') return one.promise
      if (++attempts === 1) return two.promise
      return { view: 'full', next: null }
    },
    async () => {},
    () => {},
  )
  const pending = reading.select('last')
  assert.equal(reading.view, 'initial')
  one.resolve({ view: 'expanded', next: 'two' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reading.view, 'initial')
  two.reject(new Error('temporarily unavailable'))
  await pending
  assert.equal(reading.failed, true)
  assert.equal(reading.loading, false)
  assert.equal(reading.view, 'initial')
  await reading.retry()
  assert.equal(reading.view, 'full')
  assert.equal(reading.failed, false)
  assert.equal(attempts, 2)
})

test('reset and disposal invalidate an in-flight selection without losing the current view', async () => {
  const pending = deferred<ReadingView<string>>()
  const reading = new InspectionReading(
    ['initial'],
    { next: 'one', multiple: true },
    async (address) => {
      if (address === 'one') return { view: 'expanded', next: 'two' }
      return pending.promise
    },
    async () => {},
    () => {},
  )
  await reading.select('1')
  const full = reading.select('last')
  await reading.select('first')
  pending.resolve({ view: 'full', next: null })
  await full
  assert.equal(reading.view, 'initial')
  assert.equal(reading.loading, false)
  const another = reading.select('last')
  reading.cancel()
  await another
  assert.equal(reading.view, 'initial')
  await reading.select('last')
  assert.equal(reading.view, 'full')
})

test('token readiness is part of the visible commit and failure can retry', async () => {
  let fail = true
  const reading = new InspectionReading(
    ['initial', 'expanded'],
    undefined,
    async () => {
      throw Error('Unexpected fetch')
    },
    async (view) => {
      if (view === 'expanded' && fail) throw Error('Token asset unavailable')
    },
    () => {},
  )
  await reading.select('1')
  assert.equal(reading.view, 'initial')
  assert.equal(reading.failed, true)
  fail = false
  await reading.retry()
  assert.equal(reading.view, 'expanded')
  assert.equal(reading.availability.multiple, false)
})

test('concurrent selection shares transport and a cyclic continuation fails without replacing content', async () => {
  let requests = 0
  const pending = deferred<ReadingView<string>>()
  const reading = new InspectionReading(
    ['initial'],
    { next: 'one', multiple: true },
    async () => {
      requests++
      return pending.promise
    },
    async () => {},
    () => {},
  )
  const first = reading.select('1')
  const second = reading.select('last')
  pending.resolve({ view: 'bad', next: 'one' })
  await Promise.all([first, second])
  assert.equal(requests, 1)
  assert.equal(reading.view, 'initial')
  assert.equal(reading.failed, true)
})

test('terminal inspections have no expansion controls or network work', async () => {
  const reading = new InspectionReading(
    ['initial'],
    { next: null, multiple: false },
    async () => {
      throw Error('Unexpected fetch')
    },
    async () => {},
    () => {},
  )
  assert.ok(expansionControls(0, reading.availability).every((c) => c.hidden))
  await reading.select('1')
  assert.equal(reading.loading, false)
  assert.equal(reading.failed, false)
  assert.throws(
    () =>
      new InspectionReading(
        ['initial'],
        { next: null, multiple: true },
        async () => ({ view: '', next: null }),
        async () => {},
        () => {},
      ),
    /verified next/,
  )
})

test('collapse cancels pending expansion at the current visible view, including the initial view', async () => {
  for (const current of [0, 1]) {
    const pending = deferred<ReadingView<string>>()
    const reading = new InspectionReading(
      ['initial'],
      { next: 'one', multiple: true },
      async (address) => {
        if (current === 1 && address === 'one')
          return { view: 'expanded', next: 'two' }
        return pending.promise
      },
      async () => {},
      () => {},
    )
    if (current === 1) await reading.select('1')
    const original = reading.view
    const loading = reading.select('1')
    assert.equal(reading.controlsLevel, current + 1)
    await reading.select('-1')
    pending.resolve({ view: 'late', next: null })
    await loading
    assert.equal(reading.view, original)
    assert.equal(reading.controlsLevel, current)
    assert.equal(reading.loading, false)
  }
})

test('a level is shown as requested exactly while its answer is outstanding: not for a level already loaded, and not after collapse, failure or success', async () => {
  const one = deferred<ReadingView<string>>()
  const two = deferred<ReadingView<string>>()
  const seen: boolean[] = []
  const reading: InspectionReading<string> = new InspectionReading(
    ['initial'],
    { next: 'one', multiple: true },
    (address) => (address === 'one' ? one.promise : two.promise),
    async () => {},
    () => seen.push(reading.requesting),
  )
  const expanding = reading.select('1')
  assert.equal(reading.requesting, true, 'waiting for level one')
  assert.equal(reading.view, 'initial', 'the level shown stays while it waits')
  one.resolve({ view: 'expanded', next: 'two' })
  await expanding
  assert.equal(reading.requesting, false, 'answered')
  assert.equal(reading.view, 'expanded')

  // Back to a level already loaded asks nothing, so nothing is said to be loading.
  seen.length = 0
  await reading.select('first')
  await reading.select('1')
  assert.deepEqual(seen.filter(Boolean), [])

  // Collapsing while a level is outstanding ends the wait at once; the late answer changes nothing.
  const waiting = reading.select('1')
  assert.equal(reading.requesting, true)
  await reading.select('-1')
  assert.equal(reading.requesting, false, 'collapsed while waiting')
  two.reject(new Error('unavailable'))
  await waiting
  assert.equal(reading.requesting, false)
  assert.equal(reading.failed, false, 'the cancelled request does not report its failure')
  assert.equal(reading.view, 'expanded')
})

test('a failed request ends its wait and says so', async () => {
  const one = deferred<ReadingView<string>>()
  const reading = new InspectionReading(['initial'], { next: 'one', multiple: false }, () => one.promise, async () => {}, () => {})
  const pending = reading.select('1')
  assert.equal(reading.requesting, true)
  one.reject(new Error('unavailable'))
  await pending
  assert.equal(reading.requesting, false)
  assert.equal(reading.failed, true)
  assert.equal(reading.view, 'initial')
})
