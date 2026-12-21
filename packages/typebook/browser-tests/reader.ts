import { expect, test as base, type Locator, type Page, type Request, type Route } from '@playwright/test'

/**
 * A reader page under test. Every check ends by requiring that the page raised
 * no error and logged none. A check names the errors it causes (a browser logs
 * a failed request it was made to fail). WebKit's native EventSource
 * diagnostic for the page's live stream is accepted while a navigation of the
 * page is pending (`isNativeEventSourceDiagnostic`).
 */
interface ExpectedPageError {
  readonly browser: 'chromium' | 'firefox' | 'webkit'
  readonly name: string
  readonly message: RegExp
}

/** The problems collected from a page under test. */
export interface PageProblems {
  /**
   * Returns the problems collected so far and clears them, so a check that
   * causes a problem on purpose can assert it. Problems collected later, and
   * any a check does not take, still fail the check when it ends.
   */
  readonly take: () => readonly string[]
}

export const test = base.extend<{ expectedConsoleErrors: readonly RegExp[]; expectedPageErrors: readonly ExpectedPageError[]; problems: PageProblems }>({
  expectedConsoleErrors: [[], { option: true }],
  expectedPageErrors: [[], { option: true }],
  problems: [
    async ({ page, browserName, expectedConsoleErrors, expectedPageErrors }, use) => {
      const problems: string[] = []
      const pending = pendingNavigations(page)
      page.on('pageerror', (error) => {
        if (browserName === 'webkit' && pending.size > 0 && isNativeEventSourceDiagnostic(page, error)) return
        if (!expectedPageErrors.some(expected => expected.browser === browserName && expected.name === error.name && expected.message.test(error.message))) problems.push(`error: ${error.message}`)
      })
      page.on('console', (message) => {
        if (message.type() === 'error' && !expectedConsoleErrors.some((expected) => expected.test(message.text()))) problems.push(`console: ${message.text()}`)
      })
      await use({ take: () => problems.splice(0) })
      expect(problems).toEqual([])
    },
    { auto: true },
  ],
})

/**
 * The page's pending navigations: requests to navigate its main frame that
 * have neither committed a document nor failed. A committing response such as
 * 304 Not Modified can finish at the network layer (`requestfinished`) before
 * WebKit commits the new document and tears down the old one (`framenavigated`),
 * leaving EventSource attempts from the outgoing document refused in between.
 * Redirects replace the request they came from so the navigation stays pending
 * across the hop. A navigation that ends in a download or an empty answer never
 * commits and ends with `requestfailed`.
 */
function pendingNavigations(page: Page): ReadonlySet<Request> {
  const pending = new Set<Request>()
  page.on('request', (request) => {
    if (!request.isNavigationRequest() || !ofMainFrame(page, request)) return
    const previous = request.redirectedFrom()
    if (previous) pending.delete(previous)
    pending.add(request)
  })
  page.on('requestfailed', (request) => pending.delete(request))
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return
    const committed = withoutHash(frame.url())
    for (const request of pending) {
      if (withoutHash(request.url()) === committed) {
        pending.clear()
        return
      }
    }
  })
  return pending
}

function withoutHash(address: string): string {
  try {
    const url = new URL(address)
    url.hash = ''
    return url.href
  } catch {
    return address
  }
}

/** `request.frame()` throws for a navigation that is creating its frame. */
function ofMainFrame(page: Page, request: Request): boolean {
  try {
    return request.frame() === page.mainFrame()
  } catch {
    return false
  }
}

/**
 * Whether an error is WebKit's native EventSource diagnostic for this page's
 * live stream.
 *
 * While a navigation of a page is pending, WebKit starts no new request for
 * that page. A stream that comes due then is never sent, whether the reader
 * opens it or the browser retries one the server ended. WebKit logs an error
 * that mentions access control, and Playwright reports that line as a page
 * error. The reader hears the stream fail and tries again
 * (`pending-navigation.spec.ts`).
 *
 * The diagnostic has an empty stack, which an error a script throws does not,
 * and it names this page's origin and `/_reader/events` exactly. The caller
 * accepts it only while a navigation of the page is pending.
 */
function isNativeEventSourceDiagnostic(page: Page, error: Error): boolean {
  if (error.stack !== '') return false
  const { protocol, host } = new URL(page.url())
  // Playwright splits the logged line at its first colon, which ends the scheme.
  return error.name === `EventSource cannot load ${protocol.slice(0, -1)}` && error.message === `/${host}/_reader/events due to access control checks.`
}

export { expect }

/** A request a check has made the reader wait for, until the check lets it through. */
export interface HeldRequests {
  /** Resolves once a matching request is waiting. */
  readonly waiting: Promise<void>
  /** How many matching requests the page has made. */
  readonly count: () => number
  readonly release: () => void
}

/** Holds the page's matching requests, so a check can act while an answer is outstanding. */
export async function hold(page: Page, url: string | RegExp): Promise<HeldRequests> {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let arrived!: () => void
  const waiting = new Promise<void>((resolve) => (arrived = resolve))
  let count = 0
  await page.route(url, async (route) => {
    count++
    arrived()
    await released
    await route.continue()
  })
  return { waiting, count: () => count, release }
}

/** Fails the page's first matching request as an unavailable service would; later ones reach the reader. */
export async function failOnce(page: Page, url: string | RegExp): Promise<{ readonly attempts: () => number }> {
  let attempts = 0
  await page.route(url, (route: Route) => (attempts++ === 0 ? route.fulfill({ status: 503, body: 'unavailable' }) : route.continue()))
  return { attempts: () => attempts }
}

/** A color a theme property resolves to on the page now, as an element using it would compute it. */
export function themeColor(page: Page, property: string): Promise<string> {
  return page.evaluate((property) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${property})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, property)
}

/** Requires that a box lies within the viewport's width. */
export async function expectWithinViewport(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox()
  const width = page.viewportSize()!.width
  expect(box, 'the element is rendered').not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 0.5)
}

/** Requires that a box lies wholly within the window, in both directions. */
export async function expectWithinWindow(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox()
  const { width, height } = page.viewportSize()!
  expect(box, 'the element is rendered').not.toBeNull()
  expect(box!.x, 'left edge').toBeGreaterThanOrEqual(-0.5)
  expect(box!.y, 'top edge').toBeGreaterThanOrEqual(-0.5)
  expect(box!.x + box!.width, 'right edge').toBeLessThanOrEqual(width + 0.5)
  expect(box!.y + box!.height, 'bottom edge').toBeLessThanOrEqual(height + 0.5)
}

/** Requires that the page itself does not scroll sideways. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'the page is no wider than the viewport').toBeLessThanOrEqual(client)
}

export const phone = { width: 390, height: 844 } as const
