// Real HTTP reader containment for non-HTML file streaming failures.
// Each case runs the reader CLI in an isolated child process so an unhandled
// file-stream error fails only the test instead of terminating the test runner.
import assert from 'node:assert/strict'
import { execFileSync, fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { buildSite } from '../src/build.ts'

const mainEntry = new URL('../src/main.ts', import.meta.url)

const healthyBytes = Buffer.from([
  ...Buffer.from('healthy-media-payload:', 'utf8'),
  0x00, 0x01, 0x02, 0x7f, 0x80, 0xfe, 0xff,
  ...Buffer.from('!done', 'utf8'),
])
const unreadableBytes = Buffer.from('unreadable-media-bytes-0123456789', 'utf8')
const brokenBytes = Buffer.from('built-media-bytes-abcdef0123456789', 'utf8')
const capturePrimaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from('primary-capture-payload')])
const captureSecondaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from('secondary-capture-payload')])

function makeLargePayload(size: number): Buffer {
  const buffer = Buffer.allocUnsafe(size)
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + 17) & 0xff
  return buffer
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

interface FixtureProject {
  readonly base: string
  readonly root: string
  readonly mediaRoot: string
  readonly paths: {
    readonly healthy: string
    readonly unreadable: string
    readonly empty: string
    readonly broken: string
    readonly capturePrimary: string
    readonly captureSecondary: string
  }
  readonly startReader: (args: readonly string[]) => Promise<ChildReader>
  readonly restorePermissions: () => void
}

function createFixture(t: TestContext, options: { readonly largeBytes?: Buffer } = {}): FixtureProject {
  const base = mkdtempSync(path.join(tmpdir(), 'typebook-media-errors-'))
  const root = path.join(base, 'project')
  const mediaRoot = path.join(base, 'captures')
  mkdirSync(root, { recursive: true })
  mkdirSync(mediaRoot, { recursive: true })

  const write = (relative: string, content: string | Buffer): string => {
    const absolute = path.join(root, relative)
    mkdirSync(path.dirname(absolute), { recursive: true })
    writeFileSync(absolute, content)
    return absolute
  }

  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({
    name: 'Media Errors Fixture',
    onboarding: 'onboarding.json',
    documentationRoots: [{ path: 'documentation/onboarding', section: 'getting-started' }],
  }))
  write('documentation/typedoc.json', JSON.stringify({
    tsconfig: '../tsconfig.json',
    entryPoints: ['../src/index.ts'],
    readme: '../README.md',
  }))
  write('documentation/onboarding.json', JSON.stringify({
    pages: [{ id: 'index', title: 'Start' }],
  }))
  write('documentation/onboarding/media-manifest.json', JSON.stringify({
    version: 1,
    assets: {
      'primary.png': { local: 'primary.png', bytes: capturePrimaryBytes.length, sha256: sha256(capturePrimaryBytes) },
      'secondary.png': { local: 'secondary.png', bytes: captureSecondaryBytes.length, sha256: sha256(captureSecondaryBytes) },
    },
  }))
  write('documentation/onboarding/index.md', '# Start\n\nMedia fixture chapter.\n')
  write('README.md', '# Media Errors Fixture\n\nSee [Healthy](assets/healthy.mp4) and [Broken](assets/broken.zip).\n')
  write('src/index.ts', 'export const value = 1\n')

  const healthy = write('assets/healthy.mp4', healthyBytes)
  const unreadable = write('assets/unreadable.zip', unreadableBytes)
  const empty = write('assets/empty.vtt', Buffer.alloc(0))
  const broken = write('assets/broken.zip', brokenBytes)
  if (options.largeBytes) write('assets/large.mp4', options.largeBytes)

  const capturePrimary = path.join(mediaRoot, 'primary.png')
  const captureSecondary = path.join(mediaRoot, 'secondary.png')
  writeFileSync(capturePrimary, capturePrimaryBytes)
  writeFileSync(captureSecondary, captureSecondaryBytes)

  execFileSync('git', ['init', '-q', root])
  execFileSync('git', ['-C', root, 'add', '--all'])

  const protectedFiles = [unreadable, capturePrimary]
  const restorePermissions = () => {
    for (const file of protectedFiles) {
      try {
        chmodSync(file, 0o644)
      } catch {
        // File may already have been removed during teardown.
      }
    }
  }

  // Stop spawned readers before removing fixture files (Node's t.after runs FIFO).
  const stops: Array<() => Promise<unknown>> = []
  t.after(async () => {
    try {
      await Promise.allSettled(stops.map((stop) => stop()))
    } finally {
      restorePermissions()
      rmSync(base, { recursive: true, force: true })
    }
  })

  return {
    base,
    root,
    mediaRoot,
    paths: { healthy, unreadable, empty, broken, capturePrimary, captureSecondary },
    startReader: (args) => startChildReader(args, (stop) => { stops.push(stop) }),
    restorePermissions,
  }
}

interface ChildReader {
  readonly child: ChildProcess
  readonly pid: number
  readonly baseUrl: string
  readonly stdout: () => string
  readonly stderr: () => string
  readonly alive: () => boolean
  readonly stop: () => Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>
}

async function startChildReader(
  args: readonly string[],
  registerStop: (stop: () => Promise<unknown>) => void,
): Promise<ChildReader> {
  const child = fork(mainEntry, [...args], { silent: true, execArgv: [] })
  assert.ok(child.pid, 'reader child process has a PID')
  const pid = child.pid
  let stdout = ''
  let stderr = ''
  const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', reject)
  })

  const stop = async (): Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }> => {
    if (child.exitCode !== null || child.signalCode !== null) return exited
    child.kill('SIGTERM')
    let timer: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      exited,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 5_000)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (result) return result
    child.kill('SIGKILL')
    return exited
  }

  // Register cleanup before awaiting startup so a startup timeout cannot leak the child.
  registerStop(stop)

  const baseUrl = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for reader startup.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 15_000)
    const onData = (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      const match = /Reader:\s+(http:\/\/[^\s/]+)/.exec(stdout)
      if (match) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    }
    child.stdout!.on('data', onData)
    child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    void exited.then(({ code, signal }) => {
      clearTimeout(timer)
      reject(new Error(`Reader exited before becoming ready (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    })
  })

  return {
    child,
    pid,
    baseUrl,
    stdout: () => stdout,
    stderr: () => stderr,
    alive: () => child.exitCode === null && child.signalCode === null,
    stop,
  }
}

type HttpOutcome =
  | {
      readonly kind: 'response'
      readonly status: number
      readonly headers: http.IncomingHttpHeaders
      readonly body: Buffer
      readonly complete: boolean
    }
  | {
      readonly kind: 'aborted'
      readonly status?: number
      readonly headers?: http.IncomingHttpHeaders
      readonly body: Buffer
      readonly error: string
    }

function rawRequest(
  baseUrl: string,
  route: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<HttpOutcome> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let settled = false
    const finish = (outcome: HttpOutcome) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const request = http.get(`${baseUrl}/${route}`, { headers, agent: false }, (response) => {
      const status = response.statusCode ?? 0
      const responseHeaders = response.headers
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.on('end', () => {
        const body = Buffer.concat(chunks)
        const declared = responseHeaders['content-length'] !== undefined ? Number(responseHeaders['content-length']) : undefined
        const complete = Boolean(response.complete) && (declared === undefined || status === 304 || body.length === declared)
        finish({ kind: 'response', status, headers: responseHeaders, body, complete })
      })
      response.on('error', (error: NodeJS.ErrnoException) => {
        finish({ kind: 'aborted', status, headers: responseHeaders, body: Buffer.concat(chunks), error: error.code ?? error.message })
      })
      response.on('close', () => {
        finish({ kind: 'aborted', status, headers: responseHeaders, body: Buffer.concat(chunks), error: 'premature-close' })
      })
    })
    request.setTimeout(10_000, () => {
      const timeoutError = new Error(`Timed out waiting for ${route}`)
      request.destroy(timeoutError)
      fail(timeoutError)
    })
    request.on('error', (error: NodeJS.ErrnoException) => {
      finish({ kind: 'aborted', body: Buffer.concat(chunks), error: error.code ?? error.message })
    })
  })
}

async function chmodEnforcesEacces(file: string): Promise<boolean> {
  chmodSync(file, 0o000)
  try {
    const handle = await open(file)
    await handle.close()
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') return true
    throw error
  }
}

function assertFailedMediaTransfer(outcome: HttpOutcome, label: string): void {
  if (outcome.kind === 'aborted') {
    if (outcome.status !== undefined && outcome.status >= 200 && outcome.status < 300) {
      assert.doesNotMatch(
        outcome.body.toString('utf8'),
        /Error:|EACCES|EISDIR|\n\s+at\s+/,
        `${label}: aborted 2xx transfer must not append error text`,
      )
    }
    return
  }
  assert.ok(
    outcome.status >= 500 || !outcome.complete,
    `${label}: failed transfer must not complete as HTTP ${outcome.status} (${outcome.body.length} bytes)`,
  )
  if (outcome.status >= 200 && outcome.status < 300) {
    assert.doesNotMatch(
      outcome.body.toString('utf8'),
      /Error:|EACCES|EISDIR|\n\s+at\s+/,
      `${label}: incomplete 2xx response must not append error text`,
    )
  }
}

async function assertHealthyFollowUp(reader: ChildReader, route: string, expected: Buffer, context: string): Promise<void> {
  assert.equal(
    reader.alive(),
    true,
    `${context}: reader process ${reader.pid} crashed (code=${reader.child.exitCode}, signal=${reader.child.signalCode})\nstderr:\n${reader.stderr()}`,
  )
  const full = await rawRequest(reader.baseUrl, route)
  assert.equal(
    full.kind,
    'response',
    `${context}: follow-up full request failed: ${full.kind === 'aborted' ? full.error : ''} (child exit=${reader.child.exitCode}, signal=${reader.child.signalCode})\nstderr:\n${reader.stderr()}`,
  )
  assert.equal(full.status, 200, `${context}: follow-up full status`)
  assert.equal(full.complete, true, `${context}: follow-up full response must be complete`)
  assert.deepEqual(full.body, expected, `${context}: follow-up full bytes must match`)

  const range = await rawRequest(reader.baseUrl, route, { range: 'bytes=4-11' })
  assert.equal(range.kind, 'response', `${context}: follow-up range request failed`)
  assert.equal(range.status, 206, `${context}: follow-up range status`)
  assert.equal(range.complete, true, `${context}: follow-up range response must be complete`)
  assert.equal(range.headers['content-range'], `bytes 4-11/${expected.length}`)
  assert.deepEqual(range.body, expected.subarray(4, 12), `${context}: follow-up range bytes must match`)
  assert.equal(reader.alive(), true, `${context}: reader process ${reader.pid} must stay alive`)
}

test('normal non-HTML media serving preserves full, byte-range, conditional, and empty responses', { timeout: 25_000 }, async (t) => {
  const fixture = createFixture(t)
  const reader = await fixture.startReader(['dev', fixture.root, '--port', '0', '--host', '127.0.0.1'])

  const full = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4')
  assert.equal(full.kind, 'response')
  assert.equal(full.status, 200)
  assert.equal(full.complete, true)
  assert.equal(full.headers['content-type'], 'video/mp4')
  assert.equal(full.headers['content-length'], String(healthyBytes.length))
  assert.equal(full.headers['accept-ranges'], 'bytes')
  assert.equal(full.headers['cache-control'], 'no-cache')
  assert.ok(typeof full.headers.etag === 'string' && full.headers.etag.length > 0, 'full response carries an ETag')
  assert.deepEqual(full.body, healthyBytes)

  // Conditional request matching ETag returns 304 with empty body.
  const notModified = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { 'if-none-match': full.headers.etag })
  assert.equal(notModified.kind, 'response')
  assert.equal(notModified.status, 304)
  assert.equal(notModified.headers.etag, full.headers.etag)
  assert.equal(notModified.body.length, 0)

  // Conditional request with mismatched ETag returns 200 with exact bytes.
  const changed = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { 'if-none-match': '"stale-etag"' })
  assert.equal(changed.kind, 'response')
  assert.equal(changed.status, 200)
  assert.equal(changed.complete, true)
  assert.deepEqual(changed.body, healthyBytes)

  // Explicit, open-ended, and suffix byte ranges.
  const explicit = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { range: 'bytes=4-11' })
  assert.equal(explicit.kind, 'response')
  assert.equal(explicit.status, 206)
  assert.equal(explicit.complete, true)
  assert.equal(explicit.headers['content-type'], 'video/mp4')
  assert.equal(explicit.headers['content-length'], '8')
  assert.equal(explicit.headers['content-range'], `bytes 4-11/${healthyBytes.length}`)
  assert.equal(explicit.headers['accept-ranges'], 'bytes')
  assert.deepEqual(explicit.body, healthyBytes.subarray(4, 12))

  const openEnded = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { range: 'bytes=16-' })
  assert.equal(openEnded.kind, 'response')
  assert.equal(openEnded.status, 206)
  assert.equal(openEnded.complete, true)
  assert.equal(openEnded.headers['content-range'], `bytes 16-${healthyBytes.length - 1}/${healthyBytes.length}`)
  assert.deepEqual(openEnded.body, healthyBytes.subarray(16))

  const suffix = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { range: 'bytes=-6' })
  assert.equal(suffix.kind, 'response')
  assert.equal(suffix.status, 206)
  assert.equal(suffix.complete, true)
  assert.equal(suffix.headers['content-range'], `bytes ${healthyBytes.length - 6}-${healthyBytes.length - 1}/${healthyBytes.length}`)
  assert.deepEqual(suffix.body, healthyBytes.subarray(healthyBytes.length - 6))

  // Unsatisfiable range returns 416.
  const unsatisfiable = await rawRequest(reader.baseUrl, '_media/assets/healthy.mp4', { range: 'bytes=9999-' })
  assert.equal(unsatisfiable.kind, 'response')
  assert.equal(unsatisfiable.status, 416)
  assert.equal(unsatisfiable.headers['content-range'], `bytes */${healthyBytes.length}`)
  assert.equal(unsatisfiable.body.length, 0)

  // 0-byte published file serves 200 on full request and 416 on byte range.
  const emptyFull = await rawRequest(reader.baseUrl, '_media/assets/empty.vtt')
  assert.equal(emptyFull.kind, 'response')
  assert.equal(emptyFull.status, 200)
  assert.equal(emptyFull.complete, true)
  assert.equal(emptyFull.headers['content-length'], '0')
  assert.equal(emptyFull.body.length, 0)

  const emptyRange = await rawRequest(reader.baseUrl, '_media/assets/empty.vtt', { range: 'bytes=0-0' })
  assert.equal(emptyRange.kind, 'response')
  assert.equal(emptyRange.status, 416)
  assert.equal(emptyRange.headers['content-range'], 'bytes */0')

  assert.equal(reader.alive(), true)
})

test('unreadable published _media file fails only its full and range requests and keeps the reader alive', { timeout: 25_000 }, async (t) => {
  const fixture = createFixture(t)
  if (!(await chmodEnforcesEacces(fixture.paths.unreadable))) {
    t.skip('chmod 000 does not enforce EACCES for this user (e.g. root with CAP_DAC_OVERRIDE); root-safe EISDIR test covers stream containment')
    return
  }
  const reader = await fixture.startReader(['dev', fixture.root, '--port', '0', '--host', '127.0.0.1'])

  const fullFailure = await rawRequest(reader.baseUrl, '_media/assets/unreadable.zip')
  assertFailedMediaTransfer(fullFailure, 'unreadable _media full request')
  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after unreadable _media full request')

  const rangeFailure = await rawRequest(reader.baseUrl, '_media/assets/unreadable.zip', { range: 'bytes=0-7' })
  assertFailedMediaTransfer(rangeFailure, 'unreadable _media range request')
  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after unreadable _media range request')
})

test('unreadable verified _capture file fails only its full and range requests and keeps the reader alive', { timeout: 25_000 }, async (t) => {
  const fixture = createFixture(t)
  const reader = await fixture.startReader(['dev', fixture.root, '--port', '0', '--host', '127.0.0.1', '--media-root', fixture.mediaRoot])

  // First read verifies primary.png and caches its size:mtime stamp in CaptureMedia.
  const initial = await rawRequest(reader.baseUrl, '_capture/primary.png')
  assert.equal(initial.kind, 'response')
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.body, capturePrimaryBytes)

  // chmod 000 preserves size and mtime, so CaptureMedia still routes the file to serveFile.
  if (!(await chmodEnforcesEacces(fixture.paths.capturePrimary))) {
    t.skip('chmod 000 does not enforce EACCES for this user (e.g. root with CAP_DAC_OVERRIDE); root-safe EISDIR test covers stream containment')
    return
  }

  const fullFailure = await rawRequest(reader.baseUrl, '_capture/primary.png')
  assertFailedMediaTransfer(fullFailure, 'unreadable _capture full request')
  await assertHealthyFollowUp(reader, '_capture/secondary.png', captureSecondaryBytes, 'after unreadable _capture full request')

  const rangeFailure = await rawRequest(reader.baseUrl, '_capture/primary.png', { range: 'bytes=0-7' })
  assertFailedMediaTransfer(rangeFailure, 'unreadable _capture range request')
  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after unreadable _capture range request')
})

test('read-stage error after open and stat (root-safe EISDIR) fails only its full and range requests', { timeout: 40_000 }, async (t) => {
  const fixture = createFixture(t)
  const built = path.join(fixture.base, 'built-site')
  const report = await buildSite({ root: fixture.root, out: built })
  assert.ok(report.manifest.files['_media/assets/broken.zip'], 'built manifest includes broken.zip')
  assert.ok(report.manifest.files['_media/assets/healthy.mp4'], 'built manifest includes healthy.mp4')

  // Replace the built non-HTML media file with a non-empty directory. On POSIX
  // (macOS and Linux, both non-root and root), open() and stat() succeed with
  // positive size, headers are written, and createReadStream() fails with EISDIR.
  const builtBroken = path.join(built, '_media/assets/broken.zip')
  rmSync(builtBroken)
  mkdirSync(builtBroken)
  writeFileSync(path.join(builtBroken, 'a'), 'x')
  writeFileSync(path.join(builtBroken, 'b'), 'y')

  const reader = await fixture.startReader(['serve', built, '--root', fixture.root, '--port', '0', '--host', '127.0.0.1'])

  const fullFailure = await rawRequest(reader.baseUrl, '_media/assets/broken.zip')
  assertFailedMediaTransfer(fullFailure, 'EISDIR built media full request')
  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after EISDIR full request')

  const rangeFailure = await rawRequest(reader.baseUrl, '_media/assets/broken.zip', { range: 'bytes=0-0' })
  assertFailedMediaTransfer(rangeFailure, 'EISDIR built media range request')
  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after EISDIR range request')
})

test('aborted clients after first chunk leave the reader alive for subsequent requests and clean shutdown', { timeout: 25_000 }, async (t) => {
  const largeBytes = makeLargePayload(4 * 1024 * 1024)
  const fixture = createFixture(t, { largeBytes })
  const reader = await fixture.startReader(['dev', fixture.root, '--port', '0', '--host', '127.0.0.1'])

  const abortAfterFirstChunk = (headers: Readonly<Record<string, string>> = {}): Promise<void> =>
    new Promise((resolve, reject) => {
      let sawChunk = false
      let settled = false
      const done = (error?: Error) => {
        if (settled) return
        settled = true
        if (error) reject(error)
        else resolve()
      }
      const request = http.get(`${reader.baseUrl}/_media/assets/large.mp4`, { headers, agent: false }, (response) => {
        if (response.statusCode !== 200 && response.statusCode !== 206) {
          request.destroy()
          done(new Error(`Expected 200/206 before abort, got ${response.statusCode}`))
          return
        }
        response.once('data', (chunk: Buffer) => {
          if (chunk.length > 0) {
            sawChunk = true
            request.destroy()
          }
        })
        response.once('end', () => {
          if (!sawChunk) done(new Error('Response ended before receiving any chunk to abort'))
        })
      })
      request.setTimeout(10_000, () => {
        const timeoutError = new Error('Timed out waiting for first chunk before abort')
        request.destroy(timeoutError)
        done(timeoutError)
      })
      request.on('error', (error: Error) => {
        if (sawChunk) done()
        else done(error)
      })
      request.on('close', () => {
        if (sawChunk) done()
        else done(new Error('Request closed before receiving first chunk'))
      })
    })

  // Abort several full and byte-range transfers after receiving the first chunk.
  for (let i = 0; i < 6; i++) {
    await abortAfterFirstChunk(i % 2 === 0 ? {} : { range: 'bytes=65536-' })
  }

  await assertHealthyFollowUp(reader, '_media/assets/healthy.mp4', healthyBytes, 'after mid-stream client aborts')

  const largeRange = await rawRequest(reader.baseUrl, '_media/assets/large.mp4', { range: 'bytes=1048576-1048607' })
  assert.equal(largeRange.kind, 'response')
  assert.equal(largeRange.status, 206)
  assert.equal(largeRange.complete, true)
  assert.deepEqual(largeRange.body, largeBytes.subarray(1048576, 1048608))

  // Premature client closes should not emit unhandled errors or error stack spam.
  assert.doesNotMatch(reader.stderr(), /ERR_STREAM_PREMATURE_CLOSE|Unhandled|TypeError|EBUSY/, `unexpected stderr:\n${reader.stderr()}`)

  const exit = await reader.stop()
  assert.equal(exit.code, 0, `reader should shut down cleanly after client aborts; stderr:\n${reader.stderr()}`)
})
