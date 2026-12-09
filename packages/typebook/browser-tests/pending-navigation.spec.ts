// A navigation is pending until the browser decides it: it may open another
// page, or end in a download or an empty answer and leave the page where it
// is. While it is pending, WebKit starts no new request for the page, logs
// its native EventSource diagnostic for a stream it did not start
// (`isNativeEventSourceDiagnostic` in reader.ts), and tells a page that stays
// nothing. The reader's live stream can come due just then: when the reader
// starts, and when the browser retries a stream the server ended. These checks
// make each happen during a pending navigation and hold the reader to what a
// person would see: the page they go to opens, and a page that stays shows
// the next edit.
//
// Every answer here is held by a real HTTP server, as session-recovery.spec.ts
// holds its own, so a browser cancels and refuses what it really would.
import { readFile } from 'node:fs/promises'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { revisionStreamRetryMs } from '../src/reader-protocol.ts'
import { expect, test, type OwnProject } from './project.ts'

const earlier = 'Deliver a parcel and return its receipt.'
const edited = 'Deliver a parcel to its new destination.'
const reading = 'functions/index.deliver.html'

/** How the address a check navigates to is answered, once the check lets it be. */
type Ending = 'another page' | 'no content' | 'a download'

interface Stand {
  /** The project's reader, as the page reaches it. */
  readonly origin: string
  /** The address whose answer is held, and how many of the reader's streams have reached the server. */
  readonly held: string
  readonly streams: () => number
  /** Resolves once the navigation's request is waiting here: the browser has gone ahead with it. */
  readonly leaving: Promise<void>
  /** Ends the reader's first stream, as its server ends every stream in time. The browser retries it after the pause the stream names. */
  readonly endFirstStream: () => void
  /** Answers the held address. */
  readonly release: () => void
  readonly close: () => Promise<void>
}

/**
 * Stands between a page and its project's reader. One address is held until
 * the check releases it, and then ends as the check says. The reader's own
 * answers pass through.
 *
 * With `startWaits`, the reader's bundle is sent with one statement before it,
 * which waits for the page to call `startReader()`. The reader itself is
 * unchanged; it starts when the check says, the first time the page loads.
 */
async function standBefore(project: OwnProject, ending: Ending, options: { readonly startWaits?: boolean } = {}): Promise<Stand> {
  const held = ending === 'another page' ? '/files/index.html' : '/held'
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let arrived!: () => void
  const leaving = new Promise<void>((resolve) => (arrived = resolve))
  let endFirstStream = () => {}
  let streams = 0
  let bundles = 0
  const server: Server = createServer((request, response) => {
    const forward = () => {
      const stream = request.url === '/_reader/events' ? ++streams : 0
      const waits = options.startWaits && request.url === '/_reader/reader.js' && bundles++ === 0
      const headers = { ...request.headers }
      // The whole bundle is needed to put a statement before it.
      if (waits) delete headers['if-none-match']
      const upstream = httpRequest(new URL(request.url!, project.origin), { method: request.method, headers }, (answer) => {
        if (response.destroyed) return
        if (waits) {
          const chunks: Buffer[] = []
          answer.on('data', (chunk: Buffer) => chunks.push(chunk))
          answer.on('end', () => {
            response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
            // A browser may keep this module for the page it returns to; only the first document waits.
            response.end(`if (!sessionStorage.getItem('reader-started')) await new Promise((resolve) => { window.startReader = () => { sessionStorage.setItem('reader-started', 'yes'); resolve() } })\n${Buffer.concat(chunks).toString()}`)
          })
          return
        }
        response.writeHead(answer.statusCode!, answer.headers)
        answer.pipe(response)
        if (stream === 1)
          endFirstStream = () => {
            answer.unpipe(response)
            response.end()
            upstream.destroy()
          }
      })
      // Closing the response means this browser no longer owns the upstream request or stream.
      response.on('close', () => upstream.destroy())
      upstream.on('error', (error) => {
        if (!response.destroyed) response.destroy(error)
      })
      request.pipe(upstream)
    }
    if (request.url !== held) return forward()
    arrived()
    void released.then(() => {
      if (response.destroyed) return
      if (ending === 'another page') return forward()
      if (ending === 'no content') return void response.writeHead(204).end()
      // Opaque bytes, so every browser downloads them rather than showing them.
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="reader-notes.txt"' })
      response.end('Reader download fixture.\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  return {
    origin,
    held: `${origin}${held.slice(1)}`,
    streams: () => streams,
    leaving,
    endFirstStream: () => endFirstStream(),
    release,
    close: async () => {
      release()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/**
 * How many times WebKit logged its native EventSource diagnostic for the
 * reader's stream. A check reads it to know that a stream came due when none
 * can reach the server, and to require that it met the case it is about.
 */
function refusedStreams(page: Page): () => number {
  let refused = 0
  page.on('pageerror', (error) => {
    if (error.message.endsWith('/_reader/events due to access control checks.')) refused++
  })
  return () => refused
}

/**
 * In WebKit, no stream that came due during the pending navigation was sent:
 * the server has only the streams it had before, and each one that came due
 * was logged instead.
 */
function expectNoStreamStarted(browserName: string, stand: Stand, refused: () => number, before = 0): void {
  if (browserName === 'webkit') expect({ sent: stand.streams() - before, logged: refused() > 0 }, 'WebKit starts no stream while the navigation is pending').toEqual({ sent: 0, logged: true })
}

/** Asks for the held address and gives how that ended: the page it led to, or why the page stayed. */
function leaveFor(page: Page, stand: Stand): Promise<string> {
  return page.goto(stand.held).then(
    () => 'arrived',
    (error: Error) => error.message.split('\n')[0]!,
  )
}

/**
 * Watches, from inside the page, for the next edit to reach the document it
 * is now. It is asked before the page is left, because a check cannot ask a
 * page anything in every browser once a navigation that will not take it is
 * pending. Gives what the document saw, once it has seen the edit.
 */
function watchForEdit(page: Page): () => { readonly address: string; readonly noticeHidden: boolean } | undefined {
  let seen: { readonly address: string; readonly noticeHidden: boolean } | undefined
  const watching = page.evaluate(
    (edited) =>
      new Promise<{ address: string; noticeHidden: boolean }>((resolve) => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('main > .summary')?.textContent?.trim() !== edited) return
          observer.disconnect()
          resolve({ address: location.href, noticeHidden: document.querySelector<HTMLElement>('#reader-update')?.hidden === true })
        })
        observer.observe(document.body, { childList: true, subtree: true, attributes: true })
      }),
    edited,
  )
  // A page that is closed first saw nothing.
  watching.then((value) => (seen = value), () => {})
  return () => seen
}

/**
 * The page stayed where it was, as the document it was, and shows the next
 * edit without being asked to reload. The time allowed is the one
 * session-recovery.spec.ts allows a page that stayed after a download: the
 * reader may recover by trying a failed stream again or by replacing a
 * silent one, and either is recovery.
 */
async function expectStayedAndCaughtUp(project: OwnProject, address: string, caughtUp: ReturnType<typeof watchForEdit>): Promise<void> {
  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
  await expect.poll(caughtUp, { timeout: 20_000 }).toEqual({ address, noticeHidden: true })
}

test.describe('a reader that starts during a pending navigation', () => {
  /** Opens the page with its reader waiting, asks to leave, and only then lets the reader start. */
  async function startWhileLeaving(page: Page, stand: Stand) {
    const refused = refusedStreams(page)
    const address = `${stand.origin}${reading}`
    await page.goto(address, { waitUntil: 'commit' })
    // The page is readable before its reader runs.
    await expect(page.locator('main > .summary')).toHaveText(earlier)
    await page.waitForFunction(() => 'startReader' in window)
    // The page starts its reader itself, in the task after the browser asks it to leave: by then the
    // browser has gone ahead. (A check cannot reach into a page whose navigation is pending in every browser.)
    await page.evaluate(() => addEventListener('beforeunload', () => setTimeout(() => (window as unknown as { startReader: () => void }).startReader()), { once: true }))
    const caughtUp = watchForEdit(page)
    expect(stand.streams(), 'the reader has not started').toBe(0)
    const left = leaveFor(page, stand)
    await stand.leaving
    // Its stream comes due at once: it reaches the server, or the browser says it would not start it.
    await expect.poll(() => stand.streams() + refused()).toBeGreaterThan(0)
    return { address, left, refused, caughtUp }
  }

  test('for another page: that page opens, and going back reads the current sources', async ({ page, project, browserName }) => {
    const stand = await standBefore(project, 'another page', { startWaits: true })
    try {
      const { address, left, refused } = await startWhileLeaving(page, stand)
      expectNoStreamStarted(browserName, stand, refused)
      stand.release()
      expect(await left).toBe('arrived')
      await expect(page).toHaveURL(stand.held)
      await expect(page.getByRole('navigation', { name: 'Files' })).toBeVisible()
      await expect(page.locator('#reader-update')).toBeHidden()

      project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
      await expect.poll(async () => (await page.request.get(address)).text()).toContain(edited)
      await page.goBack()
      await expect(page).toHaveURL(address)
      await expect(page.locator('main > .summary')).toHaveText(edited)
      await expect(page.locator('#reader-update')).toBeHidden()
    } finally {
      await page.close()
      await stand.close()
    }
  })

  for (const ending of ['no content', 'a download'] as const)
    test(`for ${ending}: the page stays and catches the next edit`, async ({ page, project, browserName }) => {
      const stand = await standBefore(project, ending, { startWaits: true })
      try {
        const downloaded = ending === 'a download' ? page.waitForEvent('download') : undefined
        const { address, left, refused, caughtUp } = await startWhileLeaving(page, stand)
        // The answer is slower than the pause after which the reader tries its stream again.
        await new Promise((resolve) => setTimeout(resolve, revisionStreamRetryMs * 1.5))
        expectNoStreamStarted(browserName, stand, refused)
        stand.release()
        expect(await left).not.toBe('arrived')
        if (downloaded) expect(await readFile((await (await downloaded).path())!, 'utf8')).toBe('Reader download fixture.\n')
        await expectStayedAndCaughtUp(project, address, caughtUp)
      } finally {
        await page.close()
        await stand.close()
      }
    })
})

test('a stream the server ended, which the browser retries during a held download: the page stays and catches the next edit', async ({ page, project, browserName }) => {
  const stand = await standBefore(project, 'a download')
  try {
    const refused = refusedStreams(page)
    const address = `${stand.origin}${reading}`
    const events = `${stand.origin}_reader/events`
    const downloaded = page.waitForEvent('download')
    const initial = page.waitForResponse(`${stand.origin}_reader/update`)
    await page.goto(address, { waitUntil: 'commit' })
    // The reader has asked for its page and shown it; it starts no request of its own from here.
    await (await initial).finished()
    const caughtUp = watchForEdit(page)
    // The browser has seen its stream end before it is asked to leave, so the retry is the browser's own and is due a pause later.
    const ended = page.waitForEvent('requestfinished', (request) => request.url() === events)
    stand.endFirstStream()
    await ended
    const left = leaveFor(page, stand)
    await stand.leaving
    expect(stand.streams(), 'the retry was not due before the navigation was pending').toBe(1)
    // The retry comes due while the answer is held: it reaches the server, or the browser says it would not start it.
    await expect.poll(() => stand.streams() - 1 + refused()).toBeGreaterThan(0)
    expectNoStreamStarted(browserName, stand, refused, 1)
    stand.release()
    expect(await left).not.toBe('arrived')
    expect(await (await downloaded).failure()).toBeNull()
    await expectStayedAndCaughtUp(project, address, caughtUp)
  } finally {
    await page.close()
    await stand.close()
  }
})
