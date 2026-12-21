// What a check still counts as a problem. WebKit logs its native EventSource
// diagnostic in the same words when it did not start a stream during a
// pending navigation and when access control stopped one. reader.ts accepts
// the first, for the page's own live stream only. These checks cause the
// others for real, on origins of their own, and require each to be reported.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Frame, Page } from '@playwright/test'
import { expect, test, type PageProblems } from './reader.ts'

test.skip(({ browserName }) => browserName !== 'webkit', 'Only WebKit logs the diagnostic these checks tell from a problem')

const stream = '/_reader/events'
const diagnostic = (host: string, address: string) => `error: /${host}${address} due to access control checks.`

interface Origin {
  readonly origin: string
  readonly host: string
  /** The addresses asked of this origin, apart from its documents. */
  readonly asked: () => readonly string[]
  /** Resolves once a navigation to `/held` is waiting for its answer. */
  readonly pending: Promise<void>
  readonly release: () => void
  readonly close: () => Promise<void>
}

/**
 * An origin a check owns. `/` and `/frame` are documents, `/cached` is a
 * document revalidated by ETag (304 Not Modified on repeat visits), and `/held`
 * is one whose answer waits for the check. `/empty` and `/download` answer a
 * navigation without a document, and `/redirect/...` redirects to `/...`. Every
 * other address is a working stream that does not say another origin may read
 * it, or redirects where a check says.
 */
async function serve(options: { readonly redirectsTo?: string } = {}): Promise<Origin> {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let arrived!: () => void
  const pending = new Promise<void>((resolve) => (arrived = resolve))
  const asked: string[] = []
  const cachedTag = '"cached-v1"'
  const server = createServer((request, response) => {
    const document = (text: string, headers: Record<string, string> = {}) =>
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', ...headers }).end(`<!doctype html><title>${text}</title><main>${text}</main>`)
    if (request.url === '/' || request.url === '/frame') return void document('Here')
    if (request.url === '/cached') {
      if (request.headers['if-none-match'] === cachedTag) return void response.writeHead(304, { etag: cachedTag, 'cache-control': 'no-cache' }).end()
      return void document('Cached', { etag: cachedTag, 'cache-control': 'no-cache' })
    }
    if (request.url?.startsWith('/redirect/')) return void response.writeHead(302, { location: request.url.slice('/redirect'.length) }).end()
    if (request.url === '/empty') return void response.writeHead(204).end()
    if (request.url === '/download') return void response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="notes.txt"' }).end('Notes.\n')
    if (request.url === '/held') {
      arrived()
      return void released.then(() => document('Elsewhere'))
    }
    asked.push(request.url!)
    if (options.redirectsTo) return void response.writeHead(302, { location: options.redirectsTo }).end()
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    response.write('event: ready\ndata: {}\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}/`,
    host: `127.0.0.1:${port}`,
    asked: () => asked,
    pending,
    release,
    close: async () => {
      release()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** Opens a stream in a document and resolves once the stream has failed. */
const failedStream = (address: string) => new Promise<void>((resolve) => new EventSource(address).addEventListener('error', () => resolve()))

/** Every problem collected from the page so far, sorted. */
function collected(problems: PageProblems): () => readonly string[] {
  const all: string[] = []
  return () => {
    all.push(...problems.take())
    return [...all].sort()
  }
}

/**
 * Access control stopped a stream the page's origin may not read. WebKit logs
 * the diagnostic for the address that was stopped, and beside it says why,
 * which it does not when a stream was only not started.
 */
async function expectStoppedByAccessControl(reported: () => readonly string[], page: Origin, stopped: Origin): Promise<void> {
  const why = `Origin ${page.origin.slice(0, -1)} is not allowed by Access-Control-Allow-Origin`
  const read = () => reported().map((problem) => (problem === diagnostic(stopped.host, stream) ? 'the diagnostic' : problem.startsWith('console: ') && problem.includes(why) ? 'why' : problem))
  await expect.poll(read).toEqual(['why', 'why', 'the diagnostic'])
}

/** Adds a frame of the page's own origin to the page. */
async function frameIn(page: Page): Promise<Frame> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const frame = document.createElement('iframe')
        frame.addEventListener('load', () => resolve())
        frame.src = '/frame'
        document.body.append(frame)
      }),
  )
  return page.frames()[1]!
}

test.describe('with no navigation pending', () => {
  test('a stream another origin does not allow is a problem', async ({ page, problems }) => {
    const [own, other] = [await serve(), await serve()]
    try {
      await page.goto(own.origin)
      await page.evaluate(failedStream, `${other.origin}${stream.slice(1)}`)
      await expectStoppedByAccessControl(collected(problems), own, other)
      expect(other.asked(), 'the stream was sent').toEqual([stream])
    } finally {
      await own.close()
      await other.close()
    }
  })

  test("the page's own stream address, redirected to an origin that does not allow it, is a problem", async ({ page, problems }) => {
    const other = await serve()
    const own = await serve({ redirectsTo: `${other.origin}${stream.slice(1)}` })
    try {
      await page.goto(own.origin)
      await page.evaluate(failedStream, stream)
      // The diagnostic names where the stream was redirected to, which is never the page's own origin.
      await expectStoppedByAccessControl(collected(problems), own, other)
      expect([own.asked(), other.asked()], 'the stream was sent, and followed').toEqual([[stream], [stream]])
    } finally {
      await own.close()
      await other.close()
    }
  })
})

test.describe('while a navigation of the page is pending', () => {
  test("a stream that was not started is a problem for every address but the page's own stream", async ({ page, problems }) => {
    const [own, other] = [await serve(), await serve()]
    try {
      await page.goto(own.origin)
      const left = page.goto(`${own.origin}held`)
      await own.pending
      const addresses = [stream, `${stream}?another`, '/_reader/update', `${other.origin}${stream.slice(1)}`]
      await page.evaluate((addresses) => Promise.all(addresses.map((address) => new Promise<void>((resolve) => new EventSource(address).addEventListener('error', () => resolve())))), addresses)
      const reported = collected(problems)
      const expected = [diagnostic(own.host, `${stream}?another`), diagnostic(own.host, '/_reader/update'), diagnostic(other.host, stream)].sort()
      await expect.poll(reported).toEqual(expected)
      own.release()
      await left
      await expect(page.locator('main')).toHaveText('Elsewhere')
      expect(reported()).toEqual(expected)
      expect([own.asked(), other.asked()], 'none of them was sent').toEqual([[], []])
    } finally {
      await own.close()
      await other.close()
    }
  })

  for (const raised of ['an error a script throws', 'a promise a script rejects'] as const)
    test(`${raised}, in the diagnostic's words, is a problem`, async ({ page, problems }) => {
      const own = await serve()
      try {
        await page.goto(own.origin)
        const left = page.goto(`${own.origin}held`)
        await own.pending
        await page.evaluate((rejects) => {
          const error = new Error(`/${location.host}/_reader/events due to access control checks.`)
          error.name = `EventSource cannot load ${location.protocol.slice(0, -1)}`
          if (rejects) void Promise.reject(error)
          else
            setTimeout(() => {
              throw error
            })
        }, raised === 'a promise a script rejects')
        // WebKit reports a rejection under a name of its own, with the error's name before its message.
        const reported = raised === 'a promise a script rejects' ? `error: EventSource cannot load http: /${own.host}${stream} due to access control checks.` : diagnostic(own.host, stream)
        await expect.poll(collected(problems)).toEqual([reported])
        own.release()
        await left
      } finally {
        await own.close()
      }
    })

  // The page starts nothing while its navigation is pending, and a frame inside it still does:
  // these streams are sent, and it is access control that stops them.
  test('a stream another origin does not allow, opened by a frame of the page, is a problem', async ({ page, problems }) => {
    const [own, other] = [await serve(), await serve()]
    try {
      await page.goto(own.origin)
      const frame = await frameIn(page)
      const left = page.goto(`${own.origin}held`)
      await own.pending
      await frame.evaluate(failedStream, `${other.origin}${stream.slice(1)}`)
      await expectStoppedByAccessControl(collected(problems), own, other)
      expect(other.asked(), 'the stream was sent').toEqual([stream])
      own.release()
      await left
    } finally {
      await own.close()
      await other.close()
    }
  })

  test("the page's own stream address, redirected to an origin that does not allow it and opened by a frame of the page, is a problem", async ({ page, problems }) => {
    const other = await serve()
    const own = await serve({ redirectsTo: `${other.origin}${stream.slice(1)}` })
    try {
      await page.goto(own.origin)
      const frame = await frameIn(page)
      const left = page.goto(`${own.origin}held`)
      await own.pending
      await frame.evaluate(failedStream, stream)
      // The diagnostic names where the stream was redirected to, which is never the page's own origin.
      await expectStoppedByAccessControl(collected(problems), own, other)
      expect([own.asked(), other.asked()], 'the stream was sent, and followed').toEqual([[stream], [stream]])
      own.release()
      await left
    } finally {
      await own.close()
      await other.close()
    }
  })
})

test.describe("with a navigation pending in a frame of the page, and none of the page's own", () => {
  /** The frame is being navigated and the page is not. WebKit does not start a stream the frame opens, and logs it for the page's stream address. */
  async function expectFrameDiagnosticIsAProblem(page: Page, problems: PageProblems, own: Origin): Promise<void> {
    const frame = page.frames()[1]!
    void frame.evaluate(() => void (location.href = '/held'))
    await own.pending
    await page.evaluate(() => {
      const inside = document.querySelector('iframe')!.contentWindow as Window & typeof globalThis
      return new Promise<void>((resolve) => new inside.EventSource('/_reader/events').addEventListener('error', () => resolve()))
    })
    await expect.poll(collected(problems)).toEqual([diagnostic(own.host, stream)])
    expect(own.asked(), 'the stream was not sent').toEqual([])
    own.release()
    await expect(page.frameLocator('iframe').locator('main')).toHaveText('Elsewhere')
  }

  test("the diagnostic for the page's stream is a problem", async ({ page, problems }) => {
    const own = await serve()
    try {
      await page.goto(own.origin)
      await frameIn(page)
      await expectFrameDiagnosticIsAProblem(page, problems, own)
    } finally {
      await own.close()
    }
  })

  // A navigation of the page that ended without taking the page is no longer pending.
  for (const ending of ['an empty answer', 'a download', 'a redirected empty answer', 'a redirected download'] as const)
    test(`after a navigation of the page ended in ${ending}, the diagnostic for the page's stream is a problem`, async ({ page, problems }) => {
      const own = await serve()
      try {
        await page.goto(own.origin)
        await frameIn(page)
        const isDownload = ending.includes('download')
        const downloaded = isDownload ? page.waitForEvent('download') : undefined
        const path = ending === 'an empty answer' ? 'empty' : ending === 'a download' ? 'download' : ending === 'a redirected empty answer' ? 'redirect/empty' : 'redirect/download'
        const stayed = await page.goto(`${own.origin}${path}`).then(
          () => false,
          () => true,
        )
        expect(stayed).toBe(true)
        if (downloaded) expect(await (await downloaded).failure()).toBeNull()
        await expectFrameDiagnosticIsAProblem(page, problems, own)
      } finally {
        await own.close()
      }
    })

  test('after a 304 Not Modified navigation with a fragment commits, the diagnostic for the page\'s stream is a problem', async ({ page, problems }) => {
    const own = await serve()
    try {
      await page.goto(`${own.origin}cached`)
      await page.goto(own.origin)
      const revalidated = page.waitForResponse((response) => response.url() === `${own.origin}cached` && response.status() === 304)
      await page.goto(`${own.origin}cached#section`)
      await revalidated
      await frameIn(page)
      await expectFrameDiagnosticIsAProblem(page, problems, own)
    } finally {
      await own.close()
    }
  })
})
