/**
 * Property/model tests for `InspectionReading`.
 *
 * Behavior exercised:
 * - Interleaved reader actions (`select('first' | '-1' | '1' | 'last')`, `retry`, `cancel`)
 *   and asynchronous out-of-order `load` / `prepare` settlements, transient failures,
 *   and cyclic continuations over both demand-loaded and preloaded chains.
 *
 * Independent oracle:
 * - Uses a small behavioral model parameterized only by `(chainLength, visibleLevel, inFlight)`
 *   to derive which actions are enabled, what target level each enabled action intends,
 *   and what `controlsLevel` / `availability` the reader should observe.
 * - Never calls `expansionControls`, `expansionLevel`, or `reading.availability` to decide
 *   expected behavior, so enabled-action or availability defects are detected directly.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertReaderProperty, fc } from '../../../test/support/property.ts'
import type { ExpansionAction } from '../expansion-controls/expansion-state.ts'
import { InspectionReading, type ReadingView } from './reading-sequence.ts'

const testFile = 'src/shared/type-inspector/reading-sequence.property.test.ts'
const actions: readonly ExpansionAction[] = ['first', '-1', '1', 'last']
const actionArb = fc.constantFrom<ExpansionAction>(...actions)

type LoadOutcome = 'resolve' | 'reject' | 'cycleSelf' | 'cycleEarlier'
type PrepareOutcome = 'resolve' | 'reject'

type Step =
  | { readonly kind: 'select'; readonly action: ExpansionAction }
  | { readonly kind: 'retry' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'settleLoad'; readonly pick: number; readonly outcome: LoadOutcome }
  | { readonly kind: 'settlePrepare'; readonly pick: number; readonly outcome: PrepareOutcome }
  | { readonly kind: 'drainSuccess' }

const demandStepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('select' as const), action: actionArb }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'retry' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'cancel' as const }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('settleLoad' as const),
      pick: fc.nat({ max: 10 }),
      outcome: fc.constantFrom<LoadOutcome>(
        'resolve',
        'resolve',
        'resolve',
        'reject',
        'cycleSelf',
        'cycleEarlier',
      ),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('settlePrepare' as const),
      pick: fc.nat({ max: 10 }),
      outcome: fc.constantFrom<PrepareOutcome>('resolve', 'resolve', 'resolve', 'reject'),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'drainSuccess' as const }) },
)

const preloadedStepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('select' as const), action: actionArb }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'retry' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'cancel' as const }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('settlePrepare' as const),
      pick: fc.nat({ max: 10 }),
      outcome: fc.constantFrom<PrepareOutcome>('resolve', 'resolve', 'reject'),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'drainSuccess' as const }) },
)

/** Reader contract: whether `action` is enabled given chain length, committed level, and expansion-in-flight state. */
function isContractEnabled(
  action: ExpansionAction,
  chainLength: number,
  visibleLevel: number,
  expanding: boolean,
): boolean {
  if (chainLength <= 1) return false
  const effectiveLevel = expanding ? visibleLevel + 1 : visibleLevel
  const hasNext = visibleLevel < chainLength - 1
  if (action === 'first') return chainLength > 2 && effectiveLevel > 0
  if (action === '-1') return effectiveLevel > 0
  if (action === '1') return hasNext
  return chainLength > 2 && hasNext
}

/** Reader contract: the visible level an enabled `action` intends to commit. */
function intendedLevel(
  action: ExpansionAction,
  chainLength: number,
  visibleLevel: number,
  expanding: boolean,
): number {
  if (action === 'first') return 0
  if (action === '-1') return expanding ? visibleLevel : Math.max(0, visibleLevel - 1)
  if (action === '1') return Math.min(chainLength - 1, visibleLevel + 1)
  return chainLength - 1
}

interface PendingLoad {
  readonly address: string
  readonly levelIndex: number
  readonly resolve: (value: ReadingView<string>) => void
  readonly reject: (reason: Error) => void
}

interface PendingPrepare {
  readonly ownerId: number
  readonly view: string
  readonly resolve: () => void
  readonly reject: (reason: Error) => void
}

interface InFlight {
  readonly id: number
  readonly action: ExpansionAction
  readonly startLevel: number
  readonly targetLevel: number
  settled: boolean
  faulted: boolean
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

function observableState(reading: InspectionReading<string>) {
  return {
    level: reading.level,
    view: reading.view,
    loading: reading.loading,
    requesting: reading.requesting,
    failed: reading.failed,
    controlsLevel: reading.controlsLevel,
    availability: { ...reading.availability },
  }
}

/** Runs a generated trace against `InspectionReading` and verifies the small independent behavioral model at every step. */
async function runReadingScenario(options: {
  readonly mode: 'demand' | 'preloaded'
  readonly chainLength: number
  readonly explicitTerminalExpansion: boolean
  readonly steps: readonly Step[]
}): Promise<void> {
  const { mode, chainLength, explicitTerminalExpansion, steps } = options
  const views = Array.from({ length: chainLength }, (_, i) => `${mode}-${i}`) as [
    string,
    ...string[],
  ]
  const addressToIndex = new Map<string, number>()
  for (let i = 1; i < chainLength; i++) addressToIndex.set(`addr-${i}`, i)

  const initialViews: readonly [string, ...string[]] =
    mode === 'preloaded' ? views : [views[0]]
  const initialExpansion =
    mode === 'preloaded'
      ? undefined
      : chainLength === 1
        ? explicitTerminalExpansion
          ? { next: null, multiple: false }
          : undefined
        : { next: 'addr-1', multiple: chainLength > 2 }

  const pendingLoads: PendingLoad[] = []
  const pendingPrepares: PendingPrepare[] = []
  const activeLoads = new Set<string>()
  const resolvedLoads = new Set<string>()
  let callbackViolation: string | null = null
  let actionRejection: { readonly error: unknown } | undefined
  let totalLoadCalls = 0
  let changedCalls = 0

  let visibleLevel = 0
  let lastAction: ExpansionAction = '1'
  let nextIntentId = 0
  let inFlight: InFlight | null = null

  const recordViolation = (message: string) => {
    callbackViolation ??= message
  }

  const isExpanding = () =>
    inFlight !== null &&
    !inFlight.settled &&
    (inFlight.action === '1' || inFlight.action === 'last')

  const reading = new InspectionReading<string>(
    initialViews,
    initialExpansion,
    (address) => {
      totalLoadCalls++
      if (mode !== 'demand') recordViolation('Preloaded reading must never invoke load()')
      if (chainLength <= 1) recordViolation('Terminal inspection must never invoke load()')
      if (activeLoads.has(address)) recordViolation(`Duplicate concurrent load for ${address}`)
      if (resolvedLoads.has(address)) recordViolation(`Refetched already-cached address ${address}`)
      const levelIndex = addressToIndex.get(address)
      if (levelIndex === undefined) {
        recordViolation(`Unknown continuation address ${address}`)
        return Promise.reject(new Error(`Unknown continuation address ${address}`))
      }
      activeLoads.add(address)
      return new Promise<ReadingView<string>>((resolve, reject) => {
        pendingLoads.push({ address, levelIndex, resolve, reject })
      })
    },
    (view) =>
      new Promise<void>((resolve, reject) => {
        pendingPrepares.push({ ownerId: inFlight?.id ?? -1, view, resolve, reject })
      }),
    () => {
      changedCalls++
      if (mode === 'preloaded' && reading.requesting) {
        recordViolation('Preloaded reading must never set requesting=true')
      }
      if (reading.requesting && !reading.loading) {
        recordViolation('requesting=true requires loading=true')
      }
    },
  )

  const assertCallbacks = (context: string) => {
    assert.equal(callbackViolation, null, `${context}: ${callbackViolation ?? ''}`)
    if (actionRejection) {
      throw new Error(`${context}: action rejected instead of reporting failure`, { cause: actionRejection.error })
    }
  }

  const assertModelMatches = (context: string) => {
    assertCallbacks(context)
    const expanding = isExpanding()
    assert.equal(reading.level, visibleLevel, `${context}: visible level mismatch`)
    assert.equal(reading.view, views[visibleLevel], `${context}: visible view mismatch`)
    assert.deepEqual(
      reading.availability,
      {
        expandable: chainLength > 1,
        multiple: chainLength > 2,
        next: visibleLevel < chainLength - 1,
      },
      `${context}: availability mismatch`,
    )
    assert.equal(
      reading.controlsLevel,
      expanding ? visibleLevel + 1 : visibleLevel,
      `${context}: controlsLevel mismatch`,
    )

    if (inFlight && !inFlight.settled) {
      assert.equal(reading.loading, true, `${context}: in-flight action must report loading`)
      assert.equal(reading.failed, false, `${context}: in-flight action must clear failed`)
      if (expanding) {
        const waitingOnLoad = pendingLoads.some(
          (l) => l.levelIndex > inFlight!.startLevel && l.levelIndex <= inFlight!.targetLevel,
        )
        if (waitingOnLoad) {
          assert.equal(
            reading.requesting,
            true,
            `${context}: waiting on unsettled load must report requesting=true`,
          )
        }
      } else {
        assert.equal(reading.requesting, false, `${context}: non-expanding action cannot request`)
      }
    } else {
      assert.equal(reading.loading, false, `${context}: idle reading must not report loading`)
      assert.equal(reading.requesting, false, `${context}: idle reading must not report requesting`)
    }
  }

  const reconcile = (context: string) => {
    assertCallbacks(context)
    if (!inFlight || !inFlight.settled) return
    const finished = inFlight
    inFlight = null
    if (finished.faulted) {
      assert.equal(reading.failed, true, `${context}: faulted action must report failed=true`)
      assert.equal(reading.level, visibleLevel, `${context}: failed action must keep previous view`)
    } else {
      assert.equal(reading.failed, false, `${context}: clean action must not fail`)
      visibleLevel = finished.targetLevel
      assert.equal(reading.level, visibleLevel, `${context}: clean action must commit target level`)
    }
  }

  const runAction = async (
    action: ExpansionAction,
    trigger: () => Promise<void>,
    context: string,
  ) => {
    const expanding = isExpanding()
    const enabled = isContractEnabled(action, chainLength, visibleLevel, expanding)
    const before = observableState(reading)
    const beforeChanged = changedCalls
    const beforeLoads = totalLoadCalls

    if (!enabled) {
      await trigger()
      await flushMicrotasks()
      assert.deepEqual(
        observableState(reading),
        before,
        `${context}: contractually disabled action ${action} must be a no-op`,
      )
      assert.equal(changedCalls, beforeChanged, `${context}: disabled action must not fire changed`)
      assert.equal(totalLoadCalls, beforeLoads, `${context}: disabled action must not trigger loads`)
      return
    }

    lastAction = action
    const intent: InFlight = {
      id: ++nextIntentId,
      action,
      startLevel: visibleLevel,
      targetLevel: intendedLevel(action, chainLength, visibleLevel, expanding),
      settled: false,
      faulted: false,
    }
    inFlight = intent
    void trigger().then(
      () => { intent.settled = true },
      (error: unknown) => {
        actionRejection ??= { error }
        intent.settled = true
      },
    )
    await flushMicrotasks()
    reconcile(context)
  }

  const settleLoad = async (pick: number, outcome: LoadOutcome, context: string) => {
    if (pendingLoads.length === 0) return
    const pending = pendingLoads.splice(pick % pendingLoads.length, 1)[0]!
    activeLoads.delete(pending.address)

    const neededByCurrent =
      isExpanding() &&
      pending.levelIndex > inFlight!.startLevel &&
      pending.levelIndex <= inFlight!.targetLevel
    const before = observableState(reading)

    if (outcome === 'resolve') {
      resolvedLoads.add(pending.address)
      const next = pending.levelIndex + 1 < chainLength ? `addr-${pending.levelIndex + 1}` : null
      pending.resolve({ view: views[pending.levelIndex]!, next })
    } else if (outcome === 'reject') {
      if (neededByCurrent) inFlight!.faulted = true
      pending.reject(new Error(`load failed: ${pending.address}`))
    } else {
      const earlier = [...resolvedLoads, ...activeLoads]
      const cycleTarget =
        outcome === 'cycleEarlier' && earlier.length > 0
          ? earlier[pick % earlier.length]!
          : pending.address
      if (neededByCurrent) inFlight!.faulted = true
      pending.resolve({ view: `cyclic-${pending.address}`, next: cycleTarget })
    }

    await flushMicrotasks()
    reconcile(context)
    if (!neededByCurrent) {
      assert.deepEqual(
        observableState(reading),
        before,
        `${context}: stale/cancelled load settlement (${outcome}) must not change observable state`,
      )
    }
  }

  const settlePrepare = async (pick: number, outcome: PrepareOutcome, context: string) => {
    if (pendingPrepares.length === 0) return
    const pending = pendingPrepares.splice(pick % pendingPrepares.length, 1)[0]!
    const isCurrent = inFlight !== null && !inFlight.settled && pending.ownerId === inFlight.id
    const before = observableState(reading)

    if (outcome === 'resolve') pending.resolve()
    else {
      if (isCurrent) inFlight!.faulted = true
      pending.reject(new Error(`prepare failed: ${pending.view}`))
    }

    await flushMicrotasks()
    reconcile(context)
    if (!isCurrent) {
      assert.deepEqual(
        observableState(reading),
        before,
        `${context}: stale/cancelled prepare settlement (${outcome}) must not change observable state`,
      )
    }
  }

  const drainAll = async (context: string) => {
    let guard = 0
    while ((pendingLoads.length > 0 || pendingPrepares.length > 0) && guard++ < 50) {
      while (pendingLoads.length > 0) await settleLoad(0, 'resolve', `${context}:load`)
      while (pendingPrepares.length > 0) await settlePrepare(0, 'resolve', `${context}:prepare`)
    }
  }

  assertModelMatches('initial')

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    const label = `${mode}[${i}]:${step.kind}`
    if (step.kind === 'select') {
      await runAction(step.action, () => reading.select(step.action), `${label}(${step.action})`)
    } else if (step.kind === 'retry') {
      await runAction(lastAction, () => reading.retry(), `${label}(${lastAction})`)
    } else if (step.kind === 'cancel') {
      reading.cancel()
      inFlight = null
      await flushMicrotasks()
    } else if (step.kind === 'settleLoad') {
      await settleLoad(step.pick, step.outcome, `${label}(${step.outcome})`)
    } else if (step.kind === 'settlePrepare') {
      await settlePrepare(step.pick, step.outcome, `${label}(${step.outcome})`)
    } else {
      await drainAll(label)
    }
    assertModelMatches(label)
  }

  await drainAll('cleanup')
  assertModelMatches('final')
}

test('demand InspectionReading preserves behavioral contract across interleaved actions, out-of-order settlements, failures, retries, cycles and cancellations', async () => {
  const name =
    'demand InspectionReading preserves behavioral contract across interleaved actions, out-of-order settlements, failures, retries, cycles and cancellations'

  await assertReaderProperty(
    name,
    fc.asyncProperty(
      fc.integer({ min: 1, max: 6 }),
      fc.boolean(),
      fc.array(demandStepArb, { minLength: 1, maxLength: 35 }),
      (chainLength, explicitTerminalExpansion, steps) =>
        runReadingScenario({ mode: 'demand', chainLength, explicitTerminalExpansion, steps }),
    ),
    { seed: 2026112101, testFile, runs: 150 },
  )
})

test('preloaded InspectionReading never calls load or signals requesting across async prepare failures, retries and cancellations', async () => {
  const name =
    'preloaded InspectionReading never calls load or signals requesting across async prepare failures, retries and cancellations'

  await assertReaderProperty(
    name,
    fc.asyncProperty(
      fc.integer({ min: 1, max: 6 }),
      fc.array(preloadedStepArb, { minLength: 1, maxLength: 30 }),
      (chainLength, steps) =>
        runReadingScenario({
          mode: 'preloaded',
          chainLength,
          explicitTerminalExpansion: false,
          steps,
        }),
    ),
    { seed: 2026112102, testFile, runs: 120 },
  )
})

test('revisiting already-loaded demand levels never re-fetches or announces requesting', async () => {
  const name =
    'revisiting already-loaded demand levels never re-fetches or announces requesting'

  await assertReaderProperty(
    name,
    fc.asyncProperty(
      fc.integer({ min: 2, max: 6 }).chain((chainLength) =>
        fc.tuple(
          fc.constant(chainLength),
          fc.integer({ min: 1, max: chainLength - 1 }),
          fc.array(actionArb, { minLength: 1, maxLength: 30 }),
        ),
      ),
      async ([chainLength, loadedDepth, navActions]) => {
        const views = Array.from({ length: chainLength }, (_, i) => `v-${i}`)
        let loadCount = 0
        let sawRequestingDuringRevisit = false
        let revisitPhase = false

        const reading = new InspectionReading<string>(
          [views[0]!],
          { next: 'addr-1', multiple: chainLength > 2 },
          async (address) => {
            loadCount++
            const idx = Number(address.slice('addr-'.length))
            return {
              view: views[idx]!,
              next: idx + 1 < chainLength ? `addr-${idx + 1}` : null,
            }
          },
          async () => {},
          () => {
            if (revisitPhase && reading.requesting) sawRequestingDuringRevisit = true
          },
        )

        for (let step = 0; step < loadedDepth; step++) await reading.select('1')
        assert.equal(reading.level, loadedDepth)
        assert.equal(loadCount, loadedDepth)

        revisitPhase = true
        let expectedLevel = loadedDepth
        for (const action of navActions) {
          if (action === '1' && expectedLevel >= loadedDepth) continue
          if (action === 'last' && loadedDepth < chainLength - 1) continue

          const enabled = isContractEnabled(action, chainLength, expectedLevel, false)
          await reading.select(action)
          if (enabled) expectedLevel = intendedLevel(action, chainLength, expectedLevel, false)

          assert.equal(reading.level, expectedLevel)
          assert.equal(reading.view, views[expectedLevel])
          assert.equal(reading.loading, false)
          assert.equal(reading.requesting, false)
          assert.equal(reading.failed, false)
        }

        assert.equal(loadCount, loadedDepth, 'Revisiting cached levels must not re-fetch')
        assert.equal(
          sawRequestingDuringRevisit,
          false,
          'Revisiting cached levels must not announce requesting=true',
        )
      },
    ),
    { seed: 2026112103, testFile, runs: 100 },
  )
})

test('multi-hop full expansion recovers via retry() without re-fetching earlier successful hops', async () => {
  const name =
    'multi-hop full expansion recovers via retry() without re-fetching earlier successful hops'

  await assertReaderProperty(
    name,
    fc.asyncProperty(
      fc.integer({ min: 3, max: 6 }).chain((chainLength) =>
        fc.tuple(
          fc.constant(chainLength),
          fc.array(fc.integer({ min: 0, max: 2 }), {
            minLength: chainLength - 1,
            maxLength: chainLength - 1,
          }),
        ),
      ),
      async ([chainLength, failuresPerHop]) => {
        const views = Array.from({ length: chainLength }, (_, i) => `hop-${i}`)
        const attempts = new Map<number, number>()

        const reading = new InspectionReading<string>(
          [views[0]!],
          { next: 'addr-1', multiple: true },
          async (address) => {
            const hop = Number(address.slice('addr-'.length))
            const seen = attempts.get(hop) ?? 0
            attempts.set(hop, seen + 1)
            if (seen < failuresPerHop[hop - 1]!) {
              throw new Error(`transient failure on hop ${hop} attempt ${seen + 1}`)
            }
            return {
              view: views[hop]!,
              next: hop + 1 < chainLength ? `addr-${hop + 1}` : null,
            }
          },
          async () => {},
          () => {},
        )

        const totalExpectedFailures = failuresPerHop.reduce((a, b) => a + b, 0)
        await reading.select('last')

        let retries = 0
        while (reading.failed) {
          assert.equal(reading.level, 0, 'Partial failure must preserve initial visible level')
          assert.equal(reading.view, views[0])
          assert.equal(reading.loading, false)
          assert.equal(reading.requesting, false)
          retries++
          assert.ok(retries <= totalExpectedFailures + 1)
          await reading.retry()
        }

        assert.equal(retries, totalExpectedFailures)
        assert.equal(reading.level, chainLength - 1)
        assert.equal(reading.view, views[chainLength - 1])
        assert.equal(reading.failed, false)
        assert.equal(reading.availability.next, false)

        for (let hop = 1; hop < chainLength; hop++) {
          assert.equal(
            attempts.get(hop),
            failuresPerHop[hop - 1]! + 1,
            `Hop ${hop} must retain earlier successful fetch`,
          )
        }
      },
    ),
    { seed: 2026112104, testFile, runs: 100 },
  )
})
