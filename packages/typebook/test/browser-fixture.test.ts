// The browser checks' readers (browser-tests/fixture-server.ts): whoever starts one owns its
// copy of the fixture and its process, and hears about a reader that does not close cleanly.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { startFixtureServer, type FixtureServer } from '../browser-tests/fixture-server.ts'

/** A page whose definition the native compiler answered for, so the reader has a compiler to close. */
async function readDefinition(server: FixtureServer): Promise<void> {
  const page = await (await fetch(`${server.origin}functions/index.deliver.html`)).text()
  assert.match(page, /data-declaration="index\.deliver" data-expandable="true"/)
}

const copies = () => readdirSync(tmpdir()).filter((name) => name.startsWith('typebook-browser-')).sort()

/** For a reader this file makes fail on purpose: what it says is in the error it is checked against, not in the test output. */
const silent = { errorOutput: () => {} }

test('stopping a reader closes it cleanly and removes its copy of the fixture', async () => {
  const server = await startFixtureServer({ port: 0 })
  try {
    assert.ok(existsSync(path.join(server.root, 'src/index.ts')))
    await readDefinition(server)
  } finally {
    // Resolves only when the reader closed without an error and its process exited by itself.
    await server.stop()
  }
  assert.equal(existsSync(server.root), false, 'the copy is removed')
  await assert.rejects(fetch(server.origin), 'the reader no longer answers')
})

test('a fixture server serves pre-bundled browser assets from TYPEBOOK_BROWSER_ASSETS when set', async () => {
  const assetsDir = mkdtempSync(path.join(tmpdir(), 'typebook-assets-test-'))
  const previous = process.env['TYPEBOOK_BROWSER_ASSETS']
  try {
    mkdirSync(path.join(assetsDir, 'fonts'), { recursive: true })
    writeFileSync(path.join(assetsDir, 'reader.js'), '// pre-bundled sentinel\n')
    writeFileSync(path.join(assetsDir, 'reader.css'), '/* pre-bundled */\n')
    process.env['TYPEBOOK_BROWSER_ASSETS'] = assetsDir
    const server = await startFixtureServer({ port: 0 })
    try {
      const response = await fetch(`${server.origin}_reader/reader.js`)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), '// pre-bundled sentinel\n')
    } finally {
      await server.stop()
    }
  } finally {
    if (previous === undefined) delete process.env['TYPEBOOK_BROWSER_ASSETS']
    else process.env['TYPEBOOK_BROWSER_ASSETS'] = previous
    rmSync(assetsDir, { recursive: true, force: true })
  }
})

// `pgrep` finds the reader's process by the copy it serves, and its compiler as that process's child.
test('a reader that cannot close fails the stop with its own account, and its copy is still removed', { skip: process.platform === 'win32' }, async () => {
  const server = await startFixtureServer({ port: 0, ...silent })
  let stopped: Promise<void> | undefined
  try {
    await readDefinition(server)
    const [reader] = execFileSync('pgrep', ['-f', server.root], { encoding: 'utf8' }).trim().split('\n')
    const compilers = execFileSync('pgrep', ['-P', reader!, '-f', 'lib/tsc --lsp'], { encoding: 'utf8' }).trim().split('\n')
    assert.equal(compilers.length, 1, 'the reader has one compiler')
    // The compiler ends without being asked, so the reader's close cannot be a clean one.
    process.kill(Number(compilers[0]), 'SIGKILL')
    stopped = server.stop()
    // What the reader says depends on where its close meets the missing compiler: it has reported
    // that the compiler did not close cleanly, and it has ended on a failed write to it. That it
    // failed, and its own words, reach the owner either way.
    await assert.rejects(stopped, /^Error: The reader (did not close cleanly|had already exited when it was asked to close) \(exit code 1\)\.\n\S/)
  } finally {
    await (stopped ?? server.stop()).catch(() => {})
  }
  assert.equal(existsSync(server.root), false, 'the copy is removed')
})

test('a reader that cannot start leaves no copy behind, and the one already serving is untouched', async () => {
  const server = await startFixtureServer({ port: 0 })
  try {
    const before = copies()
    await assert.rejects(
      startFixtureServer({ port: Number(new URL(server.origin).port), ...silent }),
      /^Error: The reader for the browser checks did not start \(exit code 1\)[^]*EADDRINUSE/,
    )
    assert.deepEqual(copies(), before, 'the failed start removed its own copy, and only that')
    await readDefinition(server)
  } finally {
    await server.stop()
  }
})
