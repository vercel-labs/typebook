import assert from 'node:assert/strict'
import { execFile as execFileCallback, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'

const execFile = promisify(execFileCallback)
const reader = process.env['LOCALD_READER_CLI'] ?? fileURLToPath(new URL('../src/main.ts', import.meta.url))
const fixture = fileURLToPath(new URL('../browser-tests/fixture/', import.meta.url))
const binary = process.env['LOCALD_BINARY'] ?? 'locald'

interface Service {
  readonly name: string
  readonly service_name: string
  readonly pid: number | null
  readonly url: string
  readonly health_source: string
  readonly health_status: string
}

interface Status {
  readonly service_details: readonly Service[]
}

/** This opt-in test uses the real locald CLI, with a private daemon and temporary projects. */
test('locald owns reader lifetime and worktree isolation while the browser recovers after restart', { timeout: 180_000 }, async (t) => {
  await execFile(binary, ['--version'])
  const directory = await mkdtemp(path.join(tmpdir(), 'typebook-locald-'))
  const name = `typebook-test-${process.pid}-${path.basename(directory).slice(-6).toLowerCase()}`
  const sandbox = path.join(homedir(), '.local/share/locald/sandboxes', name)
  const primary = path.join(directory, 'primary')
  const linked = path.join(directory, 'linked')
  const env: NodeJS.ProcessEnv = { ...process.env, LOCALD_HTTP_PORT: '0', LOCALD_HTTPS_PORT: '0', NO_COLOR: '1', RUST_LOG: 'info' }
  for (const key of ['LOCALD_SOCKET', 'LOCALD_SANDBOX_ACTIVE', 'LOCALD_SANDBOX_NAME', 'LOCALD_SANDBOX_NO_HOST_SUSPEND']) delete env[key]
  const run = (root: string, ...args: string[]) => execFile(binary, ['--sandbox', name, ...args], { cwd: root, env, timeout: 60_000 })
  const status = async (root: string): Promise<Status> => JSON.parse((await run(root, 'status', '--json')).stdout) as Status
  const docs = (value: Status, name = 'docs') => {
    const service = value.service_details.find(service => service.service_name === name)
    assert.ok(service, 'locald should report the declared documentation service')
    return service
  }

  await cp(fixture, primary, { recursive: true })
  // Exercise the same pnpm wrapper as the checked-in service, including its
  // signal forwarding. The second run selects the installed package's CLI.
  const manifest = JSON.parse(await readFile(path.join(primary, 'package.json'), 'utf8'))
  manifest.scripts = { ...manifest.scripts, 'docs:preview': `${shellQuote(process.execPath)} ${shellQuote(reader)} dev .` }
  await writeFile(path.join(primary, 'package.json'), JSON.stringify(manifest))
  const command = 'exec pnpm docs:preview --port "$PORT"'
  await writeFile(path.join(primary, 'team.json'), JSON.stringify({ name: 'Team reader', typedoc: 'documentation/typedoc.json', files: { include: ['LICENSE.private'] } }))
  await writeFile(path.join(primary, 'LICENSE.private'), 'Team license terms.\n')
  await writeFile(path.join(primary, 'LICENSE.bak'), 'Unpublished backup.\n')
  await writeFile(path.join(primary, 'locald.toml'), `[project]\nname = "${name}"\n\n[services.docs]\ncommand = ${JSON.stringify(command)}\n\n[services.team]\ncommand = ${JSON.stringify(`${command} --config team.json`)}\n`)
  await execFile('git', ['init', '-q'], { cwd: primary })
  await execFile('git', ['add', '.'], { cwd: primary })
  await execFile('git', ['-c', 'user.name=Reader integration test', '-c', 'user.email=reader@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture'], { cwd: primary })
  await execFile('git', ['worktree', 'add', '-qb', 'reader-test', linked], { cwd: primary })

  // Sandbox ports are chosen by locald. No machine-wide proxy or trust settings are changed.
  const daemon = spawn(binary, ['--sandbox', name, 'server', 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let daemonLog = ''
  daemon.stdout!.on('data', (bytes: Buffer) => { daemonLog += bytes.toString() })
  daemon.stderr!.on('data', (bytes: Buffer) => { daemonLog += bytes.toString() })
  const daemonExit = once(daemon, 'exit')
  let ready = false
  t.after(async () => {
    try {
      if (ready) await run(primary, 'server', 'shutdown')
      else if (running(daemon)) daemon.kill('SIGTERM')
      await deadline(daemonExit, 15_000, 'locald daemon shutdown')
    } finally {
      // Preserve an account if a check fails, including the reader's shutdown errors.
      if (process.env['LOCALD_TEST_LOG']) await writeFile(process.env['LOCALD_TEST_LOG'], daemonLog)
      if (!running(daemon)) {
        await rm(directory, { recursive: true, force: true })
        await rm(sandbox, { recursive: true, force: true })
      }
    }
  })
  await eventually(async () => {
    assert.ok(running(daemon), daemonLog.slice(-4000))
    await run(primary, 'ping')
  }, 'locald startup')
  ready = true

  await Promise.all([run(primary, 'up'), run(primary, 'up')])
  const initial = docs(await status(primary))
  assert.equal(initial.health_source, 'Tcp')
  assert.equal(initial.health_status, 'Healthy')
  assert.ok(initial.pid)
  const team = docs(await status(primary), 'team')
  assert.ok(team.pid)
  assert.notEqual(team.pid, initial.pid)
  assert.notEqual(team.url, initial.url)
  assert.deepEqual(await compilerProcesses(initial.pid), [], 'starting and inspecting the managed reader must not start a compiler')
  assert.deepEqual(await compilerProcesses(team.pid), [], 'another configuration stays compiler-cold too')
  await run(primary, 'up')
  assert.equal(docs(await status(primary)).pid, initial.pid, 'repeated up must retain the reader')

  await run(linked, 'up')
  const other = docs(await status(linked))
  assert.ok(other.pid)
  assert.notEqual(other.pid, initial.pid)
  assert.notEqual(other.url, initial.url)
  assert.deepEqual(await compilerProcesses(other.pid), [], 'the other worktree is also idle until read')

  // Closing a terminal that follows logs must leave the daemon-owned reader available.
  const follower = spawn(binary, ['--sandbox', name, 'up', '--follow'], { cwd: primary, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const followerExit = once(follower, 'exit')
  let followed = ''
  follower.stdout!.on('data', (bytes: Buffer) => { followed += bytes.toString() })
  follower.stderr!.on('data', (bytes: Buffer) => { followed += bytes.toString() })
  try {
    await eventually(async () => { assert.match(followed, /Following project logs/) }, 'log following')
  } finally {
    if (running(follower)) follower.kill('SIGINT')
    await deadline(followerExit, 5_000, 'log follower exit')
  }
  assert.equal(docs(await status(primary)).pid, initial.pid)

  // The disposable sandbox uses its own untrusted CA. Normal trusted HTTPS is checked separately.
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  const teamPage = await browser.newPage({ ignoreHTTPSErrors: true })
  await teamPage.goto(`${team.url}/files/LICENSE.private.html`)
  await expect(teamPage).toHaveTitle(/Team reader/)
  await expect(teamPage.locator('main')).toContainText('Team license terms.')
  assert.equal((await teamPage.request.get(`${initial.url}/files/LICENSE.private.html`)).status(), 404, 'only the selected configuration publishes its extra files')
  assert.equal((await teamPage.request.get(`${team.url}/files/LICENSE.bak.html`)).status(), 404)
  await teamPage.close()
  const teamCompilers = await compilerProcesses(team.pid)
  const address = `${initial.url}/functions/index.deliver.html?from=locald#index-deliver`
  await page.goto(address)
  const definition = page.locator('#index-deliver')
  await expect(page.locator('main > .summary')).toHaveText('Deliver a parcel and return its receipt.')
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(definition.locator('.signature')).toHaveAttribute('data-level', '1')
  await page.evaluate(() => Object.assign(window, { keptOpenThroughLocaldRestart: true }))
  const compilers = await compilerProcesses(initial.pid)
  assert.ok(compilers.length > 0, 'reading API detail should start the compiler')
  assert.deepEqual(await compilerProcesses(other.pid), [], 'reading one worktree must not wake the other compiler')

  await run(primary, 'stop')
  await eventually(async () => {
    const live = await processTable()
    for (const pid of [initial.pid!, team.pid!, ...compilers, ...teamCompilers]) assert.ok(!live.has(pid), `owned process ${pid} should have exited`)
  }, 'reader and compiler shutdown')
  assert.equal(docs(await status(linked)).pid, other.pid, 'stopping one worktree must leave the other running')
  const stoppedLogs = (await run(primary, 'logs')).stdout
  assert.doesNotMatch(stoppedLogs, /Closing the reader failed|Releasing the previous compiler failed/)
  assert.doesNotMatch(daemonLog, /Closing the reader failed|Releasing the previous compiler failed/)

  const source = path.join(primary, 'src/index.ts')
  await writeFile(source, (await readFile(source, 'utf8'))
    .replace('Deliver a parcel and return its receipt.', 'Deliver a parcel to its new destination.')
    .replace('  readonly street: string\n', '  readonly street: string\n  readonly postcode: string\n'))
  await run(primary, 'up')
  const restarted = docs(await status(primary))
  assert.equal(restarted.url, initial.url, 'a reader restart retains its public origin')
  assert.notEqual(restarted.pid, initial.pid)
  await expect(page.locator('main > .summary')).toHaveText('Deliver a parcel to its new destination.', { timeout: 20_000 })
  await expect(page).toHaveURL(address)
  assert.equal(await page.evaluate(() => 'keptOpenThroughLocaldRestart' in window), true)
  await expect(definition.locator('.signature')).toHaveAttribute('data-level', '1')
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(definition.locator('.signature')).toContainText('readonly postcode: string')
  assert.equal(docs(await status(linked)).pid, other.pid)
  assert.deepEqual(await compilerProcesses(other.pid), [])

  await page.close()
  await rm(path.join(primary, 'team.json'))
  assert.equal(docs(await status(primary)).pid, restarted.pid, 'status does not need a valid reader configuration')
  await run(primary, 'stop')
  await run(linked, 'stop')
  assert.doesNotMatch(daemonLog, /Closing the reader failed|Releasing the previous compiler failed/)
})

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function running(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

async function deadline<T>(promise: Promise<T>, milliseconds: number, operation: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${operation} exceeded ${milliseconds} ms`)), milliseconds) })])
  } finally { clearTimeout(timer) }
}

async function eventually(check: () => Promise<void>, operation: string): Promise<void> {
  const end = Date.now() + 15_000
  for (;;) {
    try { await check(); return } catch (error) {
      if (Date.now() >= end) throw new Error(`${operation} did not complete`, { cause: error })
      await delay(100)
    }
  }
}

async function processTable(): Promise<Map<number, { parent: number; command: string }>> {
  const { stdout } = await execFile('ps', ['-axo', 'pid=,ppid=,command='])
  return new Map(stdout.trim().split('\n').map(line => {
    const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)!
    return [Number(pid), { parent: Number(parent), command: command! }]
  }))
}

async function compilerProcesses(parent: number): Promise<number[]> {
  const table = await processTable()
  const found: number[] = []
  const parents = [parent]
  for (const next of parents) for (const [pid, process] of table) if (process.parent === next) {
    // Asset bundling may keep esbuild alive. Only a language server is compiler work.
    if (process.command.includes('--lsp')) found.push(pid)
    parents.push(pid)
  }
  return found
}
