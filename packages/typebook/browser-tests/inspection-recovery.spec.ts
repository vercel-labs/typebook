import type { Page, Request } from '@playwright/test'
import { expect, test, type OwnProject } from './project.ts'
import { hold } from './reader.ts'

test.setTimeout(60_000)

const entry = '/** A recovery entry. */\nexport interface RecoveryEntry { readonly key: string }\n'
const first = '/** Read the original entry. */\nexport function recoveryRead(id: string): RecoveryEntry { return { key: id } }\n'
const other = first.replace('original', 'inserted').replace('recoveryRead', 'insertedRead')
const again = '/** Read another entry. */\nexport function again(): RecoveryEntry { return { key: "b" } }\n'
// A refresh against the old displayed source is refused while its replacement loads.
test.use({ expectedConsoleErrors: [/409|Conflict/], appended: { 'src/index.ts': '\n' + entry + first + again } })

const inline = (page: Page) => page.locator('harness-type-inspector[data-mode="inline"]')
const name = (page: Page, label: string) => page.locator('.inspectable').filter({ hasText: new RegExp('^' + label + '$') })

async function open(page: Page, project: OwnProject, url: string): Promise<void> {
  const listening = page.waitForResponse(project.origin + '_reader/events')
  await page.goto(project.origin + url)
  await listening
}

async function inspectFirst(page: Page, project: OwnProject): Promise<void> {
  await open(page, project, 'files/src/index.ts.html')
  await name(page, 'recoveryRead').focus()
  await page.getByRole('button', { name: 'Show full type' }).click()
  await expect(inline(page).locator('.signature')).toContainText('function recoveryRead(id: string)')
}

test('an open inspection follows its occurrence when another declaration takes its old offset', async ({ page, project }) => {
  await inspectFirst(page, project)
  await inline(page).getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(inline(page).locator('.signature')).toContainText('readonly key: string')
  const oldOffset = await name(page, 'recoveryRead').getAttribute('data-at')
  project.edit('src/index.ts', [first, other + first])
  await expect(name(page, 'insertedRead')).toHaveAttribute('data-at', oldOffset!, { timeout: 15_000 })
  await expect(inline(page).locator('.signature')).toContainText('function recoveryRead(id: string)')
  await expect(inline(page).locator('.signature')).toContainText('readonly key: string')
  await expect(inline(page).locator('.documentation')).toContainText('Read the original entry.')
  await expect(inline(page)).toBeFocused()
  await inline(page).getByRole('button', { name: 'Close type inspector' }).click()
  await expect(name(page, 'recoveryRead')).toBeFocused()
})

test('deleting repeated source closes an inspection whose surviving occurrence is ambiguous', async ({ page, project }) => {
  const repeated = 'void recoveryRead("same")\n'
  project.edit('src/index.ts', [again, again + repeated + repeated])
  await open(page, project, 'files/src/index.ts.html')
  // The first name is the declaration, followed by two identical calls.
  await name(page, 'recoveryRead').nth(1).focus()
  await page.getByRole('button', { name: 'Show full type' }).click()
  await expect(inline(page)).toBeVisible()
  const context = await page.locator('meta[name="reader-context"]').getAttribute('content')
  const previous = (JSON.parse(context!) as { visible: string }).visible
  const requests: Request[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/_reader/inspection' && url.searchParams.get('visible') !== previous) requests.push(request)
  })
  project.edit('src/index.ts', [repeated + repeated, repeated])
  await expect(name(page, 'recoveryRead')).toHaveCount(2, { timeout: 15_000 })
  // Wait for any restoration the new page started, so a moment without a panel
  // while its answer is loading cannot satisfy the dismissal assertion. The
  // discarded old-page request may be cancelled without finishing its response.
  await frames(page)
  for (const request of requests) await (await request.response())?.finished()
  await frames(page)
  await expect(inline(page)).toHaveCount(0)
})

function frames(page: Page): Promise<void> {
  return page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

test('removing the inspected occurrence closes it even when an identical name exists elsewhere', async ({ page, project }) => {
  await inspectFirst(page, project)
  project.edit('src/index.ts', [first, 'export namespace Elsewhere {\n' + first + '}\n'])
  await expect(page.locator('.source-listing')).toContainText('namespace Elsewhere', { timeout: 15_000 })
  await expect(inline(page)).toHaveCount(0)
})

for (const pending of ['initial answer', 'expanded answer'] as const) {
  test(`Escape cancels a live update waiting for its ${pending}, and the name can be opened again`, async ({ page, project }) => {
    await inspectFirst(page, project)
    if (pending === 'expanded answer') {
      await inline(page).getByRole('button', { name: 'Expand type', exact: true }).click()
      await expect(inline(page).locator('.signature')).toContainText('readonly key: string')
    }
    const before = await page.locator('meta[name="reader-context"]').getAttribute('content')
    const visible = (JSON.parse(before!) as { visible: string }).visible
    const shouldHold = (url: string) => {
      const query = new URL(url).searchParams
      return query.get('visible') !== visible && query.get('level') === (pending === 'initial answer' ? '0' : '1')
    }
    const held = await hold(page, /\/_reader\/inspection\?/)
    // Old-page refreshes and earlier levels may finish. Hold the answer at the
    // cancellation boundary on the replacement page, using the real service.
    await page.route(/\/_reader\/inspection\?/, async (route) => {
      if (shouldHold(route.request().url())) await route.fallback()
      else await route.continue()
    })
    try {
      // Keep the source offsets unchanged so this isolates cancellation from
      // following an occurrence through an edit that moves it.
      project.edit('src/index.ts', ['Read the original entry.', 'Read the modified entry.'])
      await held.waiting
      await expect(page.locator('.source-listing')).toContainText('Read the modified entry.')
      await expect(inline(page)).toHaveCount(pending === 'initial answer' ? 0 : 1)
      await page.keyboard.press('Escape')
      const response = page.waitForResponse((r) => r.url().includes('/_reader/inspection?') && shouldHold(r.url()))
      held.release()
      await (await response).finished()
      // Let the completed answer render if cancellation was lost.
      await frames(page)
      await expect(inline(page)).toHaveCount(0)
      await name(page, 'recoveryRead').press('Enter')
      await page.getByRole('button', { name: 'Show full type' }).click()
      await expect(inline(page).locator('.documentation')).toContainText('Read the modified entry.')
    } finally {
      held.release()
    }
  })
}

test('a vanished expansion level is offered as an update and replaces the old view only when accepted', async ({ page, project }) => {
  await open(page, project, 'functions/index.recoveryRead.html')
  const definition = page.locator('harness-declaration[data-declaration="index.recoveryRead"]')
  await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(definition.locator('.signature')).toContainText('readonly key: string')
  project.edit('src/index.ts', [first, first.replace('RecoveryEntry { return { key: id } }', 'string { return id }')])
  const update = page.getByRole('button', { name: 'Update page', exact: true })
  await expect(update).toBeVisible({ timeout: 15_000 })
  await expect(definition.locator('.signature')).toContainText('readonly key: string')
  await update.click()
  await expect(definition.locator('.signature')).toHaveText('recoveryRead(id: string): string')
  await expect(definition.getByRole('button', { name: 'Expand type', exact: true })).toHaveCount(0)
  await expect(update).toHaveCount(0)
})

test('a declaration moving into its owner page keeps the selected member anchor', async ({ page, project }) => {
  await open(page, project, 'interfaces/index.RecoveryEntry.html#key')
  await expect(page.locator('#key')).toHaveCount(1)
  project.edit('src/index.ts', [again, ''])
  await expect(page).toHaveURL(/functions\/index\.recoveryRead\.html#supporting-RecoveryEntry-key$/, { timeout: 15_000 })
  await expect(page.locator('#supporting-RecoveryEntry-key')).toHaveCount(1)
  await expect(page.locator('harness-declaration[data-declaration="index.RecoveryEntry"]')).toBeInViewport()
})
