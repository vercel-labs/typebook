import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fixture = fileURLToPath(new URL('./fixture/', import.meta.url))
const server = fileURLToPath(new URL('./server.ts', import.meta.url))

/** How long a reader may take to say it is serving, and to exit once asked to close. */
const startDeadline = 60_000
const closeDeadline = 20_000

/** A reader serving its own copy of the fixture project, for the process that started it. */
export interface FixtureServer {
  /** The reader's address, ending in `/`. */
  readonly origin: string
  /** The copy this reader serves: a Git work tree that nothing else reads or writes. */
  readonly root: string
  /** Closes this reader, runs an author's changes while it is stopped, then serves the same project at the same address. */
  readonly restart: (whileStopped?: () => void) => Promise<void>
  /**
   * Asks the reader to close, waits until its process has gone, and removes the
   * copy. Rejects when the reader did not close cleanly; the copy is removed
   * either way.
   */
  readonly stop: () => Promise<void>
}

export interface FixtureServerOptions {
  /** Source revision for checks of the Files page's GitHub link. */
  readonly revision?: string
  /** The port to serve on; 0 for any free port. */
  readonly port: number
  /**
   * Where the reader's error output goes as it is written; by default, this
   * process's own. A failure to start or to close also carries it in its error.
   */
  readonly errorOutput?: (text: string) => void
  /** Changes the copy, given its directory, before the reader first reads it: what a check's own project has that the fixture does not. */
  readonly prepare?: (root: string) => void
}

/**
 * Copies the fixture into a temporary Git work tree and serves it with this
 * checkout's reader.
 *
 * The caller owns both. The copy is removed by `stop`, or here when the reader
 * does not start; only a caller that is killed leaves one behind. The reader
 * is asked to close over its own channel, so no signal reaches the compiler
 * while the reader is closing it.
 */
export async function startFixtureServer(options: FixtureServerOptions): Promise<FixtureServer> {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-browser-'))
  let reader: ReaderProcess | undefined
  try {
    cpSync(fixture, root, { recursive: true })
    options.prepare?.(root)
    // The reader publishes what Git lists; the copy is a project of its own, as a consumer's is.
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '.'], { cwd: root })
    reader = new ReaderProcess(root, options.port, options.revision, options.errorOutput ?? ((text) => void process.stderr.write(text)))
    const origin = await reader.ready
    const port = Number(new URL(origin).port)
    let stopping: Promise<void> | undefined
    const stop = () => (stopping ??= (reader?.close() ?? Promise.resolve()).finally(() => rmSync(root, { recursive: true, force: true })))
    const restart = async (whileStopped?: () => void) => {
      if (stopping || !reader) throw new Error('Cannot restart a fixture that is stopping or already stopped')
      const previous = reader
      reader = undefined
      await previous.close()
      whileStopped?.()
      reader = new ReaderProcess(root, port, options.revision, options.errorOutput ?? ((text) => void process.stderr.write(text)))
      try {
        await reader.ready
      } catch (error) {
        await reader.kill()
        reader = undefined
        throw error
      }
    }
    return { origin, root, stop, restart }
  } catch (error) {
    await reader?.kill()
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

interface Exit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
}

/** The server process (server.ts) and what it has said. */
class ReaderProcess {
  /** The reader's address, once it is serving. */
  readonly ready: Promise<string>
  readonly #child: ChildProcess
  readonly #exited: Promise<Exit>
  /** The end of what the process wrote to its error output, for an owner's account of a failure. */
  #said = ''

  constructor(root: string, port: number, revision: string | undefined, errorOutput: (text: string) => void) {
    // Its own process group: a signal sent to the owner's group (Ctrl+C in a terminal) does not
    // reach the reader or its compiler, so the owner's teardown can still close them in order.
    const child = spawn(process.execPath, [server, root, String(port), ...(revision ? [revision] : [])], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true })
    this.#child = child
    child.stdout!.on('data', (chunk: Buffer) => process.stdout.write(chunk))
    child.stderr!.on('data', (chunk: Buffer) => {
      this.#said = (this.#said + chunk.toString()).slice(-4000)
      errorOutput(chunk.toString())
    })
    this.#exited = new Promise((resolve) => {
      child.once('error', (error) => {
        this.#said += String(error)
        resolve({ code: null, signal: null })
      })
      // `close` follows `exit` once the process's output has been read.
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    this.ready = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`The reader for the browser checks did not start within ${startDeadline / 1000} s`)), startDeadline)
      child.once('message', (message) => {
        clearTimeout(deadline)
        resolve((message as { readonly ready: string }).ready)
      })
      void this.#exited.then((exit) => {
        clearTimeout(deadline)
        reject(new Error(`The reader for the browser checks did not start (${outcome(exit)}).${this.#account()}`))
      })
    })
  }

  /** Resolves once the reader has closed cleanly and its process has gone; rejects with its account otherwise. */
  async close(): Promise<void> {
    if (!this.#running || !this.#child.connected)
      throw new Error(`The reader had already exited when it was asked to close (${outcome(await this.#exited)}).${this.#account()}`)
    this.#child.send('close')
    let deadline: ReturnType<typeof setTimeout> | undefined
    const overdue = new Promise<undefined>((resolve) => (deadline = setTimeout(() => resolve(undefined), closeDeadline)))
    const exit = await Promise.race([this.#exited, overdue])
    clearTimeout(deadline)
    if (!exit) {
      await this.kill()
      throw new Error(`The reader did not exit within ${closeDeadline / 1000} s of being asked to close, and was killed.${this.#account()}`)
    }
    if (exit.code !== 0) throw new Error(`The reader did not close cleanly (${outcome(exit)}).${this.#account()}`)
  }

  /**
   * Ends the process and the compiler it started, without asking: its whole
   * group, which is its own. Only while the process is running, when the group
   * is certainly still this one.
   */
  async kill(): Promise<void> {
    if (this.#running && this.#child.pid !== undefined) {
      try {
        process.kill(-this.#child.pid, 'SIGKILL')
      } catch {
        // The group ended between the check and the signal.
      }
    }
    await this.#exited
  }

  get #running(): boolean {
    return this.#child.exitCode === null && this.#child.signalCode === null
  }

  #account(): string {
    return this.#said.trim() ? `\n${this.#said.trim()}` : ''
  }
}

function outcome(exit: Exit): string {
  return exit.signal ? `ended by ${exit.signal}` : exit.code === null ? 'it could not be started' : `exit code ${exit.code}`
}
