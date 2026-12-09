// Disposable project, public-API build observer, and independent fresh-server
// oracle for `reader/test/build-attempts.test.ts`.
// Keeps assertions focused on published files, public work counters, and real
// HTTP answers from a separately opened reader rather than private internals.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { CacheWork } from '../../../src/answers.ts'
import { manifestFile, readBuildManifest, type BuildManifest } from '../../../src/build.ts'
import { NativeCompiler } from '../../../src/compiler.ts'
import { startDevelopmentReader } from '../../../src/development-reader.ts'
import { DocumentationSite } from '../../../src/site.ts'
import { SourceTree } from '../../../src/sources.ts'

export type Layout = 'linked' | 'placed'

export interface BuildProjectOptions {
  readonly layout: Layout
  /** Include an orientation guide demanding `examples/consumer` (sharing root's install). */
  readonly withConsumerExample?: boolean | undefined
  /** Include two onboarding chapters sharing an external `CaptureMedia` asset (`shot.svg`). */
  readonly withOnboardingCapture?: boolean | undefined
}

export interface ReaderContextMeta {
  readonly page: string
  readonly visible: string
  readonly inspection: string
}

export interface CapturedMetrics {
  readonly compilerWork: {
    readonly syncs: number
    readonly documentsOpened: number
    readonly documentsChanged: number
    readonly hovers: number
    readonly completeHovers: number
    readonly queries: number
    readonly installStats: number
    readonly installRefreshes: number
  } | undefined
  readonly installations: readonly string[]
  readonly treeWork: { readonly fileReads: number; readonly refreshes: number }
  readonly caches: Readonly<Record<string, CacheWork>>
}

export interface BuildObservationHooks {
  /** Called once when the compiler registers a marker observer under this project. */
  readonly onFirstObserve?: ((marker: string, tree: SourceTree) => void) | undefined
  /** Called when `compiler.projectOf(file, ...)` is invoked for this project. */
  readonly onProjectOf?: ((file: string, compiler: NativeCompiler, attempt: number) => void) | undefined
  /** Called before `site.document(url)` runs during an attempt. */
  readonly beforeDocument?: ((url: string, attempt: number, site: DocumentationSite) => void | Promise<void>) | undefined
  /** Called after `site.document(url)` resolves during an attempt. */
  readonly afterDocument?: ((url: string, attempt: number, site: DocumentationSite, result: { readonly status: 200 | 404; readonly html: string } | undefined) => void | Promise<void>) | undefined
  /**
   * Called inside `tree.consumed()` once the attempt has rendered its API output
   * (`types/index.Envelope.html`), representing the post-output validation boundary
   * without firing on earlier `#announce()` or start-of-attempt reads.
   */
  readonly afterOutputs?: ((attempt: number, tree: SourceTree) => void) | undefined
  /** Optional error to throw from `site.close()` after the real close completes. */
  readonly failCloseAfterPublish?: (() => Error | undefined) | undefined
}

export interface BuildObservation {
  readonly compilerStarts: number
  readonly siteCount: number
  readonly compilerCount: number
  readonly attempts: number
  readonly routesByAttempt: readonly (readonly string[])[]
  /** Public work-counter snapshot captured right after each attempt finishes staging outputs. */
  readonly metricsByAttempt: readonly CapturedMetrics[]
  /** Final public work-counter snapshot captured immediately before `site.close()`. */
  readonly metrics: CapturedMetrics | undefined
}

const detailDecl = (fields: string) =>
  `export interface Detail {\n${fields}}\nexport declare function detail(): Detail\n`

export const detailReleases = {
  v1: detailDecl("  readonly release: 'v1'\n  readonly label: string\n"),
  v2: detailDecl("  readonly release: 'v2'\n  readonly label: string\n  readonly revisionCode: number\n"),
  corrupted: detailDecl("  readonly release: 'corrupted'\n  readonly tampered: true\n"),
} as const

export const shows = {
  v1: /\brelease:\s*["']v1["']/,
  v2: /\brelease:\s*["']v2["'][\s\S]*\brevisionCode:\s*number\b/,
  corrupted: /\brelease:\s*["']corrupted["'][\s\S]*\btampered:\s*true\b/,
} as const

const markerRelative = path.join('node_modules', '.pnpm', 'lock.yaml')

const orientationPatterns = {
  consumer: {
    title: 'Consumer example',
    roles: [{ id: 'entry', label: 'Entry', question: 'What uses the shared dependency?' }],
  },
}

const onboardingCaptureSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="#0055aa"/></svg>\n'
const onboardingCaptureBytes = Buffer.from(onboardingCaptureSvg, 'utf8')
const onboardingCaptureSha256 = createHash('sha256').update(onboardingCaptureBytes).digest('hex')

/**
 * Disposable Git-backed project designed for build-attempt scenarios.
 * Markers are created slightly before the first reader opens so initial
 * admissions settle cleanly unless a test deliberately races them.
 */
export class BuildAttemptProject {
  readonly workspace: string
  readonly root: string
  readonly captureDir: string
  readonly captureSvg = onboardingCaptureSvg
  readonly layout: Layout
  readonly sourceFile = 'src/index.ts'
  readonly consumerFile = 'examples/consumer/consumer.ts'
  readonly declarationAddress = 'index.Envelope'
  readonly declarationPage = 'types/index.Envelope.html'
  readonly stableAddress = 'index.Stable'
  readonly stablePage = 'types/index.Stable.html'
  readonly alphaPage = 'files/docs/alpha.md.html'
  readonly oldGuidePage = 'files/docs/old-guide.md.html'
  readonly newGuidePage = 'files/docs/new-guide.md.html'
  readonly captionsRoute = '_media/docs/captions.vtt'
  readonly oldAssetRoute = '_media/docs/old-asset.vtt'
  readonly newAssetRoute = '_media/docs/new-asset.vtt'
  #stampSequence = 0

  private constructor(
    workspace: string,
    root: string,
    layout: Layout,
    withConsumerExample: boolean,
    withOnboardingCapture: boolean,
  ) {
    this.workspace = workspace
    this.root = root
    this.captureDir = path.join(workspace, 'captures')
    this.layout = layout

    const compilerOptions = {
      strict: true,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      target: 'ES2024',
      verbatimModuleSyntax: true,
      types: [],
    }

    execFileSync('git', ['init', '-q', this.root])
    // Keep `unused-install/` gitignored so a full static build does not visit or publish it.
    this.write('.gitignore', 'node_modules/\ndist/\nunused-install/\n')
    this.write(
      'package.json',
      JSON.stringify({
        name: '@acme/build-fixture',
        version: '1.0.0',
        type: 'module',
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
      }),
    )
    this.write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { ...compilerOptions, rootDir: 'src', outDir: 'dist', declaration: true },
        include: ['src'],
      }),
    )
    this.write(
      'documentation/typebook.json',
      JSON.stringify({
        name: 'Build Attempts Fixture',
        ...(withConsumerExample ? { orientationPatterns } : {}),
        ...(withOnboardingCapture
          ? {
              onboarding: 'chapters.json',
              documentationRoots: [
                {
                  path: 'documentation/onboarding',
                  section: 'getting-started',
                  label: 'Guide',
                  page: 'getting-started/index.html',
                },
              ],
            }
          : {}),
      }),
    )
    const projectDocuments = withConsumerExample ? ['../docs/consumer-guide.md'] : []
    this.write(
      'documentation/typedoc.json',
      JSON.stringify({
        tsconfig: '../tsconfig.json',
        entryPoints: ['../src/index.ts'],
        readme: '../README.md',
        ...(projectDocuments.length ? { projectDocuments } : {}),
      }),
    )
    this.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
    this.write(
      'README.md',
      [
        '# Build Attempts Fixture',
        '',
        'See [Alpha](docs/alpha.md), [Old Guide](docs/old-guide.md), [Captions](docs/captions.vtt), and [Old Asset](docs/old-asset.vtt).',
        '',
      ].join('\n'),
    )
    this.write('docs/alpha.md', '# Alpha\n\nAlpha version one.\n')
    this.write('docs/old-guide.md', '# Old Guide\n\nRetire this guide during the build.\n')
    this.write('docs/captions.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\ncaptions-v1\n')
    this.write('docs/old-asset.vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\nold-asset-v1\n')
    this.write(
      this.sourceFile,
      [
        "import { detail, type Detail } from '@fixture/detail'",
        '',
        '/** Envelope carrying the installed dependency type. */',
        'export type Envelope = {',
        '  readonly detail: Detail',
        '}',
        '',
        '/** Independent declaration unaffected by external dependencies. */',
        'export type Stable = {',
        '  readonly fixed: string',
        '}',
        '',
        '/** Exposed value for source inspection. */',
        'export const currentDetail = detail()',
        '',
      ].join('\n'),
    )
    this.install('.', '@fixture/detail', '1.0.0', detailReleases.v1)

    if (withOnboardingCapture) {
      mkdirSync(this.captureDir, { recursive: true })
      this.write(
        'documentation/chapters.json',
        JSON.stringify({
          pages: [
            { id: 'index', title: 'First chapter', step: '01' },
            { id: 'second', title: 'Second chapter', step: '02' },
          ],
        }),
      )
      this.write(
        'documentation/onboarding/media-manifest.json',
        JSON.stringify({
          version: 1,
          assets: {
            'shot.svg': {
              local: 'shot.svg',
              bytes: onboardingCaptureBytes.length,
              sha256: onboardingCaptureSha256,
            },
          },
        }),
      )
      this.write(
        'documentation/onboarding/index.md',
        [
          '# First chapter',
          '',
          '::: screenshot media/shot.svg',
          'alt: Captured preview',
          '',
          'First chapter captured preview.',
          ':::',
          '',
        ].join('\n'),
      )
      this.write(
        'documentation/onboarding/second.md',
        [
          '# Second chapter',
          '',
          '::: screenshot media/shot.svg',
          'alt: Captured preview',
          '',
          'Second chapter captured preview.',
          ':::',
          '',
        ].join('\n'),
      )
    }

    if (withConsumerExample) {
      this.write(
        'examples/consumer/package.json',
        JSON.stringify({ name: 'consumer-example', private: true, type: 'module' }),
      )
      this.write(
        'examples/consumer/tsconfig.json',
        JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true }, include: ['*.ts'] }),
      )
      this.write(
        this.consumerFile,
        [
          "import { detail, type Detail } from '@fixture/detail'",
          '',
          '/** Consumer entry backed by the shared root dependency.',
          ' * @orientation consumer.entry',
          ' */',
          'export const consumerValue: Detail = detail()',
          '',
        ].join('\n'),
      )
      this.write(
        'docs/consumer-guide.md',
        [
          '---',
          'imports: |',
          "  import { consumerValue } from '../examples/consumer/consumer.ts'",
          '---',
          '# Consumer Guide',
          '',
          'Use :orientation[consumerValue] from the shared installation.',
          '',
        ].join('\n'),
      )
    }

    // Undemanded gitignored installation that a full static build never visits.
    this.write(
      'unused-install/package.json',
      JSON.stringify({ name: 'unused-example', private: true, type: 'module' }),
    )
    this.install('unused-install', '@fixture/spare', '1.0.0', "export interface Spare { readonly spare: 'u1' }\n")
  }

  static async create(options: BuildProjectOptions): Promise<BuildAttemptProject> {
    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), `typebook-build-attempts-${options.layout}-`)))
    const root = path.join(workspace, 'project')
    mkdirSync(root, { recursive: true })
    const created = new BuildAttemptProject(
      workspace,
      root,
      options.layout,
      options.withConsumerExample ?? false,
      options.withOnboardingCapture ?? false,
    )
    // Ensure initial markers predate the first compiler reading's `beganMs`.
    await delay(25)
    return created
  }

  /** Places the expected `shot.svg` into the external capture collection. */
  writeCapture(): void {
    mkdirSync(this.captureDir, { recursive: true })
    writeFileSync(path.join(this.captureDir, 'shot.svg'), onboardingCaptureBytes)
  }

  outDir(name: string): string {
    return path.join(this.workspace, name)
  }

  write(file: string, text: string): void {
    const target = path.join(this.root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text, 'utf8')
  }

  remove(file: string): void {
    rmSync(path.join(this.root, file), { recursive: true, force: true })
  }

  imported(directory: string, name: string): string {
    return path.join(this.root, directory, 'node_modules', name)
  }

  stored(directory: string, name: string, version: string): string {
    if (this.layout === 'placed') return this.imported(directory, name)
    return path.join(this.root, directory, 'node_modules', '.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules', name)
  }

  marker(directory = '.'): string {
    return path.join(this.root, directory, markerRelative)
  }

  /**
   * Writes a package version, updates the package link in `linked` mode while
   * keeping earlier virtual-store directories intact, and atomically replaces
   * `node_modules/.pnpm/lock.yaml` with equal bytes.
   */
  install(directory: string, name: string, version: string, declaration: string): void {
    const target = this.stored(directory, name, version)
    mkdirSync(target, { recursive: true })
    writeFileSync(
      path.join(target, 'package.json'),
      JSON.stringify({ name, version, type: 'module', exports: { '.': { types: './index.d.ts' } } }),
      'utf8',
    )
    writeFileSync(path.join(target, 'index.d.ts'), declaration, 'utf8')
    if (this.layout === 'linked') {
      const link = this.imported(directory, name)
      mkdirSync(path.dirname(link), { recursive: true })
      rmSync(link, { recursive: true, force: true })
      symlinkSync(path.relative(path.dirname(link), target), link, 'dir')
    }
    this.stamp(directory)
  }

  /** Atomically replaces the installation marker with identical bytes. */
  stamp(directory = '.'): void {
    const file = this.marker(directory)
    mkdirSync(path.dirname(file), { recursive: true })
    const temporary = `${file}.replacement-${process.pid}-${++this.#stampSequence}`
    writeFileSync(temporary, "lockfileVersion: '9.0'\n", 'utf8')
    renameSync(temporary, file)
  }

  offsetOf(file: string, name: string): number {
    const content = readFileSync(path.join(this.root, file), 'utf8')
    const first = content.indexOf(name)
    assert.ok(first >= 0 && content.indexOf(name, first + 1) < 0, `expected unique occurrence of ${name} in ${file}`)
    return first
  }

  /**
   * Wraps public `DocumentationSite`, `SourceTree`, and `NativeCompiler.start`
   * methods scoped to this project's `root` for the duration of `run()`, always
   * restoring originals in `finally`.
   */
  async observe<T>(
    hooks: BuildObservationHooks,
    run: () => Promise<T>,
  ): Promise<{ readonly value?: T; readonly error?: unknown; readonly observation: BuildObservation }> {
    const root = this.root
    const originalDocument = DocumentationSite.prototype.document
    const originalClose = DocumentationSite.prototype.close
    const originalObserve = SourceTree.prototype.observe
    const originalConsumed = SourceTree.prototype.consumed
    const originalStart = NativeCompiler.start
    const originalProjectOf = NativeCompiler.prototype.projectOf

    let compilerStarts = 0
    const sites = new Set<DocumentationSite>()
    const compilers = new Set<NativeCompiler>()
    let activeSite: DocumentationSite | undefined
    let attempts = 0
    let observedFirstMarker = false
    const routesByAttempt: string[][] = []
    const metricsByAttempt: CapturedMetrics[] = []
    let currentRoutes = new Set<string>()
    let afterOutputsFiredForAttempt = 0
    let metrics: CapturedMetrics | undefined

    const captureMetrics = (site: DocumentationSite): CapturedMetrics => {
      const activeCompiler = [...compilers].at(-1)
      return {
        compilerWork: activeCompiler ? { ...activeCompiler.work } : undefined,
        installations: activeCompiler ? [...activeCompiler.installations] : [],
        treeWork: { ...site.tree.work },
        caches: Object.fromEntries(Object.values(site.caches).map((cache) => [cache.name, { ...cache.work }])),
      }
    }

    NativeCompiler.start = async function (tree, ...rest) {
      const started = await originalStart.call(this, tree, ...rest)
      if (tree.root === root) {
        compilerStarts++
        compilers.add(started)
      }
      return started
    }

    NativeCompiler.prototype.projectOf = function (...args) {
      const config = originalProjectOf.apply(this, args)
      if (this.tree.root === root) hooks.onProjectOf?.(args[0], this, Math.max(attempts, 1))
      return config
    }

    SourceTree.prototype.observe = function (file, input, changed) {
      const stop = originalObserve.call(this, file, input, changed)
      if (this.root === root && !observedFirstMarker) {
        observedFirstMarker = true
        hooks.onFirstObserve?.(path.resolve(this.root, file), this)
      }
      return stop
    }

    SourceTree.prototype.consumed = function (dependencies) {
      if (
        this.root === root &&
        attempts > 0 &&
        afterOutputsFiredForAttempt < attempts &&
        currentRoutes.has('types/index.Envelope.html')
      ) {
        afterOutputsFiredForAttempt = attempts
        if (activeSite) metricsByAttempt.push(captureMetrics(activeSite))
        hooks.afterOutputs?.(attempts, this)
      }
      return originalConsumed.call(this, dependencies)
    }

    DocumentationSite.prototype.document = async function (...args) {
      const url = args[0]
      if (this.tree.root !== root) return originalDocument.apply(this, args)
      sites.add(this)
      activeSite = this
      if (url === 'index.html') {
        attempts++
        currentRoutes = new Set<string>()
        routesByAttempt.push([])
      }
      const attempt = Math.max(attempts, 1)
      await hooks.beforeDocument?.(url, attempt, this)
      const result = await originalDocument.apply(this, args)
      currentRoutes.add(url)
      routesByAttempt.at(-1)?.push(url)
      await hooks.afterDocument?.(url, attempt, this, result)
      return result
    }

    DocumentationSite.prototype.close = async function () {
      if (this.tree.root !== root) return originalClose.call(this)
      sites.add(this)
      activeSite = this
      metrics = captureMetrics(this)
      const report = await originalClose.call(this)
      const injected = hooks.failCloseAfterPublish?.()
      if (injected) throw injected
      return report
    }

    try {
      const value = await run()
      return {
        value,
        observation: {
          compilerStarts,
          siteCount: sites.size,
          compilerCount: compilers.size,
          attempts,
          routesByAttempt,
          metricsByAttempt,
          metrics,
        },
      }
    } catch (error) {
      return {
        error,
        observation: {
          compilerStarts,
          siteCount: sites.size,
          compilerCount: compilers.size,
          attempts,
          routesByAttempt,
          metricsByAttempt,
          metrics,
        },
      }
    } finally {
      DocumentationSite.prototype.document = originalDocument
      DocumentationSite.prototype.close = originalClose
      SourceTree.prototype.observe = originalObserve
      SourceTree.prototype.consumed = originalConsumed
      NativeCompiler.start = originalStart
      NativeCompiler.prototype.projectOf = originalProjectOf
    }
  }

  /**
   * Opens a completely separate `startDevelopmentReader({ root, built })`
   * instance (fresh `SourceTree`, `DocumentationSite`, `NativeCompiler`, HTTP
   * server) and exercises real HTTP `/_reader/expansion`, `/_reader/inspection`,
   * and `/_reader/update` queries using the actual serialized tokens from the
   * built HTML pages.
   */
  async verifyBuiltWithSeparateServer(
    builtOut: string,
    expectedDetail: RegExp,
    options: { readonly checkConsumer?: boolean | undefined } = {},
  ): Promise<void> {
    const declarationHtml = readFileSync(path.join(builtOut, this.declarationPage), 'utf8')
    const declarationContext = parseReaderContext(declarationHtml)
    assert.ok(declarationContext.inspection && declarationContext.inspection !== 'none', 'built declaration page must serialize an inspection token')

    const sourcePageRoute = `files/${this.sourceFile}.html`
    const sourceHtml = readFileSync(path.join(builtOut, sourcePageRoute), 'utf8')
    const sourceContext = parseReaderContext(sourceHtml)

    const reader = await startDevelopmentReader({ root: this.root, built: builtOut, port: 0, host: '127.0.0.1' })
    try {
      const port = (reader.server.address() as AddressInfo).port
      const base = `http://127.0.0.1:${port}`

      // 1. Expansion using the built HTML's serialized `inspection` token.
      const expansionUrl = new URL('/_reader/expansion', base)
      expansionUrl.searchParams.set('declaration', this.declarationAddress)
      expansionUrl.searchParams.set('inspection', declarationContext.inspection)
      expansionUrl.searchParams.set('level', '2')
      const expansionResponse = await fetch(expansionUrl)
      const expansionBody = (await expansionResponse.json()) as {
        readonly status: string
        readonly inspection?: string
        readonly views?: readonly { readonly text: string }[]
      }
      assert.equal(expansionResponse.status, 200, `fresh server expansion must accept built token: ${JSON.stringify(expansionBody)}`)
      assert.equal(expansionBody.status, 'current')
      assert.equal(expansionBody.inspection, declarationContext.inspection)
      const expandedText = (expansionBody.views ?? []).map((view) => view.text).join('\n')
      assert.match(expandedText, expectedDetail, `fresh server expansion text must reflect expected release:\n${expandedText}`)

      // 2. Source-name inspection using the built source page's serialized `visible` token.
      const inspectUrl = new URL('/_reader/inspection', base)
      inspectUrl.searchParams.set('page', sourcePageRoute)
      inspectUrl.searchParams.set('visible', sourceContext.visible)
      inspectUrl.searchParams.set('file', this.sourceFile)
      inspectUrl.searchParams.set('at', String(this.offsetOf(this.sourceFile, 'currentDetail')))
      inspectUrl.searchParams.set('level', '1')
      const inspectResponse = await fetch(inspectUrl)
      const inspectBody = (await inspectResponse.json()) as {
        readonly status: string
        readonly view?: { readonly text: string }
      }
      assert.equal(inspectResponse.status, 200, `fresh server inspection must accept built visible token: ${JSON.stringify(inspectBody)}`)
      assert.equal(inspectBody.status, 'current')
      assert.match(inspectBody.view?.text ?? '', expectedDetail)

      // 3. Update check confirms the built page + inspection token are already current.
      const updateResponse = await fetch(new URL('/_reader/update', base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          page: this.declarationPage,
          visible: declarationContext.visible,
          inspection: declarationContext.inspection,
          declarations: [{ name: this.declarationAddress, level: 1 }],
        }),
      })
      const updateBody = (await updateResponse.json()) as { readonly status: string }
      assert.equal(updateResponse.status, 200)
      assert.equal(updateBody.status, 'current', `built page must be current on a fresh server: ${JSON.stringify(updateBody)}`)

      // 4. Optional shared-install consumer example inspection.
      if (options.checkConsumer) {
        const consumerPageRoute = `files/${this.consumerFile}.html`
        const consumerHtml = readFileSync(path.join(builtOut, consumerPageRoute), 'utf8')
        const consumerContext = parseReaderContext(consumerHtml)
        const consumerUrl = new URL('/_reader/inspection', base)
        consumerUrl.searchParams.set('page', consumerPageRoute)
        consumerUrl.searchParams.set('visible', consumerContext.visible)
        consumerUrl.searchParams.set('file', this.consumerFile)
        consumerUrl.searchParams.set('at', String(this.offsetOf(this.consumerFile, 'consumerValue')))
        consumerUrl.searchParams.set('level', '1')
        const consumerResponse = await fetch(consumerUrl)
        const consumerBody = (await consumerResponse.json()) as {
          readonly status: string
          readonly view?: { readonly text: string }
        }
        assert.equal(consumerResponse.status, 200, `fresh server consumer inspection failed: ${JSON.stringify(consumerBody)}`)
        assert.equal(consumerBody.status, 'current')
        assert.match(consumerBody.view?.text ?? '', expectedDetail)
      }
    } finally {
      await reader.close()
    }
  }

  cleanup(): void {
    rmSync(this.workspace, { recursive: true, force: true })
  }
}

export function parseReaderContext(html: string): ReaderContextMeta {
  const match = /<meta name="reader-context" content="([^"]*)">/.exec(html)
  assert.ok(match?.[1], 'expected <meta name="reader-context"> in built HTML')
  return JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as ReaderContextMeta
}

/** Sorted map of every file under `directory` to its SHA-256 hex digest. */
export function snapshotDirectory(directory: string): Readonly<Record<string, string>> {
  const result: Record<string, string> = {}
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) visit(full)
      else {
        const relative = path.relative(directory, full).split(path.sep).join('/')
        result[relative] = createHash('sha256').update(readFileSync(full)).digest('hex')
      }
    }
  }
  visit(directory)
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** Any leftover `.partial-*` or `.previous-*` staging directories beside `out`. */
export function stagingLeftovers(out: string): readonly string[] {
  const parent = path.dirname(out)
  const base = path.basename(out)
  if (!existsSync(parent)) return []
  return readdirSync(parent).filter((name) => name.startsWith(`${base}.partial-`) || name.startsWith(`${base}.previous-`))
}

/**
 * Asserts that two built site directories published the exact same routes,
 * files, content hashes, and source requirements. Retaining useful cached
 * answers must not retain requirements of a discarded attempt.
 */
export async function assertBuiltSitesEquivalent(actualOut: string, freshOut: string, label: string): Promise<void> {
  const [actualManifest, freshManifest] = await Promise.all([readBuildManifest(actualOut), readBuildManifest(freshOut)])
  assert.deepEqual(actualManifest.files, freshManifest.files, `${label}: built manifest files must match a fresh build`)
  assert.deepEqual(actualManifest.sources, freshManifest.sources, `${label}: source requirements must match a fresh build`)
  assert.deepEqual(
    normalizedFiles(actualOut, actualManifest),
    normalizedFiles(freshOut, freshManifest),
    `${label}: built output tree must match a fresh build`,
  )
}

function normalizedFiles(directory: string, manifest: BuildManifest): Readonly<Record<string, string>> {
  const all = { ...snapshotDirectory(directory) }
  // Manifest `root` is relative to `out`, so compare `typebook-build.json` semantically above.
  delete all[manifestFile]
  assert.deepEqual(Object.keys(all).sort(), Object.keys(manifest.files).sort(), 'published files on disk must match manifest.files exactly')
  return all
}
