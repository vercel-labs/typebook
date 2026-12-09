import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertReaderProperty, fc } from '../../../test/support/property.ts'
import {
  expansionAction,
  expansionControls,
  expansionLevel,
  type ExpansionAction,
  type ExpansionAvailability,
} from './expansion-state.ts'

const testFile = 'src/shared/expansion-controls/expansion-state.test.ts'
const canonicalActions: readonly ExpansionAction[] = ['first', '-1', '1', 'last']
const actionArb = fc.constantFrom<ExpansionAction>(...canonicalActions)

test('only meaningful controls appear for one, two, and several reading views', () => {
  const visible = (level: number, count: number) =>
    expansionControls(level, count)
      .filter((control) => !control.hidden)
      .map((control) => control.action)
  assert.deepEqual(visible(0, 1), [])
  assert.deepEqual(visible(0, 2), ['-1', '1'])
  assert.deepEqual(visible(1, 2), ['-1', '1'])
  assert.deepEqual(visible(0, 4), ['-1', '1', 'last'])
  assert.deepEqual(visible(1, 4), ['first', '-1', '1', 'last'])
})

test('advance, jump, collapse and reset keep control availability in sync', () => {
  for (const count of [2, 3, 5]) {
    let level = 0
    for (const action of ['1', 'last', '-1', 'first'] as const) {
      level = expansionLevel(level, action, count)
      const controls = expansionControls(level, count)
      for (const control of controls) {
        if (!control.hidden) {
          assert.equal(
            control.disabled,
            expansionLevel(level, control.action, count) === level,
            `${control.action} at ${level}/${count}`,
          )
        }
      }
    }
    assert.equal(level, 0)
    assert.equal(expansionLevel(0, '-1', count), 0)
    assert.equal(expansionLevel(count - 1, '1', count), count - 1)
  }
})

/**
 * Property tests for expansion controls.
 *
 * Structured into two explicitly separated groups:
 * 1. Independent reader-contract behavioral laws — expectations are derived
 *    directly from the reader contract for `(level, count)` and demand-mode
 *    `ExpansionAvailability`, without using another subject function as oracle.
 * 2. Subject-to-subject consistency checks — verifies agreement between
 *    `expansionControls`, `expansionAction`, and `expansionLevel`, and between
 *    numeric `count` and derived `ExpansionAvailability`.
 */

const commandForAction: Readonly<Record<ExpansionAction, string>> = {
  first: '--reset-type',
  '-1': '--collapse-type',
  '1': '--expand-type',
  last: '--fully-expand-type',
}

/** Reader contract: visible controls for `count` views at `level`. */
function expectedVisibleActions(level: number, count: number): readonly ExpansionAction[] {
  if (count <= 1) return []
  if (count === 2) return ['-1', '1']
  if (level === 0) return ['-1', '1', 'last']
  return ['first', '-1', '1', 'last']
}

/** Reader contract: whether `action` is enabled (visible and actionable) for `count` views at `level`. */
function expectedEnabledAction(action: ExpansionAction, level: number, count: number): boolean {
  if (count <= 1) return false
  if (action === 'first') return count > 2 && level > 0
  if (action === '-1') return level > 0
  if (action === '1') return level < count - 1
  return count > 2 && level < count - 1
}

/** Reader contract: resulting level after taking `action` from `level` among `count` views. */
function expectedTransition(level: number, action: ExpansionAction, count: number): number {
  if (action === 'first') return 0
  if (action === 'last') return count - 1
  if (action === '1') return Math.min(count - 1, level + 1)
  return Math.max(0, level - 1)
}

// --- 1. Independent reader-contract behavioral laws ---

test('behavioral law: valid actions, visibility, command dispatch, and level transitions follow the reader contract', async () => {
  const name =
    'behavioral law: valid actions, visibility, command dispatch, and level transitions follow the reader contract'

  const unknownCommandArb = fc.oneof(
    fc.constantFrom(
      '',
      ' --expand-type',
      '--expand-type ',
      '--EXPAND-TYPE',
      'expand-type',
      '--close-inspection',
      '--open-inspection',
    ),
    fc.string({ maxLength: 30 }).filter((s) => !Object.values(commandForAction).includes(s)),
  )

  await assertReaderProperty(
    name,
    fc.property(
      fc.integer({ min: 1, max: 12 }),
      fc.array(actionArb, { minLength: 1, maxLength: 40 }),
      unknownCommandArb,
      (count, sequence, unknownCommand) => {
        let modelLevel = 0
        let actualLevel = 0

        for (const action of sequence) {
          modelLevel = expectedTransition(modelLevel, action, count)
          actualLevel = expansionLevel(actualLevel, action, count)
          assert.equal(
            actualLevel,
            modelLevel,
            `transition ${action} for count=${count} disagreed with reader contract`,
          )
          assert.ok(actualLevel >= 0 && actualLevel < count)

          const controls = expansionControls(modelLevel, count)
          assert.deepEqual(
            controls.map((c) => c.action),
            canonicalActions,
            'controls must retain canonical UI order',
          )
          assert.deepEqual(
            controls.filter((c) => !c.hidden).map((c) => c.action),
            expectedVisibleActions(modelLevel, count),
            `visible controls at ${modelLevel}/${count}`,
          )

          for (const control of controls) {
            assert.equal(control.command, commandForAction[control.action])
            const shouldBeEnabled = expectedEnabledAction(control.action, modelLevel, count)
            assert.equal(
              !control.hidden && !control.disabled,
              shouldBeEnabled,
              `enabled state for ${control.action} at ${modelLevel}/${count}`,
            )
            assert.equal(
              expansionAction(control.command, modelLevel, count),
              shouldBeEnabled ? control.action : undefined,
              `command dispatch for ${control.command} at ${modelLevel}/${count}`,
            )
          }

          assert.equal(
            expansionAction(unknownCommand, modelLevel, count),
            undefined,
            `unknown command ${JSON.stringify(unknownCommand)} must be rejected`,
          )
        }
      },
    ),
    { seed: 2026112105, testFile, runs: 200 },
  )
})

test('behavioral law: stepwise navigation reaches exact jump endpoints, adjacent steps invert, and endpoints are idempotent', async () => {
  const name =
    'behavioral law: stepwise navigation reaches exact jump endpoints, adjacent steps invert, and endpoints are idempotent'

  await assertReaderProperty(
    name,
    fc.property(
      fc.integer({ min: 1, max: 15 }).chain((count) =>
        fc.tuple(fc.constant(count), fc.integer({ min: 0, max: count - 1 })),
      ),
      ([count, start]) => {
        let forward = start
        let forwardSteps = 0
        while (expansionAction('--expand-type', forward, count) === '1') {
          const next = expansionLevel(forward, '1', count)
          assert.equal(next, forward + 1)
          forward = next
          forwardSteps++
          assert.ok(forwardSteps <= count)
        }
        assert.equal(forward, count - 1)
        assert.equal(forwardSteps, count - 1 - start)
        assert.equal(expansionLevel(start, 'last', count), count - 1)
        assert.equal(expansionAction('--expand-type', forward, count), undefined)
        assert.equal(expansionAction('--fully-expand-type', forward, count), undefined)

        let backward = start
        let backwardSteps = 0
        while (expansionAction('--collapse-type', backward, count) === '-1') {
          const next = expansionLevel(backward, '-1', count)
          assert.equal(next, backward - 1)
          backward = next
          backwardSteps++
          assert.ok(backwardSteps <= count)
        }
        assert.equal(backward, 0)
        assert.equal(backwardSteps, start)
        assert.equal(expansionLevel(start, 'first', count), 0)
        assert.equal(expansionAction('--collapse-type', backward, count), undefined)
        assert.equal(expansionAction('--reset-type', backward, count), undefined)

        if (start < count - 1) {
          assert.equal(expansionLevel(expansionLevel(start, '1', count), '-1', count), start)
        }
        if (start > 0) {
          assert.equal(expansionLevel(expansionLevel(start, '-1', count), '1', count), start)
        }

        assert.equal(expansionLevel(expansionLevel(start, 'first', count), 'first', count), 0)
        assert.equal(expansionLevel(expansionLevel(start, 'last', count), 'last', count), count - 1)
      },
    ),
    { seed: 2026112106, testFile, runs: 200 },
  )
})

test('behavioral law: demand-mode ExpansionAvailability shapes enforce boundary and command-dispatch contract', async () => {
  const name =
    'behavioral law: demand-mode ExpansionAvailability shapes enforce boundary and command-dispatch contract'

  // Valid semantic availability states: `multiple` requires `expandable`, and `!expandable` implies `!next`.
  const availabilityArb: fc.Arbitrary<ExpansionAvailability> = fc.oneof(
    fc.constant<ExpansionAvailability>({
      expandable: false,
      multiple: false,
      next: false,
    }),
    fc.record<ExpansionAvailability>({
      expandable: fc.constant(true),
      multiple: fc.boolean(),
      next: fc.boolean(),
    }),
  )

  await assertReaderProperty(
    name,
    fc.property(
      fc.integer({ min: 0, max: 10 }),
      availabilityArb,
      (level, availability) => {
        const controls = expansionControls(level, availability)
        const byAction = new Map(controls.map((c) => [c.action, c]))

        if (!availability.expandable) {
          assert.ok(controls.every((c) => c.hidden))
          for (const action of canonicalActions) {
            assert.equal(expansionAction(commandForAction[action], level, availability), undefined)
          }
          return
        }

        if (!availability.next) {
          assert.equal(byAction.get('1')!.disabled, true)
          assert.equal(byAction.get('last')!.disabled, true)
          assert.equal(expansionAction('--expand-type', level, availability), undefined)
          assert.equal(expansionAction('--fully-expand-type', level, availability), undefined)
        } else {
          assert.equal(byAction.get('1')!.hidden, false)
          assert.equal(byAction.get('1')!.disabled, false)
          assert.equal(expansionAction('--expand-type', level, availability), '1')
          assert.equal(byAction.get('last')!.hidden, !availability.multiple)
          assert.equal(
            expansionAction('--fully-expand-type', level, availability),
            availability.multiple ? 'last' : undefined,
          )
        }

        if (level === 0) {
          assert.equal(byAction.get('first')!.hidden, true)
          assert.equal(byAction.get('first')!.disabled, true)
          assert.equal(byAction.get('-1')!.disabled, true)
          assert.equal(expansionAction('--reset-type', level, availability), undefined)
          assert.equal(expansionAction('--collapse-type', level, availability), undefined)
        } else {
          assert.equal(byAction.get('-1')!.hidden, false)
          assert.equal(byAction.get('-1')!.disabled, false)
          assert.equal(expansionAction('--collapse-type', level, availability), '-1')
          assert.equal(byAction.get('first')!.hidden, !availability.multiple)
          assert.equal(
            expansionAction('--reset-type', level, availability),
            availability.multiple ? 'first' : undefined,
          )
        }
      },
    ),
    { seed: 2026112108, testFile, runs: 200 },
  )
})

// --- 2. Subject-to-subject consistency checks ---

test('subject consistency: count overload agrees with derived ExpansionAvailability and expansionLevel movement', async () => {
  const name =
    'subject consistency: count overload agrees with derived ExpansionAvailability and expansionLevel movement'

  await assertReaderProperty(
    name,
    fc.property(
      fc.integer({ min: 1, max: 15 }).chain((count) =>
        fc.tuple(fc.constant(count), fc.integer({ min: 0, max: count - 1 })),
      ),
      ([count, level]) => {
        const derivedAvailability: ExpansionAvailability = {
          expandable: count > 1,
          multiple: count > 2,
          next: level < count - 1,
        }
        const fromCount = expansionControls(level, count)
        assert.deepEqual(fromCount, expansionControls(level, derivedAvailability))

        for (const control of fromCount) {
          assert.equal(
            expansionAction(control.command, level, count),
            expansionAction(control.command, level, derivedAvailability),
          )
          if (!control.hidden) {
            assert.equal(
              control.disabled,
              expansionLevel(level, control.action, count) === level,
              `visible control ${control.action} disabled flag disagrees with expansionLevel`,
            )
          }
          const dispatched = expansionAction(control.command, level, count)
          if (dispatched !== undefined) {
            assert.notEqual(
              expansionLevel(level, dispatched, count),
              level,
              `dispatched action ${dispatched} at ${level}/${count} must move expansionLevel`,
            )
          }
        }
      },
    ),
    { seed: 2026112107, testFile, runs: 250 },
  )
})
