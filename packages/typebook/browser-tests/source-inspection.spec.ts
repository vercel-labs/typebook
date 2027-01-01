// A reader inspects the second trace overload and its Receipt return type on the same line.
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { receiptSpecimenSource } from '../test/support/availability-fixture.ts'
import { startFixtureServer } from './fixture-server.ts'
import { expect, phone, test as base } from './reader.ts'

const test = base.extend<{}, { sourceOrigin: string }>({
  sourceOrigin: [
    async ({}, use) => {
      const server = await startFixtureServer({
        port: 0,
        prepare(root) {
          writeFileSync(path.join(root, 'src/index.ts'), receiptSpecimenSource)
          writeFileSync(path.join(root, 'documentation/typebook.json'), JSON.stringify({ name: 'Parcels' }))
          rmSync(path.join(root, 'documentation/onboarding'), { recursive: true, force: true })
          rmSync(path.join(root, 'documentation/chapters.json'), { force: true })
        },
      })
      try {
        await use(server.origin)
      } finally {
        await server.stop()
      }
    },
    { scope: 'worker' },
  ],
})

const inspectionEndpoint = /\/_reader\/inspection\?/

/** Derives a name's exact source offset and 1-based line number from unique authored text. */
function offsetOf(source: string, uniqueAnchor: string, token: string): { readonly at: number; readonly line: number } {
  const anchorAt = source.indexOf(uniqueAnchor)
  if (anchorAt < 0 || source.indexOf(uniqueAnchor, anchorAt + 1) !== -1) {
    throw new Error(`Expected unique anchor: ${uniqueAnchor}`)
  }
  const tokenInAnchor = uniqueAnchor.indexOf(token)
  if (tokenInAnchor < 0 || uniqueAnchor.indexOf(token, tokenInAnchor + 1) !== -1) {
    throw new Error(`Expected unique token ${JSON.stringify(token)} inside ${JSON.stringify(uniqueAnchor)}`)
  }
  const at = anchorAt + tokenInAnchor
  return { at, line: source.slice(0, at).split('\n').length }
}

const trace2 = offsetOf(receiptSpecimenSource, 'export function trace(ids: readonly string[]): readonly Receipt[]', 'trace')
const receiptOn55 = offsetOf(receiptSpecimenSource, 'export function trace(ids: readonly string[]): readonly Receipt[]', 'Receipt')

const preview = (page: Page) => page.locator('harness-type-inspector:popover-open')
const inline = (page: Page) => page.locator('harness-type-inspector[data-mode="inline"]')
const tokenOnLine = (page: Page, target: { readonly at: number; readonly line: number }): Locator =>
  page.locator(`#L${target.line} .inspectable[data-at="${target.at}"]`)
const showFullType = (page: Page) => preview(page).getByRole('button', { name: 'Show full type' })
const expandButton = (page: Page) => inline(page).getByRole('button', { name: 'Expand type', exact: true })
const collapseButton = (page: Page) => inline(page).getByRole('button', { name: 'Collapse type', exact: true })
const fullExpandButton = (page: Page) => inline(page).getByRole('button', { name: 'Fully expand type', exact: true })
const closeButton = (page: Page) => inline(page).getByRole('button', { name: 'Close type inspector', exact: true })

interface RecordedInspectionRequest {
  readonly at: number
  readonly level: number
}

function trackInspectionRequests(page: Page): RecordedInspectionRequest[] {
  const requests: RecordedInspectionRequest[] = []
  page.on('request', (request) => {
    if (!inspectionEndpoint.test(request.url())) return
    const params = new URL(request.url()).searchParams
    requests.push({ at: Number(params.get('at')), level: Number(params.get('level') ?? '0') })
  })
  return requests
}

async function focusToken(locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded()
  await locator.focus()
}

test('the selected overload opens below its line, expands its own return type, and returns focus on close', async ({ page, sourceOrigin }) => {
  expect(trace2.line).toBe(55)

  const requests = trackInspectionRequests(page)
  await page.goto(`${sourceOrigin}files/src/index.ts.html`)

  const selected = tokenOnLine(page, trace2)
  await expect(selected).toBeVisible()
  await expect(page.locator('harness-type-inspector')).toHaveCount(0)
  expect(requests, 'opening the source file must ask about no name').toEqual([])

  await focusToken(selected)
  await expect(preview(page)).toHaveAttribute('aria-label', 'Type of trace')
  await expect(preview(page).locator('.signature')).toHaveText('function trace(ids: readonly string[]): readonly Receipt[]')
  await expect(showFullType(page)).toBeVisible()
  expect(requests).toEqual([{ at: trace2.at, level: 0 }])

  await page.keyboard.press('Tab')
  await expect(showFullType(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(inline(page)).toBeFocused()
  await expect(inline(page)).toHaveAttribute('role', 'region')
  await expect(preview(page)).toHaveCount(0)
  expect(await inline(page).evaluate((el) => el.previousElementSibling?.id)).toBe('L55')
  await expect(inline(page).locator('.documentation')).toContainText('Trace several parcels at once.')
  await expect(inline(page).locator('.documentation')).not.toContainText('Trace one parcel by its id.')

  const signature = inline(page).locator('.signature')
  await expect(expandButton(page)).toBeEnabled()
  await expandButton(page).focus()
  await expect(expandButton(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(signature).toContainText('function trace(ids: readonly string[]): readonly ')
  await expect(signature).toContainText('parcel')
  await expect(signature).toContainText('signedBy: string')
  await expect(signature).not.toContainText('trace(id: string)')
  await expect(signature).not.toContainText('string | readonly string[]')
  await expect(signature).toHaveText(/\[\]$/)

  const shown = await signature.locator('code').innerText()
  expect(shown).toContain('\n  parcel: {\n    readonly id: string\n')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { Object.assign(window, { copiedType: text }) },
    } })
  })
  await inline(page).getByRole('button', { name: 'Copy type' }).click()
  expect(await page.evaluate(() => (window as Window & { copiedType?: string }).copiedType)).toBe(shown)

  await expect(fullExpandButton(page)).toBeEnabled()
  await fullExpandButton(page).click()
  await expect(signature).toContainText('function trace(ids: readonly string[]): readonly ')
  await expect(signature).toContainText('street: string')
  await expect(signature).toContainText('city')

  await closeButton(page).click()
  await expect(inline(page)).toHaveCount(0)
  await expect(selected).toBeFocused()
  await expect(preview(page)).toHaveCount(0)

  expect(requests.length).toBeGreaterThanOrEqual(2)
  expect(requests.every((req) => req.at === trace2.at)).toBe(true)
})

test('the return-type name unfolds Parcel and Address and reuses loaded levels', async ({ page, sourceOrigin }) => {
  expect(receiptOn55.line).toBe(55)

  const requests = trackInspectionRequests(page)
  await page.goto(`${sourceOrigin}files/src/index.ts.html`)
  expect(requests).toEqual([])

  const receiptToken = tokenOnLine(page, receiptOn55)
  await focusToken(receiptToken)
  await expect(preview(page)).toHaveAttribute('aria-label', 'Type of Receipt')
  await expect(showFullType(page)).toBeVisible()
  expect(requests).toEqual([{ at: receiptOn55.at, level: 0 }])

  await showFullType(page).click()
  await expect(inline(page)).toBeFocused()
  expect(await inline(page).evaluate((el) => el.previousElementSibling?.id)).toBe('L55')
  await expect(inline(page).locator('.documentation')).toContainText('What a courier hands back once a parcel is delivered.')
  expect(requests).toEqual([{ at: receiptOn55.at, level: 0 }])

  const signature = inline(page).locator('.signature')
  await fullExpandButton(page).click()
  await expect(signature).toContainText('readonly street: string')
  await expect(signature).toContainText('readonly region: Region')
  await expect(inline(page).locator('p.limit')).toHaveText('Expanded as far as the reader shows.')
  await expect(expandButton(page)).toBeDisabled()

  const countAfterFull = requests.length
  await collapseButton(page).click()
  await expect(signature).not.toContainText('readonly region: Region')
  await expandButton(page).click()
  await expect(signature).toContainText('readonly region: Region')
  expect(requests.length, 'revisiting loaded levels sends no additional inspection requests').toBe(countAfterFull)
  expect(requests.every((req) => req.at === receiptOn55.at)).toBe(true)
})

test('a long signature wraps cleanly beside Close on a phone', async ({ page, sourceOrigin }) => {
  await page.setViewportSize(phone)
  await page.goto(`${sourceOrigin}files/src/index.ts.html`)
  const selected = tokenOnLine(page, trace2)
  await focusToken(selected)
  await showFullType(page).click()

  const signature = inline(page).locator('.signature')
  const pre = signature.locator('pre.highlighted')
  const close = closeButton(page)
  await close.scrollIntoViewIfNeeded()
  await expect.poll(() => pre.locator('[data-axm-inline="group"][data-axm-inline-state="break"]').count()).toBeGreaterThan(0)
  await expect.poll(() => pre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

  const button = (await close.boundingBox())!
  const metrics = await signature.evaluate((element) => {
    const code = element.querySelector('code')!
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const rects: DOMRect[] = []
    while (walker.nextNode()) {
      if (!walker.currentNode.nodeValue?.trim()) continue
      range.selectNodeContents(walker.currentNode)
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) rects.push(rect)
      }
    }
    const first = rects[0]!
    return {
      scrolled: element.scrollWidth - element.clientWidth,
      maxRight: Math.max(...rects.map((rect) => rect.right)),
      firstMiddle: first.top + first.height / 2,
      visualLines: new Set(rects.map((rect) => Math.round(rect.top))).size,
    }
  })
  expect(metrics.scrolled).toBeLessThanOrEqual(1)
  expect(metrics.visualLines).toBeGreaterThan(1)
  expect(metrics.firstMiddle).toBeGreaterThan(button.y)
  expect(metrics.firstMiddle).toBeLessThan(button.y + button.height)
  expect(metrics.maxRight).toBeLessThanOrEqual(button.x)

  await close.click()
  await expect(selected).toBeFocused()
})
