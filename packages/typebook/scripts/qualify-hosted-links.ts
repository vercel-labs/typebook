// Packages reached through links, as a deployment holds them. A package
// installed as a link is held where the link leads, and its own imports
// resolve from there; the function has to find it the same way, from inputs
// the build saw, and compute a type nobody asked the build for.
//
// `packageLinkedProjects` builds and packages each project while its sources
// are there; `qualifyLinkedProjects` asks the moved outputs once they are not.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSite } from '../src/build.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { hoverLengths } from '../src/hover-budget.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

export interface HandlerAnswer {
  readonly status: string
  readonly views?: readonly { readonly text: string }[]
  readonly view?: { readonly text: string }
  readonly definition?: string
}

export interface HandlerResponse {
  readonly status: number
  readonly answer: HandlerAnswer
}

export type AskFn = (hostedOutput: string, requests: readonly string[], env?: NodeJS.ProcessEnv) => HandlerResponse[]

const func = (output: string): string => path.join(output, 'functions/_reader/query.func')
const consumer = 'reader/index.ts'
const linked = 'reader/node_modules/@fixture/detail'
const detail = "import type { Shape } from 'shape'\nexport interface Detail { shape: Shape }\n"
const privateDetail = 'export interface Detail { unreleased: true }\n'
const editedPrivateDetail = 'export interface Detail { changedAfterDiscard: true }\n'
const manifestOf = (name: string, version: string, entry: unknown) => ({ name, version, type: 'module', exports: { '.': entry } })

interface WriteProjectOptions {
  readonly source?: string
  readonly options?: Readonly<Record<string, unknown>>
  readonly target?: string
  readonly index?: string
  readonly extra?: (helpers: {
    readonly write: (file: string, value: unknown) => void
    readonly link: (place: string, to: string) => void
    readonly shape: (directory: string, major: number) => void
  }) => void
}

/**
 * A consumer that imports a sibling package through a link. The sibling and
 * the consumer each import `shape`, and each finds its own: the repository's,
 * major 2, and the one in the consumer's installation, major 1. Both are
 * valid, so a sibling read from anywhere but its own place is answered
 * wrongly and without complaint.
 */
function writeProject(
  root: string,
  { source = detail, options = {}, target = 'packages/detail', index, extra = () => {} }: WriteProjectOptions = {},
) {
  const write = (file: string, value: unknown): void => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const link = (place: string, to: string): void => {
    mkdirSync(path.dirname(path.join(root, place)), { recursive: true })
    rmSync(path.join(root, place), { recursive: true, force: true })
    symlinkSync(path.relative(path.dirname(path.join(root, place)), path.join(root, to)), path.join(root, place), 'dir')
  }
  const shape = (directory: string, major: number): void => {
    write(`${directory}/package.json`, manifestOf('shape', `${major}.0.0`, { types: './index.d.ts' }))
    write(`${directory}/index.d.ts`, `export interface Shape { major: ${major} }\n`)
  }
  write('.gitignore', 'node_modules/\nvendor/\n')
  write('documentation/README.md', '# Linked packages\n')
  write('documentation/typebook.json', { name: 'Linked packages', packageRoot: '../reader' })
  write('documentation/typedoc.json', { tsconfig: '../reader/tsconfig.json', entryPoints: ['../reader/index.ts'], readme: 'README.md' })
  write('reader/package.json', { name: 'consumer', version: '1.0.0', type: 'module' })
  write('reader/tsconfig.json', { compilerOptions: { strict: true, module: 'NodeNext', target: 'ES2024', types: [], allowImportingTsExtensions: true, noEmit: true, ...options }, files: ['index.ts'] })
  write(consumer, index ?? "import type { Detail } from '@fixture/detail'\nimport type { Shape } from 'shape'\nexport type Result = { detail: Detail; own: Shape }\n")
  shape('reader/node_modules/shape', 1)
  shape('node_modules/shape', 2)
  // A twin of the sibling: the same bytes in another place, which nothing imports.
  for (const sibling of ['detail', 'twin']) {
    write(`packages/${sibling}/package.json`, manifestOf('@fixture/detail', '1.2.3', './types.ts'))
    write(`packages/${sibling}/types.ts`, sibling === 'detail' ? source : detail)
  }
  extra({ write, link, shape })
  link(linked, target)
  execFileSync('git', ['init', '-q', root])
  return { link }
}

/** Each project, with what its authors would expect a reader to say of it. */
const projects: Readonly<Record<string, WriteProjectOptions>> = {
  // The consumer's type, unfolded further than any page shows it.
  demand: {},
  // The same project after an edit to the sibling's source. Its package version is the same.
  edited: { source: "import type { Shape } from 'shape'\nexport interface Detail { shape: Shape; edited: true }\n" },
  // The sibling is one Git ignores. A published package of its name, file and declaration is beside it.
  private: {
    target: 'vendor/detail',
    extra: ({ write }) => {
      write('vendor/detail/package.json', manifestOf('@fixture/detail', '1.2.3', './src/types.ts'))
      write('vendor/detail/src/types.ts', privateDetail)
    },
  },
  // One class reached by its own path and through two names that are links.
  names: {
    source: 'export class Token { private brand = 1 }\n',
    index: [
      "import type { Token } from '@fixture/detail'",
      "import type { Token as Direct } from '../packages/detail/types.ts'",
      "import type { Token as Second } from 'second-name'",
      "export type SameAsDirect = Token extends Direct ? 'same' : 'different'",
      "export type SameAsSecond = Token extends Second ? 'same' : 'different'",
      '',
    ].join('\n'),
    extra: ({ link }) => link('reader/node_modules/second-name', 'packages/detail'),
  },
  // The consumer's own configuration keeps the names of links: the compiler then holds the sibling under
  // its name in the consumer's installation, and the sibling's imports resolve from there.
  preserved: { options: { preserveSymlinks: true } },
}

/**
 * Starts a compiler's language server so that every message it is sent is
 * kept, in order: what a reader asked the compiler, as it asked.
 */
const transcribing = `
import childProcess from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const spawn = childProcess.spawn
childProcess.spawn = function (command, args, ...rest) {
  const child = spawn.call(this, command, args, ...rest)
  if (Array.isArray(args) && args.includes('--lsp')) {
    const write = child.stdin.write
    child.stdin.write = function (chunk, ...more) {
      appendFileSync(process.env.READER_COMPILER_TRANSCRIPT, chunk)
      return write.call(this, chunk, ...more)
    }
  }
  return child
}
syncBuiltinESMExports()
`

interface RecordedDisplay {
  readonly file: string
  readonly line: number
  readonly verbosity: number
  readonly complete: boolean
}

/**
 * The displays a compiler was asked for, from a transcript of its language
 * server's input: each hover a reader asked at a verbosity, with the file, the
 * line and the hover length in effect, which is how a complete display is
 * asked for. The reader's own request that brings the server up to date names
 * no verbosity and asks for no display.
 */
function displaysAsked(transcript: string, root: string): RecordedDisplay[] {
  const displays: RecordedDisplay[] = []
  if (!existsSync(transcript)) return displays
  const bytes = readFileSync(transcript)
  let length: number = hoverLengths.compact
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf('\r\n\r\n', at)
    const sizeMatch = /Content-Length: (\d+)/.exec(bytes.subarray(at, end).toString())
    const size = Number(sizeMatch![1])
    const message = JSON.parse(bytes.subarray(end + 4, end + 4 + size).toString()) as {
      readonly method?: string
      readonly params?: {
        readonly settings?: { readonly 'js/ts'?: { readonly maximumHoverLength?: number } }
        readonly verbosityLevel?: number
        readonly textDocument?: { readonly uri: string }
        readonly position?: { readonly line: number }
      }
      readonly result?: readonly { readonly maximumHoverLength?: number }[]
    }
    at = end + 4 + size
    // The setting arrives when the server asks for it, and when the reader changes it.
    const settings =
      message.method === 'workspace/didChangeConfiguration'
        ? message.params?.settings?.['js/ts']
        : Array.isArray(message.result)
          ? message.result.find((item) => item?.maximumHoverLength)
          : undefined
    if (settings?.maximumHoverLength) length = settings.maximumHoverLength
    if (message.method !== 'textDocument/hover' || message.params?.verbosityLevel === undefined) continue
    const file = path.relative(root, new URL(message.params.textDocument!.uri).pathname)
    displays.push({ file, line: message.params.position!.line + 1, verbosity: message.params.verbosityLevel, complete: length === hoverLengths.complete })
  }
  return displays
}

/**
 * Builds and packages each project, with its sources there. Returns the
 * outputs to move away, and what was learned while they were made.
 */
export async function packageLinkedProjects({ cli, sources }: { readonly cli: string; readonly sources: string }) {
  const preload = path.join(sources, 'transcribe-compiler.mjs')
  writeFileSync(preload, transcribing)
  const run = (args: readonly string[], transcript?: string) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...(transcript ? { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, READER_COMPILER_TRANSCRIPT: transcript } : {}) },
    })
  const succeed = (args: readonly string[], transcript?: string) => {
    const child = run(args, transcript)
    assert.equal(child.status, 0, `${args.join(' ')}\n${child.stdout}${child.stderr}`)
    process.stdout.write(child.stdout)
  }
  const outputs: Record<string, string> = {}
  const built: Record<string, { readonly build: RecordedDisplay[]; readonly package: RecordedDisplay[] }> = {}
  let preserved = ''
  for (const [name, options] of Object.entries(projects)) {
    const root = path.join(sources, `links-${name}`)
    const site = path.join(sources, `links-${name}-site`)
    const output = path.join(sources, `links-${name}-output`)
    const { link } = writeProject(root, options)
    const transcripts = { build: path.join(sources, `links-${name}-build.lsp`), package: path.join(sources, `links-${name}-package.lsp`) }
    succeed(['build', root, '--out', site, '--fixed-sources'], transcripts.build)
    if (name === 'demand') {
      // Between the build and packaging, the link leads to the twin: the same bytes, and another package.
      link(linked, 'packages/twin')
      const refused = run(['vercel-output', site, '--out', output])
      assert.notEqual(refused.status, 0, 'a link that leads elsewhere than the build saw is not packaged')
      assert.match(refused.stderr, new RegExp(`The sources changed since .* was built: the package link ${linked}`))
      assert.equal(existsSync(output), false)
      link(linked, 'packages/detail')
    }
    succeed(['vercel-output', site, '--out', output], transcripts.package)
    if (name === 'preserved') {
      // What this project's own options make of it is the compiler's to say: a reader of the project, where it
      // is, unfolds the type. (No such reader is opened on the project whose unfolded type is asked for first
      // of the function.)
      const reader = new DocumentationSite(new SourceTree(root), await CodeHighlighter.create())
      try {
        preserved = (await reader.expansion('index.Result', 2))!.views.at(-1)!.text
      } finally {
        await reader.close()
      }
    }
    outputs[`links-${name}`] = output
    built[name] = { build: displaysAsked(transcripts.build, root), package: displaysAsked(transcripts.package, root) }
  }

  // A build that ends without the import it began with. Once the consumer's page has been rendered, an edit
  // takes the private linked package out of the consumer; the build writes the site again, from the reader it has.
  const retried = path.join(sources, 'links-retried')
  writeProject(retried, projects['private'])
  const document = DocumentationSite.prototype.document
  let edited = false
  DocumentationSite.prototype.document = async function (this: InstanceType<typeof DocumentationSite>, ...args: Parameters<typeof document>) {
    const result = await document.apply(this, args)
    if (!edited && this.tree.root === retried && args[0] === 'types/index.Result.html') {
      edited = true
      writeFileSync(path.join(retried, consumer), "import type { Shape } from 'shape'\nexport type Result = { own: Shape }\n")
    }
    return result
  }
  try {
    const { attempts, manifest } = await buildSite({ root: retried, out: `${retried}-site`, fixedSources: true })
    assert.deepEqual([edited, attempts], [true, 2], 'the site written with the import was not published')
    assert.deepEqual(Object.keys(manifest.sources.files).filter((file) => file.startsWith('vendor/')), [], 'the discarded private inputs are not requirements of the published site')
  } finally {
    DocumentationSite.prototype.document = document
  }
  // The discarded source is still on disk, then edited, then removed. None of
  // those states should affect packaging of the site that no longer uses it.
  const discarded = path.join(retried, 'vendor/detail/src/types.ts')
  const retriedOutput = `${retried}-output`
  for (const state of ['unchanged', 'edited', 'deleted']) {
    if (state === 'edited') writeFileSync(discarded, editedPrivateDetail)
    if (state === 'deleted') rmSync(discarded)
    succeed(['vercel-output', `${retried}-site`, '--out', retriedOutput])
    const packaged = held(path.join(func(retriedOutput), 'project'))
    assert.deepEqual(packaged.files.filter((file) => file.startsWith('vendor/')), [], `the ${state} private source directory is not copied into the function`)
    assertDiscardedSourceAbsent(func(retriedOutput))
    assert.deepEqual(packaged.links, {}, 'the published site stands on no package link')
  }
  outputs['links-retried'] = retriedOutput

  // What the build and packaging asked the compiler for, read from what they sent it.
  const { build, package: packaging } = built['demand']!
  writeFileSync(path.join(sources, 'links-demand-displays.json'), `${JSON.stringify(built['demand'], null, 2)}\n`)
  assert.ok(build.length > 0, 'the build asked the compiler for the displays its pages show')
  assert.deepEqual(build.filter((display) => display.complete), [], 'the build asked for no complete display: no page shows an unfolded type')
  assert.deepEqual([...new Set(build.map((display) => display.file))], [consumer], "and for none in the linked package or in either `shape`")
  assert.deepEqual(packaging, [], 'packaging asked the compiler for no display at all')
  console.log(`The build asked for ${build.length} compact displays in ${consumer} (verbosity ${[...new Set(build.map((display) => display.verbosity))].sort().join(', ')}) and no complete one; packaging asked for none.`)
  return { outputs, preload, preserved }
}

/** What a static page's questions to the function carry. */
function readerContext(output: string, route: string) {
  const html = readFileSync(path.join(output, 'static', route), 'utf8')
  const match = /<meta name="reader-context" content="([^"]+)"/.exec(html)
  assert.ok(match?.[1])
  const parsed = JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as {
    readonly page: string
    readonly visible: string
    readonly inspection: string
  }
  return { ...parsed, html }
}

/** The question a declaration's page asks to unfold it to `level`. */
function expansion(output: string, declaration: string, level: number, from = output): string {
  const { inspection } = readerContext(from, `types/${declaration}.html`)
  return `/_reader/expansion?${new URLSearchParams({ declaration, inspection, level: String(level) })}`
}

/** The question the consumer's source page asks about the first `name` in it, at `level`. */
function inspection(output: string, name: string, level: number): string {
  const { page, visible, html } = readerContext(output, `files/${consumer}.html`)
  const at = readFileSync(path.join(func(output), 'project', consumer), 'utf8').indexOf(name)
  assert.ok(at >= 0 && html.includes(`data-at="${at}"`), `${consumer} offers ${name} for inspection`)
  return `/_reader/inspection?${new URLSearchParams({ page, visible, file: consumer, at: String(at), level: String(level) })}`
}

/** A copy under an installation alias must not evade a source-path check. */
function assertDiscardedSourceAbsent(directory: string): void {
  for (const file of held(directory).files) {
    const bytes = readFileSync(path.join(directory, file))
    for (const marker of ['unreleased: true', 'changedAfterDiscard: true'])
      assert.equal(bytes.includes(marker), false, `discarded source bytes were copied into ${file}`)
  }
}

/** Every file and link of a directory, from it; a link is an entry, and is never entered. */
function held(directory: string): { readonly files: string[]; readonly links: Record<string, string> } {
  const files: string[] = []
  const links: Record<string, string> = {}
  for (const pending = ['']; pending.length; ) {
    const current = pending.pop()!
    for (const entry of readdirSync(path.join(directory, current), { withFileTypes: true })) {
      const file = current ? `${current}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) links[file] = readlinkSync(path.join(directory, file))
      else if (entry.isDirectory()) pending.push(file)
      else files.push(file)
    }
  }
  return { files: files.sort(), links }
}

/**
 * Asks each moved output, from a function process that starts with nothing
 * but the output. `ask(output, requests, env)` runs the bundled handler and
 * gives its answer to each request.
 */
export function qualifyLinkedProjects({
  deployed,
  ask,
  preload,
  preserved,
  directory,
}: {
  readonly deployed: (name: string) => string
  readonly ask: AskFn
  readonly preload: string
  readonly preserved: string
  readonly directory: string
}) {
  const demand = deployed('links-demand')
  const project = path.join(func(demand), 'project')
  const inventory = () =>
    JSON.parse(readFileSync(path.join(func(demand), 'inputs.json'), 'utf8')) as {
      readonly files: Record<string, string>
      readonly links: Record<string, string>
    }

  // The function holds the link as a link, and the sibling once, where it is.
  assert.deepEqual(held(project).links, { [linked]: '../../../packages/detail' })
  assert.deepEqual(inventory().links, { [`project/${linked}`]: '../../../packages/detail' })
  assert.ok(held(project).files.includes('packages/detail/types.ts') && held(project).files.includes('node_modules/shape/index.d.ts'))
  // What it holds of the answer is its sources. The display itself is in no page and in nothing the build wrote.
  const unfolded = 'type Result = {\n  detail: {\n    shape: {\n      major: 2\n    }\n  }\n  own: {\n    major: 1\n  }\n}'
  const written = [...held(path.join(demand, 'static')).files.map((file) => path.join(demand, 'static', file)), path.join(func(demand), 'typebook-build.json')]
  for (const file of written.filter((file) => /\.(html|json)$/.test(file) || !path.extname(file)))
    assert.equal(readFileSync(file, 'utf8').replace(/<[^>]+>/g, '').replace(/\s+/g, '').includes('shape:{major:2}'), false, `${file} holds no unfolded display`)

  /**
   * What the consumer's authors expect: its type unfolded, with the sibling's
   * `shape` the one the sibling finds and the consumer's own the one it
   * finds; and `Detail` leading to the line the sibling declares it on.
   */
  const asAuthored = ([unfold, declared]: readonly HandlerResponse[]) => {
    assert.ok(unfold && declared)
    assert.deepEqual({ http: unfold.status, status: unfold.answer.status }, { http: 200, status: 'current' }, JSON.stringify(unfold.answer))
    assert.equal(unfold.answer.views?.at(-1)?.text, unfolded)
    assert.deepEqual({ http: declared.status, status: declared.answer.status }, { http: 200, status: 'current' })
    assert.equal(declared.answer.view?.text, 'interface Detail {\n  shape: {\n    major: 2\n  }\n}')
    assert.equal(declared.answer.definition, 'files/packages/detail/types.ts.html#L2')
  }
  const questions = [expansion(demand, 'index.Result', 2), inspection(demand, 'Detail', 2)]

  // The first thing this function's compiler is ever asked: a type unfolded further than the build asked for.
  const transcript = path.join(directory, 'links-demand-function.lsp')
  const first = ask(demand, questions, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, READER_COMPILER_TRANSCRIPT: transcript })
  asAuthored(first)
  const displays = displaysAsked(transcript, project)
  writeFileSync(path.join(directory, 'links-demand-function-displays.json'), `${JSON.stringify(displays, null, 2)}\n`)
  assert.ok(displays.some((display) => display.complete && display.file === consumer), 'the complete display was computed in the function, when it was asked for')
  console.log(`The packaged handler unfolded a type the build never asked for, through the linked package's own dependency (${displays.length} displays, ${displays.filter((display) => display.complete).length} complete, all asked in the function).`)

  // Controls. Each changes what the function holds, in a copy of its project, and says so in its
  // inventory, as a packager that wrote it that way would: the answers are then what is asked about.
  const pristine = path.join(directory, 'links-demand-pristine')
  const kept = ['inputs.json', 'typebook-build.json']
  cpSync(project, path.join(pristine, 'project'), { recursive: true, verbatimSymlinks: true })
  for (const file of kept) cpSync(path.join(func(demand), file), path.join(pristine, file))
  const restore = () => {
    for (const dir of [project, `${project}-elsewhere`]) rmSync(dir, { recursive: true, force: true })
    cpSync(path.join(pristine, 'project'), project, { recursive: true, verbatimSymlinks: true })
    for (const file of kept) cpSync(path.join(pristine, file), path.join(func(demand), file))
  }
  const describe = () => {
    const { files, links } = held(project)
    const sha256 = (file: string) => createHash('sha256').update(readFileSync(path.join(func(demand), file))).digest('hex')
    const beside = Object.keys(inventory().files).filter((file) => !file.startsWith('project/'))
    const described = { format: 2, files: Object.fromEntries([...beside, ...files.map((file) => `project/${file}`)].sort().map((file) => [file, sha256(file)])), links: Object.fromEntries(Object.entries(links).map(([file, target]) => [`project/${file}`, target])) }
    writeFileSync(path.join(func(demand), 'inputs.json'), `${JSON.stringify(described, null, 2)}\n`)
  }
  // A build that recorded no link, as one made before links were inputs: its manifest says nothing of them.
  const unrecorded = () => {
    const file = path.join(func(demand), 'typebook-build.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { sources: { links?: unknown } }
    delete manifest.sources.links
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  const copies = () => {
    rmSync(path.join(project, linked))
    cpSync(path.join(project, 'packages/detail'), path.join(project, linked), { recursive: true })
  }
  const control = (name: string, change: () => void, expected: (answers: HandlerResponse[]) => void) => {
    try {
      change()
      const answers = ask(demand, questions)
      expected(answers)
      console.log(`Control, ${name}: ${answers.map(({ status, answer }) => `${status} ${answer.status}${answer.view ? ` ${JSON.stringify(answer.view.text)}` : ''}${answer.status === 'current' && 'view' in answer ? ` definition ${answer.definition ?? 'none'}` : ''}`).join('; ')}`)
    } finally {
      restore()
    }
  }
  const unavailable = (answers: HandlerResponse[]) =>
    assert.deepEqual(answers.map(({ status, answer }) => [status, answer.status]), [[503, 'unavailable'], [503, 'unavailable']])

  // The sibling copied under the link's name, as a function held it before links were inputs, by a build that
  // recorded none. Nothing refuses it, and the authored answers are not the ones given.
  control('the linked package copied under its name, and no link recorded', () => (copies(), unrecorded(), describe()), (answers) => {
    assert.throws(() => asAuthored(answers), assert.AssertionError)
    const [unfold, declared] = answers
    assert.ok(unfold && declared)
    assert.deepEqual([unfold.status, unfold.answer.status], [409, 'superseded'], 'the page is refused: the copy is another program')
    assert.deepEqual([declared.status, declared.answer.status], [200, 'current'])
    assert.equal(declared.answer.view?.text, 'interface Detail {\n  shape: {\n    major: 1\n  }\n}', "and the copy finds the consumer's `shape`")
    assert.equal(declared.answer.definition, undefined)
  })
  // The same copies in a function whose build did record the link: it does not open.
  control('the linked package copied under its name', () => (copies(), describe()), unavailable)
  // The declarations the unfolded type is read from, left out. No page was built from a display of them,
  // so nothing the build wrote misses them: only the answer does.
  control("the linked package's own `shape` left out", () => (rmSync(path.join(project, 'node_modules/shape/index.d.ts')), describe()), (answers) => {
    assert.throws(() => asAuthored(answers), assert.AssertionError)
    assert.notEqual(answers[0]?.answer.views?.at(-1)?.text, unfolded)
    assert.notEqual(answers[1]?.answer.view?.text, 'interface Detail {\n  shape: {\n    major: 2\n  }\n}')
  })
  // The link led to the twin, the same bytes: every file's digest is as packaged, and the function does not open.
  const retarget = () => {
    rmSync(path.join(project, linked))
    symlinkSync('../../../packages/twin', path.join(project, linked), 'dir')
  }
  control('the link led to equal bytes elsewhere', retarget, unavailable)
  // Even when the inventory says so too, it is not where the build's link led.
  control('the link led elsewhere, and the inventory agrees', () => (retarget(), describe()), unavailable)
  control('the link replaced by copies, undeclared', copies, unavailable)
  control('a byte of the linked source changed', () => writeFileSync(path.join(project, 'packages/detail/types.ts'), `${detail}\n`), unavailable)
  // The project itself reached through a link: every file is at its path with its bytes, and it is not the directory packaged.
  control('the project directory replaced by a link to itself elsewhere', () => (renameSync(project, `${project}-elsewhere`), symlinkSync('project-elsewhere', project, 'dir')), unavailable)
  asAuthored(ask(demand, questions))

  // The build that ended without its linked import is packaged, and answered as the consumer it ended with.
  const retried = deployed('links-retried')
  assert.deepEqual((JSON.parse(readFileSync(path.join(func(retried), 'inputs.json'), 'utf8')) as { links: unknown }).links, {}, 'the function holds no link: the published site stands on none')
  assert.deepEqual(held(path.join(func(retried), 'project')).files.filter((file) => file.startsWith('vendor/')), [], 'the moved function contains no discarded private source directory')
  assertDiscardedSourceAbsent(func(retried))
  const [ended] = ask(retried, [expansion(retried, 'index.Result', 2)])
  assert.ok(ended)
  assert.deepEqual([ended.status, ended.answer.status, ended.answer.views?.at(-1)?.text], [200, 'current', 'type Result = {\n  own: {\n    major: 1\n  }\n}'])

  // An edit to the linked source is another build. Its function refuses the earlier build's page, and answers its own.
  const edited = deployed('links-edited')
  const [stale, current] = ask(edited, [expansion(edited, 'index.Result', 2, demand), expansion(edited, 'index.Result', 2)])
  assert.ok(stale && current)
  assert.deepEqual([stale.status, stale.answer.status], [409, 'superseded'], 'a page built from the source before the edit')
  assert.deepEqual([current.status, current.answer.status], [200, 'current'])
  assert.match(current.answer.views?.at(-1)?.text ?? '', /shape: \{\n\s+major: 2\n\s+\}\n\s+edited: true/)

  // A package Git ignores supplies its types, from where it is, and nothing leads to it or to its published namesake.
  const privately = deployed('links-private')
  const manifest = JSON.parse(readFileSync(path.join(func(privately), 'typebook-build.json'), 'utf8')) as {
    readonly sources: { readonly published: readonly string[] }
    readonly files: Readonly<Record<string, unknown>>
  }
  assert.deepEqual([...manifest.sources.published, ...Object.keys(manifest.files)].filter((file) => file.includes('vendor')), [], 'it is published nowhere')
  const privateProject = held(path.join(func(privately), 'project'))
  assert.deepEqual(privateProject.links, { [linked]: '../../../vendor/detail' })
  assert.deepEqual(privateProject.files.filter((file) => file.startsWith('vendor/')), ['vendor/detail/package.json', 'vendor/detail/src/types.ts'], 'the function holds it, with the manifest that scopes it, where the link leads')
  const hidden = new URLSearchParams(inspection(privately, 'Detail', 1).split('?')[1])
  hidden.set('file', 'vendor/detail/src/types.ts')
  const [unfoldPrivate, declaredPrivate, asked] = ask(privately, [expansion(privately, 'index.Result', 2), inspection(privately, 'Detail', 1), `/_reader/inspection?${hidden}`])
  assert.ok(unfoldPrivate && declaredPrivate && asked)
  assert.deepEqual([unfoldPrivate.status, unfoldPrivate.answer.status], [200, 'current'])
  assert.match(unfoldPrivate.answer.views?.at(-1)?.text ?? '', /detail: \{\n\s+unreleased: true\n/)
  assert.equal(declaredPrivate.answer.view?.text, 'interface Detail {\n  unreleased: true\n}')
  assert.equal(declaredPrivate.answer.definition, undefined, 'no page leads to the private source, and none to the published package of its name')
  assert.deepEqual(asked, { status: 404, answer: { status: 'missing' } }, 'and it is not offered for inspection')

  // One class by its own path and through two names: the compiler holds it once, as it does in the project.
  const names = deployed('links-names')
  assert.deepEqual(held(path.join(func(names), 'project')).links, { [linked]: '../../../packages/detail', 'reader/node_modules/second-name': '../../packages/detail' })
  const same = ask(names, [expansion(names, 'index.SameAsDirect', 1), expansion(names, 'index.SameAsSecond', 1)])
  assert.deepEqual(same.map(({ status, answer }) => [status, answer.status, answer.views?.at(-1)?.text]), [[200, 'current', 'type SameAsDirect = "same"'], [200, 'current', 'type SameAsSecond = "same"']])

  // A project that keeps the names of links is answered as a reader of the project answers it, under its own
  // options: there the sibling is held under its name in the consumer's installation, and finds the consumer's `shape`.
  const keeping = deployed('links-preserved')
  assert.deepEqual(held(path.join(func(keeping), 'project')).links, { [linked]: '../../../packages/detail' })
  const [named] = ask(keeping, [expansion(keeping, 'index.Result', 2)])
  assert.ok(named)
  assert.deepEqual([named.status, named.answer.status, named.answer.views?.at(-1)?.text], [200, 'current', preserved])
  assert.equal(preserved, unfolded.replace('major: 2', 'major: 1'), "which is the compiler's own reading of that option")
  console.log('The packaged handler answered each linked project as its sources say, and refused each one that was not as built.')
}

/** This repository read as a project, with a small configuration: one declaration, which imports the `typescript` package. */
const readerProject = { config: 'packages/typebook/test/fixtures/compiler-in-project/typebook.json', declaration: 'index.HoverLength' }

/**
 * Builds and packages this repository as a project whose installation holds
 * the compiler that reads it. The project is given a name of its own for the
 * compiler's package, as an installation that links it has: a link, in the
 * fixture's own `node_modules`, to the package the reader runs. The
 * compiler's libraries are files under where that link leads, in the project;
 * a function holds the compiler outside its project. They are the
 * compiler's, named by its identity, and no link is one the project's
 * programs stand on for leading to them.
 */
export function packageReaderProject({ cli, sources, repository }: { readonly cli: string; readonly sources: string; readonly repository: string }) {
  const site = path.join(sources, 'links-reader-site')
  const output = path.join(sources, 'links-reader-output')
  const fromReader = createRequire(path.join(repository, 'packages/typebook/package.json'))
  const platform = `@typescript/typescript-${process.platform}-${process.arch}`
  const compiler = realpathSync(path.dirname(createRequire(fromReader.resolve('typescript/package.json')).resolve(`${platform}/package.json`)))
  assert.ok(compiler.startsWith(realpathSync(repository) + path.sep), `the compiler the reader runs (${compiler}) is in the project`)
  // Only this fixture's own installation is written to, and it is left as it was found: without one.
  const installation = path.join(repository, path.dirname(readerProject.config), 'node_modules')
  const alias = path.join(installation, platform)
  assert.equal(existsSync(installation), false, `${installation} is this check's to write`)
  mkdirSync(path.dirname(alias), { recursive: true })
  symlinkSync(compiler, alias, 'dir')
  assert.equal(realpathSync(alias), compiler, "the project's own name for the compiler's package leads to it")
  try {
    for (const args of [['build', repository, '--config', readerProject.config, '--out', site, '--fixed-sources'], ['vercel-output', site, '--root', repository, '--out', output]])
      execFileSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
  } finally {
    rmSync(installation, { recursive: true, force: true })
  }
  return { 'links-reader': output }
}

/**
 * Asks the moved function for a type of the `typescript` package, which the
 * build's page offers to unfold. (The repository itself stays where it is:
 * it is what is running. The function is asked from a process started
 * elsewhere, and holds no path back to it.)
 */
export function qualifyReaderProject({ deployed, ask, repository }: { readonly deployed: (name: string) => string; readonly ask: AskFn; readonly repository: string }) {
  const output = deployed('links-reader')
  const { links } = JSON.parse(readFileSync(path.join(func(output), 'inputs.json'), 'utf8')) as {
    readonly links: Readonly<Record<string, string>>
  }
  const [unfold] = ask(output, [expansion(output, readerProject.declaration, 2)])
  assert.ok(unfold)
  assert.deepEqual([unfold.status, unfold.answer.status], [200, 'current'], `the function is the project the page was built from: ${JSON.stringify(unfold.answer)}`)
  assert.equal(unfold.answer.views?.at(-1)?.text, 'type HoverLength = {\n  length: number\n}', 'and reads the type from the package its installation holds')
  assert.deepEqual(Object.keys(links).filter((link) => /(^|\/)@typescript\/typescript-[^/]+$/.test(link)), [], "no link of the function's is one to the compiler")
  // Where the reader's own installation links its packages, the one the project imports is held through its link.
  if (lstatSync(path.join(repository, 'packages/typebook/node_modules/typescript')).isSymbolicLink())
    assert.ok('project/packages/typebook/node_modules/typescript' in links, 'the package the project imports is held through the link it is installed as')
  console.log(`The packaged handler answered this repository as a project that holds its own compiler (${Object.keys(links).length} package links).`)
}
