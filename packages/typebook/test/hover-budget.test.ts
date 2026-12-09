import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HoverBudgetGate, type HoverBudget } from '../src/hover-budget.ts'

/** A request that finishes when told to, recording the budget in effect when it started and ended. */
function deferred() {
  let finish!: () => void
  const done = new Promise<void>((resolve) => (finish = resolve))
  return { done, finish }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

function gate() {
  const log: string[] = []
  let setting: HoverBudget = 'compact'
  const changes: { budget: HoverBudget; finish: () => void; fail: (error: Error) => void }[] = []
  const budgets = new HoverBudgetGate(
    (budget) =>
      new Promise<void>((resolve, reject) => {
        log.push(`change ${budget}`)
        changes.push({
          budget,
          finish: () => {
            setting = budget
            resolve()
          },
          fail: reject,
        })
      }),
  )
  const hover = (name: string, budget: HoverBudget, request = deferred()) => {
    const result = budgets.hover(budget, async () => {
      log.push(`start ${name} under ${setting}`)
      await request.done
      log.push(`end ${name} under ${setting}`)
      return name
    })
    return { result, finish: request.finish }
  }
  return { budgets, log, changes, hover, setting: () => setting }
}

test('hovers under the budget in effect run together; another budget waits for them, then the setting changes once', async () => {
  const { log, changes, hover } = gate()
  const a = hover('a', 'compact')
  const b = hover('b', 'compact')
  const full = hover('full', 'complete')
  const late = hover('late', 'compact')
  await tick()
  assert.deepEqual(log, ['start a under compact', 'start b under compact'], 'the complete hover waits; a later compact one waits behind it')
  a.finish()
  await tick()
  assert.equal(changes.length, 0, 'b is still running under compact')
  b.finish()
  await tick()
  assert.deepEqual(changes.map((change) => change.budget), ['complete'])
  changes[0]!.finish()
  await tick()
  assert.equal(log.at(-1), 'start full under complete')
  full.finish()
  await tick()
  assert.equal(changes[1]?.budget, 'compact')
  changes[1]!.finish()
  await tick()
  late.finish()
  assert.deepEqual(await Promise.all([a.result, b.result, full.result, late.result]), ['a', 'b', 'full', 'late'])
  assert.deepEqual(log, [
    'start a under compact',
    'start b under compact',
    'end a under compact',
    'end b under compact',
    'change complete',
    'start full under complete',
    'end full under complete',
    'change compact',
    'start late under compact',
    'end late under compact',
  ])
})

test('work that needs the setting unchanging waits for a change in progress, and holds off the next', async () => {
  const { budgets, log, changes, hover } = gate()
  const full = hover('full', 'complete')
  await tick()
  let snapshotRunning = false
  const snapshot = budgets.steady(async () => {
    snapshotRunning = true
    log.push('snapshot')
    await tick()
    return 'read'
  })
  await tick()
  assert.equal(snapshotRunning, false, 'not during the change')
  changes[0]!.finish()
  await tick()
  full.finish()
  assert.equal(await full.result, 'full')
  assert.equal(await snapshot, 'read')
  assert.ok(log.indexOf('snapshot') > log.indexOf('change complete'))

  const steadyRequest = deferred()
  const steady = budgets.steady(() => steadyRequest.done)
  const compact = hover('compact', 'compact')
  await tick()
  assert.equal(changes.length, 1, 'no change while the steady work runs')
  steadyRequest.finish()
  await steady
  await tick()
  assert.equal(changes[1]?.budget, 'compact')
  changes[1]!.finish()
  await tick()
  compact.finish()
  assert.equal(await compact.result, 'compact')
})

test('a failed change fails the hover that needed it and leaves the setting to be made again', async () => {
  const { log, changes, hover } = gate()
  const full = hover('full', 'complete')
  await tick()
  changes[0]!.fail(new Error('server closed'))
  await assert.rejects(full.result, /server closed/)
  const compact = hover('compact', 'compact')
  await tick()
  assert.equal(changes[1]?.budget, 'compact', 'the setting is not known, so even the usual budget is set')
  changes[1]!.finish()
  await tick()
  compact.finish()
  assert.equal(await compact.result, 'compact')
  assert.ok(!log.includes('start full under compact'))
})
