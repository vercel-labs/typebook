import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Browser, Page } from '@playwright/test'
import { startDevelopmentReader } from '../src/development-reader.ts'
import { createLiveInstallationFixture } from '../test/fixtures/live-installation.ts'
import { expect, test } from './reader.ts'

test.setTimeout(120_000)
// A refresh that arrives during replacement can reject the old inspection.
test.use({ expectedConsoleErrors: [/409|Conflict/] })

type RunningReader = Awaited<ReturnType<typeof startDevelopmentReader>>
const inline = (page: Page) => page.locator('harness-type-inspector[data-mode="inline"]')
const signature = (page: Page) => inline(page).locator('.signature')
const origin = (reader: RunningReader) => `http://127.0.0.1:${(reader.server.address() as AddressInfo).port}/`

async function closeReader(page: Page, reader: RunningReader | undefined, cleanup: () => Promise<void>): Promise<void> {
  try {
    if (!page.isClosed()) await page.goto('about:blank')
  } finally {
    try {
      await reader?.close()
    } finally {
      await cleanup()
    }
  }
}

/** Open the authored name and ask only for the levels needed to see its fields. */
async function showDetail(page: Page, reader: RunningReader): Promise<void> {
  const listening = page.waitForResponse(origin(reader) + '_reader/events')
  await page.goto(origin(reader) + 'files/src/index.ts.html')
  await listening
  const name = page.locator('.inspectable').filter({ hasText: /^currentDetail$/ }).first()
  await name.focus()
  await page.getByRole('button', { name: 'Show full type', exact: true }).click()
  await expect(inline(page)).toBeVisible()
  for (let level = 0; level < 4; level++) {
    const before = await signature(page).innerText()
    if (before.includes('release:')) return
    const answered = page.waitForResponse(response => response.url().includes('/_reader/inspection?') && response.request().method() === 'GET')
    await inline(page).getByRole('button', { name: 'Expand type', exact: true }).click()
    await answered
    await expect(signature(page)).not.toHaveText(before)
  }
  await expect(signature(page)).toContainText('release:')
}

/** A new server/compiler, as well as a new page, is the independent fresh reader. */
async function expectFresh(browser: Browser, root: string, warm: Page): Promise<void> {
  const fresh = await startDevelopmentReader({ root, port: 0, host: '127.0.0.1' })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  try {
    await showDetail(page, fresh)
    expect((await signature(warm).innerText()).replace(/\s+/g, ' ')).toBe((await signature(page).innerText()).replace(/\s+/g, ' '))
    expect(errors).toEqual([])
  } finally {
    try {
      await page.close()
    } finally {
      await fresh.close()
    }
  }
}

for (const linker of ['isolated', 'hoisted'] as const) {
  test(`${linker}: an open inspector follows a real dependency upgrade without reloading`, async ({ page, browser }) => {
    const fixture = await createLiveInstallationFixture({ linker })
    let reader: RunningReader | undefined
    try {
      reader = await startDevelopmentReader({ root: fixture.root, port: 0, host: '127.0.0.1' })
      await showDetail(page, reader)
      await expect(signature(page)).toContainText(/release: ["']v1["']/)
      await expect(signature(page)).not.toContainText('revisionCode')
      await page.evaluate(() => { Object.assign(window, { openBeforeInstall: true }) })

      await fixture.pullV2()
      await expect(signature(page)).toContainText(/release: ["']v1["']/)
      await fixture.frozenInstall()

      await expect(signature(page)).toContainText(/release: ["']v2["']/, { timeout: 20_000 })
      await expect(signature(page)).toContainText('revisionCode: number')
      expect(await page.evaluate(() => 'openBeforeInstall' in window)).toBe(true)
      await expectFresh(browser, fixture.root, page)
    } finally {
      await closeReader(page, reader, () => fixture.cleanup())
    }
  })

  test(`${linker}: an open inspector replaces corrupted types after a same-content repair`, async ({ page, browser }) => {
    const fixture = await createLiveInstallationFixture({ linker })
    let reader: RunningReader | undefined
    try {
      await fixture.pullV2()
      await fixture.frozenInstall()
      await fixture.corruptDependency()
      const marker = fixture.markerPath
      const before = await readFile(marker, 'utf8')
      reader = await startDevelopmentReader({ root: fixture.root, port: 0, host: '127.0.0.1' })
      await showDetail(page, reader)
      await expect(signature(page)).toContainText(/release: ["']corrupted["']/)
      await expect(signature(page)).toContainText('tampered: true')
      await page.evaluate(() => { Object.assign(window, { openBeforeRepair: true }) })

      // pnpm's hoisted linker keeps an existing package even with --force.
      // Remove the bad package, then let pnpm restore it while the open reader
      // still holds the corrupted type. The installed lockfile keeps its bytes.
      fixture.removeDependency()
      await fixture.forceRepair()

      expect(await readFile(marker, 'utf8')).toBe(before)
      const restored = fixture.inspectInstalled().declarationPath
      expect(restored, 'pnpm restored the installed declaration').not.toBeNull()
      expect(await readFile(restored!, 'utf8')).toMatch(/release: ["']v2["']/)
      await expect(signature(page)).toContainText(/release: ["']v2["']/, { timeout: 20_000 })
      await expect(signature(page)).toContainText('revisionCode: number')
      await expect(signature(page)).not.toContainText('tampered')
      expect(await page.evaluate(() => 'openBeforeRepair' in window)).toBe(true)
      await expectFresh(browser, fixture.root, page)
    } finally {
      await closeReader(page, reader, () => fixture.cleanup())
    }
  })
}
