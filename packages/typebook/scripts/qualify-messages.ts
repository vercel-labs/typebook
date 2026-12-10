// Run after packing typebook; use the exact downloadable example in a clean directory.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import path from 'node:path'
import { unzipSync } from 'fflate'

const root = path.resolve(import.meta.dirname, '../../..')
const pkg = JSON.parse(readFileSync(path.join(root, 'packages/typebook/package.json'), 'utf8')) as {
  readonly name: string
  readonly version: string
}
const archive = path.resolve(
  process.argv[2] ?? path.join(root, `.artifacts/typebook/${pkg.name}-${pkg.version}.tgz`),
)
const parent = path.resolve(process.argv[3] ?? path.join(root, '.local/qualification'))
mkdirSync(parent, { recursive: true })
const directory = mkdtempSync(path.join(parent, 'messages-'))
const entries = unzipSync(readFileSync(path.join(root, 'docs/media/messages-starter.zip')))
assert.deepEqual(
  Object.keys(entries).sort(),
  [
    '.gitignore',
    'README.md',
    'package.json',
    'tsconfig.json',
    'src/index.ts',
    'src/reference.ts',
    'documentation/categories.json',
    'documentation/typebook.json',
    'documentation/typedoc.json',
    'documentation/chapters.json',
    'documentation/onboarding/index.md',
  ]
    .map((file) => `messages/${file}`)
    .sort(),
)
for (const [name, bytes] of Object.entries(entries)) {
  assert.ok(
    name.startsWith('messages/') &&
      !name.split('/').some((part) => !part || part === '..' || part === 'node_modules'),
  )
  const file = path.join(directory, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}
const project = path.join(directory, 'messages')
// Qualify an independent consumer even when the fixture lives inside this workspace.
writeFileSync(path.join(project, 'pnpm-workspace.yaml'), 'packages: []\n')
const run = (program: string, args: readonly string[]): void => {
  execFileSync(program, args, { cwd: project, stdio: 'inherit' })
}
run('pnpm', ['add', '-D', archive])
run('git', ['init', '-q'])
run('git', ['add', '.'])
run('pnpm', ['docs:build'])
const manifest = JSON.parse(
  readFileSync(path.join(project, '.docs-site/typebook-build.json'), 'utf8'),
) as { readonly files: Readonly<Record<string, unknown>> }
for (const page of [
  'index.html',
  'getting-started/index.html',
  'interfaces/index.Message.html',
  'files/src/index.ts.html',
]) {
  assert.ok(manifest.files[page], page)
}
assert.ok(!Object.keys(manifest.files).some((file) => file.includes('node_modules')))
const cli = path.join(project, 'node_modules', pkg.name, 'dist/cli.js')
const server = spawn(process.execPath, [cli, 'serve', '.docs-site', '--port', '0'], {
  cwd: project,
  stdio: ['ignore', 'pipe', 'inherit'],
})
let log = ''
try {
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Reader did not start')), 30000)
    server.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Reader exited ${String(code)}`))
    })
    server.stdout.on('data', (bytes: Buffer) => {
      log += bytes.toString()
      const match = /Reader: (http:\/\/[^/]+)\//.exec(log)
      if (match?.[1]) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
  })
  const sourcePage = await (await fetch(`${origin}/files/src/index.ts.html`)).text()
  assert.match(sourcePage, /data-inspection-file="src\/index.ts"/)
  const contextMatch = /<meta name="reader-context" content="([^"]+)"/.exec(sourcePage)
  assert.ok(contextMatch?.[1])
  const context = JSON.parse(
    contextMatch[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'),
  ) as { readonly visible: string }
  const source = readFileSync(path.join(project, 'src/index.ts'), 'utf8')
  const at = source.indexOf('message.author') + 'message.'.length
  const query = new URL(`${origin}/_reader/inspection`)
  for (const [key, value] of Object.entries({
    file: 'src/index.ts',
    at: String(at),
    page: 'files/src/index.ts.html',
    visible: context.visible,
    level: '0',
  })) {
    query.searchParams.set(key, value)
  }
  const response = await fetch(query)
  const answer = await response.text()
  assert.equal(response.status, 200, answer)
  assert.match(answer, /Author/)
  console.log(`Qualified clean installed Messages at ${project}`)
} finally {
  if (server.exitCode === null) {
    const ended = once(server, 'exit')
    server.kill('SIGTERM')
    await ended
  }
}
