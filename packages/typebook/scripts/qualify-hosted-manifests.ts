// A contents contract for #58, independent of another reader's output or the
// packager's selection algorithm. Run with a packaged CLI and a new evidence
// directory: node scripts/qualify-hosted-manifests.ts /path/to/cli.js /tmp/run
// The exclusion test catches #58 even when fresh and retained builds agree.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { HandlerResponse } from './qualify-hosted-links.ts'

const [cliArgument, directoryArgument] = process.argv.slice(2)
assert.ok(cliArgument && directoryArgument, 'pass a packaged CLI and a new evidence directory')
const cli = path.resolve(cliArgument)
const directory = path.resolve(directoryArgument)
assert.equal(existsSync(directory), false, 'preserve earlier runs by choosing a new directory')
mkdirSync(directory, { recursive: true })
const root = path.join(directory, 'source')
const output = path.join(directory, 'deployed')
const func = path.join(output, 'functions/_reader/query.func')
const project = path.join(func, 'project')
const site = path.join(directory, 'site')
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
const save = (file: string, value: unknown) => writeFileSync(path.join(directory, file), JSON.stringify(value, null, 2) + '\n')
const write = (file: string, contents: unknown) => {
  const destination = path.join(root, file)
  mkdirSync(path.dirname(destination), { recursive: true })
  writeFileSync(destination, typeof contents === 'string' || Buffer.isBuffer(contents) ? contents : JSON.stringify(contents) + '\n')
}
const link = (file: string, target: string) => {
  const destination = path.join(root, file)
  mkdirSync(path.dirname(destination), { recursive: true })
  symlinkSync(path.relative(path.dirname(destination), path.join(root, target)), destination, 'dir')
}
const manifest = (name: string, entry: string) => ({ name, version: '1.0.0', type: 'module', exports: { '.': { types: entry } } })

// These expectations are authored before building. Imports require the named
// packages; export maps select non-default entry points. No source imports the
// unused packages or neighbor, and Git excludes them from public file listings.
// NOTICE.md belongs because it is public, even though nothing imports it.
const required = {
  'vendor/detail/package.json': 'selects the private linked package entry',
  'vendor/detail/src/selected.ts': 'declares Detail',
  'node_modules/shape/package.json': 'selects the sibling dependency entry',
  'node_modules/shape/types/package.json': 'makes the declaration a CommonJS importer',
  'node_modules/shape/types/selected.d.ts': 'declares the sibling shape',
  'node_modules/flavor/package.json': 'selects the transitive import or require branch',
  'node_modules/flavor/required.d.ts': 'declares the branch chosen by the nested scope',
  'reader/node_modules/shape/package.json': 'selects the consumer dependency entry',
  'reader/node_modules/shape/types/selected.d.ts': 'declares the consumer shape',
  'reader/node_modules/hidden/package.json': 'denies an export instead of falling back to the ancestor',
  'node_modules/proxy/sub/package.json': 'redirects a legacy subpath away from its own directory',
  'node_modules/jump/package.json': 'redirects a package entry outside its package directory',
  'node_modules/anonymous-jump/package.json': 'selects an external entry reached through a package import mapping',
  'node_modules/direct/package.json': 'preserves the identity of an installed file imported by explicit filename',
  'node_modules/encoded-detail/package.json': 'selects a dependency imported only by a UTF-16 declaration',
  'node_modules/encoded-detail/selected.d.ts': 'declares the type referenced through that encoded declaration',
  'reader/node_modules/shadowed/package.json': 'denies an import without consulting the ancestor package',
  'reader/node_modules/config-fixture/package.json': 'redirects configuration outside the package',
  'vendor/compiler-base.json': 'extends a linked configuration package by subpath',
  'vendor/config-subpath/base.json': 'supplies strictNullChecks through a configuration subpath',
  'reader/node_modules/ambient-fixture/package.json': 'selects an ambient declaration through compilerOptions.types',
  'vendor/ambient.d.ts': 'supplies an ambient global without a source import',
  'reader/node_modules/linked-jump/package.json': 'selects an external entry from a metadata-only linked package',
  'reader/node_modules/linked-shared.d.ts': 'declares the linked package entry outside its target directory',
  'NOTICE.md': 'public file, independent of the compiler import graph',
}
const forbidden = ['UNUSED_LINK_MANIFEST_58', 'UNUSED_STORE_MANIFEST_58', 'UNUSED_ORDINARY_MANIFEST_58', 'UNREAD_PRIVATE_NEIGHBOR_58', 'UNUSED_DECLARATION_58', 'UNREACHED_EXPORT_BRANCH_58', 'UNCONSULTED_ANCESTOR_58']
const expected = 'type Result = {\n  detail: {\n    shape: {\n      major: 2\n      flavor: 11\n    }\n  }\n  own: {\n    major: 1\n  }\n}'
save('contract.json', { required, forbidden, expected, expectedBlocked: 'type Blocked = any', expectedProxied: 'type Proxied = 23', policy: 'Required resolution inputs and public files belong. Unused installation manifests and unread private files do not. Scan bytes across all aliases.' })

write('.gitignore', 'node_modules/\nvendor/\n')
write('package.json', { name: 'manifest-contract', private: true, type: 'module' })
write('NOTICE.md', '# Public notice\nPUBLIC_NOTICE_58\n')
write('documentation/README.md', '# Package manifest contract\n')
write('documentation/typebook.json', { name: 'Manifest contract', packageRoot: '../reader' })
write('documentation/typedoc.json', { tsconfig: '../reader/tsconfig.json', entryPoints: ['../reader/index.ts'], readme: 'README.md' })
write('reader/package.json', { name: 'consumer', version: '1.0.0', type: 'module', imports: { '#mapped': 'anonymous-jump', '#unused': 'unused-linked' } })
write('reader/tsconfig.json', { extends: 'config-fixture', compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: ['ambient-fixture'], noEmit: true, allowImportingTsExtensions: true }, files: ['index.ts'] })
write('reader/index.ts', "import type { Detail } from '@fixture/detail'\nimport type { Shape } from 'shape'\nimport type { Secret } from 'hidden/blocked'\nexport type Result = { detail: Detail; own: Shape }\nexport type Blocked = 0 extends (1 & Secret) ? true : false\nexport type Proxied = import('proxy/sub').Value\nexport type Jumped = import('jump').Value\nexport type Mapped = import('#mapped').Value\nexport type Direct = import('../node_modules/direct/selected.d.mts').Value\nexport type Encoded = import('encoded').Value\nexport type Shadowed = import('shadowed/blocked').Value\nexport type Configured = null extends string ? 47 : 53\nexport type Ambient = typeof ambient\nexport type LinkedJump = import('linked-jump').Value\n")
write('vendor/detail/package.json', manifest('@fixture/detail', './src/selected.ts'))
write('vendor/detail/src/selected.ts', "import type { Shape } from 'shape'\nimport type { Secret } from 'hidden/blocked'\nexport interface Detail { shape: Shape }\nexport type Accepted = Secret\n")
write('vendor/detail/src/neighbor.ts', 'export interface Unread { UNREAD_PRIVATE_NEIGHBOR_58: true }\n')
link('reader/node_modules/@fixture/detail', 'vendor/detail')
for (const [install, major] of [['reader/node_modules', 1], ['node_modules', 2]] as const) {
  // Distinct versions: TypeScript may unify copies with the same package ID.
  write(`${install}/shape/package.json`, { ...manifest('shape', './types/selected.d.ts'), version: `${major}.0.0` })
  write(`${install}/shape/types/selected.d.ts`, `export interface Shape { major: ${major} }\n`)
}
// This nested scope selects the require branch of a transitive dependency.
// A package-root-only selector would lose this distinction.
write('node_modules/shape/types/package.json', { type: 'commonjs' })
write('node_modules/shape/types/selected.d.ts', "import type { Flavor } from 'flavor'\nexport interface Shape { major: 2; flavor: Flavor }\n")
write('node_modules/flavor/package.json', { name: 'flavor', version: '1.0.0', type: 'module', exports: { '.': { import: { types: './imported.d.ts' }, require: { types: './required.d.ts' } } } })
write('node_modules/flavor/required.d.ts', 'export type Flavor = 11\n')
write('node_modules/flavor/imported.d.ts', 'export type Flavor = 22 // UNREACHED_EXPORT_BRANCH_58\n')
// The ancestor is used by the linked sibling. The consumer's nearer package
// denies this subpath: there is no source file to signal that its manifest
// matters. TypeScript renders the intentionally unresolved conditional as any;
// resolving the ancestor instead would make it false.
write('node_modules/hidden/package.json', { name: 'hidden', version: '2.0.0', type: 'module', exports: { './blocked': { types: './blocked.d.ts' } } })
write('node_modules/hidden/blocked.d.ts', 'export interface Secret { value: 17 }\n')
write('reader/node_modules/hidden/package.json', { name: 'hidden', version: '1.0.0', type: 'module', exports: { './blocked': null } })
write('node_modules/proxy/package.json', { name: 'proxy', version: '1.0.0', type: 'module' })
write('node_modules/proxy/sub/package.json', { types: '../dist/value.d.ts' })
write('node_modules/proxy/dist/value.d.ts', 'export type Value = 23\n')
write('node_modules/jump/package.json', { name: 'jump', version: '1.0.0', type: 'module', types: '../shared.d.ts' })
write('node_modules/shared.d.ts', 'export type Value = 29\n')
// A package import can name a package absent from both authored requests and
// held paths. Name/version are optional: this resolves without a packageId.
write('node_modules/anonymous-jump/package.json', { types: '../anonymous-shared.d.ts' })
write('node_modules/anonymous-shared.d.ts', 'export type Value = 37\n')
write('node_modules/direct/package.json', { name: 'direct', version: '3.0.0' })
write('node_modules/direct/selected.d.mts', 'export type Value = 41\n')
write('node_modules/encoded/package.json', manifest('encoded', './index.d.ts'))
write('node_modules/encoded/index.d.ts', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("export type Value = import('encoded-detail').Value\n", 'utf16le')]))
write('node_modules/encoded-detail/package.json', manifest('encoded-detail', './selected.d.ts'))
write('node_modules/encoded-detail/selected.d.ts', 'export type Value = 43\n')
for (const [place, marker] of [
  ['vendor/unused', 'UNUSED_LINK_MANIFEST_58'],
  ['reader/node_modules/.pnpm/unused@1.0.0/node_modules/unused', 'UNUSED_STORE_MANIFEST_58'],
  ['node_modules/unused-ordinary', 'UNUSED_ORDINARY_MANIFEST_58'],
] as const) {
  write(`${place}/package.json`, { ...manifest('unused', './index.d.ts'), description: marker })
  write(`${place}/index.d.ts`, 'export interface Unused { UNUSED_DECLARATION_58: true }\n')
}
link('reader/node_modules/unused-linked', 'vendor/unused')
link('reader/node_modules/unused-alias', 'vendor/unused')
link('reader/node_modules/unused-store', 'reader/node_modules/.pnpm/unused@1.0.0/node_modules/unused')
// Neither the unused mapping nor an unchosen ancestor belongs in the function.
write('reader/node_modules/shadowed/package.json', { name: 'shadowed', version: '1.0.0', exports: { './blocked': null } })
write('node_modules/shadowed/package.json', { name: 'shadowed', version: '2.0.0', description: 'UNCONSULTED_ANCESTOR_58', exports: { './blocked': { types: './blocked.d.ts' } } })
write('node_modules/shadowed/blocked.d.ts', 'export type Value = 61 // UNCONSULTED_ANCESTOR_58\n')
// These links contribute metadata only; their selected inputs are outside
// the linked directories. Verify the answer without prescribing how the
// packager represents links that hold no declaration.
write('vendor/config-fixture/package.json', { tsconfig: '../../../vendor/compiler-base.json' })
link('reader/node_modules/config-fixture', 'vendor/config-fixture')
write('vendor/compiler-base.json', { extends: 'config-subpath/base' })
// No package.json: this link must be retained through the configuration target,
// without relying on a manifest read under its installation name.
write('vendor/config-subpath/base.json', { compilerOptions: { strictNullChecks: false } })
link('vendor/node_modules/config-subpath', 'vendor/config-subpath')
write('vendor/ambient-fixture/package.json', { types: '../../../vendor/ambient.d.ts' })
link('reader/node_modules/ambient-fixture', 'vendor/ambient-fixture')
write('vendor/ambient.d.ts', 'declare const ambient: 59;\n')
write('vendor/linked-jump/package.json', { name: 'linked-jump', version: '1.0.0', type: 'module', types: '../linked-shared.d.ts' })
link('reader/node_modules/linked-jump', 'vendor/linked-jump')
write('reader/node_modules/linked-shared.d.ts', 'export type Value = 67\n')
execFileSync('git', ['init', '-q', root])

// Observe actual compiler requests, not the reader's internal counters.
const preload = path.join(directory, 'transcribe.mjs')
writeFileSync(preload, `
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, ...rest) {
  const child = spawn.call(this, command, args, ...rest);
  if (Array.isArray(args) && (args.includes('--lsp') || args.includes('--api'))) {
    const transcript = process.env.READER_COMPILER_TRANSCRIPT + (args.includes('--api') ? '.api' : '');
    const events = process.env.READER_COMPILER_TRANSCRIPT + '.events';
    child.once('spawn', () => appendFileSync(events, JSON.stringify({ event: 'spawn', pid: child.pid, mode: args.includes('--api') ? 'api' : 'lsp' }) + '\\n'));
    child.once('exit', (code, signal) => appendFileSync(events, JSON.stringify({ event: 'exit', pid: child.pid, code, signal }) + '\\n'));
    const write = child.stdin.write;
    child.stdin.write = function (chunk, ...more) {
      appendFileSync(transcript, chunk);
      return write.call(this, chunk, ...more);
    };
  }
  return child;
};
syncBuiltinESMExports();
`)
const tracing = (name: string): NodeJS.ProcessEnv => ({
  ...process.env,
  NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
  READER_COMPILER_TRANSCRIPT: path.join(directory, `${name}.lsp`),
})
const run = (name: string, args: readonly string[]): void => {
  const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: tracing(name), timeout: 90_000 })
  writeFileSync(path.join(directory, `${name}.log`), child.stdout + child.stderr)
  assert.equal(child.status, 0, `${name}: ${child.stderr}`)
}
run('build', ['build', root, '--out', site, '--fixed-sources'])
run('package', ['vercel-output', site, '--out', path.join(directory, 'output')])
renameSync(path.join(directory, 'output'), output)
renameSync(root, path.join(directory, 'withheld'))

// Walk actual files, not the generated inventory. Never follow links while
// walking: their targets must themselves exist inside the relocated function.
function held(base: string): { readonly files: string[]; readonly links: Record<string, string> } {
  const files: string[] = []
  const links: Record<string, string> = {}
  for (const pending = ['']; pending.length;) {
    const current = pending.pop()!
    for (const entry of readdirSync(path.join(base, current), { withFileTypes: true })) {
      const file = path.posix.join(current, entry.name)
      if (entry.isSymbolicLink()) links[file] = readlinkSync(path.join(base, file))
      else if (entry.isDirectory()) pending.push(file)
      else if (entry.isFile()) files.push(file)
    }
  }
  return { files: files.sort(), links }
}
const contents = held(func)
const leaks = contents.files.flatMap((file) => {
  const bytes = readFileSync(path.join(func, file))
  return forbidden.filter((marker) => bytes.includes(marker)).map((marker) => ({ file, marker }))
})
save('contents.json', { project: held(project), leaks, functionFilesScanned: contents.files.length })
const html = readFileSync(path.join(output, 'static/types/index.Result.html'), 'utf8')
const contextMatch = /<meta name="reader-context" content="([^"]+)"/.exec(html)
assert.ok(contextMatch?.[1])
const context = JSON.parse(contextMatch[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as { readonly inspection: string }
const request = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Result', inspection: context.inspection, level: '3' })
const blockedRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Blocked', inspection: context.inspection, level: '1' })
const proxiedRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Proxied', inspection: context.inspection, level: '1' })
const jumpedRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Jumped', inspection: context.inspection, level: '1' })
const mappedRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Mapped', inspection: context.inspection, level: '1' })
const directRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Direct', inspection: context.inspection, level: '1' })
const encodedRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Encoded', inspection: context.inspection, level: '1' })

const configuredRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Configured', inspection: context.inspection, level: '1' })
const ambientRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.Ambient', inspection: context.inspection, level: '1' })
const linkedJumpRequest = '/_reader/expansion?' + new URLSearchParams({ declaration: 'index.LinkedJump', inspection: context.inspection, level: '1' })

interface RecordedLspMessage {
  readonly method?: string
  readonly params?: {
    readonly settings?: { readonly 'js/ts'?: { readonly maximumHoverLength?: number } }
    readonly verbosityLevel?: number
    readonly requests?: readonly { readonly method: string }[]
  }
  readonly result?: readonly { readonly maximumHoverLength?: number }[]
}

function messages(name: string, api = false): RecordedLspMessage[] {
  const file = path.join(directory, `${name}.lsp${api ? '.api' : ''}`)
  if (!existsSync(file)) return []
  const bytes = readFileSync(file)
  const result: RecordedLspMessage[] = []
  for (let at = 0; at < bytes.length;) {
    const end = bytes.indexOf('\r\n\r\n', at)
    assert.ok(end >= at)
    const size = Number(/Content-Length: (\d+)/.exec(bytes.subarray(at, end).toString())![1])
    const message = JSON.parse(bytes.subarray(end + 4, end + 4 + size).toString()) as RecordedLspMessage
    at = end + 4 + size
    result.push(message)
  }
  return result
}
function displays(name: string) {
  const result: { readonly verbosityLevel?: number; readonly maximumHoverLength?: number }[] = []
  let maximumHoverLength: number | undefined
  for (const message of messages(name)) {
    const settings =
      message.method === 'workspace/didChangeConfiguration'
        ? message.params?.settings?.['js/ts']
        : Array.isArray(message.result)
          ? message.result.find((item) => item?.maximumHoverLength)
          : undefined
    if (settings?.maximumHoverLength) maximumHoverLength = settings.maximumHoverLength
    if (message.method === 'textDocument/hover' && message.params?.verbosityLevel !== undefined)
      result.push({ ...message.params, ...(maximumHoverLength !== undefined ? { maximumHoverLength } : {}) })
  }
  return result
}

const elsewhere = path.join(directory, 'unrelated-cwd')
mkdirSync(elsewhere)
function ask(name: string, question = request): HandlerResponse {
  assert.equal(existsSync(root), false, 'original source location is unavailable')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import http from 'node:http';
    import { writeSync } from 'node:fs';
    const { default: handler } = await import(process.argv[1]);
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const response = await fetch('http://127.0.0.1:' + server.address().port + process.argv[2]);
    writeSync(3, JSON.stringify({ status: response.status, answer: await response.json() }));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    process.exit(0);
  `, pathToFileURL(path.join(func, 'handler.mjs')).href, question], { cwd: elsewhere, env: tracing(name), stdio: ['ignore', 'pipe', 'pipe', 'pipe'], timeout: 45_000 })
  writeFileSync(path.join(directory, `${name}.log`), Buffer.concat([child.stdout, child.stderr]))
  assert.equal(child.status, 0, `${name} function process: ${String(child.status ?? child.signal)}`)
  const fd3 = child.output[3]
  assert.ok(Buffer.isBuffer(fd3))
  const answer = JSON.parse(fd3.toString()) as HandlerResponse
  save(`${name}.json`, answer)
  return answer
}
const correct = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, expected)
}
const correctlyBlocked = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Blocked = any')
}
const correctlyProxied = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Proxied = 23')
}
const correctlyJumped = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Jumped = 29')
}
const correctlyMapped = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Mapped = 37')
}
const correctlyDirect = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Direct = 41')
}
const correctlyEncoded = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Encoded = 43')
}

const correctlyConfigured = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Configured = 47')
}
const correctlyAmbient = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type Ambient = 59')
}
const correctlyLinkedJump = ({ status, answer }: HandlerResponse) => {
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.equal(answer.views?.at(-1)?.text, 'type LinkedJump = 67')
}
await test('keeps a linked package whose only contribution is an external entry', () => correctlyLinkedJump(ask('linked-jump', linkedJumpRequest)))
await test('keeps a configuration package redirect outside its directory', () => correctlyConfigured(ask('configured', configuredRequest)))
await test('keeps an ambient package selected only by compiler settings', () => correctlyAmbient(ask('ambient', ambientRequest)))

await test('keeps required exports, declarations and unimported public content', () => {
  for (const [file, reason] of Object.entries(required)) assert.ok(existsSync(path.join(project, file)), `${file}: ${reason}`)
  assert.equal(readFileSync(path.join(project, 'NOTICE.md'), 'utf8'), '# Public notice\nPUBLIC_NOTICE_58\n')
  assert.ok(existsSync(path.join(output, 'static/files/NOTICE.md.html')), 'the public file remains a page')
  assert.equal(existsSync(path.join(output, 'static/files/vendor/detail/src/selected.ts.html')), false, 'private query input does not become a public page')
  const buildManifest = json(path.join(func, 'typebook-build.json')) as { readonly sources: { readonly published: readonly string[] } }
  assert.deepEqual(buildManifest.sources.published.filter((file) => file.startsWith('vendor/') || file.split('/').includes('node_modules')), [], 'query dependencies do not become public inventory')
})
await test('excludes unused private and installed bytes, under every alias', () => {
  assert.deepEqual(leaks, [], 'a fresh bundle can be consistently overinclusive; another build is not the oracle')
})
await test('preserves export denial even when the package contributes no source file', () => correctlyBlocked(ask('blocked', blockedRequest)))
await test('preserves a legacy subpath redirect outside the held file ancestors', () => correctlyProxied(ask('proxied', proxiedRequest)))
await test('keeps a requested package whose entry is held outside its directory', () => correctlyJumped(ask('jumped', jumpedRequest)))
await test('keeps resolution metadata reached through a package import mapping', () => correctlyMapped(ask('mapped', mappedRequest)))
await test('preserves the package identity of an explicit installed file import', () => correctlyDirect(ask('direct', directRequest)))
await test('preserves native decoding when a UTF-16 declaration imports another package', () => correctlyEncoded(ask('encoded', encodedRequest)))
await test('computes a previously unrequested expansion from the relocated function', () => {
  const build = displays('build')
  assert.ok(build.length > 0, 'the transcript actually observed the build')
  assert.ok(build.every((display) => display.maximumHoverLength === 12_000), 'the build asked only for bounded displays')
  assert.ok(build.every((display) => (display.verbosityLevel ?? 0) < 3), 'the build never asked for the level under test')
  assert.deepEqual(displays('package'), [], 'packaging requests no type display')
  const queries = messages('package', true).flatMap((message) =>
    message.method === 'batchRequests'
      ? (message.params?.requests ?? []).map((entry) => entry.method)
      : typeof message.method === 'string'
        ? [message.method]
        : [],
  )
  assert.ok(queries.length > 0, 'the transcript actually observed the packaging API')
  assert.deepEqual(queries.filter((name) => /Type|Symbol|Signature|Diagnostics|Completion|^emit|^transpile/.test(name)), [], 'a packaging compiler may load programs but must not compute their types')
  const workers = readFileSync(path.join(directory, 'package.lsp.events'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { readonly event: string; readonly mode?: string; readonly pid: number; readonly code?: number | null; readonly signal?: string | null })
  assert.ok(workers.some((entry) => entry.event === 'spawn' && entry.mode === 'api'), 'the trace actually observed the packaging API worker')
  for (const worker of workers.filter((entry) => entry.event === 'spawn'))
    assert.ok(workers.some((entry) => entry.event === 'exit' && entry.pid === worker.pid && entry.code === 0 && entry.signal === null), 'each packaging compiler exits normally before the command finishes')
  correct(ask('cold'))
  assert.ok(displays('cold').some((display) => display.verbosityLevel === 3 && display.maximumHoverLength === 192_000), 'the function computes the requested complete expansion')
  save('demand.json', { build, package: displays('package'), packagingQueries: queries, packagingWorkers: workers, cold: displays('cold') })
})

// Mutations are confined to the disposable output. Only its small project and
// inventory need backing up. The real runtime and compiler remain unchanged.
const pristine = path.join(directory, 'pristine')
mkdirSync(pristine)
cpSync(project, path.join(pristine, 'project'), { recursive: true, verbatimSymlinks: true })
const originalInventory = readFileSync(path.join(func, 'inputs.json'))
function restore() {
  rmSync(project, { recursive: true, force: true })
  cpSync(path.join(pristine, 'project'), project, { recursive: true, verbatimSymlinks: true })
  writeFileSync(path.join(func, 'inputs.json'), originalInventory)
}
function reseal() {
  // Model a different packaging choice, not post-publication corruption.
  // Keep the build's observations and static page fingerprint unchanged.
  const inventory = JSON.parse(originalInventory.toString('utf8')) as {
    files: Record<string, string>
    links: Record<string, string>
  }
  for (const file of Object.keys(inventory.files)) if (file.startsWith('project/')) delete inventory.files[file]
  const { files, links } = held(project)
  for (const file of files) inventory.files[`project/${file}`] = digest(readFileSync(path.join(project, file)))
  inventory.links = Object.fromEntries(Object.entries(links).map(([file, target]) => [`project/${file}`, target]))
  writeFileSync(path.join(func, 'inputs.json'), JSON.stringify(inventory, null, 2) + '\n')
}
async function control(name: string, change: () => void, check: (response: HandlerResponse) => void, question = request) {
  await test(name, () => {
    try {
      change()
      check(ask(name, question))
    } finally {
      restore()
    }
  })
}
await control('unused-manifests-removed', () => {
  for (const { file } of leaks) rmSync(path.join(func, file), { force: true })
  reseal()
}, correct)
await control('required-export-manifest-removed', () => {
  rmSync(path.join(project, 'reader/node_modules/shape/package.json'))
  reseal()
}, (answer) => assert.throws(() => correct(answer), assert.AssertionError))
await control('required-nested-scope-removed', () => {
  rmSync(path.join(project, 'node_modules/shape/types/package.json'))
  reseal()
}, (answer) => assert.throws(() => correct(answer), assert.AssertionError))
await control('blocking-export-manifest-removed', () => {
  rmSync(path.join(project, 'reader/node_modules/hidden/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyBlocked(answer), assert.AssertionError), blockedRequest)
await control('legacy-subpath-manifest-removed', () => {
  rmSync(path.join(project, 'node_modules/proxy/sub/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyProxied(answer), assert.AssertionError), proxiedRequest)
await control('outside-entry-manifest-removed', () => {
  rmSync(path.join(project, 'node_modules/jump/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyJumped(answer), assert.AssertionError), jumpedRequest)
await control('mapped-entry-manifest-removed', () => {
  rmSync(path.join(project, 'node_modules/anonymous-jump/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyMapped(answer), assert.AssertionError), mappedRequest)
await control('direct-import-manifest-removed', () => {
  rmSync(path.join(project, 'node_modules/direct/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyDirect(answer), assert.AssertionError), directRequest)
await control('encoded-import-manifest-removed', () => {
  rmSync(path.join(project, 'node_modules/encoded-detail/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyEncoded(answer), assert.AssertionError), encodedRequest)
await control('wrong-but-valid-declaration', () => {
  // The same named/versioned dependency with valid but wrong type content.
  // Keep its imports, manifest and version unchanged so HTTP success alone
  // cannot distinguish the answer from the authored result.
  const file = path.join(project, 'node_modules/shape/types/selected.d.ts')
  writeFileSync(file, readFileSync(file, 'utf8').replace('major: 2', 'major: 1'))
  reseal()
}, (response) => {
  assert.equal(response.status, 200, 'the wrong destination is still answerable')
  assert.equal(response.answer.status, 'current')
  assert.match(response.answer.views?.at(-1)?.text ?? '', /detail: \{\s*shape: \{\s*major: 1/)
  assert.throws(() => correct(response), assert.AssertionError)
})
await control('configuration-manifest-removed', () => {
  rmSync(path.join(project, 'reader/node_modules/config-fixture/package.json'))
  reseal()
}, (response) => {
  assert.equal(response.status, 200, 'configuration loss can still produce a successful answer')
  assert.equal(response.answer.status, 'current')
  assert.equal(response.answer.views?.at(-1)?.text, 'type Configured = 53')
  assert.throws(() => correctlyConfigured(response), assert.AssertionError)
}, configuredRequest)
await control('ambient-manifest-removed', () => {
  rmSync(path.join(project, 'reader/node_modules/ambient-fixture/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyAmbient(answer), assert.AssertionError), ambientRequest)
await control('linked-entry-manifest-removed', () => {
  rmSync(path.join(project, 'reader/node_modules/linked-jump/package.json'))
  reseal()
}, (answer) => assert.throws(() => correctlyLinkedJump(answer), assert.AssertionError), linkedJumpRequest)
await control('configuration-subpath-name-removed', () => {
  // The configuration file remains present at its canonical location. Losing
  // the package name can silently change the answer while HTTP still succeeds.
  rmSync(path.join(project, 'vendor/node_modules/config-subpath'), { recursive: true })
  reseal()
}, (response) => {
  assert.equal(response.status, 200)
  assert.equal(response.answer.status, 'current')
  assert.equal(response.answer.views?.at(-1)?.text, 'type Configured = 53')
  assert.throws(() => correctlyConfigured(response), assert.AssertionError)
}, configuredRequest)
await control('unsealed-tamper', () => {
  rmSync(path.join(project, 'reader/node_modules/shape/package.json'))
}, (response) => assert.deepEqual(response, { status: 503, answer: { status: 'unavailable' } }))
await test('restores the original bundle after all controls', () => correct(ask('restored')))
