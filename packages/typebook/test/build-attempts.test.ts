// Independent behavioral tests for retained-reader explicit build attempts.
// Exercises production `buildSite(...)` directly, asserting published output,
// fresh-build equivalence, public work-counter reuse, bounded termination,
// failure classification, and real HTTP answers from a separately opened reader.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSite, readBuildManifest } from '../src/build.ts'
import { InstallationUnsettledError } from '../src/installations.ts'
import {
  assertBuiltSitesEquivalent,
  BuildAttemptProject,
  detailReleases,
  parseReaderContext,
  shows,
  snapshotDirectory,
  stagingLeftovers,
  type CapturedMetrics,
} from './fixtures/build-attempts/fixture.ts'
import type { CacheWork } from '../src/answers.ts'

function requireCache(metrics: CapturedMetrics | undefined, name: string): CacheWork {
  assert.ok(metrics, `expected captured metrics before reading cache "${name}"`)
  const entry = metrics.caches[name]
  assert.ok(entry !== undefined, `expected cache "${name}" to exist in site.caches`)
  return entry
}

function requireCompilerWork(metrics: CapturedMetrics | undefined): NonNullable<CapturedMetrics['compilerWork']> {
  assert.ok(metrics, 'expected captured metrics before reading compilerWork')
  assert.ok(metrics.compilerWork, 'expected compilerWork snapshot to exist')
  return metrics.compilerWork
}

function errorChain(error: unknown): unknown[] {
  const seen = new Set<unknown>()
  const chain: unknown[] = []
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    chain.push(current)
    current = current instanceof Error ? current.cause : undefined
  }
  return chain
}

function hasCauseMessage(error: unknown, pattern: RegExp): boolean {
  return errorChain(error).some((entry) => entry instanceof Error && pattern.test(entry.message))
}

function hasInstallationUnsettledCause(error: unknown): boolean {
  return errorChain(error).some((entry) => entry instanceof InstallationUnsettledError)
}

test('an installation replaced during the initial compiler reading settles cleanly with portable tokens', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    const out = project.outDir('initial-reading')
    const freshOut = project.outDir('initial-reading-fresh')
    let replaced = 0

    const { value: report, error, observation } = await project.observe(
      {
        onFirstObserve: (marker) => {
          if (marker === project.marker('.')) {
            replaced++
            project.install('.', '@fixture/detail', '2.0.0', detailReleases.v2)
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )

    assert.equal(error, undefined, `build should recover from initial-reading install change: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(replaced, 1, 'initial-reading installation replacement fired')
    assert.equal(observation.siteCount, 1, 'one retained site per build')
    assert.equal(observation.compilerStarts, 1, 'one retained compiler per build')
    assert.equal(observation.attempts, 1, 'initial-reading discard precedes attempt 1 and should not cost a second attempt')
    assert.deepEqual(stagingLeftovers(out), [])

    await buildSite({ root: project.root, out: freshOut })
    await assertBuiltSitesEquivalent(out, freshOut, 'initial-reading recovery')
    await project.verifyBuiltWithSeparateServer(out, shows.v2)
  } finally {
    project.cleanup()
  }
})

test('a mid-build linked upgrade retries with one compiler, keeps undemanded installs out, and serves v2 on a fresh server', async () => {
  const project = await BuildAttemptProject.create({ layout: 'linked' })
  try {
    const out = project.outDir('mid-upgrade')
    const freshOut = project.outDir('mid-upgrade-fresh')
    const retainedV1File = path.join(project.stored('.', '@fixture/detail', '1.0.0'), 'index.d.ts')
    let upgraded = false

    const { value: report, error, observation } = await project.observe(
      {
        afterDocument: (url, attempt) => {
          if (attempt === 1 && url === project.declarationPage && !upgraded) {
            upgraded = true
            // Also disturb the gitignored unused install; it must never enter consumed roots.
            project.install('unused-install', '@fixture/spare', '2.0.0', "export interface Spare { readonly spare: 'u2' }\n")
            project.install('.', '@fixture/detail', '2.0.0', detailReleases.v2)
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )

    assert.equal(error, undefined, `linked mid-build upgrade should recover: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(upgraded, true)
    assert.equal(existsSync(retainedV1File), true, 'linked layout keeps v1 declaration on disk to prove resolution refresh')
    assert.equal(observation.siteCount, 1)
    assert.equal(observation.compilerStarts, 1, 'retry must retain the existing compiler')
    assert.ok(observation.attempts >= 2, `expected retry after mid-build upgrade, saw ${observation.attempts} attempt(s)`)
    assert.deepEqual(
      observation.metrics?.installations,
      [project.root],
      'only the consumed root installation is tracked; unused-install stays untouched',
    )
    assert.deepEqual(stagingLeftovers(out), [])

    await buildSite({ root: project.root, out: freshOut })
    await assertBuiltSitesEquivalent(out, freshOut, 'mid-build linked upgrade')
    await project.verifyBuiltWithSeparateServer(out, shows.v2)
  } finally {
    project.cleanup()
  }
})

test('a same-version in-place repair mid-build publishes portable tokens accepted by a separate reader', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    project.install('.', '@fixture/detail', '2.0.0', detailReleases.corrupted)
    await delay(25)
    const out = project.outDir('same-version-repair')
    const freshOut = project.outDir('same-version-repair-fresh')
    let repaired = false

    const { value: report, error, observation } = await project.observe(
      {
        afterDocument: (url, attempt) => {
          if (attempt === 1 && url === project.declarationPage && !repaired) {
            repaired = true
            project.install('.', '@fixture/detail', '2.0.0', detailReleases.v2)
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )

    assert.equal(error, undefined, `same-version repair should recover: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(repaired, true)
    assert.equal(observation.compilerStarts, 1)
    assert.ok(observation.attempts >= 2, 'repair mid-build must discard attempt 1 and retry')
    assert.ok(requireCompilerWork(observation.metrics).installRefreshes >= 1, 'repaired installation must have been refreshed')
    assert.deepEqual(stagingLeftovers(out), [])

    await buildSite({ root: project.root, out: freshOut })
    await assertBuiltSitesEquivalent(out, freshOut, 'same-version repair')
    // Separate reader starts at #rereadings = 0: HTTP 200 proves built HTML serialized
    // portable canonical identity rather than process-local Freshness, and returns v2.
    await project.verifyBuiltWithSeparateServer(out, shows.v2)
  } finally {
    project.cleanup()
  }
})

test('a newly demanded example sharing an already-used installation stays consistent across a shared upgrade', async () => {
  const project = await BuildAttemptProject.create({ layout: 'linked', withConsumerExample: true })
  try {
    const out = project.outDir('shared-consumer')
    const freshOut = project.outDir('shared-consumer-fresh')
    const order: string[] = []
    let consumerDemanded = 0
    let upgradedAtFirstConsumerDemand = false

    const { value: report, error, observation } = await project.observe(
      {
        afterDocument: (url, attempt) => {
          if (attempt === 1 && url === 'index.html') order.push('root:index.html')
        },
        onProjectOf: (file, compiler, attempt) => {
          if (file !== project.consumerFile) return
          consumerDemanded++
          if (consumerDemanded === 1) {
            // Prove root already consumed the installation and attempt 1 already held output
            // BEFORE `examples/consumer` was demanded for the first time.
            assert.equal(attempt, 1, 'consumer example first demand must happen during attempt 1')
            assert.deepEqual(
              [...compiler.installations],
              [project.root],
              'root must have already consumed the shared installation before examples/consumer is demanded',
            )
            assert.ok(order.includes('root:index.html'), 'attempt 1 must already have rendered root output before consumer first demand')
            order.push('first-demand:consumer')
            upgradedAtFirstConsumerDemand = true
            project.install('.', '@fixture/detail', '2.0.0', detailReleases.v2)
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )

    assert.equal(error, undefined, `shared-install example build should recover: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(upgradedAtFirstConsumerDemand, true, 'upgrade trigger must have fired at the consumer example’s first demand')
    assert.deepEqual(order, ['root:index.html', 'first-demand:consumer'], 'observed order must prove late first demand after root consumed installation')
    assert.equal(observation.compilerStarts, 1)
    assert.ok(observation.attempts >= 2, `expected retry after shared upgrade at consumer first demand, saw ${observation.attempts}`)
    assert.deepEqual(observation.metrics?.installations, [project.root], 'shared root install tracked once; unused-install excluded')
    assert.deepEqual(stagingLeftovers(out), [])

    const guideHtml = readFileSync(path.join(out, 'documents/consumer-guide.html'), 'utf8')
    assert.match(guideHtml, /Consumer entry backed by the shared root dependency\./)
    await buildSite({ root: project.root, out: freshOut })
    await assertBuiltSitesEquivalent(out, freshOut, 'shared consumer example')
    await project.verifyBuiltWithSeparateServer(out, shows.v2, { checkConsumer: true })
  } finally {
    project.cleanup()
  }
})

test('late post-output install change, mid-attempt refreshed source, and raw _media byte edits are all detected and retried', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    // Part A: late installation replacement after the last route is staged, before final validation.
    project.install('.', '@fixture/detail', '2.0.0', detailReleases.corrupted)
    await delay(25)
    const lateOut = project.outDir('late-install')
    const lateFresh = project.outDir('late-install-fresh')
    let lateRepaired = false
    const lateResult = await project.observe(
      {
        afterOutputs: (attempt) => {
          if (attempt === 1 && !lateRepaired) {
            lateRepaired = true
            project.install('.', '@fixture/detail', '2.0.0', detailReleases.v2)
          }
        },
      },
      () => buildSite({ root: project.root, out: lateOut }),
    )
    assert.equal(lateResult.error, undefined, `late install change should retry cleanly: ${String(lateResult.error)}`)
    assert.equal(lateRepaired, true)
    assert.equal(lateResult.observation.compilerStarts, 1)
    assert.ok(lateResult.observation.attempts >= 2)
    // On the final clean attempt, post-output validation must not perform eager type expansion.
    const lastAttemptWork = requireCompilerWork(lateResult.observation.metricsByAttempt.at(-1))
    const finalLateWork = requireCompilerWork(lateResult.observation.metrics)
    assert.ok(lastAttemptWork.hovers > 0, 'building API pages must have established a positive compact hover baseline')
    assert.equal(lastAttemptWork.completeHovers, 0, 'static build must remain demand-driven with zero complete hovers')
    assert.equal(
      finalLateWork.hovers,
      lastAttemptWork.hovers,
      'final validation must not run eager hovers',
    )
    assert.equal(
      finalLateWork.completeHovers,
      0,
      'final validation must not run complete hovers',
    )
    await buildSite({ root: project.root, out: lateFresh })
    await assertBuiltSitesEquivalent(lateOut, lateFresh, 'late install change')
    await project.verifyBuiltWithSeparateServer(lateOut, shows.v2)

    // Part B: mid-attempt `SourceTree.inputs()` refresh hazard.
    // After `files/docs/alpha.md.html` renders `"Alpha version one."`, edit `docs/alpha.md`
    // AND refresh `tree` mid-attempt so final `tree.inputs()` already reflects v2 while
    // attempt 1's staged HTML still holds v1. The build must still discard attempt 1.
    const refreshOut = project.outDir('mid-refresh-hazard')
    const refreshFresh = project.outDir('mid-refresh-hazard-fresh')
    let refreshedAlpha = false
    const refreshResult = await project.observe(
      {
        afterDocument: (url, attempt, site) => {
          if (attempt === 1 && url === project.alphaPage && !refreshedAlpha) {
            refreshedAlpha = true
            project.write('docs/alpha.md', '# Alpha\n\nAlpha version two after mid-attempt refresh.\n')
            site.tree.refresh(['docs/alpha.md'])
          }
        },
      },
      () => buildSite({ root: project.root, out: refreshOut }),
    )
    assert.equal(refreshResult.error, undefined, `mid-attempt refreshed edit should retry cleanly: ${String(refreshResult.error)}`)
    assert.equal(refreshedAlpha, true)
    assert.ok(refreshResult.observation.attempts >= 2, 'attempt 1 must not be accepted after mid-attempt tree refresh')
    const alphaHtml = readFileSync(path.join(refreshOut, project.alphaPage), 'utf8')
    assert.match(alphaHtml, /Alpha version two after mid-attempt refresh\./)
    assert.doesNotMatch(alphaHtml, /Alpha version one\./)
    await buildSite({ root: project.root, out: refreshFresh })
    await assertBuiltSitesEquivalent(refreshOut, refreshFresh, 'mid-attempt refresh hazard')

    // Part C: raw `_media` bytes (`.vtt`, bypassing `SourceTree.read()`) edited after being staged.
    const mediaOut = project.outDir('raw-media')
    const mediaFresh = project.outDir('raw-media-fresh')
    let editedMedia = false
    const mediaResult = await project.observe(
      {
        afterOutputs: (attempt) => {
          if (attempt === 1 && !editedMedia) {
            editedMedia = true
            project.write('docs/captions.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\ncaptions-v2-updated\n')
          }
        },
      },
      () => buildSite({ root: project.root, out: mediaOut }),
    )
    assert.equal(mediaResult.error, undefined, `raw _media edit should retry cleanly: ${String(mediaResult.error)}`)
    assert.equal(editedMedia, true)
    assert.ok(mediaResult.observation.attempts >= 2, 'raw _media byte change must invalidate attempt 1')
    const publishedCaptions = readFileSync(path.join(mediaOut, project.captionsRoute), 'utf8')
    assert.match(publishedCaptions, /captions-v2-updated/)
    assert.doesNotMatch(publishedCaptions, /captions-v1/)
    await buildSite({ root: project.root, out: mediaFresh })
    await assertBuiltSitesEquivalent(mediaOut, mediaFresh, 'raw _media byte edit')
  } finally {
    project.cleanup()
  }
})

test('authored route and asset changes drop obsolete files, match a fresh build, and reuse unaffected compiler answers', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    const out = project.outDir('route-closure')
    const freshOut = project.outDir('route-closure-fresh')
    let mutated = false

    const { value: report, error, observation } = await project.observe(
      {
        afterOutputs: (attempt) => {
          if (attempt === 1 && !mutated) {
            mutated = true
            project.remove('docs/old-guide.md')
            project.remove('docs/old-asset.vtt')
            project.write('docs/new-guide.md', '# New Guide\n\nFreshly added guide for attempt two.\n')
            project.write('docs/new-asset.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\nnew-asset-v2\n')
            project.write(
              'README.md',
              '# Build Attempts Fixture\n\nSee [Alpha](docs/alpha.md), [New Guide](docs/new-guide.md), [Captions](docs/captions.vtt), and [New Asset](docs/new-asset.vtt).\n',
            )
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )

    assert.equal(error, undefined, `authored route/asset edit should retry cleanly: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(mutated, true)
    assert.equal(observation.siteCount, 1)
    assert.equal(observation.compilerStarts, 1)
    assert.equal(observation.attempts, 2)
    assert.deepEqual(stagingLeftovers(out), [])

    // Reachable closure: new routes/assets present; obsolete routes/assets absent from disk, manifest, and search catalog.
    const manifest = await readBuildManifest(out)
    assert.equal(existsSync(path.join(out, project.newGuidePage)), true)
    assert.equal(existsSync(path.join(out, project.newAssetRoute)), true)
    assert.equal(existsSync(path.join(out, project.oldGuidePage)), false, 'obsolete guide HTML must not survive')
    assert.equal(existsSync(path.join(out, project.oldAssetRoute)), false, 'obsolete _media asset must not survive')
    assert.equal(project.oldGuidePage in manifest.files, false)
    assert.equal(project.oldAssetRoute in manifest.files, false)
    assert.match(readFileSync(path.join(out, project.newGuidePage), 'utf8'), /Freshly added guide for attempt two\./)
    assert.match(readFileSync(path.join(out, project.newAssetRoute), 'utf8'), /new-asset-v2/)
    const searchCatalog = readFileSync(path.join(out, '_reader/search-catalog'), 'utf8')
    assert.match(searchCatalog, /New Guide/)
    assert.doesNotMatch(searchCatalog, /Retire this guide during the build/)

    // Reuse proof: require actual cache entries and positive baseline work after complete Attempt 1,
    // then assert unaffected declaration/display/hover work stays unchanged through Attempt 2.
    const afterAttempt1 = observation.metricsByAttempt[0]
    const finalMetrics = observation.metrics
    const attempt1Compiler = requireCompilerWork(afterAttempt1)
    const finalCompiler = requireCompilerWork(finalMetrics)
    assert.ok(attempt1Compiler.syncs > 0, 'attempt 1 must have synchronized the compiler')
    assert.ok(attempt1Compiler.hovers > 0, 'attempt 1 must have computed compact availability hovers')
    assert.equal(attempt1Compiler.completeHovers, 0, 'build stays demand-driven without eager complete hovers')

    for (const cacheName of ['API index', 'declaration', 'type display', 'expansion availability'] as const) {
      const before = requireCache(afterAttempt1, cacheName)
      const after = requireCache(finalMetrics, cacheName)
      assert.ok(before.computed > 0, `cache "${cacheName}" must have positive computed work in attempt 1`)
      assert.equal(
        after.computed,
        before.computed,
        `unaffected "${cacheName}" cache must not recompute during markdown/asset-only retry`,
      )
    }
    assert.equal(finalCompiler.syncs, attempt1Compiler.syncs, 'markdown/asset-only retry must not re-sync the compiler')
    assert.equal(
      finalCompiler.hovers,
      attempt1Compiler.hovers,
      'unaffected compiler hovers must not re-run during markdown/asset-only retry',
    )
    assert.equal(finalCompiler.completeHovers, 0, 'unaffected complete hovers must remain zero')

    const pageBefore = requireCache(afterAttempt1, 'page')
    const pageAfter = requireCache(finalMetrics, 'page')
    assert.ok(pageBefore.computed > 0, 'attempt 1 must have computed rendered pages')
    assert.ok(
      pageAfter.reused > pageBefore.reused,
      'unaffected pages (e.g. API declaration pages and search) must be reused on attempt 2',
    )
    assert.ok(
      pageAfter.computed > pageBefore.computed,
      'changed pages must actually recompute on attempt 2',
    )

    await buildSite({ root: project.root, out: freshOut })
    await assertBuiltSitesEquivalent(out, freshOut, 'authored route and asset closure')
    await project.verifyBuiltWithSeparateServer(out, shows.v1)
  } finally {
    project.cleanup()
  }
})

test('continuous changes terminate boundedly while keeping prior published output intact and cleaning partials', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    const out = project.outDir('continuous-change')
    await buildSite({ root: project.root, out })
    const initialSnapshot = snapshotDirectory(out)

    // Subcase A: continuous authored edit on every attempt.
    const authoredChurn = await project.observe(
      {
        afterOutputs: (attempt) => {
          project.write('docs/alpha.md', `# Alpha\n\nContinuous authored edit ${attempt}.\n`)
        },
      },
      () => buildSite({ root: project.root, out }),
    )
    assert.ok(authoredChurn.error, 'continuous authored changes must fail boundedly')
    assert.ok(
      authoredChurn.observation.attempts >= 2 && authoredChurn.observation.attempts <= 5,
      `expected bounded attempts (2..5), got ${authoredChurn.observation.attempts}`,
    )
    assert.equal(authoredChurn.observation.compilerStarts, 1)
    assert.deepEqual(snapshotDirectory(out), initialSnapshot, 'prior published site and manifest must remain byte-identical')
    assert.deepEqual(stagingLeftovers(out), [], 'failed bounded build must remove staging directories')

    // Subcase B: continuous installation marker replacement on every attempt.
    const installChurn = await project.observe(
      {
        afterOutputs: () => {
          project.stamp('.')
        },
      },
      () => buildSite({ root: project.root, out }),
    )
    assert.ok(installChurn.error, 'continuous installation replacements must fail boundedly')
    assert.ok(
      installChurn.observation.attempts >= 2 && installChurn.observation.attempts <= 5,
      `expected bounded attempts (2..5), got ${installChurn.observation.attempts}`,
    )
    assert.equal(installChurn.observation.compilerStarts, 1)
    assert.deepEqual(snapshotDirectory(out), initialSnapshot, 'prior published site must stay intact after install churn')
    assert.deepEqual(stagingLeftovers(out), [])
  } finally {
    project.cleanup()
  }
})

test('non-retryable errors do not blindly retry and close failure after publication does not rebuild', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed' })
  try {
    const out = project.outDir('non-retryable')
    await buildSite({ root: project.root, out })
    const v1Snapshot = snapshotDirectory(out)

    // 1. Unobservable marker (directory where lock.yaml should be): fail on attempt 1.
    rmSync(project.marker('.'), { force: true })
    mkdirSync(project.marker('.'))
    try {
      const unobservable = await project.observe({}, () => buildSite({ root: project.root, out }))
      assert.ok(unobservable.error, 'unobservable marker must fail the build')
      assert.equal(hasInstallationUnsettledCause(unobservable.error), true, `expected InstallationUnsettledError cause, got: ${String(unobservable.error)}`)
      assert.ok(unobservable.observation.attempts <= 1, `unobservable marker must not retry attempts (saw ${unobservable.observation.attempts})`)
      assert.deepEqual(snapshotDirectory(out), v1Snapshot)
      assert.deepEqual(stagingLeftovers(out), [])
    } finally {
      rmSync(project.marker('.'), { recursive: true, force: true })
      project.stamp('.')
      await delay(25)
    }

    // 2. Exhausted InputsUnsettledError (continuous marker churn during compiler sync): fail on attempt 1.
    let churning = true
    const deadline = Date.now() + 15_000
    const spin = () => {
      if (!churning || Date.now() > deadline) return
      project.stamp('.')
      setImmediate(spin)
    }
    spin()
    try {
      const unsettled = await project.observe({}, () => buildSite({ root: project.root, out }))
      assert.ok(unsettled.error, 'exhausted unsettled installation must fail the build')
      assert.equal(hasInstallationUnsettledCause(unsettled.error), true, `expected InstallationUnsettledError cause, got: ${String(unsettled.error)}`)
      assert.ok(unsettled.observation.attempts <= 1, `exhausted InputsUnsettledError must not retry build attempts (saw ${unsettled.observation.attempts})`)
      assert.deepEqual(snapshotDirectory(out), v1Snapshot)
      assert.deepEqual(stagingLeftovers(out), [])
    } finally {
      churning = false
      await delay(25)
    }

    // 3. Unrelated render error WITH simultaneous real authored edit AND real marker change:
    //    coincidental input changes must NOT cause an unrelated error to be retried.
    let injectedOnce = false
    const unrelated = await project.observe(
      {
        beforeDocument: (url, attempt) => {
          if (attempt === 1 && url === project.alphaPage && !injectedOnce) {
            injectedOnce = true
            project.write('docs/alpha.md', '# Alpha\n\nCoincidental authored edit alongside unrelated error.\n')
            project.stamp('.')
            throw new Error('simulated unrelated render error')
          }
        },
      },
      () => buildSite({ root: project.root, out }),
    )
    assert.ok(unrelated.error, 'unrelated render error must fail the build')
    assert.equal(hasCauseMessage(unrelated.error, /simulated unrelated render error/), true, `expected original error in cause chain, got: ${String(unrelated.error)}`)
    assert.equal(unrelated.observation.attempts, 1, 'unrelated error must not retry even when real inputs changed concurrently')
    assert.deepEqual(snapshotDirectory(out), v1Snapshot, 'prior output must remain intact after unrelated render failure')
    assert.deepEqual(stagingLeftovers(out), [])

    // 4. Close failure AFTER publication: surfaces failure, does NOT rebuild, keeps newly published output.
    project.write('docs/alpha.md', '# Alpha\n\nPublished before close failure.\n')
    const closeFailure = await project.observe(
      {
        failCloseAfterPublish: () => new Error('simulated post-publish close failure'),
      },
      () => buildSite({ root: project.root, out }),
    )
    assert.ok(closeFailure.error, 'close failure after publication must surface to caller')
    assert.equal(hasCauseMessage(closeFailure.error, /simulated post-publish close failure/), true)
    assert.equal(closeFailure.observation.attempts, 1, 'close failure after publication must not trigger another build attempt')
    assert.match(readFileSync(path.join(out, project.alphaPage), 'utf8'), /Published before close failure\./)
    assert.ok(parseReaderContext(readFileSync(path.join(out, project.declarationPage), 'utf8')).inspection !== 'none')
    assert.deepEqual(stagingLeftovers(out), [])
  } finally {
    project.cleanup()
  }
})

test('an external capture appearing between onboarding chapters is published coherently after retaining the first observation', async () => {
  const project = await BuildAttemptProject.create({ layout: 'placed', withOnboardingCapture: true })
  try {
    const out = project.outDir('capture-transition')
    const freshOut = project.outDir('capture-transition-fresh')
    let attempt1FirstHtml: string | undefined
    let attempt1SecondHtml: string | undefined
    let createdCapture = false

    const { value: report, error, observation } = await project.observe(
      {
        afterDocument: (url, attempt, _site, result) => {
          if (attempt === 1 && url === 'getting-started/index.html') {
            attempt1FirstHtml = result?.html
            if (!createdCapture) {
              createdCapture = true
              // Create the verified capture after chapter 1 observed it absent,
              // before chapter 2 renders and copies it.
              project.writeCapture()
            }
          } else if (attempt === 1 && url === 'getting-started/second.html') {
            attempt1SecondHtml = result?.html
          }
        },
      },
      () => buildSite({ root: project.root, out, mediaRoot: project.captureDir }),
    )

    assert.equal(error, undefined, `build should recover from external capture appearing mid-attempt: ${String(error)}`)
    assert.ok(report && report.pages > 0)
    assert.equal(createdCapture, true)
    // Verify attempt 1 actually observed the split: chapter 1 saw missing capture,
    // while chapter 2 saw the present capture (so copied-byte hashing alone would pass).
    assert.ok(attempt1FirstHtml && !attempt1FirstHtml.includes('_capture/shot.svg'), 'attempt 1 chapter 1 must have observed the capture absent')
    assert.ok(attempt1SecondHtml && attempt1SecondHtml.includes('_capture/shot.svg'), 'attempt 1 chapter 2 must have observed the capture present')
    assert.equal(observation.compilerStarts, 1)
    assert.deepEqual(stagingLeftovers(out), [])

    // Settled attempt 2 publishes both chapters referencing `_capture/shot.svg` plus its exact bytes.
    const publishedFirst = readFileSync(path.join(out, 'getting-started/index.html'), 'utf8')
    const publishedSecond = readFileSync(path.join(out, 'getting-started/second.html'), 'utf8')
    assert.match(publishedFirst, /_capture\/shot\.svg/, 'published chapter 1 must show the settled capture')
    assert.match(publishedSecond, /_capture\/shot\.svg/, 'published chapter 2 must show the settled capture')
    assert.equal(readFileSync(path.join(out, '_capture/shot.svg'), 'utf8'), project.captureSvg)
    assert.equal(observation.attempts, 2, 'chapter 1’s earlier absent observation must be retained so the mixed candidate is retried')

    await buildSite({ root: project.root, out: freshOut, mediaRoot: project.captureDir })
    await assertBuiltSitesEquivalent(out, freshOut, 'external capture transition')
  } finally {
    project.cleanup()
  }
})
