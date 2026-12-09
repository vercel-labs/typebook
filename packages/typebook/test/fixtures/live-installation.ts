// Reusable real-pnpm disposable fixture for live installed-dependency tests
// (both Node integration tests and browser tests using `startDevelopmentReader`).
// All package operations are offline against locally archived tarballs and a
// disposable pnpm store; no registry access or shared checkout state is touched.
import { execFile as execFileCallback } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)
const commandTimeoutMs = 60_000

export type PnpmLinker = 'isolated' | 'hoisted'

export interface LiveInstallationOptions {
  readonly linker: PnpmLinker
  /** Include independent `examples/sibling` and undemanded `examples/unused` pnpm installations. */
  readonly examples?: boolean | undefined
  /** Optional parent directory for the disposable workspace; defaults to `os.tmpdir()`. */
  readonly baseDir?: string | undefined
}

export interface TypeExpectation {
  readonly version: string
  /** Property-aware patterns that must match the expanded type display. */
  readonly present: readonly (string | RegExp)[]
  /** Property-aware patterns that must not match the expanded type display. */
  readonly absent: readonly (string | RegExp)[]
}

export interface InstalledDependencyState {
  readonly linkPath: string
  readonly realpath: string | null
  readonly declarationPath: string | null
  readonly markerPath: string
  readonly markerExists: boolean
  readonly markerText: string | null
  readonly wantedLockPath: string
  readonly wantedLockText: string | null
}

export interface CommandRecord {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly durationMs: number
}

export interface ExampleInstallation {
  readonly directory: string
  readonly sourceFile: string
  readonly symbolName: string
  readonly markerPath: string
  readonly wantedLockPath: string
  pullV2(): Promise<void>
  frozenInstall(): Promise<CommandRecord>
  noOpInstall(): Promise<CommandRecord>
  forceRepair(): Promise<CommandRecord>
}

export interface LiveInstallationFixture {
  readonly linker: PnpmLinker
  /** Disposable Git project root, ready to pass to `startDevelopmentReader({ root, ... })`. */
  readonly root: string
  readonly sourceFile: 'src/index.ts'
  readonly declarationAddress: 'index.Result'
  readonly declarationPage: 'types/index.Result.html'
  readonly functionAddress: 'index.wrapDetail'
  readonly functionPage: 'functions/index.wrapDetail.html'
  readonly inspectedSymbol: 'currentDetail'
  readonly plainMarkdownFile: 'docs/plain.md'
  readonly plainMarkdownPage: 'files/docs/plain.md.html'
  readonly markerPath: string
  readonly wantedLockPath: string
  readonly sibling: ExampleInstallation | undefined
  readonly unused: ExampleInstallation | undefined
  readonly commands: readonly CommandRecord[]

  /** Character offset of the unique occurrence of `name` inside `relativeFile`. */
  offsetOf(relativeFile: string, name: string): number
  /** Inspect current on-disk state of `@fixture/detail` and both lockfile markers. */
  inspectInstalled(): InstalledDependencyState
  /** Simulate `git pull`: replace `package.json` and wanted `pnpm-lock.yaml` with genuine v2 files without installing. */
  pullV2(): Promise<void>
  /** Restore initial v1 `package.json` and wanted `pnpm-lock.yaml` without installing. */
  pullV1(): Promise<void>
  /** Run offline `pnpm install --frozen-lockfile`. */
  frozenInstall(): Promise<CommandRecord>
  /** Run offline `pnpm install --frozen-lockfile` on an already up-to-date install. */
  noOpInstall(): Promise<CommandRecord>
  /**
   * Run offline `pnpm install --frozen-lockfile --force`. Remove a corrupted
   * dependency first: pnpm can otherwise retain its existing hoisted directory.
   */
  forceRepair(): Promise<CommandRecord>
  /** Remove `node_modules/@fixture/detail` without modifying `.pnpm/lock.yaml`. */
  removeDependency(): void
  /**
   * Atomically rewrite `node_modules/.pnpm/lock.yaml` with its existing bytes.
   * Gives a warm reader a justified installation-change signal to observe an
   * unmonitored `node_modules` mutation (such as `removeDependency()`) before
   * testing real `forceRepair()`.
   */
  touchInstallMarker(): void
  /** Overwrite installed `@fixture/detail/index.d.ts` while leaving `package.json` version and `.pnpm/lock.yaml` intact. */
  corruptDependency(): void
  /** Remove the temporary project, seeds, archives, and disposable pnpm store. */
  cleanup(): Promise<void>
}

interface PackageSpec {
  readonly name: string
  readonly version: string
  readonly declaration: string
}

const detailV1Declaration = [
  'export interface Detail {',
  "  readonly release: 'v1'",
  '  readonly label: string',
  '}',
  '',
].join('\n')

const detailV2Declaration = [
  'export interface Detail {',
  "  readonly release: 'v2'",
  '  readonly label: string',
  '  readonly revisionCode: number',
  '}',
  '',
].join('\n')

const detailCorruptedDeclaration = [
  'export interface Detail {',
  "  readonly release: 'corrupted'",
  '  readonly tampered: true',
  '}',
  '',
].join('\n')

const siblingV1Declaration = [
  'export interface SiblingInfo {',
  "  readonly siblingRelease: 's1'",
  '  readonly tag: string',
  '}',
  '',
].join('\n')

const siblingV2Declaration = [
  'export interface SiblingInfo {',
  "  readonly siblingRelease: 's2'",
  '  readonly tag: string',
  '  readonly extraFlag: boolean',
  '}',
  '',
].join('\n')

const unusedV1Declaration = [
  'export interface UnusedInfo {',
  "  readonly unusedRelease: 'u1'",
  '}',
  '',
].join('\n')

const unusedV2Declaration = [
  'export interface UnusedInfo {',
  "  readonly unusedRelease: 'u2'",
  '  readonly extraCount: number',
  '}',
  '',
].join('\n')

/** Fixture-authored expectations for `@fixture/detail` (independent of any reader output). */
export const detailExpectations: {
  readonly v1: TypeExpectation
  readonly v2: TypeExpectation
  readonly corrupted: TypeExpectation
} = {
  v1: {
    version: '1.0.0',
    present: [/\brelease:\s*["']v1["']/, /\blabel:\s*string\b/],
    absent: [/\brelease:\s*["']v2["']/, /\brelease:\s*["']corrupted["']/, /\brevisionCode\b/, /\btampered\b/],
  },
  v2: {
    version: '2.0.0',
    present: [/\brelease:\s*["']v2["']/, /\blabel:\s*string\b/, /\brevisionCode:\s*number\b/],
    absent: [/\brelease:\s*["']v1["']/, /\brelease:\s*["']corrupted["']/, /\btampered\b/],
  },
  corrupted: {
    version: '2.0.0',
    present: [/\brelease:\s*["']corrupted["']/, /\btampered:\s*true\b/],
    absent: [/\brelease:\s*["']v1["']/, /\brelease:\s*["']v2["']/, /\brevisionCode\b/],
  },
}

/** Fixture-authored expectations for `examples/sibling`'s independent `@fixture/sibling-dep`. */
export const siblingExpectations: {
  readonly v1: TypeExpectation
  readonly v2: TypeExpectation
} = {
  v1: {
    version: '1.0.0',
    present: [/\bsiblingRelease:\s*["']s1["']/, /\btag:\s*string\b/],
    absent: [/\bsiblingRelease:\s*["']s2["']/, /\bextraFlag\b/],
  },
  v2: {
    version: '2.0.0',
    present: [/\bsiblingRelease:\s*["']s2["']/, /\btag:\s*string\b/, /\bextraFlag:\s*boolean\b/],
    absent: [/\bsiblingRelease:\s*["']s1["']/],
  },
}

/** Fixture-authored expectations for `examples/unused`'s independent `@fixture/unused-dep`. */
export const unusedExpectations: {
  readonly v1: TypeExpectation
  readonly v2: TypeExpectation
} = {
  v1: {
    version: '1.0.0',
    present: [/\bunusedRelease:\s*["']u1["']/],
    absent: [/\bunusedRelease:\s*["']u2["']/, /\bextraCount\b/],
  },
  v2: {
    version: '2.0.0',
    present: [/\bunusedRelease:\s*["']u2["']/, /\bextraCount:\s*number\b/],
    absent: [/\bunusedRelease:\s*["']u1["']/],
  },
}

/** Checks whether `displayed` satisfies `expectation`, returning any mismatch descriptions. */
export function typeExpectationMismatches(displayed: string | undefined, expectation: TypeExpectation): readonly string[] {
  if (!displayed) return ['expected a non-empty displayed type']
  const mismatches: string[] = []
  for (const required of expectation.present) {
    const matched = typeof required === 'string' ? displayed.includes(required) : required.test(displayed)
    if (!matched) mismatches.push(`expected ${String(required)}`)
  }
  for (const forbidden of expectation.absent) {
    const matched = typeof forbidden === 'string' ? displayed.includes(forbidden) : forbidden.test(displayed)
    if (matched) mismatches.push(`did not expect ${String(forbidden)}`)
  }
  return mismatches
}

/**
 * Resolves how to invoke pnpm without hardcoding any machine-specific path.
 * CI provides the pinned pnpm on `PATH`; local runs may set `TYPEBOOK_PNPM_CLI`
 * (a `pnpm.cjs` path run via `process.execPath`) or `TYPEBOOK_PNPM_BIN`.
 */
export function resolvePnpmInvocation(): { readonly command: string; readonly prefixArgs: readonly string[] } {
  const cli = process.env['TYPEBOOK_PNPM_CLI']
  if (cli) return { command: process.execPath, prefixArgs: [cli] }
  const binary = process.env['TYPEBOOK_PNPM_BIN']
  if (binary) return { command: binary, prefixArgs: [] }
  return { command: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', prefixArgs: [] }
}

function writeText(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

function readOptionalText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    throw error
  }
}

function npmrcFor(linker: PnpmLinker): string {
  // `package-import-method=copy` ensures in-place file corruption during repair
  // tests never mutates the disposable pnpm content-addressable store.
  return [
    `node-linker=${linker}`,
    'package-import-method=copy',
    'update-notifier=false',
    'audit=false',
    '',
  ].join('\n')
}

async function runCommand(
  command: string,
  args: readonly string[],
  cwd: string,
  records: CommandRecord[],
  extraEnv?: Readonly<Record<string, string>>,
): Promise<CommandRecord> {
  const started = performance.now()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: 'true',
    NO_COLOR: '1',
    COREPACK_ENABLE_PROJECT_SPEC: '0',
    ...extraEnv,
  }
  try {
    await execFile(command, [...args], { cwd, env, timeout: commandTimeoutMs, maxBuffer: 10 * 1024 * 1024 })
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error)
    const stdout = typeof (error as { stdout?: unknown }).stdout === 'string' ? (error as { stdout: string }).stdout : ''
    const stderr = typeof (error as { stderr?: unknown }).stderr === 'string' ? (error as { stderr: string }).stderr : ''
    throw new Error(`Command failed (${command} ${args.join(' ')}) in ${cwd}: ${details}\n${stdout}\n${stderr}`, { cause: error })
  }
  const record: CommandRecord = { command, args: [...args], cwd, durationMs: Math.round(performance.now() - started) }
  records.push(record)
  return record
}

async function packTarball(workspace: string, archiveName: string, spec: PackageSpec, records: CommandRecord[]): Promise<string> {
  const staging = path.join(workspace, 'staging', `${archiveName}-${spec.version}`)
  writeText(
    path.join(staging, 'package', 'package.json'),
    JSON.stringify({
      name: spec.name,
      version: spec.version,
      type: 'module',
      exports: { '.': { types: './index.d.ts' } },
    }, null, 2) + '\n',
  )
  writeText(path.join(staging, 'package', 'index.d.ts'), spec.declaration)
  const archive = path.join(workspace, 'archives', `${archiveName}-${spec.version}.tgz`)
  mkdirSync(path.dirname(archive), { recursive: true })
  await runCommand('tar', ['-czf', archive, '-C', staging, 'package'], workspace, records, { COPYFILE_DISABLE: '1' })
  return archive
}

async function runPnpmInstall(
  cwd: string,
  storeDir: string,
  extraArgs: readonly string[],
  records: CommandRecord[],
): Promise<CommandRecord> {
  const { command, prefixArgs } = resolvePnpmInvocation()
  return runCommand(
    command,
    [
      ...prefixArgs,
      'install',
      '--offline',
      '--ignore-scripts',
      '--config.manage-package-manager-versions=false',
      '--reporter=append-only',
      '--store-dir',
      storeDir,
      ...extraArgs,
    ],
    cwd,
    records,
  )
}

function appPackageJson(detailArchiveRelativePath: string): string {
  return JSON.stringify({
    name: '@fixture/app',
    version: '1.0.0',
    private: true,
    type: 'module',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    dependencies: {
      '@fixture/detail': `file:${detailArchiveRelativePath}`,
    },
  }, null, 2) + '\n'
}

function examplePackageJson(name: string, depName: string, depArchiveRelativePath: string): string {
  return JSON.stringify({
    name,
    version: '1.0.0',
    private: true,
    type: 'module',
    dependencies: {
      [depName]: `file:${depArchiveRelativePath}`,
    },
  }, null, 2) + '\n'
}

function copyManifestAndLock(fromDir: string, toDir: string): void {
  writeText(path.join(toDir, 'package.json'), readFileSync(path.join(fromDir, 'package.json'), 'utf8'))
  writeText(path.join(toDir, 'pnpm-lock.yaml'), readFileSync(path.join(fromDir, 'pnpm-lock.yaml'), 'utf8'))
}

async function setupExample(params: {
  readonly workspace: string
  readonly root: string
  readonly storeDir: string
  readonly linker: PnpmLinker
  readonly folderName: string
  readonly packageName: string
  readonly depName: string
  readonly archivePrefix: string
  readonly sourceFileName: string
  readonly symbolName: string
  readonly importedType: string
  readonly records: CommandRecord[]
}): Promise<ExampleInstallation> {
  const directory = path.join(params.root, 'examples', params.folderName)
  // Both `project/examples/<name>` and `seeds/<name>-v2/pkg` sit three levels
  // below `workspace`, so `../../../archives/...` resolves identically in both.
  const seedV2Dir = path.join(params.workspace, 'seeds', `${params.folderName}-v2`, 'pkg')
  const archiveV1 = `../../../archives/${params.archivePrefix}-1.0.0.tgz`
  const archiveV2 = `../../../archives/${params.archivePrefix}-2.0.0.tgz`

  writeText(path.join(directory, '.npmrc'), npmrcFor(params.linker))
  writeText(path.join(directory, 'package.json'), examplePackageJson(params.packageName, params.depName, archiveV1))
  writeText(
    path.join(directory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2024',
        verbatimModuleSyntax: true,
        types: [],
        noEmit: true,
      },
      include: ['*.ts'],
    }, null, 2) + '\n',
  )
  writeText(
    path.join(directory, params.sourceFileName),
    [
      `import type { ${params.importedType} } from '${params.depName}'`,
      '',
      `export declare const ${params.symbolName}: ${params.importedType}`,
      '',
    ].join('\n'),
  )
  await runPnpmInstall(directory, params.storeDir, [], params.records)

  writeText(path.join(seedV2Dir, '.npmrc'), npmrcFor(params.linker))
  writeText(path.join(seedV2Dir, 'package.json'), examplePackageJson(params.packageName, params.depName, archiveV2))
  await runPnpmInstall(seedV2Dir, params.storeDir, ['--lockfile-only'], params.records)

  const sourceFile = `examples/${params.folderName}/${params.sourceFileName}`
  const markerPath = path.join(directory, 'node_modules', '.pnpm', 'lock.yaml')
  const wantedLockPath = path.join(directory, 'pnpm-lock.yaml')

  return {
    directory,
    sourceFile,
    symbolName: params.symbolName,
    markerPath,
    wantedLockPath,
    pullV2: async () => {
      copyManifestAndLock(seedV2Dir, directory)
    },
    frozenInstall: () => runPnpmInstall(directory, params.storeDir, ['--frozen-lockfile'], params.records),
    noOpInstall: () => runPnpmInstall(directory, params.storeDir, ['--frozen-lockfile'], params.records),
    forceRepair: () => runPnpmInstall(directory, params.storeDir, ['--frozen-lockfile', '--force'], params.records),
  }
}

/**
 * Creates a disposable Git-backed TypeScript documentation project installed
 * with real offline pnpm, pre-seeding genuine v2 lockfiles for pull-then-install
 * and repair workflows. Call `cleanup()` in `after` / `finally`.
 */
export async function createLiveInstallationFixture(options: LiveInstallationOptions): Promise<LiveInstallationFixture> {
  const workspace = realpathSync(await mkdtemp(path.join(options.baseDir ?? tmpdir(), `typebook-live-install-${options.linker}-`)))
  const records: CommandRecord[] = []
  try {
    const storeDir = path.join(workspace, 'store')
    const root = path.join(workspace, 'project')
    const seedV1Dir = path.join(workspace, 'seed-v1')
    const seedV2Dir = path.join(workspace, 'seed-v2')

    await packTarball(workspace, 'detail', { name: '@fixture/detail', version: '1.0.0', declaration: detailV1Declaration }, records)
    await packTarball(workspace, 'detail', { name: '@fixture/detail', version: '2.0.0', declaration: detailV2Declaration }, records)

    if (options.examples) {
      await packTarball(workspace, 'sibling', { name: '@fixture/sibling-dep', version: '1.0.0', declaration: siblingV1Declaration }, records)
      await packTarball(workspace, 'sibling', { name: '@fixture/sibling-dep', version: '2.0.0', declaration: siblingV2Declaration }, records)
      await packTarball(workspace, 'unused', { name: '@fixture/unused-dep', version: '1.0.0', declaration: unusedV1Declaration }, records)
      await packTarball(workspace, 'unused', { name: '@fixture/unused-dep', version: '2.0.0', declaration: unusedV2Declaration }, records)
    }

    writeText(path.join(root, '.gitignore'), 'node_modules/\ndist/\n')
    writeText(path.join(root, '.npmrc'), npmrcFor(options.linker))
    writeText(path.join(root, 'package.json'), appPackageJson('../archives/detail-1.0.0.tgz'))
    writeText(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          target: 'ES2024',
          verbatimModuleSyntax: true,
          types: [],
          rootDir: 'src',
          outDir: 'dist',
          declaration: true,
        },
        include: ['src'],
      }, null, 2) + '\n',
    )
    writeText(
      path.join(root, 'documentation', 'typebook.json'),
      JSON.stringify({ name: 'Live Installation Fixture', packageRoot: '..', typedoc: 'typedoc.json' }, null, 2) + '\n',
    )
    writeText(
      path.join(root, 'documentation', 'typedoc.json'),
      JSON.stringify({ entryPoints: ['../src/index.ts'], tsconfig: '../tsconfig.json', readme: '../README.md' }, null, 2) + '\n',
    )
    writeText(path.join(root, 'README.md'), '# Live Installation Fixture\n\nOverview without API links.\n')
    writeText(path.join(root, 'docs', 'plain.md'), '# Plain Notes\n\nThis document contains no API references or checked examples.\n')
    writeText(
      path.join(root, 'src', 'index.ts'),
      [
        "import type { Detail } from '@fixture/detail'",
        '',
        '/** Summary record backed by an installed dependency. */',
        'export type Result = {',
        '  readonly detail: Detail',
        '}',
        '',
        '/** Exposed value for source-name inspection. */',
        'export declare const currentDetail: Detail',
        '',
        '/** Create a result carrying the installed detail. */',
        'export function wrapDetail(detail: Detail): Result {',
        '  return { detail }',
        '}',
        '',
      ].join('\n'),
    )

    // Initial real offline install of v1.
    await runPnpmInstall(root, storeDir, [], records)
    copyManifestAndLock(root, seedV1Dir)

    // Pre-generate genuine v2 wanted lockfile + manifest in a sibling seed directory.
    writeText(path.join(seedV2Dir, '.npmrc'), npmrcFor(options.linker))
    writeText(path.join(seedV2Dir, 'package.json'), appPackageJson('../archives/detail-2.0.0.tgz'))
    await runPnpmInstall(seedV2Dir, storeDir, ['--lockfile-only'], records)

    let sibling: ExampleInstallation | undefined
    let unused: ExampleInstallation | undefined
    if (options.examples) {
      sibling = await setupExample({
        workspace,
        root,
        storeDir,
        linker: options.linker,
        folderName: 'sibling',
        packageName: '@fixture/sibling-example',
        depName: '@fixture/sibling-dep',
        archivePrefix: 'sibling',
        sourceFileName: 'sibling.ts',
        symbolName: 'siblingValue',
        importedType: 'SiblingInfo',
        records,
      })
      unused = await setupExample({
        workspace,
        root,
        storeDir,
        linker: options.linker,
        folderName: 'unused',
        packageName: '@fixture/unused-example',
        depName: '@fixture/unused-dep',
        archivePrefix: 'unused',
        sourceFileName: 'unused.ts',
        symbolName: 'unusedValue',
        importedType: 'UnusedInfo',
        records,
      })
    }

    // Initialize Git so `publishedInventory` lists authored files identically to real repos.
    await runCommand('git', ['init', '-q'], root, records)
    await runCommand('git', ['add', '.'], root, records)
    await runCommand(
      'git',
      ['-c', 'user.name=Live Installation Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial fixture'],
      root,
      records,
    )

    const dependencyLink = path.join(root, 'node_modules', '@fixture', 'detail')
    const markerPath = path.join(root, 'node_modules', '.pnpm', 'lock.yaml')
    const wantedLockPath = path.join(root, 'pnpm-lock.yaml')
    let markerTouchSequence = 0

    return {
      linker: options.linker,
      root,
      sourceFile: 'src/index.ts',
      declarationAddress: 'index.Result',
      declarationPage: 'types/index.Result.html',
      functionAddress: 'index.wrapDetail',
      functionPage: 'functions/index.wrapDetail.html',
      inspectedSymbol: 'currentDetail',
      plainMarkdownFile: 'docs/plain.md',
      plainMarkdownPage: 'files/docs/plain.md.html',
      markerPath,
      wantedLockPath,
      sibling,
      unused,
      commands: records,

      offsetOf(relativeFile: string, name: string): number {
        const text = readFileSync(path.join(root, relativeFile), 'utf8')
        const first = text.indexOf(name)
        if (first < 0) throw new Error(`Expected ${JSON.stringify(name)} in ${relativeFile}`)
        if (text.indexOf(name, first + 1) >= 0) throw new Error(`Expected ${JSON.stringify(name)} to occur once in ${relativeFile}`)
        return first
      },

      inspectInstalled(): InstalledDependencyState {
        let resolved: string | null = null
        try {
          resolved = realpathSync(dependencyLink)
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))) throw error
        }
        const declarationPath = resolved ? path.join(resolved, 'index.d.ts') : null
        const markerText = readOptionalText(markerPath)
        const wantedLockText = readOptionalText(wantedLockPath)
        return {
          linkPath: dependencyLink,
          realpath: resolved,
          declarationPath: declarationPath && existsSync(declarationPath) ? declarationPath : null,
          markerPath,
          markerExists: markerText !== null,
          markerText,
          wantedLockPath,
          wantedLockText,
        }
      },

      async pullV2(): Promise<void> {
        copyManifestAndLock(seedV2Dir, root)
      },

      async pullV1(): Promise<void> {
        copyManifestAndLock(seedV1Dir, root)
      },

      frozenInstall: () => runPnpmInstall(root, storeDir, ['--frozen-lockfile'], records),
      noOpInstall: () => runPnpmInstall(root, storeDir, ['--frozen-lockfile'], records),
      forceRepair: () => runPnpmInstall(root, storeDir, ['--frozen-lockfile', '--force'], records),

      removeDependency(): void {
        rmSync(dependencyLink, { recursive: true, force: true })
      },

      touchInstallMarker(): void {
        const text = readOptionalText(markerPath)
        if (text === null) throw new Error(`Expected installed marker at ${markerPath}`)
        const temporary = `${markerPath}.touch-${process.pid}-${++markerTouchSequence}`
        writeFileSync(temporary, text, 'utf8')
        renameSync(temporary, markerPath)
      },

      corruptDependency(): void {
        const target = realpathSync(dependencyLink)
        writeText(path.join(target, 'index.d.ts'), detailCorruptedDeclaration)
      },

      async cleanup(): Promise<void> {
        await rm(workspace, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await rm(workspace, { recursive: true, force: true })
    throw error
  }
}
