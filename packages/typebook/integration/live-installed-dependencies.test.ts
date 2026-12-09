// Independent behavioral integration tests for live installed-dependency updates.
// Exercises a running reader (SourceTree + DocumentationSite + NativeCompiler)
// through real offline pnpm installs, pull-then-install transitions, same-byte
// forced repairs, consumed-install isolation, and #48 admitted-query shutdown.
// Expected type fields come directly from fixture-authored declarations rather
// than deriving expectations from the reader under test.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { NativeCompiler } from '../src/compiler.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree, type SourceChange } from '../src/sources.ts'
import {
  createLiveInstallationFixture,
  detailExpectations,
  siblingExpectations,
  typeExpectationMismatches,
  type LiveInstallationFixture,
  type PnpmLinker,
  type TypeExpectation,
} from '../test/fixtures/live-installation.ts'

const lifetimeChild = fileURLToPath(new URL('../test/fixtures/live-installation/lifetime-child.ts', import.meta.url))

let highlighter: CodeHighlighter

before(async () => {
  highlighter = await CodeHighlighter.create()
})

interface InstallWork {
  /** Marker `stat` calls for consumed installations. */
  readonly installStats: number
  /** Compiler rereadings/refreshes begun after a consumed marker changed (marker content is never read). */
  readonly installRefreshes: number
}

/**
 * Mandatory public counter accessor on `NativeCompiler.work`. Fails loudly if
 * either required counter is missing rather than skipping assertions.
 */
function installWork(compiler: NativeCompiler): InstallWork {
  const work = compiler.work as typeof compiler.work & {
    readonly installStats?: unknown
    readonly installRefreshes?: unknown
  }
  assert.equal(typeof work.installStats, 'number', 'NativeCompiler.work.installStats must be a number')
  assert.equal(typeof work.installRefreshes, 'number', 'NativeCompiler.work.installRefreshes must be a number')
  return {
    installStats: work.installStats as number,
    installRefreshes: work.installRefreshes as number,
  }
}

/**
 * Mandatory accessor for `NativeCompiler.installations`, returning normalized
 * consumed installation root directories.
 */
function consumedInstallations(compiler: NativeCompiler): Set<string> {
  const exposed = (compiler as NativeCompiler & { readonly installations?: unknown }).installations
  assert.ok(
    exposed !== null && typeof exposed === 'object' && Symbol.iterator in exposed,
    'NativeCompiler.installations must expose consumed installation directories',
  )
  const directories = new Set<string>()
  for (const entry of exposed as Iterable<unknown>) {
    assert.equal(typeof entry, 'string', 'NativeCompiler.installations entries must be path strings')
    directories.add(path.resolve(entry as string))
  }
  return directories
}

function assertMatchesExpectation(displayed: string | undefined, expectation: TypeExpectation, label: string): void {
  const mismatches = typeExpectationMismatches(displayed, expectation)
  assert.deepEqual(mismatches, [], `${label} mismatch (${mismatches.join(', ')}):\n${displayed}`)
}

function assertMissingDetail(displayed: string | undefined, label: string): void {
  // An unresolved dependency can have no expandable display. Callers first
  // compare it with a fresh reader over the same broken installation.
  const text = displayed ?? ''
  assert.doesNotMatch(text, /\brelease:\s*["']v2["']/, `${label}: missing dependency must not display v2 release`)
  assert.doesNotMatch(text, /\brevisionCode\b/, `${label}: missing dependency must not display v2 revisionCode`)
  assert.doesNotMatch(text, /\blabel:\s*string\b/, `${label}: missing dependency must not display Detail fields`)
}

async function expandedDeclaration(site: DocumentationSite, address: string): Promise<string | undefined> {
  return (await site.expansion(address, 8))?.views.at(-1)?.text
}

async function expandedInspection(site: DocumentationSite, file: string, offset: number): Promise<string | undefined> {
  return (await site.inspectName(file, offset, 3))?.views.at(-1)?.text
}

/**
 * Subscribe before an install/edit so watcher delivery is proven by an observed
 * `SourceChange` rather than by sleeping for a fixed duration.
 */
function waitForChange(
  tree: SourceTree,
  matches: (change: SourceChange) => boolean,
  description: string,
  timeoutMs = 65_000,
): { readonly promise: Promise<SourceChange>; readonly cancel: () => void } {
  let unsubscribe: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const seen: SourceChange[] = []
  const cleanup = () => {
    clearTimeout(timer)
    unsubscribe?.()
    unsubscribe = undefined
  }
  const promise = new Promise<SourceChange>((resolve, reject) => {
    unsubscribe = tree.onChange((change) => {
      seen.push(change)
      if (!matches(change)) return
      cleanup()
      resolve(change)
    })
    timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${description}; observed changes: ${JSON.stringify(seen)}`))
    }, timeoutMs)
  })
  // An install can still be running when observation fails. Handle rejection
  // immediately; callers await this original promise after their command exits,
  // so the failure still propagates without abandoning the owned subprocess.
  void promise.catch(() => undefined)
  return { promise, cancel: cleanup }
}

/** Always stop the watcher and release the compiler before deleting fixture files on disk. */
async function closeReader(tree: SourceTree, site: DocumentationSite): Promise<void> {
  tree.close()
  await site.close()
}

async function readFresh(fixture: LiveInstallationFixture): Promise<{
  readonly expansion: string | undefined
  readonly inspected: string | undefined
  readonly inspection: string
  readonly sourceIdentity: string | undefined
}> {
  const tree = new SourceTree(fixture.root)
  const site = new DocumentationSite(tree, highlighter)
  try {
    const offset = fixture.offsetOf(fixture.sourceFile, fixture.inspectedSymbol)
    const [expansion, inspected, inspection, sourceIdentity] = await Promise.all([
      expandedDeclaration(site, fixture.declarationAddress),
      expandedInspection(site, fixture.sourceFile, offset),
      site.inspection(),
      site.sourceIdentity(fixture.sourceFile),
    ])
    return { expansion, inspected, inspection, sourceIdentity }
  } finally {
    await closeReader(tree, site)
  }
}

async function runLifetimeChild(linker: PnpmLinker): Promise<{ readonly linker: string; readonly passed: boolean; readonly clean: boolean; readonly released: boolean }> {
  const child = spawn(process.execPath, [lifetimeChild, linker], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 90_000,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const [code, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null]
  assert.deepEqual(
    { code, signal },
    { code: 0, signal: null },
    `lifetime child (${linker}) must exit naturally with code 0:\n${stderr}${stdout}`,
  )
  return JSON.parse(stdout) as { readonly linker: string; readonly passed: boolean; readonly clean: boolean; readonly released: boolean }
}

for (const linker of ['isolated', 'hoisted'] as const) {
  test(`warm reader updates across pull -> frozen pnpm install (v1 -> v2) and matches a fresh reader (${linker})`, { timeout: 120_000 }, async () => {
    const fixture = await createLiveInstallationFixture({ linker })
    const tree = new SourceTree(fixture.root)
    const site = new DocumentationSite(tree, highlighter)
    try {
      const offset = fixture.offsetOf(fixture.sourceFile, fixture.inspectedSymbol)

      // 1. Initial v1 demand on the live reader.
      const v1Expansion = await expandedDeclaration(site, fixture.declarationAddress)
      const v1Inspected = await expandedInspection(site, fixture.sourceFile, offset)
      assertMatchesExpectation(v1Expansion, detailExpectations.v1, `${linker} initial expansion`)
      assertMatchesExpectation(v1Inspected, detailExpectations.v1, `${linker} initial inspectName`)
      const v1Inspection = await site.inspection()
      const v1SourceIdentity = await site.sourceIdentity(fixture.sourceFile)
      const compiler = await site.compiler()
      assert.equal(consumedInstallations(compiler).has(path.resolve(fixture.root)), true, `${linker}: root installation must be recorded as consumed`)
      const v1Work = installWork(compiler)
      const v1Disk = fixture.inspectInstalled()
      assert.ok(v1Disk.realpath, `${linker}: v1 dependency should be installed`)
      assert.equal(v1Disk.markerExists, true, `${linker}: installed .pnpm/lock.yaml marker should exist`)

      // 2. Simulated pull: wanted manifest + lockfile move to v2, installed files remain v1.
      await fixture.pullV2()
      tree.refresh(['package.json', 'pnpm-lock.yaml'])
      const afterPullDisk = fixture.inspectInstalled()
      assert.notEqual(afterPullDisk.wantedLockText, v1Disk.wantedLockText, 'pull updates wanted pnpm-lock.yaml')
      assert.equal(afterPullDisk.markerText, v1Disk.markerText, 'pull alone leaves installed marker at v1')

      const afterPullExpansion = await expandedDeclaration(site, fixture.declarationAddress)
      const afterPullInspected = await expandedInspection(site, fixture.sourceFile, offset)
      assertMatchesExpectation(afterPullExpansion, detailExpectations.v1, `${linker} after pull (before install) expansion`)
      assertMatchesExpectation(afterPullInspected, detailExpectations.v1, `${linker} after pull (before install) inspectName`)
      assert.equal(installWork(compiler).installRefreshes, v1Work.installRefreshes, 'pull alone must not trigger an installation refresh')

      // 3. Real offline frozen install upgrades node_modules to v2 without manual marker refresh.
      const beforeFrozen = installWork(compiler)
      await fixture.frozenInstall()
      const v2Disk = fixture.inspectInstalled()
      assert.ok(v2Disk.realpath, `${linker}: v2 dependency should be installed`)
      assert.notEqual(v2Disk.markerText, v1Disk.markerText, `${linker}: frozen install updates installed marker`)
      if (linker === 'isolated') {
        assert.notEqual(v2Disk.realpath, v1Disk.realpath, 'isolated symlink must retarget to the v2 virtual-store directory')
        assert.ok(existsSync(v1Disk.realpath), 'isolated layout must retain the old v1 virtual-store directory on disk')
        assert.ok(existsSync(path.join(v1Disk.realpath, 'index.d.ts')), 'old v1 declaration must remain intact on disk to prove resolution refresh')
      } else {
        assert.equal(v2Disk.realpath, v1Disk.realpath, 'hoisted layout replaces @fixture/detail in place at the same path')
      }

      const v2Expansion = await expandedDeclaration(site, fixture.declarationAddress)
      const v2Inspected = await expandedInspection(site, fixture.sourceFile, offset)
      assertMatchesExpectation(v2Expansion, detailExpectations.v2, `${linker} warm v2 expansion`)
      assertMatchesExpectation(v2Inspected, detailExpectations.v2, `${linker} warm v2 inspectName`)
      const v2Inspection = await site.inspection()
      const v2SourceIdentity = await site.sourceIdentity(fixture.sourceFile)
      assert.notEqual(v2Inspection, v1Inspection, `${linker}: canonical inspection identity should reflect v2`)
      assert.notEqual(v2SourceIdentity, v1SourceIdentity, `${linker}: canonical sourceIdentity should reflect v2`)
      const afterFrozen = installWork(compiler)
      assert.ok(afterFrozen.installStats > beforeFrozen.installStats, `${linker}: demand gate must stat consumed marker`)
      assert.ok(afterFrozen.installRefreshes > beforeFrozen.installRefreshes, `${linker}: frozen install must trigger a compiler refresh on demand`)

      // Compare warm reader against a newly opened reader on the same v2 disk state.
      const fresh = await readFresh(fixture)
      assertMatchesExpectation(fresh.expansion, detailExpectations.v2, `${linker} fresh v2 expansion`)
      assertMatchesExpectation(fresh.inspected, detailExpectations.v2, `${linker} fresh v2 inspectName`)
      assert.equal(v2Expansion, fresh.expansion, `${linker}: warm expansion should match fresh reader`)
      assert.equal(v2Inspected, fresh.inspected, `${linker}: warm inspectName should match fresh reader`)
      assert.equal(v2Inspection, fresh.inspection, `${linker}: warm canonical inspection should match fresh reader`)
      assert.equal(v2SourceIdentity, fresh.sourceIdentity, `${linker}: warm canonical sourceIdentity should match fresh reader`)

      // 4. Stable metadata checks stat the marker, add zero compiler refreshes, and reuse hovers.
      const stableBefore = {
        hovers: compiler.work.hovers,
        completeHovers: compiler.work.completeHovers,
        fileReads: tree.work.fileReads,
        ...installWork(compiler),
      }
      for (let repeat = 0; repeat < 5; repeat++) {
        assert.equal(await site.inspection(), v2Inspection)
        assert.equal(await expandedDeclaration(site, fixture.declarationAddress), v2Expansion)
        assert.equal(await expandedInspection(site, fixture.sourceFile, offset), v2Inspected)
      }
      const stableAfter = {
        hovers: compiler.work.hovers,
        completeHovers: compiler.work.completeHovers,
        fileReads: tree.work.fileReads,
        ...installWork(compiler),
      }
      assert.equal(stableAfter.hovers, stableBefore.hovers, 'repeated stable demands should reuse hovers')
      assert.equal(stableAfter.completeHovers, stableBefore.completeHovers)
      assert.equal(stableAfter.fileReads, stableBefore.fileReads, 'stable demands should not reread source files')
      assert.ok(stableAfter.installStats > stableBefore.installStats, 'stable demands must check consumed marker metadata via stat')
      assert.equal(stableAfter.installRefreshes, stableBefore.installRefreshes, 'stable demands must add zero compiler refreshes')

      // 5. No-op frozen install replaces marker metadata with equal bytes; demand refreshes and stays accurate.
      const beforeNoOp = installWork(compiler)
      await fixture.noOpInstall()
      assert.equal(fixture.inspectInstalled().markerText, v2Disk.markerText, 'no-op install preserves marker bytes')
      const afterNoOpExpansion = await expandedDeclaration(site, fixture.declarationAddress)
      const afterNoOpInspected = await expandedInspection(site, fixture.sourceFile, offset)
      assertMatchesExpectation(afterNoOpExpansion, detailExpectations.v2, `${linker} after no-op expansion`)
      assertMatchesExpectation(afterNoOpInspected, detailExpectations.v2, `${linker} after no-op inspectName`)
      assert.equal(afterNoOpExpansion, fresh.expansion)
      assert.equal(afterNoOpInspected, fresh.inspected)
      assert.equal(await site.inspection(), fresh.inspection)
      assert.ok(installWork(compiler).installRefreshes > beforeNoOp.installRefreshes, 'equal-byte no-op marker replacement must trigger a compiler refresh on demand')
    } finally {
      try {
        await closeReader(tree, site)
      } finally {
        await fixture.cleanup()
      }
    }
  })

  test(`same-content forced pnpm repair restores both missing and same-identity corrupted declarations (${linker})`, { timeout: 120_000 }, async () => {
    const fixture = await createLiveInstallationFixture({ linker })
    try {
      await fixture.pullV2()
      await fixture.frozenInstall()
      const offset = fixture.offsetOf(fixture.sourceFile, fixture.inspectedSymbol)
      const v2MarkerText = fixture.inspectInstalled().markerText
      assert.ok(v2MarkerText, `${linker}: v2 marker must exist before repair scenarios`)

      // Part A: warm reader first consumes healthy v2, then observes the missing dependency via
      // a justified marker replacement hint (since `node_modules` deletion alone is unwatched),
      // retains the consumed installation, and recovers after real `forceRepair()` with NO manual
      // post-install hint.
      const missingTree = new SourceTree(fixture.root)
      const missingSite = new DocumentationSite(missingTree, highlighter)
      try {
        const healthyExpansion = await expandedDeclaration(missingSite, fixture.declarationAddress)
        const healthyInspected = await expandedInspection(missingSite, fixture.sourceFile, offset)
        assertMatchesExpectation(healthyExpansion, detailExpectations.v2, `${linker} healthy pre-break expansion`)
        assertMatchesExpectation(healthyInspected, detailExpectations.v2, `${linker} healthy pre-break inspectName`)
        const compiler = await missingSite.compiler()
        assert.equal(consumedInstallations(compiler).has(path.resolve(fixture.root)), true, 'healthy v2 demand consumes root installation')

        fixture.removeDependency()
        assert.equal(fixture.inspectInstalled().realpath, null, 'dependency link/directory removed')
        // Justified hint: atomically replace the marker with identical v2 bytes so the warm reader
        // observes the unmonitored `node_modules` removal (modeling an interrupted/broken install).
        fixture.touchInstallMarker()
        assert.equal(fixture.inspectInstalled().markerText, v2MarkerText, 'installed marker remains at v2 bytes while dependency is missing')

        const brokenExpansion = await expandedDeclaration(missingSite, fixture.declarationAddress)
        const brokenInspected = await expandedInspection(missingSite, fixture.sourceFile, offset)
        const freshMissing = await readFresh(fixture)
        assert.equal(brokenExpansion, freshMissing.expansion, `${linker}: warm missing expansion must agree with a fresh reader`)
        assert.equal(brokenInspected, freshMissing.inspected, `${linker}: warm missing inspection must agree with a fresh reader`)
        assertMissingDetail(brokenExpansion, `${linker} missing-dep expansion`)
        assertMissingDetail(brokenInspected, `${linker} missing-dep inspectName`)
        assert.equal(consumedInstallations(compiler).has(path.resolve(fixture.root)), true, 'consumed installation remains tracked after dependency disappears')

        const beforeRepair = installWork(compiler)
        await fixture.forceRepair()
        assert.equal(fixture.inspectInstalled().markerText, v2MarkerText, 'forced repair keeps equal marker bytes while replacing metadata')

        const repairedExpansion = await expandedDeclaration(missingSite, fixture.declarationAddress)
        const repairedInspected = await expandedInspection(missingSite, fixture.sourceFile, offset)
        assertMatchesExpectation(repairedExpansion, detailExpectations.v2, `${linker} repaired-from-missing expansion`)
        assertMatchesExpectation(repairedInspected, detailExpectations.v2, `${linker} repaired-from-missing inspectName`)
        assert.ok(installWork(compiler).installRefreshes > beforeRepair.installRefreshes, 'forced repair must refresh the consumed installation on demand')

        const fresh = await readFresh(fixture)
        assert.equal(repairedExpansion, fresh.expansion)
        assert.equal(repairedInspected, fresh.inspected)
        assert.equal(await missingSite.inspection(), fresh.inspection)
        assert.equal(await missingSite.sourceIdentity(fixture.sourceFile), fresh.sourceIdentity)
      } finally {
        await closeReader(missingTree, missingSite)
      }

      // Part B: same-identity corrupted declaration bytes (same package name, version 2.0.0,
      // path, and marker bytes) observed by a warm reader, then repaired by forced pnpm install.
      // Canonical identity is NOT required to change; local answer freshness must still recover.
      fixture.corruptDependency()
      assert.equal(fixture.inspectInstalled().markerText, v2MarkerText, 'corrupting bytes leaves marker text unchanged')

      const corruptTree = new SourceTree(fixture.root)
      const corruptSite = new DocumentationSite(corruptTree, highlighter)
      try {
        const corruptExpansion = await expandedDeclaration(corruptSite, fixture.declarationAddress)
        const corruptInspected = await expandedInspection(corruptSite, fixture.sourceFile, offset)
        assertMatchesExpectation(corruptExpansion, detailExpectations.corrupted, `${linker} corrupted expansion`)
        assertMatchesExpectation(corruptInspected, detailExpectations.corrupted, `${linker} corrupted inspectName`)
        const compiler = await corruptSite.compiler()
        assert.equal(consumedInstallations(compiler).has(path.resolve(fixture.root)), true, 'corrupted v2 demand consumes root installation')

        const beforeRepair = installWork(compiler)
        // pnpm --force alone retains an existing corrupted hoisted directory.
        // Remove that directory, then let real pnpm restore its archived bytes
        // while this reader still holds the corrupted answer.
        fixture.removeDependency()
        await fixture.forceRepair()
        assert.equal(fixture.inspectInstalled().markerText, v2MarkerText, 'forced repair produces equal marker bytes with fresh metadata')

        const restoredExpansion = await expandedDeclaration(corruptSite, fixture.declarationAddress)
        const restoredInspected = await expandedInspection(corruptSite, fixture.sourceFile, offset)
        assertMatchesExpectation(restoredExpansion, detailExpectations.v2, `${linker} repaired-from-corrupt expansion`)
        assertMatchesExpectation(restoredInspected, detailExpectations.v2, `${linker} repaired-from-corrupt inspectName`)
        assert.ok(installWork(compiler).installRefreshes > beforeRepair.installRefreshes, 'same-identity repair must refresh the consumed installation on demand')

        const fresh = await readFresh(fixture)
        assert.equal(restoredExpansion, fresh.expansion)
        assert.equal(restoredInspected, fresh.inspected)
        assert.equal(await corruptSite.inspection(), fresh.inspection)
        assert.equal(await corruptSite.sourceIdentity(fixture.sourceFile), fresh.sourceIdentity)
      } finally {
        await closeReader(corruptTree, corruptSite)
      }
    } finally {
      await fixture.cleanup()
    }
  })
}

test('consumed-install scope keeps plain Markdown/Files cold, isolates unrelated projects, and defers type work until demand', { timeout: 120_000 }, async () => {
  // Part A: plain Markdown and Files never start a compiler or consume lockfiles.
  const coldFixture = await createLiveInstallationFixture({ linker: 'isolated' })
  const coldTree = new SourceTree(coldFixture.root)
  const coldSite = new DocumentationSite(coldTree, highlighter)
  try {
    const plainPage = await coldSite.page(coldFixture.plainMarkdownPage)
    const filesIndex = await coldSite.page('files/index.html')
    assert.ok(plainPage.value?.kind === 'page' && plainPage.value.found)
    assert.ok(filesIndex.value?.kind === 'page' && filesIndex.value.found)
    assert.equal(
      [...coldTree.inputs().files.keys()].some((file) => file.endsWith('lock.yaml') || file.endsWith('pnpm-lock.yaml')),
      false,
      'plain Markdown and Files must not read lockfile markers',
    )

    await coldFixture.pullV2()
    coldTree.refresh(['package.json', 'pnpm-lock.yaml'])
    await coldFixture.frozenInstall()

    const plainAgain = await coldSite.page(coldFixture.plainMarkdownPage)
    assert.ok(plainAgain.value?.kind === 'page' && plainAgain.value.found)
    assert.equal(
      [...coldTree.inputs().files.keys()].some((file) => file.endsWith('lock.yaml') || file.endsWith('pnpm-lock.yaml')),
      false,
      'reinstalling while only plain Markdown/Files were read must keep lockfiles unread',
    )
    // DocumentationSite.close() returns undefined only when no compiler was ever created.
    assert.equal(await coldSite.close(), undefined, 'plain Markdown/Files must never start a compiler')
  } finally {
    try {
      await closeReader(coldTree, coldSite)
    } finally {
      await coldFixture.cleanup()
    }
  }

  // Part B: independent sibling + undemanded example installations with real tree.watch().
  const fixture = await createLiveInstallationFixture({ linker: 'isolated', examples: true })
  const tree = new SourceTree(fixture.root)
  const site = new DocumentationSite(tree, highlighter)
  try {
    assert.ok(fixture.sibling && fixture.unused, 'examples option creates sibling and unused installations')
    tree.watch()

    const rootDir = path.resolve(fixture.root)
    const siblingDir = path.resolve(fixture.sibling.directory)
    const unusedDir = path.resolve(fixture.unused.directory)
    const rootOffset = fixture.offsetOf(fixture.sourceFile, fixture.inspectedSymbol)
    const siblingOffset = fixture.offsetOf(fixture.sibling.sourceFile, fixture.sibling.symbolName)

    const rootV1Expansion = await expandedDeclaration(site, fixture.declarationAddress)
    const rootV1Inspected = await expandedInspection(site, fixture.sourceFile, rootOffset)
    const siblingV1Inspected = await expandedInspection(site, fixture.sibling.sourceFile, siblingOffset)
    assertMatchesExpectation(rootV1Expansion, detailExpectations.v1, 'root initial expansion')
    assertMatchesExpectation(rootV1Inspected, detailExpectations.v1, 'root initial inspectName')
    assertMatchesExpectation(siblingV1Inspected, siblingExpectations.v1, 'sibling initial inspectName')

    const rootInspectionBefore = await site.inspection()
    const siblingIdentityBefore = await site.sourceIdentity(fixture.sibling.sourceFile)
    const compiler = await site.compiler()
    const consumedBefore = consumedInstallations(compiler)
    assert.equal(consumedBefore.has(rootDir), true, 'demanded root installation must be tracked')
    assert.equal(consumedBefore.has(siblingDir), true, 'demanded sibling installation must be tracked')
    assert.equal(consumedBefore.has(unusedDir), false, 'undemanded example installation must not be tracked')

    // 1. Reinstalling an undemanded example must never enter consumed roots, emit an
    //    installation refresh, or disturb demanded projects' identities and hover reuse.
    const beforeUnused = {
      hovers: compiler.work.hovers,
      completeHovers: compiler.work.completeHovers,
      displayComputed: site.caches.display.work.computed,
      nameDisplayComputed: site.caches.nameDisplay.work.computed,
      ...installWork(compiler),
    }
    const observedUnusedInputs: string[] = []
    const stopUnusedLog = tree.onChange((change) => observedUnusedInputs.push(...change.inputs))
    let unusedBarrier: ReturnType<typeof waitForChange> | undefined
    try {
      await fixture.unused.pullV2()
      await fixture.unused.frozenInstall()
      // Subscribe and trigger a post-install wanted-manifest write so the watcher's
      // debounce flushes after `frozenInstall()` without relying on an arbitrary sleep.
      unusedBarrier = waitForChange(
        tree,
        (change) => change.inputs.some((input) => input.replaceAll('\\', '/').includes('examples/unused/package.json')),
        'post-install undemanded example wanted package.json watcher barrier',
      )
      await fixture.unused.pullV2()
      await unusedBarrier.promise
    } finally {
      unusedBarrier?.cancel()
      stopUnusedLog()
    }
    assert.equal(
      observedUnusedInputs.some((input) => {
        const normalized = input.replaceAll('\\', '/')
        return normalized.startsWith('installation:') && normalized.includes('examples/unused')
      }),
      false,
      'undemanded installation must not emit an installation change event',
    )
    assert.equal(consumedInstallations(compiler).has(unusedDir), false, 'undemanded installation must remain outside consumed roots')
    assert.equal(compiler.work.hovers, beforeUnused.hovers, 'undemanded install must not eagerly run hovers')
    assert.equal(installWork(compiler).installRefreshes, beforeUnused.installRefreshes, 'undemanded install must not trigger installation refreshes')
    assert.equal(await site.inspection(), rootInspectionBefore)
    assert.equal(await site.sourceIdentity(fixture.sibling.sourceFile), siblingIdentityBefore)
    assert.equal(await expandedDeclaration(site, fixture.declarationAddress), rootV1Expansion)
    assert.equal(await expandedInspection(site, fixture.sibling.sourceFile, siblingOffset), siblingV1Inspected)
    assert.equal(compiler.work.hovers, beforeUnused.hovers, 'undemanded install change must preserve demanded hover reuse')
    assert.equal(compiler.work.completeHovers, beforeUnused.completeHovers)
    assert.equal(site.caches.display.work.computed, beforeUnused.displayComputed)
    assert.equal(site.caches.nameDisplay.work.computed, beforeUnused.nameDisplayComputed)
    assert.equal(installWork(compiler).installRefreshes, beforeUnused.installRefreshes)

    // 2. Reinstalling the demanded sibling delivers a real watcher installation event,
    //    defers all refresh/type work until demand, updates sibling on demand, and preserves
    //    the unrelated root's identity and hover reuse.
    const beforeSiblingInstall = {
      hovers: compiler.work.hovers,
      completeHovers: compiler.work.completeHovers,
      displayComputed: site.caches.display.work.computed,
      nameDisplayComputed: site.caches.nameDisplay.work.computed,
      ...installWork(compiler),
    }
    const siblingInstallObserved = waitForChange(
      tree,
      (change) => change.inputs.some((input) => {
        const normalized = input.replaceAll('\\', '/')
        return normalized.startsWith('installation:') && normalized.includes('examples/sibling')
      }),
      'consumed sibling installation change event',
    )
    try {
      await fixture.sibling.pullV2()
      await fixture.sibling.frozenInstall()
      await siblingInstallObserved.promise
    } finally {
      siblingInstallObserved.cancel()
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(compiler.work.hovers, beforeSiblingInstall.hovers, 'observing a consumed install change must not eagerly run hovers')
    assert.equal(compiler.work.completeHovers, beforeSiblingInstall.completeHovers)
    assert.equal(site.caches.display.work.computed, beforeSiblingInstall.displayComputed)
    assert.equal(site.caches.nameDisplay.work.computed, beforeSiblingInstall.nameDisplayComputed)
    assert.equal(installWork(compiler).installRefreshes, beforeSiblingInstall.installRefreshes, 'watcher delivery alone must defer compiler refresh until demand')

    const siblingV2Inspected = await expandedInspection(site, fixture.sibling.sourceFile, siblingOffset)
    assertMatchesExpectation(siblingV2Inspected, siblingExpectations.v2, 'sibling updated inspectName')
    assert.notEqual(await site.sourceIdentity(fixture.sibling.sourceFile), siblingIdentityBefore, 'sibling identity reflects v2')
    assert.ok(installWork(compiler).installRefreshes > beforeSiblingInstall.installRefreshes, 'demanding sibling after install must trigger a compiler refresh')
    assert.equal(consumedInstallations(compiler).has(unusedDir), false, 'undemanded example still stays outside consumed roots')

    // Unrelated root check: a demand-side check may synchronize the compiler, so we assert
    // exact identity and zero hover/display recomputation rather than zero syncs.
    const beforeRootRecheck = {
      hovers: compiler.work.hovers,
      completeHovers: compiler.work.completeHovers,
      displayComputed: site.caches.display.work.computed,
      nameDisplayComputed: site.caches.nameDisplay.work.computed,
      ...installWork(compiler),
    }
    assert.equal(await site.inspection(), rootInspectionBefore, 'unrelated root inspection identity stays stable')
    assert.equal(await expandedDeclaration(site, fixture.declarationAddress), rootV1Expansion)
    assert.equal(await expandedInspection(site, fixture.sourceFile, rootOffset), rootV1Inspected)
    assert.equal(compiler.work.hovers, beforeRootRecheck.hovers, 'unrelated root answers reuse cached hovers')
    assert.equal(compiler.work.completeHovers, beforeRootRecheck.completeHovers)
    assert.equal(site.caches.display.work.computed, beforeRootRecheck.displayComputed)
    assert.equal(site.caches.nameDisplay.work.computed, beforeRootRecheck.nameDisplayComputed)
    assert.equal(installWork(compiler).installRefreshes, beforeRootRecheck.installRefreshes)
  } finally {
    try {
      await closeReader(tree, site)
    } finally {
      await fixture.cleanup()
    }
  }
})

for (const linker of ['isolated', 'hoisted'] as const) {
  test(`admitted compiler query survives a live pnpm reinstall and closes cleanly (${linker})`, { timeout: 120_000 }, async () => {
    const result = await runLifetimeChild(linker)
    assert.deepEqual(result, { linker, passed: true, clean: true, released: true })
  })
}
