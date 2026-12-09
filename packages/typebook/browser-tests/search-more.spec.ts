// The search page shows thirty results at a time. This check's own project has seventy more
// declarations than the fixture, so one query finds more than the page shows at once, twice over;
// the reader's own catalog, worker and view answer it.
import type { Page } from '@playwright/test'
import { expect, test } from './project.ts'

const stops = Array.from({ length: 70 }, (_, index) => `Stop${String(index + 1).padStart(2, '0')}`)

test.use({ appended: { 'src/index.ts': stops.map((name) => `\n/** A halt on a round. */\nexport interface ${name} {\n  readonly order: number\n}\n`).join('') } })

const view = (page: Page) => page.locator('main harness-documentation-search')
const input = (page: Page) => view(page).getByRole('searchbox')
const status = (page: Page) => view(page).getByRole('status')
const more = (page: Page) => view(page).getByRole('button', { name: 'Show more results' })
/** Every result shown, by the record it is for, in the order shown. */
const shown = (page: Page) => view(page).locator('[data-record]').evaluateAll((results) => results.map((result) => (result as HTMLElement).dataset['record']!))

test('Show more results reveals the rest thirty at a time, each result once and none lost; a new query starts again', async ({ page, project }) => {
  await page.goto(`${project.origin}search.html?q=Stop`)
  await expect(view(page).locator('[data-record]')).toHaveCount(30)
  const total = Number(/^Showing 30 of (\d+) results$/.exec((await status(page).textContent())!)?.[1])
  expect(total, 'every generated declaration is found').toBeGreaterThanOrEqual(stops.length)
  const first = await shown(page)

  // The keyboard goes no further than what is shown.
  const results = view(page).locator('.results a.primary')
  const before = await results.count()
  await results.nth(before - 1).focus()
  await page.keyboard.press('ArrowDown')
  await expect(results.nth(before - 1)).toBeFocused()

  await more(page).click()
  await expect(view(page).locator('[data-record]')).toHaveCount(Math.min(60, total))
  await expect(status(page)).toHaveText(total > 60 ? `Showing 60 of ${total} results` : `${total} results`)
  // What was shown stays where it was, and the results after it are reached from it.
  expect((await shown(page)).slice(0, 30)).toEqual(first)
  await results.nth(before - 1).focus()
  await page.keyboard.press('ArrowDown')
  await expect(results.nth(before)).toBeFocused()

  for (let revealed = 60; revealed < total; revealed += 30) await more(page).click()
  await expect(view(page).locator('[data-record]')).toHaveCount(total)
  await expect(status(page)).toHaveText(`${total} results`)
  await expect(more(page)).toHaveCount(0)

  const all = await shown(page)
  expect(new Set(all).size, 'no result is shown twice').toBe(total)
  expect(all.slice(0, 30)).toEqual(first)
  expect(all.filter((record) => /^symbol:index\.Stop\d\d$/.test(record)).sort(), 'every generated declaration is shown').toEqual(stops.map((name) => `symbol:index.${name}`))
  // The last result is a link like the first.
  await expect(results.last()).toHaveAttribute('href', /\/(interfaces|functions|classes|types|variables|modules|files|getting-started)\//)

  // Another query begins with thirty again.
  await input(page).fill('order')
  await expect(view(page).locator('[data-record]')).toHaveCount(30)
  await expect(status(page)).toHaveText(/^Showing 30 of \d+ results$/)
  await expect(more(page)).toBeVisible()
})

test('the modal shows its first twelve results and leaves the rest to the search page', async ({ page, project }) => {
  await page.goto(`${project.origin}index.html`)
  await page.getByRole('link', { name: 'Search documentation', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Search documentation' })
  await dialog.getByRole('searchbox').fill('Stop')
  await expect(dialog.locator('[data-record]')).toHaveCount(12)
  await expect(dialog.getByRole('status')).toHaveText(/^Showing 12 of \d+ results$/)
  await expect(dialog.getByRole('button', { name: 'Show more results' })).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: 'Open search page' })).toHaveAttribute('href', /\/search\.html\?q=Stop$/)
})
