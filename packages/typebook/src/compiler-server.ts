import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { API, fileNameToDocumentURI, type UserPreferences } from 'typescript/async'
import { releaseGraceMs, within, type LspConnection, type ReleaseReport } from './lsp-connection.ts'

/**
 * A running language server and the API session attached to its project state.
 * Both are opened here, used by admitted work, and closed in one order.
 *
 * That order is what keeps the reader alive while it stops. The installed API
 * client rethrows a failed socket write from a promise nothing holds
 * (`vscode-jsonrpc`'s `sendRequest`), which ends the process. Normal shutdown
 * therefore waits for admitted work before closing either connection. Forced
 * release after the deadline cannot guarantee that a caller still using the
 * upstream API will stop writing.
 */
export class CompilerServer {
  readonly lsp: LspConnection
  readonly api: API<true>
  /** A scope may admit nested work until it finishes or shutdown grace expires. */
  readonly #admission = new AsyncLocalStorage<{ open: boolean }>()
  readonly #work = new Set<{ open: boolean }>()
  /** Only the shared close waits for all admitted work to settle. */
  #onWorkSettled: (() => void) | undefined
  #closing: Promise<ReleaseReport> | undefined

  private constructor(lsp: LspConnection, api: API<true>) {
    this.lsp = lsp
    this.api = api
  }

  /**
   * Performs the language-server handshake and names the API session. Nothing
   * is written to the session's pipe here: the API connects on its first
   * request, which is work `close` waits for. `API.fromLSPConnection` would
   * connect at once, in a promise this owner could not close when `signal`
   * aborts, and the server would be released under that connection.
   *
   * Aborting `signal` while the handshake is pending releases the server and
   * rejects with `CompilerStartError`, so an owner that is shutting down never
   * waits on a server that does not answer. A handshake that fails does the same.
   */
  static async open(lsp: LspConnection, root: string, preferences: () => UserPreferences, signal?: AbortSignal): Promise<CompilerServer> {
    try {
      const session = await unlessAborted(handshake(lsp, root, preferences), signal)
      return new CompilerServer(lsp, new API<true>({ pipe: session.pipe }))
    } catch (error) {
      throw new CompilerStartError(error, await lsp.release())
    }
  }

  /**
   * Keeps the API session alive for a computation and its dependent questions.
   * Work is admitted until `close` begins. After that, only work started in an
   * admitted scope's async context is allowed, until that scope finishes or
   * shutdown grace expires. Everything else is refused with
   * `CompilerClosedError`. `close` waits for every admitted scope.
   */
  async during<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closing && !this.#admission.getStore()?.open) throw new CompilerClosedError()
    const admission = { open: true }
    this.#work.add(admission)
    try {
      return await this.#admission.run(admission, work)
    } finally {
      admission.open = false
      this.#work.delete(admission)
      if (this.#work.size === 0) this.#onWorkSettled?.()
    }
  }

  /**
   * Stops admitting work, waits for admitted work to settle, closes the
   * session, then releases the server. Those steps share one graceful allowance
   * (`releaseGraceMs`). When it runs out the server is released by force and
   * its exit observed within a separate bound. Work still running then keeps
   * its session until the server has gone: closing the session under it could
   * fail a write.
   *
   * Throws `CompilerCloseError` when work did not finish in time, the session
   * did not close, or the server did not end normally. Repeated calls share
   * one close.
   */
  close(): Promise<ReleaseReport> {
    return (this.#closing ??= this.#close())
  }

  async #close(): Promise<ReleaseReport> {
    const graceEndsAt = performance.now() + releaseGraceMs
    let failure: { readonly error: unknown } | undefined
    try {
      await within(this.#workSettled(), graceEndsAt - performance.now(), 'end of admitted compiler work')
      await within(this.api.close(), graceEndsAt - performance.now(), 'API session close')
    } catch (error) {
      // A callback can outlive grace. Its continuation no longer authorizes
      // nested work once we begin releasing the server beneath it.
      for (const admission of this.#work) admission.open = false
      failure = { error }
    } finally {
      this.#onWorkSettled = undefined
    }
    const release = await this.lsp.release(graceEndsAt)
    if (failure || !release.clean) throw new CompilerCloseError(failure?.error, release)
    return release
  }

  /** Once all admitted scopes settle, none can authorize further nested work. */
  #workSettled(): Promise<void> {
    if (this.#work.size === 0) return Promise.resolve()
    return new Promise((resolve) => { this.#onWorkSettled = resolve })
  }
}

/** The LSP handshake, then the pipe of an API session attached to the same server state. */
async function handshake(lsp: LspConnection, root: string, preferences: () => UserPreferences): Promise<{ readonly pipe: string }> {
  lsp.onRequest('workspace/configuration', (params) =>
    (params as { items: readonly { section?: string }[] }).items.map((item) =>
      item.section === 'js/ts' ? preferences() : null,
    ),
  )
  const uri = fileNameToDocumentURI(root)
  await lsp.request('initialize', {
    processId: process.pid,
    rootUri: uri,
    workspaceFolders: [{ uri, name: path.basename(root) }],
    capabilities: {
      textDocument: { hover: { contentFormat: ['markdown'] }, synchronization: {} },
      // The reader reports file changes itself, so the server runs no watcher of its own.
      workspace: { didChangeWatchedFiles: { dynamicRegistration: true }, workspaceFolders: true, configuration: true },
      experimental: { hoverVerbosityLevel: true },
    },
    initializationOptions: { disablePushDiagnostics: true },
  })
  lsp.notify('initialized', {})
  return lsp.request<{ pipe: string }>('custom/initializeAPISession', {})
}

/** Settles like `work`, unless `signal` aborts first. A later outcome of `work` is then of no interest. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** The compiler is closing: it finishes the work it admitted and takes no more. */
export class CompilerClosedError extends Error {
  constructor() {
    super('The compiler is closing and takes no new work')
  }
}

/** Starting failed; the server it spawned has been released as `release` describes. */
export class CompilerStartError extends Error {
  readonly release: ReleaseReport
  constructor(cause: unknown, release: ReleaseReport) {
    super(`Native TypeScript failed to start: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.release = release
  }
}

/**
 * Closing did not complete cleanly: admitted work did not finish or the API
 * session did not close, or the server did not shut down when asked or exited
 * abnormally. `cause` records a failure to drain work or close the session.
 * Forced release attempts termination within a bound; `release.released`
 * reports whether no process remains.
 */
export class CompilerCloseError extends Error {
  readonly release: ReleaseReport
  constructor(cause: unknown, release: ReleaseReport) {
    const reasons = [
      cause === undefined ? undefined : `the API session did not close cleanly: ${cause instanceof Error ? cause.message : String(cause)}`,
      release.released ? undefined : 'the server process did not exit',
      release.released && release.forced ? 'the server was killed after it did not exit when asked' : undefined,
      release.released && !release.forced && release.problems.length ? 'the server did not shut down as asked' : undefined,
      release.exit && !release.forced && (release.exit.code !== 0 || release.exit.signal !== null)
        ? `the server exited with ${release.exit.code ?? release.exit.signal}${lastLine(release.stderr)}`
        : undefined,
    ].filter((reason) => reason !== undefined)
    super(`Native TypeScript did not close cleanly (${reasons.join('; ')})`, cause === undefined ? undefined : { cause })
    this.release = release
  }
}

function lastLine(text: string): string {
  const line = text.trimEnd().split('\n').at(-1)
  return line ? `: ${line}` : ''
}
