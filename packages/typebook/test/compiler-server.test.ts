// Startup and shutdown of the compiler's server and API session, as a server
// observes them. Each scenario runs the production owner and the installed API
// client against a scripted server in a process of its own
// (`fixtures/compiler-server-scenarios.ts`). A request that cannot be written
// escapes the client and ends that process, as it would end the reader, so
// every scenario must also end on its own with code 0.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ReleaseReport } from '../src/lsp-connection.ts'

interface Observed {
  /** What the scripted server observed, in order. */
  readonly events: readonly string[]
  /** Uses of the API session after the server was asked to stop. */
  readonly violations: readonly string[]
  readonly release: ReleaseReport
}

interface Closed extends Observed {
  readonly closed: 'cleanly' | 'with failure'
  readonly message?: string
}

const fixture = fileURLToPath(new URL('./fixtures/compiler-server-scenarios.ts', import.meta.url))
const handshake = ['lsp:initialize', 'lsp:initialized', 'lsp:custom/initializeAPISession']
const serverStopped = ['lsp:shutdown', 'lsp:end', 'exit']

async function scenario<T>(name: string, script = fixture): Promise<T> {
  const child = spawn(process.execPath, [script, name], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 })
  let output = ''
  let errors = ''
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
  child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString() })
  const [code, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null]
  assert.deepEqual({ code, signal }, { code: 0, signal: null }, `the scenario did not end on its own and without an escaped error:\n${errors}${output}`)
  return JSON.parse(output) as T
}

function sessionUses(events: readonly string[]): string[] {
  return events.filter((event) => event.startsWith('api:'))
}

test('opening names the session without connecting to it, and closing without demand is clean', async () => {
  const result = await scenario<Closed>('no demand')
  assert.deepEqual(result.events, [...handshake, ...serverStopped], 'the server never saw its API session used')
  assert.equal(result.closed, 'cleanly')
  assert.equal(result.release.clean, true)
  assert.deepEqual(result.violations, [])
})

test('an owner that gives up just after the session is named leaves nothing connecting to a stopping server', async () => {
  const result = await scenario<Observed & { readonly opened: boolean }>('abort after the session is named')
  assert.deepEqual(result.violations, [])
  assert.deepEqual(sessionUses(result.events), [], 'nothing was asked of the session, so nothing may connect to it')
  assert.equal(result.release.clean, true, JSON.stringify(result))
  assert.deepEqual(result.events.slice(-serverStopped.length), serverStopped)
})

test('a session named after its owner gave up is never connected', async () => {
  const result = await scenario<Observed & { readonly opened: boolean }>('abort before the session is named')
  assert.equal(result.opened, false, 'the start was abandoned while the server had not answered')
  assert.equal(result.release.clean, true, JSON.stringify(result))
  assert.deepEqual(result.violations, [])
  assert.deepEqual(sessionUses(result.events), [])
})

test('the first question connects the session, and closing ends it before the server goes', async () => {
  const result = await scenario<Closed & { readonly answer: unknown; readonly beforeDemand: readonly string[] }>('first demand')
  assert.deepEqual(result.beforeDemand, handshake, 'an opened server holds no session connection until it is asked something')
  assert.deepEqual(result.answer, { answered: 'readConfigFile first' })
  assert.deepEqual(sessionUses(result.events), ['api:connect', 'api:initialize', 'api:readConfigFile first', 'api:closed'], 'the client ended the session; the server did not have to drop it')
  assert.equal(result.closed, 'cleanly')
  assert.equal(result.release.clean, true)
  assert.deepEqual(result.violations, [])
})

test('closing waits for admitted work, answers what it goes on to ask, and refuses new work', async () => {
  const result = await scenario<Closed & { readonly answers: unknown; readonly late: string; readonly whileWorkWaited: readonly string[] }>('close during admitted work')
  assert.deepEqual(
    result.answers,
    [{ answered: 'readConfigFile first' }, { answered: 'readConfigFile second' }, { answered: 'readConfigFile third' }],
    'admitted work got every answer, including those it asked for after closing began',
  )
  assert.equal(result.late, 'refused')
  assert.equal(result.events.some((event) => event.includes('late')), false, 'refused work never reached the server')
  assert.deepEqual(
    result.whileWorkWaited.filter((event) => event === 'api:closed' || event === 'api:dropped' || event.startsWith('lsp:shutdown') || event === 'lsp:end'),
    [],
    'nothing was closed while admitted work was waiting for its answer',
  )
  assert.deepEqual(sessionUses(result.events), [
    'api:connect', 'api:initialize', 'api:readConfigFile first', 'api:readConfigFile second', 'api:readConfigFile third', 'api:closed',
  ])
  assert.equal(result.closed, 'cleanly')
  assert.equal(result.release.clean, true)
  assert.deepEqual(result.violations, [])
})

test('closing waits for every overlapping computation, including questions asked after another finishes', async () => {
  const result = await scenario<Closed & { readonly firstAnswer: unknown; readonly secondAnswers: unknown; readonly whileSecondWaited: readonly string[] }>('close during overlapping work')
  assert.deepEqual(result.firstAnswer, { answered: 'readConfigFile first' })
  assert.deepEqual(result.secondAnswers, [{ answered: 'readConfigFile second' }, { answered: 'readConfigFile third' }])
  assert.equal(result.whileSecondWaited.includes('api:closed'), false, 'one completed computation did not close the other’s session')
  assert.deepEqual(sessionUses(result.events), [
    'api:connect', 'api:initialize', 'api:readConfigFile first', 'api:readConfigFile second', 'api:readConfigFile third', 'api:closed',
  ])
  assert.equal(result.closed, 'cleanly')
  assert.equal(result.release.clean, true)
  assert.deepEqual(result.violations, [])
})

test('concurrent and repeated closes share one result', async () => {
  const result = await scenario<Observed & { readonly sameResult: boolean }>('repeated close')
  assert.equal(result.sameResult, true)
  assert.equal(result.release.clean, true)
  assert.equal(result.events.filter((event) => event === 'lsp:shutdown').length, 1)
  assert.equal(result.events.filter((event) => event === 'api:closed').length, 1)
  assert.deepEqual(result.violations, [])
})

test('work that outlasts the grace period keeps its session, and the close fails within its bounds', async () => {
  const result = await scenario<Closed & { readonly elapsedMs: number }>('work outlasts grace')
  assert.equal(result.closed, 'with failure')
  assert.match(result.message ?? '', /the API session did not close cleanly: No end of admitted compiler work within/)
  assert.equal(result.release.released, true, 'the server is gone when the close settles')
  assert.ok(result.elapsedMs >= 1_900, `the work was given the grace period (${result.elapsedMs}ms)`)
  assert.ok(result.elapsedMs < 4_500, `grace and observation bound the close (${result.elapsedMs}ms)`)
  assert.equal(result.events.includes('api:closed'), false, 'the session was not closed under work still using it')
  assert.ok(result.events.includes('api:dropped'), 'the session ended with the server')
  assert.deepEqual(result.violations, [])
})

const realCompiler = fileURLToPath(new URL('./fixtures/compiler-work-scenarios.ts', import.meta.url))
for (const [mode, behavior] of [
  ['first-parse', 'closing waits for the first temporary parse, including lazy API initialization'],
  ['first-use', 'closing waits for the first computation, including source synchronization'],
  ['nested', 'an admitted computation keeps its state and nested parses while new requests are refused'],
  ['deadline', 'a computation outliving shutdown grace cannot begin another nested operation'],
  ['escaped', 'an escaped continuation cannot reuse a finished computation’s admission'],
] as const) {
  test(behavior, async () => {
    assert.deepEqual(await scenario(mode, realCompiler), { mode, passed: true })
  })
}
