// Exercise the packaged reader as a deployment holds it: dependencies installed
// below the repository root, and each output moved away from what it was made from.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  packageLinkedProjects,
  packageReaderProject,
  qualifyLinkedProjects,
  qualifyReaderProject,
  type HandlerResponse,
} from './qualify-hosted-links.ts'

const repository = path.resolve(import.meta.dirname, '../../..')
const parent = path.resolve(process.argv[2] ?? path.join(repository, '.local/qualification'))
mkdirSync(parent, { recursive: true })
// The compiler names files by their real paths. A directory spelled through a
// link (macOS's /tmp) is a different matter from the ones qualified here.
const directory = realpathSync(mkdtempSync(path.join(parent, 'hosted-')))
// Everything an output is packaged from: the projects and their built sites.
const sources = path.join(directory, 'sources')
const cli = path.join(repository, 'packages/typebook/dist/cli.js')
const writer = (project: string) => (file: string, value: unknown): void => {
  const target = path.join(project, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
}

const root = path.join(sources, 'project')
const write = writer(root)
write('.gitignore', 'node_modules/\n')
write('documentation/README.md', '# Nested install\n')
write('documentation/typebook.json', { name: 'Nested install', packageRoot: '../reader' })
write('documentation/typedoc.json', { tsconfig: '../reader/tsconfig.json', entryPoints: ['../reader/other.ts'] })
// A valid default configuration would answer a different API. The selected one must
// survive packaging, not merely produce a build manifest that names its input file.
const config = 'configs/hosted/docs.json'
write(config, { name: 'Selected hosted reader', packageRoot: '../../reader', typedoc: 'api.json', files: { include: ['LICENSE.private'] } })
write('configs/hosted/api.json', { tsconfig: '../../reader/tsconfig.json', entryPoints: ['../../reader/index.ts'], readme: '../../documentation/README.md' })
write('LICENSE.private', 'Selected license terms.\n')
write('LICENSE.bak', 'Unpublished backup.\n')
write('reader/package.json', { name: 'nested-library', version: '1.0.0', type: 'module' })
write('reader/tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [] }, files: ['index.ts', 'other.ts'] })
write('reader/other.ts', 'export type Other = { unexpected: number }\n')
write('reader/index.ts', "import type { Detail } from '@fixture/detail'\nexport type Result = { detail: Detail }\n")
write('reader/node_modules/@fixture/detail/package.json', { name: '@fixture/detail', version: '1.2.3', type: 'module', exports: { '.': { types: './types.d.ts' } } })
write('reader/node_modules/@fixture/detail/types.d.ts', 'export interface Detail { value: string }\n')
execFileSync('git', ['init', '-q', root])
const built = path.join(sources, 'site')
const output = path.join(sources, 'output')
for (const args of [['build', root, '--config', config, '--out', built, '--fixed-sources'], ['vercel-output', built, '--root', root, '--out', output]])
  execFileSync(process.execPath, [cli, ...args], { stdio: 'inherit' })

// A build that recovers on its retained reader must still publish context a new
// function process can use. Repair a declaration without changing its package
// version, after an API document was rendered. The ordinary packed-CLI build
// above remains the installed-package baseline; this deterministic edit uses
// the source builder so the mutation happens at a known publication boundary.
const { buildSite } = await import('../src/build.ts')
const { DocumentationSite } = await import('../src/site.ts')
const marker = 'reader/node_modules/.pnpm/lock.yaml'
write(marker, "lockfileVersion: '9.0'\n")
await delay(20)
const document = DocumentationSite.prototype.document
let repaired = false
let apiDocuments = 0
const readers = new Set<object>()
DocumentationSite.prototype.document = async function (this: InstanceType<typeof DocumentationSite>, ...args: Parameters<typeof document>) {
  const result = await document.apply(this, args)
  if (this.tree.root === root && args[0] === 'types/index.Result.html') {
    readers.add(this)
    apiDocuments++
    if (!repaired) {
      repaired = true
      write('reader/node_modules/@fixture/detail/types.d.ts', 'export interface Detail { value: number; repaired: true }\n')
      write(`${marker}.replacement`, "lockfileVersion: '9.0'\n")
      renameSync(path.join(root, `${marker}.replacement`), path.join(root, marker))
    }
  }
  return result
}
const recoveredSite = path.join(sources, 'recovered-site')
try {
  await buildSite({ root, out: recoveredSite, settingsFile: config, fixedSources: true })
} finally {
  DocumentationSite.prototype.document = document
}
assert.equal(repaired, true, 'the repair happened after the first API document')
assert.ok(apiDocuments > 1, 'the affected API document was rendered again')
assert.equal(readers.size, 1, 'recovery kept the reader that had already answered')
const recoveredOutput = path.join(sources, 'recovered-output')
execFileSync(process.execPath, [cli, 'vercel-output', recoveredSite, '--root', root, '--out', recoveredOutput], { stdio: 'inherit' })

// Packages installed as links, below the root. The compiler holds a linked
// package where the link leads, so only the importing file's place says which
// installation it came through. Three packages here are named `guidance`, in
// the layouts pnpm writes: a real directory at the root, a `link:` dependency
// on a sibling package, and a registry dependency kept in an example's store.
// Each importer must be answered from the one its own installation leads to.
const linked = path.join(sources, 'linked')
const put = writer(linked)
const link = (file: string, target: string): void => {
  mkdirSync(path.dirname(path.join(linked, file)), { recursive: true })
  symlinkSync(target, path.join(linked, file), 'dir')
}
const declared = { type: 'module', exports: { '.': { types: './index.d.ts' } } }
const guides = (result: string, parameters = ''): string => `export interface ${result}\nexport declare function guide(${parameters}): ${result.split(' ')[0]}\n`
const example = { compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [], noEmit: true, allowImportingTsExtensions: true }, include: ['**/*.ts'] }
put('.gitignore', 'node_modules/\n*.local\n')
put('package.json', { name: 'linked-installations', version: '1.0.0', type: 'module' })
put('tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [] }, files: ['index.ts'] })
put('documentation/README.md', '# Linked installations\n')
put('documentation/typebook.json', { name: 'Linked installations' })
put('documentation/typedoc.json', { tsconfig: '../tsconfig.json', entryPoints: ['../index.ts'], readme: 'README.md' })
// The root really uses its own `guidance`, so the function holds those
// declarations too: a host that lost its link would be answered from them.
put('index.ts', "import { guide } from 'guidance'\nexport const rooted = guide()\n")
put('node_modules/guidance/package.json', { name: 'guidance', version: '9.0.0', ...declared })
put('node_modules/guidance/index.d.ts', guides('RootGuidance { root: true }'))
// The host's installation holds nothing but links: to its sibling package and,
// as a workspace member does, to the repository it is in. The importing file is
// a directory below it. A guide is published beside each link's target.
put('examples/guidance/package.json', { name: 'guidance', version: '1.0.0', type: 'module', exports: { '.': './index.ts' } })
put('examples/guidance/index.ts', "export interface LinkedGuidance { runner: 'jest' | 'vitest' }\nexport function guide(runner: LinkedGuidance['runner']): LinkedGuidance {\n  return { runner }\n}\n")
put('examples/guidance/README.md', '# Guidance\n')
put('examples/guidance/notes.local', 'Ignored beside the linked package.\n')
put('README.md', '# Linked installations\n')
put('examples/host/package.json', { name: 'host', private: true, type: 'module', dependencies: { guidance: 'link:../guidance', 'linked-installations': 'link:../..' } })
put('examples/host/tsconfig.json', example)
put('examples/host/src/product.ts', "import { guide } from 'guidance'\nexport const product = guide('vitest')\n")
link('examples/host/node_modules/guidance', '../../guidance')
link('examples/host/node_modules/linked-installations', '../../..')
// Another example keeps two registry packages in its own store, and imports one.
const store = 'examples/store/node_modules/.pnpm'
put('examples/store/package.json', { name: 'store', private: true, type: 'module', dependencies: { guidance: '2.0.0', unused: '1.0.0' } })
put('examples/store/tsconfig.json', example)
put('examples/store/shelf.ts', "import { guide } from 'guidance'\nexport const shelf = guide()\n")
put(`${store}/guidance@2.0.0/node_modules/guidance/package.json`, { name: 'guidance', version: '2.0.0', ...declared })
put(`${store}/guidance@2.0.0/node_modules/guidance/index.d.ts`, guides('StoredGuidance { stored: true }'))
link('examples/store/node_modules/guidance', '.pnpm/guidance@2.0.0/node_modules/guidance')
put(`${store}/unused@1.0.0/node_modules/unused/package.json`, { name: 'unused', version: '1.0.0', ...declared })
put(`${store}/unused@1.0.0/node_modules/unused/index.d.ts`, 'export declare const unused: true\n')
link('examples/store/node_modules/unused', '.pnpm/unused@1.0.0/node_modules/unused')
// No program's imports resolve through this installation: only a README is beside it.
put('tools/README.md', '# Tools\n')
put('tools/node_modules/tool/package.json', { name: 'tool', version: '1.0.0', ...declared })
put('tools/node_modules/tool/index.d.ts', 'export declare const tool: true\n')
execFileSync('git', ['init', '-q', linked])
const linkedSite = path.join(sources, 'linked-site')
const linkedOutput = path.join(sources, 'linked-output')
// Without --root, as a consumer packages: the site's manifest records its project.
for (const args of [['build', linked, '--out', linkedSite, '--fixed-sources'], ['vercel-output', linkedSite, '--out', linkedOutput]])
  execFileSync(process.execPath, [cli, ...args], { stdio: 'inherit' })

// Isolated pnpm layout at the repository root: unscoped root link, scoped root
// link, transitive `.pnpm/` sibling link, public-hoisted `.pnpm/node_modules/`
// link, and an unused root link that must stay out of the packaged function.
const isolatedRoot = path.join(sources, 'isolated-root')
const putIso = writer(isolatedRoot)
const linkIso = (file: string, target: string): void => {
  mkdirSync(path.dirname(path.join(isolatedRoot, file)), { recursive: true })
  symlinkSync(target, path.join(isolatedRoot, file), 'dir')
}
const isoStore = 'node_modules/.pnpm'
putIso('.gitignore', 'node_modules/\n')
putIso('package.json', { name: 'isolated-root', version: '1.0.0', type: 'module', dependencies: { 'root-pkg': '1.0.0', '@scope/leaf': '1.0.0', unused: '1.0.0' } })
putIso('tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [] }, files: ['index.ts'] })
putIso('documentation/README.md', '# Isolated root\n')
putIso('documentation/typebook.json', { name: 'Isolated root' })
putIso('documentation/typedoc.json', { tsconfig: '../tsconfig.json', entryPoints: ['../index.ts'], readme: 'README.md' })
putIso('index.ts', "import type { RootPkg } from 'root-pkg'\nimport type { Leaf } from '@scope/leaf'\nexport type IsolatedResult = { pkg: RootPkg; leaf: Leaf }\n")
putIso(`${isoStore}/root-pkg@1.0.0/node_modules/root-pkg/package.json`, { name: 'root-pkg', version: '1.0.0', ...declared })
putIso(`${isoStore}/root-pkg@1.0.0/node_modules/root-pkg/index.d.ts`, "import type { Leaf } from '@scope/leaf'\nexport interface RootPkg { leaf: Leaf }\n")
linkIso(`${isoStore}/root-pkg@1.0.0/node_modules/@scope/leaf`, '../../../@scope+leaf@1.0.0/node_modules/@scope/leaf')
linkIso('node_modules/root-pkg', '.pnpm/root-pkg@1.0.0/node_modules/root-pkg')
putIso(`${isoStore}/@scope+leaf@1.0.0/node_modules/@scope/leaf/package.json`, { name: '@scope/leaf', version: '1.0.0', ...declared })
putIso(`${isoStore}/@scope+leaf@1.0.0/node_modules/@scope/leaf/index.d.ts`, "import type { Hoisted } from '@scope/hoisted'\nexport interface Leaf { hoisted: Hoisted }\n")
linkIso('node_modules/@scope/leaf', '../.pnpm/@scope+leaf@1.0.0/node_modules/@scope/leaf')
putIso(`${isoStore}/@scope+hoisted@1.0.0/node_modules/@scope/hoisted/package.json`, { name: '@scope/hoisted', version: '1.0.0', ...declared })
putIso(`${isoStore}/@scope+hoisted@1.0.0/node_modules/@scope/hoisted/index.d.ts`, 'export interface Hoisted { isolated: true }\n')
linkIso(`${isoStore}/node_modules/@scope/hoisted`, '../../@scope+hoisted@1.0.0/node_modules/@scope/hoisted')
putIso(`${isoStore}/unused@1.0.0/node_modules/unused/package.json`, { name: 'unused', version: '1.0.0', ...declared })
putIso(`${isoStore}/unused@1.0.0/node_modules/unused/index.d.ts`, 'export declare const unused: true\n')
linkIso('node_modules/unused', '.pnpm/unused@1.0.0/node_modules/unused')
execFileSync('git', ['init', '-q', isolatedRoot])
const isolatedSite = path.join(sources, 'isolated-site')
const isolatedOutput = path.join(sources, 'isolated-output')
for (const args of [['build', isolatedRoot, '--out', isolatedSite, '--fixed-sources'], ['vercel-output', isolatedSite, '--out', isolatedOutput]])
  execFileSync(process.execPath, [cli, ...args], { stdio: 'inherit' })

// Projects whose programs reach a package of their own through a link (`qualify-hosted-links.ts`).
const linkedProjects = await packageLinkedProjects({ cli, sources })
// This repository, whose installation holds the compiler that reads it.
const readerProject = packageReaderProject({ cli, sources, repository })

// A deployment has its output and nothing else. Move each output, then move
// everything it was packaged from out of the way: an answer that reached back
// into a project or a built site, by any path, would now fail.
const deployed = (name: string): string => path.join(directory, 'deployed', name)
mkdirSync(path.join(directory, 'deployed'))
for (const [from, name] of [
  [output, 'selected'],
  [recoveredOutput, 'recovered'],
  [linkedOutput, 'linked'],
  [isolatedOutput, 'isolated'],
  ...Object.entries({ ...linkedProjects.outputs, ...readerProject }).map(([name, from]) => [from, name] as const),
])
  renameSync(from, deployed(name))
renameSync(sources, path.join(directory, 'withheld'))

qualifyExpansion(deployed('selected'), 'value: string')
qualifyExpansion(deployed('recovered'), 'value: number')
qualifyLinkedInstallations(deployed('linked'))
qualifyIsolatedRoot(deployed('isolated'))
qualifyLinkedProjects({ deployed, ask, preload: path.join(directory, 'withheld', path.basename(linkedProjects.preload)), preserved: linkedProjects.preserved, directory })
qualifyReaderProject({ deployed, ask, repository })
console.log(`Qualified hosted nested install, selected configuration, recovered build, linked installations, isolated root install, linked packages and this repository, each from a moved output, at ${directory}`)

function qualifyExpansion(hostedOutput: string, expected: string): void {
  const func = path.join(hostedOutput, 'functions/_reader/query.func')
  const manifest = JSON.parse(readFileSync(path.join(func, 'typebook-build.json'), 'utf8')) as {
    readonly settings: { readonly settingsFile?: string }
    readonly files: Readonly<Record<string, unknown>>
  }
  assert.equal(manifest.settings.settingsFile, config)
  assert.ok('files/LICENSE.private.html' in manifest.files)
  assert.equal('files/LICENSE.bak.html' in manifest.files, false)
  const route = Object.keys(manifest.files).find((file) => file.startsWith('types/') && file.endsWith('.html'))
  assert.ok(route, 'the fixture publishes its Result type')
  const html = readFileSync(path.join(hostedOutput, 'static', route), 'utf8')
  const context = readerContext(html)
  const declaration = /data-declaration="([^"]+)"/.exec(html)?.[1]
  assert.equal(declaration, 'index.Result', 'the selected API, not the default configuration’s Other type')
  // Rebuilding the handler's inputs here would bypass the very configuration
  // propagation this qualification checks.
  const [reply] = ask(hostedOutput, [`/_reader/expansion?${new URLSearchParams({ declaration, inspection: context.inspection, level: '2' })}`])
  assert.ok(reply)
  const { status, answer } = reply
  assert.equal(status, 200, JSON.stringify(answer))
  assert.equal(answer.status, 'current')
  assert.match((answer.views ?? []).map((view) => view.text).join(' '), new RegExp(expected))
  console.log('The packaged handler expanded the selected API with its nested dependency.')
}

function qualifyLinkedInstallations(hostedOutput: string): void {
  const func = path.join(hostedOutput, 'functions/_reader/query.func')
  const host = 'examples/host/src/product.ts'
  const questions = [
    [inspection(hostedOutput, host, 'guide'), /^function guide\(runner: LinkedGuidance\['runner'\]\): LinkedGuidance$/, 'the host is answered from the sibling package its own installation links'],
    [inspection(hostedOutput, host, 'guide', 1), /runner: 'jest' \| 'vitest'/, "and expands that package's type"],
    [inspection(hostedOutput, 'index.ts', 'guide'), /^function guide\(\): RootGuidance$/, 'the root is answered from its own package of the same name'],
    [inspection(hostedOutput, 'examples/store/shelf.ts', 'guide'), /^function guide\(\): StoredGuidance$/, "another example is answered from its own installation's store"],
  ] as const
  // What an alias holds is the compiler's to read, and no page's to ask about.
  const installed = new URLSearchParams(questions[0][0].slice(questions[0][0].indexOf('?')))
  installed.set('file', 'examples/host/node_modules/guidance/index.ts')
  const answers = ask(hostedOutput, [...questions.map(([request]) => request), `/_reader/inspection?${installed}`])
  for (const [index, [, expected, message]] of questions.entries()) {
    const reply = answers[index]!
    const { status, answer } = reply
    assert.equal(status, 200, `${message}: ${JSON.stringify(answer)}`)
    assert.equal(answer.status, 'current')
    assert.match(answer.view?.text ?? '', expected, message)
  }
  assert.deepEqual(answers.at(-1), { status: 404, answer: { status: 'missing' } }, 'an installed file is not offered for inspection')

  // Those answers came from these files and links, and no others of the installations.
  const inventory = JSON.parse(readFileSync(path.join(func, 'inputs.json'), 'utf8')) as {
    readonly files: Readonly<Record<string, string>>
    readonly links: Readonly<Record<string, string>>
  }
  const packaged = Object.keys(inventory.files)
  const under = (prefix: string) => packaged.filter((file) => file.startsWith(`project/${prefix}/`)).map((file) => file.slice(`project/${prefix}/`.length)).sort()
  // Each name a program reached a package through is held as the link it is: to the sibling package, to the
  // repository the host is a member of, and to the store's copy of the package the other example imports.
  assert.deepEqual(inventory.links, {
    'project/examples/host/node_modules/guidance': '../../guidance',
    'project/examples/host/node_modules/linked-installations': '../../..',
    'project/examples/store/node_modules/guidance': '.pnpm/guidance@2.0.0/node_modules/guidance',
  })
  // So each package is held once, where it is: the sibling beside its guide, without what Git ignores there.
  assert.deepEqual(under('examples/guidance'), ['README.md', 'index.ts', 'package.json'], 'the linked package stays where it was written, without what Git ignores beside it')
  assert.deepEqual(under('examples/host'), ['package.json', 'src/product.ts', 'tsconfig.json'], "and nothing of it, or of the repository, is repeated in the host's installation")
  assert.deepEqual(under('node_modules'), ['guidance/index.d.ts', 'guidance/package.json'], 'the root keeps its own package of that name')
  // The example imports one of the two packages its store holds. The function holds that package's manifest,
  // which says where the import leads, and its declarations. Nothing asks for the other package: neither its
  // manifest nor its declarations are the function's, under the store's name for it or the installation's.
  assert.deepEqual(under('examples/store/node_modules'), [
    '.pnpm/guidance@2.0.0/node_modules/guidance/index.d.ts',
    '.pnpm/guidance@2.0.0/node_modules/guidance/package.json',
  ])
  assert.deepEqual(under('tools'), ['README.md'], 'an installation no program resolves through is not packaged')
  // None of this became a page.
  const manifest = JSON.parse(readFileSync(path.join(func, 'typebook-build.json'), 'utf8')) as {
    readonly files: Readonly<Record<string, unknown>>
    readonly sources: { readonly published: readonly string[] }
  }
  assert.deepEqual([...Object.keys(manifest.files), ...manifest.sources.published].filter((file) => file.split('/').includes('node_modules')), [])
  assert.ok('files/examples/guidance/index.ts.html' in manifest.files, 'the linked package keeps its own page')
  console.log('The packaged handler inspected each importer through its own installation.')
}

function qualifyIsolatedRoot(hostedOutput: string): void {
  const func = path.join(hostedOutput, 'functions/_reader/query.func')
  const html = readFileSync(path.join(hostedOutput, 'static/types/index.IsolatedResult.html'), 'utf8')
  const context = readerContext(html)
  const declaration = /data-declaration="([^"]+)"/.exec(html)?.[1]
  assert.equal(declaration, 'index.IsolatedResult')
  const [expansion, inspected] = ask(hostedOutput, [
    `/_reader/expansion?${new URLSearchParams({ declaration, inspection: context.inspection, level: '3' })}`,
    inspection(hostedOutput, 'index.ts', 'RootPkg', 3),
  ])
  assert.equal(expansion?.status, 200, JSON.stringify(expansion?.answer))
  assert.equal(expansion?.answer.status, 'current')
  assert.match((expansion?.answer.views ?? []).map((view) => view.text).join(' '), /isolated: true/)
  assert.equal(inspected?.status, 200, JSON.stringify(inspected?.answer))
  assert.equal(inspected?.answer.status, 'current')
  assert.match(inspected?.answer.view?.text ?? '', /isolated: true/)

  const inventory = JSON.parse(readFileSync(path.join(func, 'inputs.json'), 'utf8')) as {
    readonly files: Readonly<Record<string, string>>
    readonly links: Readonly<Record<string, string>>
  }
  assert.deepEqual(inventory.links, {
    'project/node_modules/.pnpm/node_modules/@scope/hoisted': '../../@scope+hoisted@1.0.0/node_modules/@scope/hoisted',
    'project/node_modules/.pnpm/root-pkg@1.0.0/node_modules/@scope/leaf': '../../../@scope+leaf@1.0.0/node_modules/@scope/leaf',
    'project/node_modules/@scope/leaf': '../.pnpm/@scope+leaf@1.0.0/node_modules/@scope/leaf',
    'project/node_modules/root-pkg': '.pnpm/root-pkg@1.0.0/node_modules/root-pkg',
  })
  assert.equal(
    Object.keys(inventory.files).some((file) => file.includes('unused')),
    false,
    'unused root .pnpm package is excluded from packaged files',
  )
  console.log('The packaged handler expanded and inspected an isolated root pnpm installation.')
}

/** What a static page's questions to the function carry. */
function readerContext(html: string): { readonly page: string; readonly visible: string; readonly inspection: string } {
  const match = /<meta name="reader-context" content="([^"]+)"/.exec(html)
  assert.ok(match?.[1])
  return JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as {
    readonly page: string
    readonly visible: string
    readonly inspection: string
  }
}

/** The question a source page asks about the first `name` in `file`, where the page offers it. */
function inspection(hostedOutput: string, file: string, name: string, level = 0): string {
  const html = readFileSync(path.join(hostedOutput, 'static', `files/${file}.html`), 'utf8')
  const { page, visible } = readerContext(html)
  const at = readFileSync(path.join(hostedOutput, 'functions/_reader/query.func/project', file), 'utf8').indexOf(name)
  assert.ok(at >= 0 && html.includes(`data-at="${at}"`), `${file} offers ${name} for inspection`)
  return `/_reader/inspection?${new URLSearchParams({ page, visible, file, at: String(at), level: String(level) })}`
}

/**
 * Runs the bundled handler as a fresh function process, started somewhere
 * unrelated to the output, and returns its answer to each request.
 */
function ask(hostedOutput: string, requests: readonly string[], env: NodeJS.ProcessEnv = {}): HandlerResponse[] {
  const handler = pathToFileURL(path.join(hostedOutput, 'functions/_reader/query.func/handler.mjs')).href
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'reader-function-'))
  try {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { writeSync } from 'node:fs';
      import http from 'node:http';
      const { default: handler } = await import(process.argv[1]);
      const server = http.createServer(handler);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const answers = [];
      try {
        for (const request of JSON.parse(process.argv[2])) {
          const response = await fetch('http://127.0.0.1:' + server.address().port + request);
          answers.push({ status: response.status, answer: await response.json() });
        }
      } catch (error) {
        console.error(error);
        process.exit(1);
      }
      writeSync(3, JSON.stringify(answers));
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      // End this function instance. Its compiler observes the closed parent pipes.
      process.exit(0);
    `, handler, JSON.stringify(requests)], { cwd: elsewhere, env: { ...process.env, ...env }, stdio: ['ignore', 'inherit', 'inherit', 'pipe'], timeout: 60_000 })
    assert.equal(child.status, 0, `the function process ended with ${String(child.status ?? child.signal)}`)
    const fd3 = child.output[3]
    assert.ok(Buffer.isBuffer(fd3))
    return JSON.parse(fd3.toString('utf8')) as HandlerResponse[]
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
}
