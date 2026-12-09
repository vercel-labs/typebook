// One scenario per process: the production `CompilerServer` and the installed
// API client against a scripted server. The server speaks the language-server
// framing on its stdio and serves the API session on a real socket, records
// what it observes in order, and notes any use of the session after it was
// asked to stop, which a real server would turn into a failed write.
//
// The process reports what happened and then ends on its own. Nothing here
// catches a stray rejection or calls `process.exit`: an error that escapes the
// owner ends this process as it would end the reader.
import { EventEmitter } from 'node:events'
import { rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as turn } from 'node:timers/promises'
import { CompilerCloseError, CompilerClosedError, CompilerServer, CompilerStartError } from '../../src/compiler-server.ts'
import { LspConnection } from '../../src/lsp-connection.ts'

interface Message {
  readonly id?: number
  readonly method?: string
  readonly params?: { readonly file?: unknown; readonly requests?: readonly Message[] }
}

interface Script {
  /** The answer to an API request. A promise holds the reply until it settles. */
  readonly answer?: (label: string) => unknown
  /** Called once the reply to a language-server request has been written. */
  readonly replied?: (method: string) => void
  /** Settles before the session is named, to hold that reply. */
  readonly beforeNamingSession?: () => Promise<void>
}

/** How long the server takes to exit once its input ends, as a process does. */
const exitDelayMs = 25

function framed(message: object): string {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
}

function frames(receive: (message: Message) => void): (chunk: Buffer) => void {
  let buffer = Buffer.alloc(0)
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const separator = buffer.indexOf('\r\n\r\n')
      if (separator < 0) return
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, separator).toString('ascii'))?.[1])
      const start = separator + 4
      if (buffer.length < start + length) return
      const message = JSON.parse(buffer.subarray(start, start + length).toString('utf8')) as Message
      buffer = buffer.subarray(start + length)
      receive(message)
    }
  }
}

class ScriptedServer extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = 4242
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  /** What the server observed, in the order it observed it. */
  readonly events: string[] = []
  /** Uses of the API session after the server was asked to stop. */
  readonly violations: string[] = []
  readonly exited: Promise<void>
  readonly #script: Script
  readonly #pipe = process.platform === 'win32'
    ? `\\\\.\\pipe\\typebook-scripted-server-${process.pid}`
    : path.join(tmpdir(), `typebook-scripted-server-${process.pid}.sock`)
  readonly #sessions = new Set<net.Socket>()
  readonly #waiting: { readonly event: string; readonly resume: () => void }[] = []
  #listener: net.Server | undefined
  #stopping = false

  constructor(script: Script = {}) {
    super()
    this.#script = script
    this.exited = new Promise((resolve) => this.once('exit', () => resolve()))
    this.stdin.on('data', frames((message) => void this.#languageServer(message)))
    this.stdin.on('end', () => {
      this.#stopping = true
      this.#observe('lsp:end')
      setTimeout(() => this.#exit(0, null), exitDelayMs)
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.#observe(`killed:${signal}`)
    this.#exit(null, typeof signal === 'string' ? signal : 'SIGTERM')
    return true
  }

  /** Resolves once the server has observed `event`. */
  observed(event: string): Promise<void> {
    if (this.events.includes(event)) return Promise.resolve()
    return new Promise((resume) => this.#waiting.push({ event, resume }))
  }

  #observe(event: string): void {
    this.events.push(event)
    for (const waiting of this.#waiting.filter((entry) => entry.event === event)) {
      this.#waiting.splice(this.#waiting.indexOf(waiting), 1)
      waiting.resume()
    }
  }

  async #languageServer({ id, method }: Message): Promise<void> {
    if (method === undefined) return
    this.#observe(`lsp:${method}`)
    if (id === undefined) return
    let result: unknown = null
    if (method === 'initialize') result = { capabilities: {} }
    if (method === 'shutdown') this.#stopping = true
    if (method === 'custom/initializeAPISession') {
      result = { pipe: await this.#listen() }
      await this.#script.beforeNamingSession?.()
    }
    this.stdout.write(framed({ id, result }))
    this.#script.replied?.(method)
  }

  #listen(): Promise<string> {
    if (process.platform !== 'win32') rmSync(this.#pipe, { force: true })
    const listener = (this.#listener = net.createServer((session) => this.#session(session)))
    return new Promise((resolve) => listener.listen(this.#pipe, () => resolve(this.#pipe)))
  }

  #session(session: net.Socket): void {
    if (this.#stopping) this.violations.push('the session was connected after the server was asked to stop')
    this.#observe('api:connect')
    this.#sessions.add(session)
    session.on('data', frames((message) => void this.#api(session, message)))
    session.on('error', (error: NodeJS.ErrnoException) => this.#observe(`api:error ${error.code}`))
    // The client ended the session; at exit the server drops the ones still open.
    session.on('end', () => {
      this.#sessions.delete(session)
      this.#observe('api:closed')
    })
  }

  async #api(session: net.Socket, { id, method, params }: Message): Promise<void> {
    const requests = method === 'batchRequests' ? (params?.requests ?? []) : [{ method, params }]
    const answers = requests.map((request) => {
      const label = typeof request.params?.file === 'string' ? `${request.method} ${request.params.file}` : String(request.method)
      if (this.#stopping) this.violations.push(`${label} was asked after the server was asked to stop`)
      this.#observe(`api:${label}`)
      return request.method === 'initialize' ? { currentDirectory: '/project', useCaseSensitiveFileNames: true } : (this.#script.answer?.(label) ?? null)
    })
    const results = await Promise.all(answers)
    if (session.destroyed) return
    session.write(framed({ id, result: method === 'batchRequests' ? { responses: results.map((result) => ({ result })) } : results[0] }))
  }

  #exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    for (const session of this.#sessions) {
      this.#observe('api:dropped')
      session.destroy()
    }
    this.#listener?.close()
    if (process.platform !== 'win32') rmSync(this.#pipe, { force: true })
    this.exitCode = code
    this.signalCode = signal
    this.#observe('exit')
    this.emit('exit', code, signal)
    this.stderr.end()
  }
}

const preferences = () => ({})
const open = (server: ScriptedServer, signal?: AbortSignal) => CompilerServer.open(new LspConnection(server), '/project', preferences, signal)
const answerTo = (label: string) => ({ answered: label })

/** How a close ended, in a form the test can read. */
async function outcome(closing: Promise<unknown>): Promise<object> {
  try {
    return { closed: 'cleanly', release: await closing }
  } catch (error) {
    if (!(error instanceof CompilerCloseError)) throw error
    return { closed: 'with failure', message: error.message, release: error.release }
  }
}

const scenarios: Record<string, () => Promise<object>> = {
  /** A server that is opened and closed, and never asked anything. */
  async 'no demand'() {
    const server = new ScriptedServer()
    const opened = await open(server)
    const closed = await outcome(opened.close())
    await server.exited
    return { ...closed, events: server.events, violations: server.violations }
  },

  /** The owner gives up one turn after the server named its session: the moment a start that connects at once is mid-connection. */
  async 'abort after the session is named'() {
    const closing = new AbortController()
    const server = new ScriptedServer({
      replied: (method) => {
        if (method === 'custom/initializeAPISession') setImmediate(() => closing.abort(new Error('The owner is closing')))
      },
    })
    let result: object
    try {
      const opened = await open(server, closing.signal)
      // Opening finished first; the owner closes what it was given once it gives up.
      if (!closing.signal.aborted) await new Promise((resolve) => closing.signal.addEventListener('abort', resolve, { once: true }))
      result = { opened: true, ...(await outcome(opened.close())) }
    } catch (error) {
      if (!(error instanceof CompilerStartError)) throw error
      result = { opened: false, release: error.release }
    }
    await server.exited
    return { ...result, events: server.events, violations: server.violations }
  },

  /** The owner gives up while the server has yet to name its session; the name arrives afterwards. */
  async 'abort before the session is named'() {
    const closing = new AbortController()
    let name!: () => void
    const named = new Promise<void>((resolve) => { name = resolve })
    const server = new ScriptedServer({ beforeNamingSession: () => named })
    const opening = open(server, closing.signal).then(
      () => ({ opened: true }),
      (error: unknown) => {
        if (!(error instanceof CompilerStartError)) throw error
        return { opened: false, release: error.release }
      },
    )
    await server.observed('lsp:custom/initializeAPISession')
    closing.abort(new Error('The owner is closing'))
    await server.observed('lsp:end')
    name()
    const result = await opening
    await server.exited
    return { ...result, events: server.events, violations: server.violations }
  },

  /** The first question connects the session; closing ends it. */
  async 'first demand'() {
    const server = new ScriptedServer({ answer: answerTo })
    const opened = await open(server)
    const beforeDemand = [...server.events]
    const answer = await opened.during(() => opened.api.readConfigFile('first'))
    const closed = await outcome(opened.close())
    await server.exited
    return { ...closed, answer, beforeDemand, events: server.events, violations: server.violations }
  },

  /** Closing begins while admitted work waits for an answer, and that work then asks more. */
  async 'close during admitted work'() {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const server = new ScriptedServer({ answer: (label) => (label === 'readConfigFile first' ? held.then(() => answerTo(label)) : answerTo(label)) })
    const opened = await open(server)
    const work = opened.during(async () => {
      const first = await opened.api.readConfigFile('first')
      // Asked after closing began: directly, and as work begun inside this work.
      const second = await opened.api.readConfigFile('second')
      const third = await opened.during(() => opened.api.readConfigFile('third'))
      return [first, second, third]
    })
    await server.observed('api:readConfigFile first')
    const closing = outcome(opened.close())
    const late = await opened.during(() => opened.api.readConfigFile('late')).then(
      () => 'admitted',
      (error: unknown) => (error instanceof CompilerClosedError ? 'refused' : `failed: ${String(error)}`),
    )
    // Everything closing could do without waiting has run by the next turn.
    await turn()
    const whileWorkWaited = [...server.events]
    release()
    const answers = await work.catch((error: unknown) => `failed: ${String(error)}`)
    const closed = await closing
    await server.exited
    return { ...closed, answers, late, whileWorkWaited, events: server.events, violations: server.violations }
  },

  /** Finishing one computation must leave another's session usable. */
  async 'close during overlapping work'() {
    const firstReply = Promise.withResolvers<unknown>()
    const secondReply = Promise.withResolvers<unknown>()
    const server = new ScriptedServer({ answer: (label) => {
      if (label === 'readConfigFile first') return firstReply.promise
      if (label === 'readConfigFile second') return secondReply.promise
      return answerTo(label)
    } })
    const opened = await open(server)
    const first = opened.during(() => opened.api.readConfigFile('first'))
    await server.observed('api:readConfigFile first')
    const second = opened.during(async () => [
      await opened.api.readConfigFile('second'),
      await opened.api.readConfigFile('third'),
    ])
    await server.observed('api:readConfigFile second')
    const closing = outcome(opened.close())
    firstReply.resolve(answerTo('readConfigFile first'))
    const firstAnswer = await first
    await turn()
    const whileSecondWaited = [...server.events]
    secondReply.resolve(answerTo('readConfigFile second'))
    const secondAnswers = await second
    const closed = await closing
    await server.exited
    return { ...closed, firstAnswer, secondAnswers, whileSecondWaited, events: server.events, violations: server.violations }
  },

  async 'repeated close'() {
    const server = new ScriptedServer({ answer: answerTo })
    const opened = await open(server)
    await opened.during(() => opened.api.readConfigFile('first'))
    const [first, second] = await Promise.all([opened.close(), opened.close()])
    const third = await opened.close()
    await server.exited
    return { sameResult: first === second && second === third, release: first, events: server.events, violations: server.violations }
  },

  /** Admitted work never gets its answer. */
  async 'work outlasts grace'() {
    const server = new ScriptedServer({ answer: (label) => (label === 'readConfigFile first' ? new Promise(() => {}) : answerTo(label)) })
    const opened = await open(server)
    void opened.during(() => opened.api.readConfigFile('first')).catch(() => {})
    await server.observed('api:readConfigFile first')
    const started = performance.now()
    const closed = await outcome(opened.close())
    const elapsedMs = Math.round(performance.now() - started)
    await server.exited
    return { ...closed, elapsedMs, events: server.events, violations: server.violations }
  },
}

const scenario = scenarios[process.argv[2] ?? '']
if (!scenario) throw new Error(`Unknown scenario: ${process.argv[2]}`)
process.stdout.write(`${JSON.stringify(await scenario())}\n`)
