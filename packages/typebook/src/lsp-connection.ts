import type { ChildProcessWithoutNullStreams } from 'node:child_process'

/**
 * The parts of Node's spawned child the connection uses, taken from Node's own
 * type, so `spawn(...)` is accepted as it is and `pid` stays absent when spawning
 * fails. `on` names only the two events the connection listens to.
 */
export type ServerProcess = Pick<
  ChildProcessWithoutNullStreams,
  'stdin' | 'stdout' | 'stderr' | 'pid' | 'exitCode' | 'signalCode' | 'kill'
> & {
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface ProcessExit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
}

/** How releasing the server went. Releasing never throws; problems are recorded here. */
export interface ReleaseReport {
  /** False when the process could not be spawned, so there was nothing to release. */
  readonly started: boolean
  /** How the process ended; undefined if it was still running when release gave up. */
  readonly exit: ProcessExit | undefined
  /** The server did not exit within grace, so SIGKILL was attempted. */
  readonly forced: boolean
  /** True when no process remains: it never started or its exit was observed. */
  readonly released: boolean
  /**
   * The server ended normally: after initialization it replied to `shutdown`,
   * then exited with code 0 once its input ended, and closed its output. Before
   * initialization, ending input needs no shutdown reply. A process that never
   * started is also clean. Forced release keeps the machine clean, and an
   * abnormal exit is still a release, but neither is a clean close.
   */
  readonly clean: boolean
  /** Failures observed while releasing, in order: a refused shutdown, a deadline, a kill. */
  readonly problems: readonly unknown[]
  /** The last `stderrLimit` characters the server wrote to stderr, to explain an abnormal exit. */
  readonly stderr: string
}

export const stderrLimit = 4_000

/**
 * One graceful close allowance, shared by draining admitted work, API disposal,
 * shutdown reply and exit after input ends. Force termination before an external
 * supervisor kills the reader that owns the detached compiler.
 */
export const releaseGraceMs = 2_000

/** One allowance to observe process exit and output closure after graceful close. */
const releaseObservationMs = 2_000

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

/**
 * JSON-RPC over a language server's stdio. Requests from the server are answered
 * with `null` unless a handler is registered: this client advertises no
 * capability that needs a real answer.
 */
export class LspConnection {
  readonly #process: ServerProcess
  readonly #exited: Promise<ProcessExit | 'not started'>
  readonly #stderrClosed: Promise<void>
  #exit: ProcessExit | 'not started' | undefined
  #release: Promise<ReleaseReport> | undefined
  readonly #pending = new Map<number, Pending>()
  readonly #handlers = new Map<string, (params: unknown) => unknown>()
  #sequence = 0
  #buffer = Buffer.alloc(0)
  #stderr = ''
  #closed: Error | undefined
  #initialized = false

  constructor(process: ServerProcess) {
    this.#process = process
    this.#exited = new Promise((resolve) => {
      const exited = (exit: ProcessExit | 'not started') => {
        this.#exit ??= exit
        resolve(this.#exit)
      }
      if (process.exitCode !== null || process.signalCode !== null)
        exited({ code: process.exitCode, signal: process.signalCode })
      process.on('exit', (code, signal) => {
        exited({ code, signal })
        this.#fail(new Error(`TypeScript server exited (${code ?? signal}): ${this.#stderr}`))
      })
      process.on('error', (error) => {
        // A spawn failure is reported as an error with no pid and no exit event.
        if (process.pid === undefined) exited('not started')
        this.#fail(error)
      })
    })
    process.stdin.on('error', (error) => this.#fail(error))
    process.stdout.on('data', (chunk: Buffer) => this.#receive(chunk))
    process.stderr.on('data', (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-stderrLimit)
    })
    this.#stderrClosed = new Promise((resolve) => {
      const closed = () => resolve()
      process.stderr.once('end', closed).once('close', closed).once('error', closed)
    })
  }

  onRequest(method: string, handler: (params: unknown) => unknown): void {
    this.#handlers.set(method, handler)
  }

  /**
   * `params` is omitted from the message when undefined. The native server rejects
   * any params, including `null`, for methods declared without them, such as
   * `shutdown` and `exit` (`lsproto.RequestMessage.UnmarshalParams`).
   */
  request<T>(method: string, params?: object): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = ++this.#sequence
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.#send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: object): void {
    if (this.#closed) throw this.#closed
    this.#send({ jsonrpc: '2.0', method, params })
    if (method === 'initialized') this.#initialized = true
  }

  /**
   * Ends the server and waits until its exit is observed. After initialization
   * it is asked to shut down; before that the protocol does not allow shutdown.
   * Its input is then ended. If it has not exited by the deadline it is
   * killed with SIGKILL, which it cannot ignore. `graceEndsAt` is an absolute
   * performance.now() deadline, shared with draining work and API disposal when
   * there is a session.
   * Exit and output closure then share a separate bounded observation allowance.
   * Repeated calls share one release.
   *
   * Ending input, not the `exit` notification, is how native TypeScript 7.1 beta
   * exits normally. `Server.Run` treats input EOF as success, while `handleExit`
   * cancels dispatch, which `Run` reports as `context canceled` and exits 1
   * (`tsc/internal/lsp/server.go` `Run`, `dispatchLoop`, `handleExit`).
   * Sending `exit` and then ending input made the exit code a race between the two.
   */
  release(graceEndsAt = performance.now() + releaseGraceMs): Promise<ReleaseReport> {
    this.#release ??= this.#releaseOnce(graceEndsAt)
    return this.#release
  }

  async #releaseOnce(graceEndsAt: number): Promise<ReleaseReport> {
    const problems: unknown[] = []
    if (this.#initialized && this.#exit === undefined && !this.#closed) {
      try {
        await within(this.request('shutdown'), graceEndsAt - performance.now(), 'shutdown reply')
      } catch (error) {
        problems.push(error)
      }
    }
    // Reject a pending initialize before EOF. A late reply must not continue
    // the handshake by writing initialized or an API request to the ended input.
    this.#fail(new Error('The TypeScript server connection was released'))
    if (this.#exit !== 'not started') this.#process.stdin.end()
    let exit = await within(this.#exited, graceEndsAt - performance.now(), 'exit after input ended').catch((error: unknown) => {
      problems.push(error)
      return undefined
    })
    const observationEndsAt = performance.now() + releaseObservationMs
    let forced = false
    if (exit === undefined) {
      forced = true
      if (!this.#process.kill('SIGKILL')) problems.push(new Error('SIGKILL could not be delivered'))
      exit = await within(this.#exited, observationEndsAt - performance.now(), 'exit after SIGKILL').catch((error: unknown) => {
        problems.push(error)
        return undefined
      })
    }
    const started = exit !== 'not started'
    const ended = exit === 'not started' ? undefined : exit
    // A pipe still open after exit means something else holds it, such as a descendant.
    if (ended)
      await within(this.#stderrClosed, observationEndsAt - performance.now(), 'server output closing after exit').catch((error: unknown) => {
        problems.push(error)
      })
    const released = !started || ended !== undefined
    const normal = ended === undefined ? !started : ended.code === 0 && ended.signal === null
    const clean = released && normal && !forced && problems.length === 0
    return { started, exit: ended, forced, released, clean, problems, stderr: this.#stderr }
  }

  #send(message: unknown): void {
    const body = Buffer.from(JSON.stringify(message), 'utf8')
    this.#process.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
    this.#process.stdin.write(body)
  }

  #receive(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const separator = this.#buffer.indexOf('\r\n\r\n')
      if (separator < 0) return
      const header = this.#buffer.subarray(0, separator).toString('ascii')
      const length = Number(/Content-Length: (\d+)/i.exec(header)?.[1])
      if (!Number.isFinite(length)) throw new Error(`Malformed language server header: ${header}`)
      const start = separator + 4
      if (this.#buffer.length < start + length) return
      const message = JSON.parse(this.#buffer.subarray(start, start + length).toString('utf8')) as {
        id?: number | string
        method?: string
        params?: unknown
        result?: unknown
        error?: { message: string; code: number }
      }
      this.#buffer = this.#buffer.subarray(start + length)
      this.#dispatch(message)
    }
  }

  #dispatch(message: {
    id?: number | string
    method?: string
    params?: unknown
    result?: unknown
    error?: { message: string; code: number }
  }): void {
    if (message.method !== undefined) {
      if (message.id === undefined) return
      const handler = this.#handlers.get(message.method)
      Promise.resolve(handler ? handler(message.params) : null).then(
        (result) => this.#send({ jsonrpc: '2.0', id: message.id, result: result ?? null }),
        (error: unknown) =>
          this.#send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: String(error) } }),
      )
      return
    }
    const pending = typeof message.id === 'number' ? this.#pending.get(message.id) : undefined
    if (!pending) return
    this.#pending.delete(message.id as number)
    if (message.error) pending.reject(new LspError(message.error.message, message.error.code))
    else pending.resolve(message.result)
  }

  #fail(error: Error): void {
    this.#closed ??= error
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
  }
}

export class ReleaseTimeout extends Error {
  constructor(phase: string, deadline: number) {
    super(`No ${phase} within ${deadline}ms`)
  }
}

/** Settles like `promise`, or rejects once the remaining duration is exhausted. */
export function within<T>(promise: Promise<T>, remainingMs: number, phase: string): Promise<T> {
  const duration = Math.max(0, remainingMs)
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ReleaseTimeout(phase, duration)), duration)
  })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

export class LspError extends Error {
  readonly code: number
  constructor(message: string, code: number) {
    super(message)
    this.code = code
  }
}
