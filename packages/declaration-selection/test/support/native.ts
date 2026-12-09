/**
 * The test files' stand-in for a host: one compiler process per test file,
 * created here and closed when the file's tests end. The package under test
 * never starts one.
 */
import assert from 'node:assert/strict'
import { after } from 'node:test'
import type { SourceFile } from 'typescript/ast'
import { API } from 'typescript/async'
import { indexDeclarations, type DeclarationIndex } from '../../src/index.ts'

export class NativeParser {
  readonly #api = new API()
  readonly leases = { created: 0, released: 0 }

  /** Parses `text`, lends the tree to `use`, and releases the lease whether or not `use` throws. */
  async parse<T>(text: string, use: (sourceFile: SourceFile) => T, fileName = '/virtual/specimen.ts'): Promise<T> {
    const lease = await this.#api.createSourceFile(fileName, text)
    this.leases.created++
    try {
      return await use(lease.sourceFile)
    } finally {
      await lease.dispose()
      this.leases.released++
    }
  }

  /** The index of `text`, derived and then detached from its tree. */
  index(text: string, file = 'specimen.ts'): Promise<DeclarationIndex> {
    return this.parse(text, (sourceFile) => indexDeclarations(sourceFile, { file }))
  }

  async close(): Promise<void> {
    await this.#api.close()
  }
}

/** A parser for the current test file. Its process ends, with every lease released, after the file's last test. */
export function useNativeParser(): NativeParser {
  const parser = new NativeParser()
  after(async () => {
    await parser.close()
    assert.equal(parser.leases.released, parser.leases.created, 'every source-file lease was released')
  })
  return parser
}
