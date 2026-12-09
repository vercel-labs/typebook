import { appendFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { legacyLinksSource } from '../test/support/legacy-links-fixture.ts'
import { startFixtureServer } from './fixture-server.ts'
import { expect, test as base } from './reader.ts'

const test = base.extend<{ separatedRows: void }, { legacyOrigin: string }>({
  legacyOrigin: [async ({}, use) => {
    const server = await startFixtureServer({ port: 0, prepare(root) { appendFileSync(path.join(root, 'src/index.ts'), legacyLinksSource) } })
    try { await use(server.origin) } finally { await server.stop() }
  }, { scope: 'worker' }],
  separatedRows: [async ({ page }, use) => {
    // Separate destinations by more than a viewport so landing on a neighbour cannot pass.
    // The stylesheet arrives before initial fragment navigation, unlike a post-load layout edit.
    await page.route('**/_reader/reader.css', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, body: `${await response.text()}\nmain .page-title { margin-bottom: 1000px; } main li.member { margin-block: 1000px; }` })
    })
    await use()
  }, { auto: true }],
})

const member = (page: Page, id: string) => page.locator(`main li.member[id=${JSON.stringify(id)}]`)
const pagePath = 'classes/index.LegacyLinks.html'
async function fresh(page: Page, origin: string, fragment: string, target = pagePath) {
  await page.goto('about:blank')
  const ready = page.waitForResponse(`${origin}_reader/update`)
  await page.goto(new URL(`${target}#${fragment}`, origin).href)
  // Every newly loaded live page checks for edits made before its subscription.
  // Same-page navigation below must not request anything beyond this check.
  expect(await (await ready).json()).toEqual({ status: 'current' })
}
const hash = (page: Page, value: string) => page.evaluate((value) => { location.hash = value }, value)

// These expectations come from the authored fixture and the previous raw-name format.
// They deliberately don't import the address generator or compatibility helper.
test('old raw member fragments land on the intended rows, including encoded names and supporting prefixes', async ({ page, legacyOrigin }) => {
  const queries: string[] = []
  page.on('request', (request) => {
    if (/\/_reader\/(expansion|inspection)(?:\?|$)/.test(request.url())) queries.push(request.url())
  })
  for (const [old, current] of [
    ['discoverskills', 'discoverSkills'], ['rebuildcache', 'rebuildCache'],
    ['two%20words', 'Two~(20)Words'], ['100%25done', '100~(25)Done'],
    ['caf%C3%A9value', 'caféValue'], ['%5Blegacykey%5D', '[LegacyKey]'],
    ['discover%73kills', 'discoverSkills'], ['parseinput', 'parseInput'],
    ['supporting-LinkOptions-maxretries', 'supporting-LinkOptions-maxRetries'],
    ['retrylimit', 'retryLimit'], ['supporting-linkoptions-retrylimit', 'supporting-linkoptions-retryLimit'],
  ]) {
    await fresh(page, legacyOrigin, old!)
    await expect(member(page, current!)).toBeInViewport()
  }
  expect(queries).toEqual([])
})

test('exact canonical IDs win in both declaration orders and ambiguous old fragments do not guess', async ({ page, legacyOrigin }) => {
  for (const [id, other] of [['count', 'Count'], ['Count', 'count'], ['Title', 'title'], ['title', 'Title'], ['supporting-linkoptions-flag', 'supporting-linkoptions-Flag']]) {
    await fresh(page, legacyOrigin, id!)
    await expect(member(page, id!)).toBeInViewport()
    await expect(member(page, other!)).not.toBeInViewport()
    expect(new URL(page.url()).hash).toBe(`#${id}`)
  }
  // The second ambiguity crosses the main declaration and a supporting type.
  for (const fragment of ['modename', 'supporting-linkoptions-bar', 'unknown-fragment', '%E0%A4%A']) {
    await fresh(page, legacyOrigin, fragment)
    await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(50)
  }
})

test('same-page links and Back/Forward follow legacy destinations without new type requests or history entries', async ({ page, legacyOrigin }) => {
  await fresh(page, legacyOrigin, '')
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.resourceType() === 'document' || /\/_reader\/(expansion|inspection|update)(?:\?|$)/.test(request.url())) requests.push(request.url())
  })
  await page.getByRole('link', { name: 'Jump to skills', exact: true }).click()
  await expect(member(page, 'discoverSkills')).toBeInViewport()
  await hash(page, 'rebuildcache')
  await expect(member(page, 'rebuildCache')).toBeInViewport()
  await hash(page, 'Title')
  await expect(member(page, 'Title')).toBeInViewport()
  await page.goBack()
  await expect(member(page, 'rebuildCache')).toBeInViewport()
  await page.goBack()
  await expect(member(page, 'discoverSkills')).toBeInViewport()
  await page.goForward()
  await expect(member(page, 'rebuildCache')).toBeInViewport()
  await hash(page, 'modename')
  await expect(member(page, 'rebuildCache')).toBeInViewport()
  expect(requests).toEqual([])
})

test('moved supporting pages, compact definitions, and ordinary fragment targets remain usable', async ({ page, legacyOrigin }) => {
  await fresh(page, legacyOrigin, 'retrylimit', 'interfaces/index.linkoptions.html')
  await expect(member(page, 'supporting-linkoptions-retryLimit')).toBeInViewport()
  await fresh(page, legacyOrigin, 'camelcase', 'interfaces/index.CompactLinks.html')
  await expect(page.locator('main .declaration')).toBeInViewport()
  for (const fragment of ['see', 'supporting-linkoptions']) {
    await fresh(page, legacyOrigin, fragment)
    // Find the intended content independently of the fragment mechanism. A
    // duplicate alias must fail by landing elsewhere, not by confusing our locator.
    const destination = fragment === 'see'
      ? page.getByRole('heading', { name: 'See also', exact: true })
      : page.locator(`main [id=${JSON.stringify(fragment)}]`)
    await expect(destination).toBeInViewport()
    expect(new URL(page.url()).hash).toBe(`#${fragment}`)
  }
  await fresh(page, legacyOrigin, 'L5', 'files/src/index.ts.html')
  await expect(page.locator('#L5')).toBeInViewport()
})
