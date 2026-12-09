// Exercise the public compiler entry points with the installed native compiler.
// A child exits naturally: escaped write errors and retained handles fail its test.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NativeCompiler } from '../../src/compiler.ts'
import { CompilerClosedError, CompilerCloseError } from '../../src/compiler-server.ts'
import { ReleaseTimeout, type ReleaseReport } from '../../src/lsp-connection.ts'
import { SourceTree } from '../../src/sources.ts'

const mode = process.argv[2]
const root = mkdtempSync(path.join(tmpdir(), 'typebook-close-work-'))
for (const [file, contents] of Object.entries({
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] }),
  'src/index.ts': 'export interface Message { readonly text: string }\n',
})) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), contents)
}
const tree = new SourceTree(root)
let compiler: NativeCompiler | undefined
let closing: Promise<ReleaseReport> | undefined
try {
  const opened = compiler = await NativeCompiler.start(tree, 'tsconfig.json', ['src/index.ts'])
  if (mode === 'nested') {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const work = opened.use(async (state) => {
      entered.resolve()
      await resume.promise
      const parsed = await opened.parseSource('excerpt.ts', 'export const answer = 42', source => source.statements.length)
      assert.equal(parsed, 1)
      const names = await state.program.getSourceFileNames()
      assert.ok(names.some(name => name.endsWith('/src/index.ts')))
      return 'admitted work completed'
    })
    await entered.promise
    closing = opened.close()
    // Outside the admitted callback: another live borrower is not permission
    // for an unrelated request to use the closing compiler.
    const admissionOf = (request: Promise<unknown>) => request.then(
      () => 'admitted',
      (error: unknown) => error instanceof CompilerClosedError ? 'refused' : String(error),
    )
    const fresh = Promise.all([
      admissionOf(opened.parseSource('new.ts', 'export const newWork = 1', () => true)),
      admissionOf(opened.fingerprint()),
      admissionOf(opened.projectFingerprint(opened.configPath)),
    ])
    const finished = Promise.all([work, closing, opened.close(), fresh])
    resume.resolve()
    const [value, firstClose, secondClose, newWork] = await finished
    assert.equal(value, 'admitted work completed')
    assert.equal(firstClose.clean, true)
    assert.equal(firstClose, secondClose)
    assert.deepEqual(newWork, ['refused', 'refused', 'refused'])
  } else if (mode === 'first-parse' || mode === 'first-use') {
    const work = mode === 'first-parse'
      ? opened.parseSource('excerpt.ts', 'export const answer = 42', source => source.statements.length)
      : opened.use(async state => (await state.program.getSourceFileNames()).some(name => name.endsWith('/src/index.ts')))
    closing = opened.close()
    const [value, report] = await Promise.all([work, closing])
    assert.equal(value, mode === 'first-parse' ? 1 : true)
    assert.equal(report.clean, true)
  } else if (mode === 'deadline') {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const work = opened.use(async () => {
      entered.resolve()
      await resume.promise
      return opened.parseSource('too-late.ts', 'export const late = true', () => true)
    })
    const rejected = assert.rejects(work, CompilerClosedError)
    await entered.promise
    const start = performance.now()
    closing = opened.close()
    await assert.rejects(closing, (error: unknown) => {
      assert.ok(error instanceof CompilerCloseError)
      assert.ok(error.cause instanceof ReleaseTimeout)
      assert.equal(error.release.released, true)
      return true
    })
    assert.ok(performance.now() - start < 4500, 'shutdown stays below the supervisor grace')
    // The old callback still exists, but its admission expired before release.
    resume.resolve()
    await rejected
  } else if (mode === 'escaped') {
    const resume = Promise.withResolvers<void>()
    let escaped!: Promise<unknown>
    await opened.use(async () => {
      escaped = resume.promise.then(() => opened.parseSource('escaped.ts', 'export const late = true', () => true))
    })
    const rejected = assert.rejects(escaped, CompilerClosedError)
    closing = opened.close()
    resume.resolve()
    await rejected
    assert.equal((await closing).clean, true)
  } else throw new Error(`Unknown scenario: ${mode}`)
  process.stdout.write(`${JSON.stringify({ mode, passed: true })}\n`)
} finally {
  if (compiler) await (closing ?? compiler.close()).catch(() => {})
  tree.close()
  rmSync(root, { recursive: true, force: true })
}
