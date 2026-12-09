// A real site in an expendable process. The parent observes and signals the
// native compiler through the operating system, without replacing its spawn.
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { NativeCompiler } from '../../src/compiler.ts'
import { CompilerCloseError, CompilerStartError } from '../../src/compiler-server.ts'
import { CodeHighlighter } from '../../src/highlight.ts'
import { DocumentationSite } from '../../src/site.ts'
import { SourceTree, type SourceChange } from '../../src/sources.ts'

// Count ownership at the public subscription boundary. No compiler state or
// garbage-collection timing is exposed to the test.
class ObservedSources extends SourceTree {
  readonly #subscribers = new Set<(change: SourceChange) => void>()

  get subscriptions(): number { return this.#subscribers.size }

  override onChange(listener: (change: SourceChange) => void): () => void {
    const unsubscribe = super.onChange(listener)
    this.#subscribers.add(listener)
    return () => {
      this.#subscribers.delete(listener)
      unsubscribe()
    }
  }
}

const root = process.argv[2]!
const tree = new ObservedSources(root)
const site = new DocumentationSite(tree, await CodeHighlighter.create())

function report(message: object): void {
  process.send!({ ...message, subscriptions: tree.subscriptions })
}

function failures(error: unknown): object[] {
  if (error instanceof AggregateError) return error.errors.flatMap(failures)
  return [{
    message: error instanceof Error ? error.message : String(error),
    release: error instanceof CompilerCloseError ? error.release : undefined,
  }]
}

async function close(): Promise<void> {
  try {
    const release = await site.close()
    report({ kind: 'closed', ok: true, release })
  } catch (error) {
    report({ kind: 'closed', ok: false, errors: failures(error) })
  } finally {
    tree.close()
    process.disconnect!()
  }
}

async function command(value: unknown): Promise<void> {
  switch (value) {
    case 'compiler':
      await site.compiler()
      report({ kind: 'compiler' })
      break
    case 'inspect':
      report({ kind: 'inspection', fingerprint: await site.inspection() })
      break
    case 'replace':
      writeFileSync(path.join(root, 'documentation/typedoc.json'), JSON.stringify({
        tsconfig: '../tsconfig.json', entryPoints: ['../src/other.ts'], readme: '../README.md',
      }))
      tree.refresh(['documentation/typedoc.json'])
      await site.compiler()
      report({ kind: 'replacement' })
      break
    case 'close':
      await close()
      break
    case 'cancel-start': {
      const closing = new AbortController()
      // start() has spawned the real process before returning its promise.
      // Abort synchronously, before the event loop can deliver initialization.
      const starting = NativeCompiler.start(tree, 'tsconfig.json', ['src/index.ts'], closing.signal)
      closing.abort(new Error('The fixture is closing during initialization'))
      try {
        const compiler = await starting
        await compiler.close()
        throw new Error('The compiler unexpectedly completed its cancelled start')
      } catch (error) {
        if (!(error instanceof CompilerStartError)) throw error
        report({ kind: 'cancelled-start', release: error.release })
      }
      await close()
      break
    }
    case 'close-repeatedly': {
      const compiler = await site.compiler()
      const releases = await Promise.all([compiler.close(), compiler.close()])
      releases.push(await compiler.close())
      report({ kind: 'repeated-close', releases })
      await close()
      break
    }
    default:
      throw new Error(`Unknown lifetime fixture command: ${String(value)}`)
  }
}

process.once('SIGTERM', () => { void close() })
process.on('message', (value) => {
  void command(value).catch((error: unknown) => {
    report({ kind: 'failed', errors: failures(error) })
    process.exitCode = 1
    void close()
  })
})
report({ kind: 'ready' })
