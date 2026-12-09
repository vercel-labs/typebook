// Natural-exit child scenario for #48 admitted-query + real pnpm reinstall +
// clean shutdown. No unhandledRejection listener and no process.exit(0): any
// escaped write error or leaked handle fails the child naturally.
import assert from 'node:assert/strict'
import { CompilerClosedError } from '../../../src/compiler-server.ts'
import { CodeHighlighter } from '../../../src/highlight.ts'
import type { ReleaseReport } from '../../../src/lsp-connection.ts'
import { DocumentationSite } from '../../../src/site.ts'
import { SourceTree } from '../../../src/sources.ts'
import {
  createLiveInstallationFixture,
  detailExpectations,
  typeExpectationMismatches,
  type PnpmLinker,
} from '../live-installation.ts'

const arg = process.argv[2]
if (arg !== 'isolated' && arg !== 'hoisted') {
  throw new Error(`Expected linker 'isolated' or 'hoisted', got: ${String(arg)}`)
}
const linker: PnpmLinker = arg

const fixture = await createLiveInstallationFixture({ linker })
const tree = new SourceTree(fixture.root)
const site = new DocumentationSite(tree, await CodeHighlighter.create())
const resume = Promise.withResolvers<void>()
let admitted: Promise<string> | undefined
let closing: Promise<ReleaseReport | undefined> | undefined

try {
  // Demand v1 so the compiler is live and has consumed this installation.
  const initial = (await site.expansion(fixture.declarationAddress, 8))?.views.at(-1)?.text
  const initialMismatches = typeExpectationMismatches(initial, detailExpectations.v1)
  assert.deepEqual(initialMismatches, [], `initial v1 expansion mismatch (${initialMismatches.join(', ')}):\n${initial}`)

  const compiler = await site.compiler()
  const entered = Promise.withResolvers<void>()

  admitted = compiler.use(async (state) => {
    entered.resolve()
    await resume.promise
    const files = await state.program.getSourceFileNames()
    assert.ok(files.some((file) => file.endsWith('/src/index.ts') || file.endsWith('\\src\\index.ts')))
    return 'admitted-completed'
  })

  await entered.promise
  await fixture.pullV2()
  tree.refresh(['package.json', 'pnpm-lock.yaml'])
  await fixture.frozenInstall()

  // Close the compiler directly to establish the synchronous admission boundary,
  // while `site.close()` retains site-level ownership and joins the same close.
  const compilerClosing = compiler.close()
  closing = site.close()
  const unrelatedCompiler = compiler.fingerprint().then(
    () => 'admitted',
    (error: unknown) => (error instanceof CompilerClosedError ? 'refused' : String(error)),
  )
  const unrelatedSite = site.inspection().then(
    () => 'admitted',
    () => 'closed',
  )

  resume.resolve()
  const [admittedResult, compilerRelease, siteRelease, unrelatedCompilerResult, unrelatedSiteResult] = await Promise.all([
    admitted,
    compilerClosing,
    closing,
    unrelatedCompiler,
    unrelatedSite,
  ])
  assert.equal(admittedResult, 'admitted-completed')
  assert.equal(unrelatedCompilerResult, 'refused')
  assert.equal(unrelatedSiteResult, 'closed')
  assert.ok(siteRelease, 'closing a site with a live compiler should return a release report')
  assert.equal(siteRelease, compilerRelease, 'site.close() joins the compiler’s shared close')
  assert.equal(siteRelease.clean, true, JSON.stringify(siteRelease))
  assert.equal(siteRelease.released, true, JSON.stringify(siteRelease))
  assert.equal(siteRelease.forced, false, JSON.stringify(siteRelease))

  process.stdout.write(`${JSON.stringify({ linker, passed: true, clean: siteRelease.clean, released: siteRelease.released })}\n`)
} finally {
  resume.resolve()
  await admitted?.catch(() => undefined)
  tree.close()
  try {
    await (closing ?? site.close()).catch(() => undefined)
  } finally {
    await fixture.cleanup()
  }
}
