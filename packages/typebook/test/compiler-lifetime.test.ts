// These checks use the installed compiler and operating-system signals. A
// simulated spawn cannot tell us what happens when the reader's parent dies or
// a service manager signals its whole process group.
import assert from 'node:assert/strict'
import { execFileSync, fork, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import type { ReleaseReport } from '../src/lsp-connection.ts'

type Event = (
  | { readonly kind: 'ready' }
  | { readonly kind: 'compiler' }
  | { readonly kind: 'replacement' }
  | { readonly kind: 'inspection'; readonly fingerprint: string }
  | { readonly kind: 'closed'; readonly ok: true; readonly release?: ReleaseReport }
  | { readonly kind: 'closed'; readonly ok: false; readonly errors: readonly Failure[] }
  | { readonly kind: 'failed'; readonly errors: readonly Failure[] }
  | { readonly kind: 'repeated-close'; readonly releases: readonly ReleaseReport[] }
  | { readonly kind: 'cancelled-start'; readonly release: ReleaseReport }
) & { readonly subscriptions: number }

interface Failure {
  readonly message: string
  readonly release?: ReleaseReport
}

// Process-group signals and SIGSTOP are POSIX facilities. Windows keeps its
// existing reader shutdown coverage in browser-fixture.test.ts.
const unix = { skip: process.platform === 'win32', timeout: 30_000 }

function signal(pid: number, value: NodeJS.Signals): void {
  try {
    process.kill(pid, value)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

function running(pid: number): boolean {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
  if (result.status === 1) return false
  assert.equal(result.status, 0, result.stderr || String(result.error))
  // After a deliberate parent crash, Unix may briefly retain an exited child
  // for its new parent to reap. Such a zombie is no longer a compiler process.
  return Boolean(result.stdout.trim()) && !result.stdout.trim().startsWith('Z')
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>, description: string, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const result = await read()
    if (result !== undefined) return result
    assert.ok(Date.now() < deadline, `Timed out: ${description}`)
    await delay(20)
  }
}

async function startOwner(t: TestContext, mode: 'site' | 'cli' = 'site') {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-compiler-lifetime-'))
  const files = {
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] }),
    'documentation/typebook.json': JSON.stringify({ name: 'Lifetime fixture' }),
    'documentation/typedoc.json': JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }),
    'README.md': '# Lifetime fixture\n',
    'src/index.ts': 'export interface Message { readonly text: string }\n',
    'src/other.ts': 'export interface Author { readonly name: string }\n',
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  if (mode === 'cli') {
    // The real reader requires a publication inventory, unlike a compiler-only site.
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '.'], { cwd: root })
  }

  // Only this expendable fixture belongs to the group we signal in the test.
  const file = new URL(mode === 'site' ? './fixtures/compiler-lifetime.ts' : '../src/main.ts', import.meta.url)
  const args = mode === 'site' ? [root] : ['dev', root, '--port', '0']
  const child = fork(file, args, {
    detached: true,
    silent: true,
    execArgv: [],
  })
  assert.ok(child.pid)
  const pid = child.pid
  const observed = new Set<number>()
  const events: Event[] = []
  let output = ''
  child.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  child.on('message', (event: Event) => { events.push(event) })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', reject)
  })

  function compilers(): number[] {
    const result = spawnSync('pgrep', ['-P', String(pid), '-f', 'tsc.*--lsp'], { encoding: 'utf8' })
    if (result.status === 1) return []
    assert.equal(result.status, 0, result.stderr || String(result.error))
    const children = result.stdout.trim().split('\n').map(Number)
    children.forEach((id) => observed.add(id))
    return children
  }

  t.after(async () => {
    // Freeze the owner before discovering any last child, so cleanup cannot
    // race with a compiler being spawned after the inventory was read.
    if (running(pid)) {
      signal(pid, 'SIGSTOP')
      compilers()
      signal(pid, 'SIGKILL')
    }
    for (const compiler of observed) signal(compiler, 'SIGKILL')
    await exited
    for (const compiler of observed)
      await until(() => running(compiler) ? undefined : true, `owned compiler ${compiler} to exit`)
    rmSync(root, { recursive: true, force: true })
  })

  async function event<K extends Event['kind']>(kind: K): Promise<Extract<Event, { kind: K }>> {
    return until(() => {
      const failure = events.find((value) => value.kind === 'failed')
      assert.equal(failure, undefined, `Fixture failed: ${JSON.stringify(failure)}\n${output}`)
      const found = events.find((value) => value.kind === kind)
      if (found) return found as Extract<Event, { kind: K }>
      assert.ok(child.exitCode === null && child.signalCode === null, `Fixture exited before ${kind}: ${output}`)
      return undefined
    }, `fixture event ${kind}: ${output}`)
  }

  const origin = mode === 'cli'
    ? await until(() => {
      assert.ok(child.exitCode === null && child.signalCode === null, `CLI exited before listening: ${output}`)
      return /Reader: (http:\/\/[^ ]+\/)/.exec(output)?.[1]
    }, 'CLI listening address')
    : undefined
  if (mode === 'site') await event('ready')
  return {
    pid,
    origin,
    compilers,
    event,
    exited,
    output: () => output,
    send: (command: 'compiler' | 'inspect' | 'replace' | 'close' | 'close-repeatedly' | 'cancel-start') => child.send(command),
  }
}

/** Observe shutdown without asking the reader to render anything else. */
function portClosed(origin: string): Promise<true | undefined> {
  const address = new URL(origin)
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: address.hostname, port: Number(address.port) })
    socket.once('connect', () => { socket.destroy(); resolve(undefined) })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve(true)
      // A connection arriving during listener teardown can be reset. Retry:
      // only refusal proves the first signal stopped accepting connections.
      else if (error.code === 'ECONNRESET' || error.code === 'ECONNABORTED') resolve(undefined)
      else reject(error)
    })
    socket.setTimeout(1_000, () => socket.destroy(new Error('The reader port did not answer')))
  })
}

test('the CLI finishes a clean close when another SIGTERM arrives during shutdown', unix, async (t) => {
  const owner = await startOwner(t, 'cli')
  assert.ok(owner.origin)
  const response = await fetch(`${owner.origin}interfaces/index.Message.html`)
  assert.equal(response.status, 200)
  await response.arrayBuffer()
  const compilers = owner.compilers()
  assert.equal(compilers.length, 1)
  const compiler = compilers[0]!
  // Hold protocol shutdown open. The closed port proves the first signal was
  // handled before the second arrives, so the signals cannot coalesce.
  process.kill(compiler, 'SIGSTOP')
  process.kill(owner.pid, 'SIGTERM')
  await until(() => portClosed(owner.origin!), 'the first signal to stop accepting connections')
  assert.ok(running(owner.pid), 'the reader still owns its pending compiler close')
  process.kill(owner.pid, 'SIGTERM')
  signal(compiler, 'SIGCONT')
  assert.deepEqual(await owner.exited, { code: 0, signal: null }, owner.output())
  assert.equal(running(compiler), false, 'both signals joined the same complete shutdown')
  assert.doesNotMatch(owner.output(), /Closing the reader failed/)
})

test('the CLI releases a stopped compiler before its supervisor must kill the reader', unix, async (t) => {
  const owner = await startOwner(t, 'cli')
  assert.ok(owner.origin)
  const response = await fetch(`${owner.origin}interfaces/index.Message.html`)
  assert.equal(response.status, 200)
  await response.arrayBuffer()
  const compilers = owner.compilers()
  assert.equal(compilers.length, 1)
  const compiler = compilers[0]!
  process.kill(compiler, 'SIGSTOP')

  // Model locald's five-second service-group grace period. The compiler has
  // its own group, so only its reader can release it before being killed.
  let escalated = false
  let compilerAliveAtEscalation: boolean | undefined
  const started = performance.now()
  const deadline = setTimeout(() => {
    if (!running(owner.pid)) return
    escalated = true
    compilerAliveAtEscalation = running(compiler)
    signal(-owner.pid, 'SIGKILL')
  }, 5_000)
  let exit: Awaited<typeof owner.exited>
  try {
    process.kill(-owner.pid, 'SIGTERM')
    exit = await owner.exited
  } finally {
    clearTimeout(deadline)
  }
  const compilerRemains = running(compiler)
  t.diagnostic(JSON.stringify({
    elapsedMs: Math.round(performance.now() - started), escalated,
    compilerAliveAtEscalation, compilerRemains, exit,
  }))
  assert.equal(escalated, false, 'the reader must release its compiler before the supervisor kills the reader group')
  assert.equal(compilerRemains, false, 'a detached compiler must not outlive its supervised reader')
  assert.deepEqual(exit, { code: 1, signal: null }, 'forced compiler release must be reported as failure')
  assert.match(owner.output(), /Closing the reader failed/)
})

test('the CLI can stop while its first API request is still starting', unix, async (t) => {
  const owner = await startOwner(t, 'cli')
  assert.ok(owner.origin)
  assert.deepEqual(owner.compilers(), [], 'listening alone starts no compiler')
  // Do not wait for the API response: stop as soon as its real compiler exists.
  // The response may be interrupted by the deliberate shutdown.
  const request = fetch(`${owner.origin}interfaces/index.Message.html`)
    .then(response => response.arrayBuffer()).catch(() => undefined)
  const compiler = await until(() => owner.compilers()[0], 'the first request to spawn its compiler')
  process.kill(owner.pid, 'SIGTERM')
  assert.deepEqual(await owner.exited, { code: 0, signal: null }, owner.output())
  await request
  assert.equal(running(compiler), false)
  assert.doesNotMatch(owner.output(), /Closing the reader failed/)
})

test('cancelling native compiler initialization reports and releases its actual process', unix, async (t) => {
  const owner = await startOwner(t)
  owner.send('cancel-start')
  const cancelled = await owner.event('cancelled-start')
  assert.ok(cancelled.release.started, 'the cancellation followed a real spawn')
  assert.ok(cancelled.release.released, JSON.stringify(cancelled.release))
  assert.ok(cancelled.release.clean, JSON.stringify(cancelled.release))
  assert.equal(cancelled.release.forced, false)
  assert.deepEqual(cancelled.release.exit, { code: 0, signal: null })
  assert.equal(cancelled.subscriptions, 0)
  assert.deepEqual(owner.compilers(), [])
  const closed = await owner.event('closed')
  assert.ok(closed.ok)
  assert.deepEqual(await owner.exited, { code: 0, signal: null })
})

test('a site stays lazy, and a process-group stop releases its demanded compiler cleanly', unix, async (t) => {
  const owner = await startOwner(t)
  assert.deepEqual(owner.compilers(), [], 'creating a site starts no compiler')
  owner.send('inspect')
  const inspection = await owner.event('inspection')
  assert.ok(inspection.fingerprint, 'the compiler has answered a real project query')
  assert.equal(inspection.subscriptions, 1, 'the demanded compiler observes source changes')
  const compilers = owner.compilers()
  assert.equal(compilers.length, 1)

  process.kill(-owner.pid, 'SIGTERM')
  const closed = await owner.event('closed')
  assert.equal(closed.ok, true, JSON.stringify(closed))
  assert.ok(closed.ok && closed.release?.clean, 'the compiler answered shutdown and exited normally')
  assert.equal(closed.subscriptions, 0, 'the source tree no longer retains the closed compiler')
  assert.deepEqual(await owner.exited, { code: 0, signal: null })
  assert.equal(running(compilers[0]!), false, 'graceful close left no live compiler')
})

test('concurrent and repeated compiler closes all report the same clean release', unix, async (t) => {
  const owner = await startOwner(t)
  owner.send('inspect')
  await owner.event('inspection')
  const compilers = owner.compilers()
  assert.equal(compilers.length, 1)
  owner.send('close-repeatedly')
  const repeated = await owner.event('repeated-close')
  assert.equal(repeated.releases.length, 3)
  assert.ok(repeated.releases.every((release) => release.clean))
  assert.deepEqual(repeated.releases[1], repeated.releases[0])
  assert.deepEqual(repeated.releases[2], repeated.releases[0])
  assert.equal(repeated.subscriptions, 0)
  const closed = await owner.event('closed')
  assert.ok(closed.ok, 'the owning site can close afterward too')
  assert.equal(running(compilers[0]!), false)
  assert.deepEqual(await owner.exited, { code: 0, signal: null })
})

for (const demand of ['compiler', 'inspect'] as const) {
  test(`a reader crash leaves no compiler after ${demand === 'compiler' ? 'protocol initialization' : 'a project query'}`, unix, async (t) => {
    const owner = await startOwner(t)
    owner.send(demand)
    await owner.event(demand === 'compiler' ? 'compiler' : 'inspection')
    const compilers = owner.compilers()
    assert.equal(compilers.length, 1)

    process.kill(owner.pid, 'SIGKILL')
    assert.deepEqual(await owner.exited, { code: null, signal: 'SIGKILL' })
    // Nothing sends a shutdown or kill to the compiler: losing its owner's
    // stdin must end it, even though it has its own process group.
    await until(() => running(compilers[0]!) ? undefined : true, 'compiler to exit after its owner crashed')
  })
}

test('closing waits for a retired compiler and reports its failed shutdown', unix, async (t) => {
  const owner = await startOwner(t)
  owner.send('inspect')
  await owner.event('inspection')
  const [retired] = owner.compilers()
  assert.ok(retired)
  // An unresponsive old project stays owned while its replacement starts.
  process.kill(retired, 'SIGSTOP')
  owner.send('replace')
  const replacement = await owner.event('replacement')
  assert.equal(replacement.subscriptions, 1, 'only the replacement observes sources while the old compiler is still releasing')
  const compilers = owner.compilers()
  assert.equal(compilers.length, 2, 'the new project can start while the old one is releasing')
  assert.ok(compilers.includes(retired))

  owner.send('close')
  const closed = await owner.event('closed')
  assert.equal(closed.ok, false, 'a clean replacement cannot hide an unclean retirement')
  if (closed.ok) assert.fail('Expected the retirement failure')
  assert.equal(closed.errors.length, 1)
  assert.ok(closed.errors[0]!.release?.forced, 'the stopped compiler required forced release')
  assert.ok(closed.errors[0]!.release?.released, 'the old compiler was released before close settled')
  assert.equal(closed.subscriptions, 0, 'forced release also ends the source subscription')
  for (const compiler of compilers) assert.equal(running(compiler), false, `compiler ${compiler} is gone when close settles`)
  assert.deepEqual(await owner.exited, { code: 0, signal: null })
})

test('closing remembers a retirement failure that was already reported', unix, async (t) => {
  const owner = await startOwner(t)
  owner.send('inspect')
  await owner.event('inspection')
  const [retired] = owner.compilers()
  assert.ok(retired)
  process.kill(retired, 'SIGKILL')
  await until(() => running(retired) ? undefined : true, 'old compiler to exit')
  owner.send('replace')
  await owner.event('replacement')
  // The diagnostic is an observable boundary: retirement has already failed,
  // before the site is asked to close. Its later close must retain that failure.
  await until(() => owner.output().includes('Releasing the previous compiler failed') ? true : undefined, 'retirement failure to be reported')
  const current = owner.compilers()
  assert.equal(current.length, 1)
  assert.notEqual(current[0], retired)

  owner.send('close')
  const closed = await owner.event('closed')
  assert.equal(closed.ok, false, 'the earlier failure remains part of the site close')
  if (closed.ok) assert.fail('Expected the earlier retirement failure')
  assert.equal(closed.errors.length, 1)
  assert.equal(closed.errors[0]!.release?.exit?.signal, 'SIGKILL')
  assert.equal(running(current[0]!), false)
  assert.deepEqual(await owner.exited, { code: 0, signal: null })
})
