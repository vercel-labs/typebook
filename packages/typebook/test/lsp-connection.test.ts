import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { LspConnection, ReleaseTimeout } from '../src/lsp-connection.ts'

type Behavior = {
  /** Reply to initialize immediately unless the test is holding it open. */
  readonly answersInitialize?: boolean
  /** Reply to `shutdown`. */
  readonly answersShutdown: boolean
  readonly shutdownDelayMs?: number
  /** Exit once input ends, as native TypeScript does, with this code. */
  readonly exitsAtEndOfInput: false | { readonly code: number; readonly stderr?: string; readonly delayMs?: number }
  /** Exit when killed. */
  readonly diesOnKill: boolean
  readonly killDelayMs?: number
  readonly outputCloseDelayMs?: number
}

/** A child process speaking just enough LSP framing to exercise release. */
class FakeServer extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  pid: number | undefined = 4242
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly received: string[] = []
  /** Whether each received message carried a `params` member. */
  readonly carriedParams: boolean[] = []
  readonly kills: (NodeJS.Signals | number | undefined)[] = []
  readonly #behavior: Behavior
  #initializeId: number | undefined
  #initialized = false

  constructor(behavior: Behavior) {
    super()
    this.#behavior = behavior
    let buffer = ''
    this.stdin.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      for (let match = /^Content-Length: (\d+)\r\n\r\n/.exec(buffer); match; match = /^Content-Length: (\d+)\r\n\r\n/.exec(buffer)) {
        const start = match[0].length
        const length = Number(match[1])
        if (buffer.length < start + length) return
        const message = JSON.parse(buffer.slice(start, start + length)) as { id?: number; method: string }
        this.carriedParams.push('params' in message)
        this.#handle(message)
        buffer = buffer.slice(start + length)
      }
    })
    this.stdin.on('end', () => {
      const ending = this.#behavior.exitsAtEndOfInput
      if (!ending) return
      if (ending.stderr) this.stderr.write(ending.stderr)
      this.#after(ending.delayMs, () => this.exit(ending.code, null))
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal)
    if (this.#behavior.diesOnKill) this.#after(this.#behavior.killDelayMs, () => this.exit(null, typeof signal === 'string' ? signal : 'SIGTERM'))
    return true
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
    this.#after(this.#behavior.outputCloseDelayMs, () => this.stderr.end())
  }

  #after(delayMs: number | undefined, action: () => void): void {
    if (delayMs) setTimeout(action, delayMs)
    else queueMicrotask(action)
  }

  answerInitialize(): void {
    assert.notEqual(this.#initializeId, undefined)
    this.#reply({ id: this.#initializeId, result: { capabilities: {} } })
  }

  #reply(message: object): void {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message })
    this.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }

  #handle(message: { id?: number; method: string }): void {
    this.received.push(message.method)
    if (message.method === 'initialize') {
      this.#initializeId = message.id
      if (this.#behavior.answersInitialize !== false) this.answerInitialize()
    } else if (message.method === 'initialized') {
      this.#initialized = true
    } else if (message.method === 'shutdown' && this.#behavior.answersShutdown && message.id !== undefined) {
      if (this.#initialized) this.#after(this.#behavior.shutdownDelayMs, () => this.#reply({ id: message.id, result: null }))
      else this.#reply({ id: message.id, error: { code: -32002, message: 'Server not initialized' } })
    }
  }
}

const graceEndsAt = () => performance.now() + 25

async function initialize(server: FakeServer): Promise<LspConnection> {
  const connection = new LspConnection(server)
  await connection.request('initialize', { capabilities: {} })
  connection.notify('initialized', {})
  return connection
}

test('a cooperative server shuts down and exits 0 when its input ends', async () => {
  const server = new FakeServer({ answersShutdown: true, exitsAtEndOfInput: { code: 0 }, diesOnKill: true })
  const report = await (await initialize(server)).release(graceEndsAt())
  assert.deepEqual(server.received, ['initialize', 'initialized', 'shutdown'], 'no `exit` notification: native handles it as a cancelled dispatch and exits 1')
  assert.deepEqual(server.carriedParams, [true, true, false], 'shutdown carries no params, as the native server requires')
  assert.deepEqual(server.kills, [])
  assert.deepEqual(report, {
    started: true,
    exit: { code: 0, signal: null },
    forced: false,
    released: true,
    clean: true,
    problems: [],
    stderr: '',
  })
})

test('a server that exits abnormally is released but not clean, and says why', async () => {
  const server = new FakeServer({
    answersShutdown: true,
    exitsAtEndOfInput: { code: 1, stderr: 'context canceled\n' },
    diesOnKill: true,
  })
  const report = await (await initialize(server)).release(graceEndsAt())
  assert.deepEqual(server.kills, [], 'it exited without being forced')
  assert.equal(report.released, true)
  assert.equal(report.forced, false)
  assert.deepEqual(report.problems, [])
  assert.equal(report.clean, false, 'exit code 1 is a release, not a normal end')
  assert.deepEqual(report.exit, { code: 1, signal: null })
  assert.equal(report.stderr, 'context canceled\n', 'its stderr is kept for diagnosis')
})

test('a server that ignores shutdown is killed after the deadline', async () => {
  const server = new FakeServer({ answersShutdown: false, exitsAtEndOfInput: false, diesOnKill: true })
  const connection = await initialize(server)
  const pending = assert.rejects(connection.request('textDocument/hover', {}), 'outstanding requests fail rather than hang')
  const report = await connection.release(graceEndsAt())
  assert.deepEqual(server.kills, ['SIGKILL'])
  assert.equal(report.forced, true)
  assert.equal(report.released, true)
  assert.equal(report.clean, false, 'forced release keeps the machine clean but is not a clean close')
  assert.deepEqual(report.exit, { code: null, signal: 'SIGKILL' })
  assert.ok(report.problems.every((problem) => problem instanceof ReleaseTimeout))
  await pending
})

test('a server that replies but does not exit is killed', async () => {
  const server = new FakeServer({ answersShutdown: true, exitsAtEndOfInput: false, diesOnKill: true })
  const report = await (await initialize(server)).release(graceEndsAt())
  assert.deepEqual(server.received, ['initialize', 'initialized', 'shutdown'])
  assert.deepEqual(server.kills, ['SIGKILL'])
  assert.equal(report.forced, true)
  assert.equal(report.released, true)
  assert.equal(report.clean, false)
})

test('a server that has already exited is not signalled; its exit code still counts', async () => {
  const server = new FakeServer({ answersShutdown: true, exitsAtEndOfInput: false, diesOnKill: true })
  const connection = new LspConnection(server)
  server.exit(3, null)
  const report = await connection.release(graceEndsAt())
  assert.deepEqual(server.received, [])
  assert.deepEqual(server.kills, [])
  assert.deepEqual(report, {
    started: true,
    exit: { code: 3, signal: null },
    forced: false,
    released: true,
    clean: false,
    problems: [],
    stderr: '',
  })
})

test('a process that never spawned has nothing to release', async () => {
  const server = new FakeServer({ answersInitialize: false, answersShutdown: false, exitsAtEndOfInput: false, diesOnKill: false })
  server.pid = undefined
  const connection = new LspConnection(server)
  const pending = connection.request('initialize', {})
  server.emit('error', Object.assign(new Error('spawn tsc ENOENT'), { code: 'ENOENT' }))
  await assert.rejects(pending, /ENOENT/, 'the original failure reaches the caller')
  const report = await connection.release(graceEndsAt())
  assert.deepEqual(server.kills, [])
  assert.deepEqual(report, {
    started: false,
    exit: undefined,
    forced: false,
    released: true,
    clean: true,
    problems: [],
    stderr: '',
  })
})

test('a process that survives SIGKILL is reported, not waited on forever', async () => {
  const server = new FakeServer({ answersShutdown: false, exitsAtEndOfInput: false, diesOnKill: false })
  const connection = await initialize(server)
  const report = await connection.release(graceEndsAt())
  assert.equal(report.released, false)
  assert.equal(report.clean, false)
  assert.equal(report.exit, undefined)
  assert.ok(report.problems.some(error => error instanceof ReleaseTimeout && /shutdown reply/.test(error.message)))
  assert.ok(report.problems.some(error => error instanceof ReleaseTimeout && /exit after SIGKILL/.test(error.message)))
  assert.deepEqual(server.kills, ['SIGKILL'])
  assert.equal(await connection.release(graceEndsAt()), report, 'releasing again shares the first release')
})

for (const answersInitialize of [false, true]) {
  test(`release before initialized ends input without shutdown (${answersInitialize ? 'initialize already answered' : 'initialize reply arrives late'})`, async () => {
    const server = new FakeServer({ answersInitialize, answersShutdown: true, exitsAtEndOfInput: { code: 0 }, diesOnKill: true })
    const connection = new LspConnection(server)
    const handshake = connection.request('initialize', { capabilities: {} })
      .then(() => connection.notify('initialized', {}))
    const stopped = assert.rejects(handshake, /connection was released/)
    const release = connection.release(graceEndsAt())
    if (!answersInitialize) server.answerInitialize()
    await stopped
    const report = await release
    assert.deepEqual(server.received, ['initialize'], 'an abandoned handshake sends neither initialized nor shutdown')
    assert.deepEqual(server.kills, [])
    assert.deepEqual(report.exit, { code: 0, signal: null })
    assert.equal(report.clean, true)
    assert.equal(report.released, true)
    assert.equal(report.forced, false)
    assert.deepEqual(report.problems, [])
  })
}

/** Advance both the monotonic deadline clock and timers, then let streams settle. */
function controlledTime(t: TestContext): (milliseconds: number) => Promise<void> {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  t.mock.method(performance, 'now', () => Date.now())
  return async (milliseconds) => {
    t.mock.timers.tick(milliseconds)
    await setImmediate()
  }
}

test('shutdown reply and EOF share the graceful allowance', async (t) => {
  const advance = controlledTime(t)
  const server = new FakeServer({
    answersShutdown: true, shutdownDelayMs: 15,
    exitsAtEndOfInput: { code: 0, delayMs: 15 }, diesOnKill: true,
  })
  const connection = await initialize(server)
  const released = connection.release(graceEndsAt())
  await advance(15)
  assert.deepEqual(server.received, ['initialize', 'initialized', 'shutdown'])
  await advance(9)
  assert.deepEqual(server.kills, [], 'the server still has time to exit normally')
  await advance(1)
  assert.deepEqual(server.kills, ['SIGKILL'], 'the shutdown reply did not buy another grace period')
  const report = await released
  assert.equal(report.released, true)
  assert.equal(report.clean, false)
  assert.equal(report.forced, true)
  assert.deepEqual(report.exit, { code: null, signal: 'SIGKILL' })
  assert.ok(report.problems.some(error => error instanceof ReleaseTimeout && /exit after input ended/.test(error.message)))
})

test('forced exit and output closure share the observation allowance', async (t) => {
  const advance = controlledTime(t)
  const server = new FakeServer({
    answersShutdown: true, exitsAtEndOfInput: false, diesOnKill: true,
    killDelayMs: 1_500, outputCloseDelayMs: 1_500,
  })
  const connection = await initialize(server)
  let finished = false
  const released = connection.release(graceEndsAt()).then(value => { finished = true; return value })
  await advance(0)
  await advance(25)
  assert.deepEqual(server.kills, ['SIGKILL'])
  await advance(1_500)
  assert.deepEqual(server.signalCode, 'SIGKILL')
  assert.equal(finished, false, 'output closure is still pending after exit')
  await advance(500)
  assert.equal(finished, true, 'the shared observation allowance expired without granting a fresh output-close wait')
  const report = await released
  assert.equal(report.released, true, 'the process exit was observed')
  assert.equal(report.clean, false, 'the output did not close in the remaining time')
  assert.equal(report.forced, true)
  assert.ok(report.problems.some(error => error instanceof ReleaseTimeout && /output closing after exit/.test(error.message)))
  assert.equal(server.stderr.readableEnded, false, 'exit did not buy a new output-close allowance')
  await advance(1_000)
})

test('an exhausted grace period does not hide an unanswered shutdown', async (t) => {
  const advance = controlledTime(t)
  const server = new FakeServer({ answersShutdown: false, exitsAtEndOfInput: { code: 0 }, diesOnKill: true })
  const connection = await initialize(server)
  const released = connection.release(performance.now())
  await advance(0)
  const report = await released
  assert.equal(report.released, true)
  assert.equal(report.clean, false, 'normal exit does not stand in for the missing shutdown reply')
  assert.deepEqual(report.exit, { code: 0, signal: null })
  assert.ok(report.problems.some(error => error instanceof ReleaseTimeout && /shutdown reply/.test(error.message)))
})
