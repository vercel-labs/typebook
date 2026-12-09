import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { openRevisionStream } from '../src/revision-stream.ts'

test('six live-update streams release capacity for a waiting page, then reconnect with the current revision', { timeout: 10_000 }, async () => {
  let revision = 1
  let closed = 0
  const server = http.createServer((request, response) => {
    if (request.url === '/events') openRevisionStream(response, { revision, lifetime: 'this-reader' }, () => closed++)
    else response.end('chapter')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  // Match the browser's HTTP/1 connection budget, including automatic retries.
  const agent = new http.Agent({ keepAlive: true, maxSockets: 6 })
  let stopping = false
  const retries: ReturnType<typeof setTimeout>[] = []
  let reconnected!: (text: string) => void
  const nextReady = new Promise<string>((resolve) => { reconnected = resolve })
  function subscribe(retry = false): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = http.get(`${base}/events`, { agent }, (response) => {
        response.once('data', (chunk: Buffer) => {
          const ready = chunk.toString()
          assert.match(ready, /retry: 1000/)
          if (retry) reconnected(ready)
          resolve()
        })
        response.resume()
        response.on('end', () => {
          if (!stopping) retries.push(setTimeout(() => { if (!stopping) void subscribe(true).catch(reject) }, 1_000))
        })
      })
      request.on('error', (error) => { if (!stopping) reject(error) })
    })
  }
  try {
    await Promise.all(Array.from({ length: 6 }, () => subscribe()))
    revision = 2
    const body = await new Promise<string>((resolve, reject) => {
      http.get(`${base}/chapter`, { agent }, (response) => {
        let text = ''
        response.on('data', (chunk) => { text += chunk })
        response.on('end', () => resolve(text))
      }).on('error', reject)
    })
    assert.equal(body, 'chapter')
    assert.ok(closed >= 1, 'a subscription ended to admit the page')
    assert.match(await nextReady, /"revision":2/, 'reconnection includes changes made during renewal')
  } finally {
    stopping = true
    for (const retry of retries) clearTimeout(retry)
    agent.destroy()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
