import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startFixtureServer } from './fixture-server.ts'
import { expect, test as base } from './reader.ts'

/** A project that belongs to one check: its own copy of the fixture, with its own reader and compiler, on its own port. */
export interface OwnProject {
  /** Where this check's reader serves the project. */
  readonly origin: string
  /** Saves a file with each `from` replaced by its `to`, as an author's editor would, while the reader runs. */
  readonly edit: (file: string, ...replacements: readonly (readonly [from: string, to: string])[]) => void
  /** Restarts the reader at its address, with optional edits made after it has stopped. */
  readonly restart: (whileStopped?: () => void) => Promise<void>
}

/**
 * Checks that need a project no other check reads: one that is edited while
 * a page is open, or one that holds more than the shared fixture does, given
 * to the copy by path before its reader starts: `appended` adds text to the end
 * of its files, and `written` gives it whole files, new or in place of the
 * fixture's. The reader is stopped when the check ends, and one that does not
 * close cleanly fails it.
 */
export const test = base.extend<{ appended: Readonly<Record<string, string>>; written: Readonly<Record<string, string>>; project: OwnProject }>({
  appended: [{}, { option: true }],
  written: [{}, { option: true }],
  // The browser depends on the project it reads. Its error checks finish before
  // context closure captures artifacts, and its connections close before the server.
  context: async ({ context, project }, use) => {
    void project
    try {
      await use(context)
    } finally {
      await context.close()
    }
  },
  project: async ({ appended, written }, use) => {
    const server = await startFixtureServer({
      port: 0,
      prepare: (root) => {
        for (const [file, text] of Object.entries(written)) {
          mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
          writeFileSync(path.join(root, file), text)
        }
        for (const [file, text] of Object.entries(appended)) appendFileSync(path.join(root, file), text)
      },
    })
    try {
      await use({
        origin: server.origin,
        restart: server.restart,
        edit(file, ...replacements) {
          const target = path.join(server.root, file)
          let text = readFileSync(target, 'utf8')
          for (const [from, to] of replacements) {
            if (text.split(from).length !== 2) throw new Error(`${file} should hold ${JSON.stringify(from)} exactly once`)
            text = text.replace(from, to)
          }
          writeFileSync(target, text)
        },
      })
    } finally {
      await server.stop()
    }
  },
})

export { expect }
