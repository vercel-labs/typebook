// A page kept open while its development reader is restarted must ask the new
// reader for its current sources. A source revision is local to one lifetime.
import { readFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from './project.ts'
import { hold } from './reader.ts'

const earlier = 'Deliver a parcel and return its receipt.'
const edited = 'Deliver a parcel to its new destination.'

// Browsers may log the connections deliberately refused or interrupted below.
// WebKit words a refused connection by platform: "the server" on macOS, the host and the reason on Linux.
test.use({ expectedConsoleErrors: [/ERR_CONNECTION_REFUSED|ERR_FAILED|Could not connect to the server|^Failed to load resource: Could not connect to 127\.0\.0\.1: Connection refused$|Failed to load resource: the server responded with a status of (?:404|502|503)|Firefox can’t establish a connection to the server at http:\/\/127\.0\.0\.1:\d+\/_reader\/events/] })

test('an open page catches an edit made while the reader was stopped, retaining its address and requested detail', async ({ page, project }) => {
  const address = `${project.origin}functions/index.deliver.html?from=restart#index-deliver`
  const subscribed = page.waitForResponse(`${project.origin}_reader/events`)
  await page.goto(address)
  await subscribed
  const definition = page.locator('#index-deliver')
  const signature = definition.locator('.signature')
  await expect(page.locator('main > .summary')).toHaveText(earlier)
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(signature).toHaveAttribute('data-level', '1')
  await page.evaluate(() => Object.assign(window, { openBeforeRestart: true }))

  await project.restart(() => {
    project.edit('src/index.ts',
      [`/** ${earlier} */`, `/** ${edited} */`],
      ['  readonly street: string\n', '  readonly street: string\n  readonly postcode: string\n'],
    )
  })

  await expect(page.locator('main > .summary')).toHaveText(edited, { timeout: 15_000 })
  await expect(page).toHaveURL(address)
  expect(await page.evaluate(() => 'openBeforeRestart' in window)).toBe(true)
  await expect(signature).toHaveAttribute('data-level', '1')
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly postcode: string')
  await expect(page.locator('#reader-update')).toBeHidden()
})

for (const status of [404, 502]) test(`a page resumes live updates after its event route first answers ${status}`, async ({ page, project }) => {
  const events = `${project.origin}_reader/events`
  let attempts = 0
  let failed!: () => void
  const failure = new Promise<void>(resolve => { failed = resolve })
  await page.route(events, async route => {
    if (attempts++ === 0) {
      await route.fulfill({ status, contentType: 'text/plain', body: 'Reader is restarting' })
      failed()
    } else await route.continue()
  })
  const address = `${project.origin}functions/index.deliver.html?from=route-recovery#index-deliver`
  await page.goto(address)
  // WebKit reports a rejected event stream as a failed request rather than a
  // response. Wait for the injected failure, then observe recovery in the page.
  await failure
  await expect(page.locator('main > .summary')).toHaveText(earlier)

  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])

  await expect(page.locator('main > .summary')).toHaveText(edited, { timeout: 15_000 })
  await expect(page).toHaveURL(address)
  await expect(page.locator('#reader-update')).toBeHidden()
})

test('an edit between the document and its first subscription reaches the open page', async ({ page, project }) => {
  const events = await hold(page, `${project.origin}_reader/events`)
  const address = `${project.origin}functions/index.deliver.html?from=first-subscription#index-deliver`
  await page.goto(address)
  await events.waiting
  await expect(page.locator('main > .summary')).toHaveText(earlier)
  await page.evaluate(() => Object.assign(window, { originalDocument: true }))

  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
  // The server has the edit before this page subscribes; no revision event can
  // tell the page about it. Only the first ready message can close this gap.
  await expect.poll(async () => (await page.request.get(address)).text()).toContain(edited)
  events.release()

  await expect(page.locator('main > .summary')).toHaveText(edited)
  await expect(page).toHaveURL(address)
  expect(await page.evaluate(() => 'originalDocument' in window)).toBe(true)
  await expect(page.locator('#reader-update')).toBeHidden()
})

test('renewing an unchanged live subscription does not request another page or type answer', async ({ page, project }) => {
  const events = `${project.origin}_reader/events`
  let subscriptions = 0
  const queries: string[] = []
  page.on('request', request => {
    if (request.url() === events) subscriptions++
    else if (/\/_reader\/(update|expansion|inspection)(?:\?|$)/.test(request.url())) queries.push(request.url())
  })
  const initial = page.waitForResponse(`${project.origin}_reader/update`)
  await page.goto(`${project.origin}functions/index.deliver.html`)
  expect((await initial).ok()).toBe(true)
  await expect(page.locator('main > .summary')).toHaveText(earlier)

  // These are the server's real five-second stream renewals. The third request
  // proves the browser received and processed the second ready message.
  await expect.poll(() => subscriptions, { timeout: 18_000 }).toBeGreaterThanOrEqual(3)
  expect(queries).toEqual([`${project.origin}_reader/update`])
  await expect(page.locator('#reader-update')).toBeHidden()
})

for (const answer of ['prepared page', 'failure', 'lost connection'] as const) test(`a delayed ${answer} from before a newer edit never replaces the current page or shows an obsolete error`, async ({ page, project }) => {
  const update = `${project.origin}_reader/update`
  const initial = page.waitForResponse(update)
  await page.goto(`${project.origin}functions/index.deliver.html`)
  await (await initial).finished()
  await expect(page.locator('main > .summary')).toHaveText(earlier)

  // If a renewal becomes due, hold it until the queued newer edit arrives.
  // Recovery must come from that edit, not an unrelated future ready message.
  const renewal = await hold(page, `${project.origin}_reader/events`)

  // Observe what was actually shown, including transient changes, rather than
  // accepting a stale page or error that happens to be replaced by the end.
  await page.evaluate(() => {
    const observations = { changes: 0, summaries: [] as string[], errors: [] as string[] }
    Object.assign(window, { recoveryObservations: observations })
    document.addEventListener('reader-sources-changed', () => observations.changes++)
    new MutationObserver(() => {
      observations.summaries.push(document.querySelector('main > .summary')?.textContent?.trim() ?? '')
      const notice = document.querySelector<HTMLElement>('#reader-update')
      if (notice && !notice.hidden) observations.errors.push(notice.textContent ?? '')
    }).observe(document.body, { childList: true, subtree: true, attributes: true })
  })
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let captured!: () => void
  const waiting = new Promise<void>(resolve => { captured = resolve })
  let requests = 0
  await page.route(update, async route => {
    if (requests++ > 0) return route.continue()
    const response = await route.fetch()
    expect(await response.text()).toContain(edited)
    captured()
    await released
    if (answer === 'lost connection') await route.abort('failed')
    else if (answer === 'failure') await route.fulfill({ status: 503, body: 'An earlier reader is unavailable' })
    else await route.fulfill({ response })
  })
  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
  await waiting
  const latest = 'Deliver a parcel with its updated delivery instructions.'
  project.edit('src/index.ts', [`/** ${edited} */`, `/** ${latest} */`])
  await expect.poll(() => page.evaluate(() => (window as unknown as { recoveryObservations: { changes: number } }).recoveryObservations.changes)).toBeGreaterThanOrEqual(2)
  release()

  await expect(page.locator('main > .summary')).toHaveText(latest)
  await expect(page.locator('#reader-update')).toBeHidden()
  const observed = await page.evaluate(() => (window as unknown as { recoveryObservations: { summaries: string[]; errors: string[] } }).recoveryObservations)
  expect(observed.summaries).not.toContain(edited)
  expect(observed.errors).toEqual([])
  renewal.release()
})

test('resetting a type while a page update is in flight keeps the reader’s newer choice', async ({ page, project }) => {
  const update = `${project.origin}_reader/update`
  const initial = page.waitForResponse(update)
  await page.goto(`${project.origin}functions/index.deliver.html`)
  await (await initial).finished()
  const definition = page.locator('#index-deliver')
  const signature = definition.locator('.signature')
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(signature).toHaveAttribute('data-level', '1')

  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let captured!: () => void
  const waiting = new Promise<void>(resolve => { captured = resolve })
  let requests = 0
  await page.route(update, async route => {
    if (requests++ > 0) return route.continue()
    const response = await route.fetch()
    expect(await response.text()).toContain(edited)
    captured()
    await released
    await route.fulfill({ response })
  })
  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
  await waiting

  // The prepared page holds the expanded view. The reader chooses less detail
  // before it arrives, so that older request must not reopen the type.
  await definition.getByRole('button', { name: 'Reset to compact definition', exact: true }).click()
  await expect(signature).toHaveAttribute('data-level', '0')
  await page.evaluate(() => {
    const levels: string[] = []
    Object.assign(window, { recoveryLevels: levels })
    new MutationObserver(() => {
      levels.push(document.querySelector('#index-deliver .signature')?.getAttribute('data-level') ?? '')
    }).observe(document.querySelector('main')!, { childList: true, subtree: true, attributes: true })
  })
  release()

  await expect(page.locator('main > .summary')).toHaveText(edited)
  await expect(signature).toHaveAttribute('data-level', '0')
  const levels = await page.evaluate(() => (window as unknown as { recoveryLevels: string[] }).recoveryLevels)
  expect(levels).not.toContain('1')
  await expect(page.locator('#reader-update')).toBeHidden()
})

test.describe('a real HTTP request cancelled by departure', () => {
  // WebKit reports this native diagnostic even though the fetch rejection is
  // caught: the request is cancelled, and neither window.error nor
  // unhandledrejection fires. A real HTTP proxy reproduces it without routing.
  // All application failures and other page errors remain unexpected.
  test.use({ expectedPageErrors: [{
    browser: 'webkit',
    name: 'Fetch API cannot load http',
    message: /^\/127\.0\.0\.1:\d+\/_reader\/update due to access control checks\.$/,
  }] })
  test('leaving before initial revalidation finishes abandons that answer and Back reads current sources', async ({ page, project }, testInfo) => {
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    let captured!: () => void
    const waiting = new Promise<void>(resolve => { captured = resolve })
    let updates = 0
    // Hold real HTTP, not a browser interception: WebKit reports a synthetic
    // cross-origin diagnostic for a cancelled fetch after its document left.
    const proxy = createServer((request, response) => {
      const upstream = httpRequest(new URL(request.url!, project.origin), { method: request.method, headers: request.headers }, answer => {
        const send = () => {
          if (response.destroyed) return
          response.writeHead(answer.statusCode!, answer.headers)
          answer.pipe(response)
        }
        if (request.method === 'POST' && request.url === '/_reader/update' && updates++ === 0) {
          captured()
          void released.then(send)
        } else send()
      })
      // Closing the upload is normal. Closing the response means this browser
      // no longer owns the corresponding upstream request or event stream.
      response.on('close', () => upstream.destroy())
      upstream.on('error', error => {
        if (!response.destroyed) response.destroy(error)
      })
      request.pipe(upstream)
    })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/`
    try {
      await page.addInitScript(() => {
        addEventListener('pagehide', () => sessionStorage.setItem('recovery-page-hidden', 'yes'))
        addEventListener('pageshow', event => sessionStorage.setItem('recovery-page-restored', String(event.persisted)))
      })
      const address = `${origin}functions/index.deliver.html?from=back#index-deliver`
      await page.goto(address)
      await waiting
      await expect(page.locator('main > .summary')).toHaveText(earlier)

      // Queue another revision behind the held initial request. Neither the
      // obsolete reply nor its cancellation should surface as a page error.
      await page.evaluate(() => {
        Object.assign(window, { recoveryPendingChanges: 0 })
        document.addEventListener('reader-sources-changed', () => (window as unknown as { recoveryPendingChanges: number }).recoveryPendingChanges++)
      })
      const beforeDeparture = 'Deliver a parcel while this page is still open.'
      project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${beforeDeparture} */`])
      await expect.poll(() => page.evaluate(() => (window as unknown as { recoveryPendingChanges: number }).recoveryPendingChanges)).toBeGreaterThanOrEqual(1)

      // The old document's fetch is still pending when a real link leaves it.
      // Its eventual rejection belongs to that abandoned reading, not an error
      // to report in either the old document or the destination.
      await page.getByRole('navigation', { name: 'Documentation sections' }).getByRole('link', { name: 'Files', exact: true }).click()
      await expect(page).toHaveURL(`${origin}files/index.html`)
      expect(await page.evaluate(() => sessionStorage.getItem('recovery-page-hidden'))).toBe('yes')
      release()

      project.edit('src/index.ts', [`/** ${beforeDeparture} */`, `/** ${edited} */`])
      await expect.poll(async () => (await page.request.get(address)).text()).toContain(edited)
      await page.goBack()
      await expect(page).toHaveURL(address)
      await expect(page.locator('main > .summary')).toHaveText(edited)
      await expect(page.locator('#reader-update')).toBeHidden()
      // Whether Back reuses a document is the browser's choice. Record which path
      // this run exercised rather than requiring a particular cache policy.
      testInfo.annotations.push({ type: 'back-forward-cache', description: await page.evaluate(() => sessionStorage.getItem('recovery-page-restored') ?? 'not reported') })
    } finally {
      release()
      await page.close()
      proxy.closeAllConnections()
      await new Promise<void>(resolve => proxy.close(() => resolve()))
    }
  })
})

test('cancelling a cross-document navigation leaves the current page listening for edits', async ({ page, project }) => {
  const initial = page.waitForResponse(`${project.origin}_reader/update`)
  const address = `${project.origin}functions/index.deliver.html`
  await page.goto(address)
  await (await initial).finished()
  const cancelled = page.waitForEvent('console', message => message.text() === 'Cancelled navigation; waiting for the source edit')
  const resumed = page.evaluate(async ({ destination, edited }) => {
    // Keep this observation in the existing document. WebKit's automation
    // layer otherwise waits for the cancelled navigation before new queries.
    const current = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('main > .summary')?.textContent?.trim() !== edited) return
        observer.disconnect()
        resolve()
      })
      observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    })
    window.navigation.addEventListener('navigate', event => {
      if (event.destination.url === destination) event.preventDefault()
    }, { once: true })
    const navigation = window.navigation.navigate(destination)
    const outcomes = await Promise.allSettled([navigation.committed, navigation.finished])
    for (const outcome of outcomes) {
      if (outcome.status !== 'rejected') throw new Error('Navigation unexpectedly completed')
      if (!(outcome.reason instanceof DOMException) || outcome.reason.name !== 'AbortError') throw outcome.reason
    }
    console.info('Cancelled navigation; waiting for the source edit')
    await current
    return {
      address: location.href,
      summary: document.querySelector('main > .summary')?.textContent?.trim(),
      noticeHidden: document.querySelector<HTMLElement>('#reader-update')?.hidden,
    }
  }, { destination: `${project.origin}files/index.html`, edited })
  await cancelled
  project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
  expect(await resumed).toEqual({ address, summary: edited, noticeHidden: true })
})

test.describe('an interrupted connection while the page remains in use', () => {
  test.use({ expectedConsoleErrors: [/Failed to load resource: net::ERR_FAILED/] })
  test('retries a lost update through the next live subscription without showing Reload', async ({ page, project }) => {
    const update = `${project.origin}_reader/update`
    const initial = page.waitForResponse(update)
    const address = `${project.origin}functions/index.deliver.html`
    await page.goto(address)
    await (await initial).finished()
    await page.evaluate(() => {
      const notices: string[] = []
      Object.assign(window, { recoveryNotices: notices })
      new MutationObserver(() => {
        const notice = document.querySelector<HTMLElement>('#reader-update')
        if (notice && !notice.hidden) notices.push(notice.textContent ?? '')
      }).observe(document.body, { childList: true, subtree: true, attributes: true })
    })
    let attempts = 0
    await page.route(update, route => attempts++ === 0 ? route.abort('failed') : route.continue())
    project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
    await expect(page.locator('main > .summary')).toHaveText(edited, { timeout: 15_000 })
    expect(attempts).toBeGreaterThanOrEqual(2)
    await expect(page.locator('#reader-update')).toBeHidden()
    expect(await page.evaluate(() => (window as unknown as { recoveryNotices: string[] }).recoveryNotices)).toEqual([])
    await expect(page).toHaveURL(address)
  })
})

test.describe('a reader that answers with a failure', () => {
  test.use({ expectedConsoleErrors: [/Failed to load resource: the server responded with a status of 503|The page could not be updated:/] })
  for (const answer of [
    { name: 'an explicit server error', status: 503, body: 'The reader cannot prepare this page.' },
    { name: 'a malformed complete response', status: 200, body: '<not-json>' },
  ]) test(`reports ${answer.name} and offers Reload`, async ({ page, project }) => {
    const update = `${project.origin}_reader/update`
    const initial = page.waitForResponse(update)
    const address = `${project.origin}functions/index.deliver.html`
    await page.goto(address)
    await (await initial).finished()
    await page.route(update, route => route.fulfill({ status: answer.status, contentType: 'application/json', body: answer.body }))
    project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
    await expect(page.locator('#reader-update')).toContainText('This page could not be updated to the current sources.')
    await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible()
    await expect(page.locator('main > .summary')).toHaveText(earlier)
    await expect(page).toHaveURL(address)
  })
})

test.describe('downloads leave the reader available', () => {
  const contents = 'Reader download fixture.\n'
  test.use({ written: { 'download.txt': contents } })
  for (const mode of ['link attribute', 'server attachment'] as const) test(`a ${mode} download keeps the original page listening for edits`, async ({ page, project }) => {
    const initial = page.waitForResponse(`${project.origin}_reader/update`)
    const address = `${project.origin}functions/index.deliver.html`
    await page.goto(address)
    await (await initial).finished()
    // Use an actual attachment response. WebKit does not create a browser
    // download for a navigation response fulfilled by Playwright's router.
    // Serve opaque bytes so Linux WebKit downloads them instead of displaying text.
    const attachment = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="reader-notes.txt"' })
      response.end(contents)
    })
    let file = `${project.origin}_media/download.txt`
    if (mode === 'server attachment') {
      await new Promise<void>(resolve => attachment.listen(0, '127.0.0.1', resolve))
      file = `http://127.0.0.1:${(attachment.address() as AddressInfo).port}/download.txt`
    }
    try {
      await page.evaluate(({ file, mode }) => {
        Object.assign(window, { recoveryDownloadDocument: true })
        const link = document.createElement('a')
        link.href = file
        link.textContent = 'Download reader notes'
        if (mode === 'link attribute') link.download = 'reader-notes.txt'
        document.querySelector('main')!.append(link)
      }, { file, mode })
      const received = { subscriptions: 0, updates: 0 }
      page.on('response', response => {
        if (!response.ok()) return
        if (response.url() === `${project.origin}_reader/events`) received.subscriptions++
        if (response.url() === `${project.origin}_reader/update`) received.updates++
      })
      const downloaded = page.waitForEvent('download')
      await page.getByRole('link', { name: 'Download reader notes', exact: true }).click()
      const download = await downloaded
      expect(await download.failure()).toBeNull()
      expect(download.suggestedFilename()).toBe('reader-notes.txt')
      const saved = await download.path()
      expect(saved).not.toBeNull()
      expect(await readFile(saved!, 'utf8')).toBe(contents)
      project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
      await expect(page.locator('main > .summary')).toHaveText(edited, { timeout: 20_000 })
      expect(received.updates).toBeGreaterThanOrEqual(1)
      await expect.poll(() => received.subscriptions, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
      expect(await page.evaluate(() => 'recoveryDownloadDocument' in window)).toBe(true)
      await expect(page.locator('#reader-update')).toBeHidden()
      await expect(page).toHaveURL(address)
    } finally {
      attachment.closeAllConnections()
      await new Promise<void>(resolve => attachment.close(() => resolve()))
    }
  })
})

test('a link that answers 204 keeps the original page listening for edits', async ({ page, project }) => {
  const initial = page.waitForResponse(`${project.origin}_reader/update`)
  const address = `${project.origin}functions/index.deliver.html`
  await page.goto(address)
  await (await initial).finished()
  let answer!: () => void
  const answered = new Promise<void>(resolve => { answer = resolve })
  const noContent = createServer((_request, response) => {
    response.writeHead(204)
    response.end()
    answer()
  })
  await new Promise<void>(resolve => noContent.listen(0, '127.0.0.1', resolve))
  try {
    const destination = `http://127.0.0.1:${(noContent.address() as AddressInfo).port}/no-content`
    const watching = page.waitForEvent('console', message => message.text() === 'Watching for edits after no-content navigation')
    // A 204 has no replacement document. Keep the observation in the original
    // document because automation may wait for a navigation that never commits.
    const reading = page.evaluate(({ destination, edited }) => new Promise<{ address: string; summary: string; noticeHidden: boolean | undefined }>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('The original page stopped receiving edits after a 204 response')), 20_000)
      const observer = new MutationObserver(() => {
        const summary = document.querySelector('main > .summary')?.textContent?.trim()
        if (summary !== edited) return
        clearTimeout(deadline)
        observer.disconnect()
        resolve({ address: location.href, summary, noticeHidden: document.querySelector<HTMLElement>('#reader-update')?.hidden === true })
      })
      observer.observe(document.body, { childList: true, subtree: true, attributes: true })
      const link = document.createElement('a')
      link.href = destination
      link.textContent = 'Keep reading'
      document.querySelector('main')!.append(link)
      console.info('Watching for edits after no-content navigation')
    }), { destination, edited })
    const observed = reading.then(value => ({ value }), error => ({ error }))
    await watching
    const received = { subscriptions: 0, updates: 0 }
    page.on('response', response => {
      if (!response.ok()) return
      if (response.url() === `${project.origin}_reader/events`) received.subscriptions++
      if (response.url() === `${project.origin}_reader/update`) received.updates++
    })
    await page.getByRole('link', { name: 'Keep reading', exact: true }).click({ noWaitAfter: true })
    await answered
    project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
    const result = await observed
    if ('error' in result) throw result.error
    expect(result.value).toEqual({ address, summary: edited, noticeHidden: true })
    expect(received.updates).toBeGreaterThanOrEqual(1)
    await expect.poll(() => received.subscriptions, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
  } finally {
    noContent.closeAllConnections()
    await new Promise<void>(resolve => noContent.close(() => resolve()))
  }
})

test('an edit while a destination is loading causes no false error and Back reads current sources', async ({ page, project }) => {
  const initial = page.waitForResponse(`${project.origin}_reader/update`)
  const address = `${project.origin}functions/index.deliver.html`
  await page.goto(address)
  await (await initial).finished()
  const destination = `${project.origin}files/index.html`
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let requested!: () => void
  const waiting = new Promise<void>(resolve => { requested = resolve })
  await page.route(destination, async route => {
    requested()
    await released
    await route.continue()
  })
  await page.evaluate(() => {
    const errors: string[] = []
    new MutationObserver(() => {
      const notice = document.querySelector<HTMLElement>('#reader-update')
      if (notice && !notice.hidden) errors.push(notice.textContent ?? '')
    }).observe(document.body, { childList: true, subtree: true, attributes: true })
    addEventListener('pagehide', () => sessionStorage.setItem('recovery-pending-navigation-errors', JSON.stringify(errors)))
  })
  const click = page.getByRole('navigation', { name: 'Documentation sections' }).getByRole('link', { name: 'Files', exact: true }).click({ noWaitAfter: true })
  await waiting
  try {
    project.edit('src/index.ts', [`/** ${earlier} */`, `/** ${edited} */`])
    // Some browsers suspend the old document's network while another document
    // loads. The source edit must be real, but need not render before departure.
    await expect.poll(async () => (await page.request.get(address)).text()).toContain(edited)
  } finally {
    release()
  }
  await click
  await expect(page).toHaveURL(destination)
  expect(await page.evaluate(() => sessionStorage.getItem('recovery-pending-navigation-errors'))).toBe('[]')
  await expect(page.locator('#reader-update')).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(address)
  await expect(page.locator('main > .summary')).toHaveText(edited)
  await expect(page.locator('#reader-update')).toBeHidden()
})
