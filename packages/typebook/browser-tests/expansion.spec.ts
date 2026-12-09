// An API definition's reading levels: `deliver` in the fixture has a compact
// definition and three further levels, which the reader answers on demand.
import type { Page } from '@playwright/test'
import { expect, failOnce, hold, test } from './reader.ts'

const expansion = /\/_reader\/expansion\?/
const compact = 'deliver(parcel: Parcel, signedBy: string): Receipt'

function deliver(page: Page) {
  const definition = page.locator('#index-deliver')
  const controls = definition.locator('harness-expansion-controls')
  return {
    definition,
    body: definition.locator('.definition-body'),
    signature: definition.locator('.signature'),
    /** What the definition says about its level and requests, outside the code. */
    level: definition.locator('.expansion-status'),
    note: definition.locator(':scope > .expansion-limit'),
    controls,
    reset: controls.getByRole('button', { name: 'Reset to compact definition', exact: true }),
    collapse: controls.getByRole('button', { name: 'Collapse type', exact: true }),
    expand: controls.getByRole('button', { name: 'Expand type', exact: true }),
    last: controls.getByRole('button', { name: 'Expand to final level', exact: true }),
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('functions/index.deliver.html')
})

test('a definition is published compact, and its controls offer what its level has', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    if (expansion.test(request.url())) asked.push(request.url())
  })
  await page.reload()
  const { signature, body, controls, reset, collapse, expand, last } = deliver(page)
  await expect(signature).toHaveText(compact)
  await expect(signature).toHaveAttribute('data-level', '0')
  await expect(expand).toBeEnabled()
  await expect(last).toBeEnabled()
  await expect(collapse).toBeDisabled()
  await expect(reset).toHaveCount(0)

  // A control names the definition it changes and asks with a command, which the definition applies.
  const target = await body.elementHandle()
  const targeted = await controls.evaluate(
    (host, target) =>
      [...host.shadowRoot!.querySelectorAll('button')].every(
        (button) => button.commandForElement === target && button.ariaControlsElements?.[0] === target && button.command.startsWith('--'),
      ),
    target,
  )
  expect(targeted).toBe(true)
  expect(asked, 'showing the page asks for no further level').toEqual([])

  // A definition with nothing further to show has no controls.
  await page.goto('functions/index.describeRoute.html')
  const route = page.locator('harness-declaration[data-declaration="index.describeRoute"]')
  await expect(route.locator('.signature')).toBeVisible()
  await expect(route.locator('.expansion-controls')).toBeHidden()
})

test('the keyboard reaches every level, keeps its control at the last, and Reset hands focus to one that remains', async ({ page }) => {
  const { signature, level, note, reset, collapse, expand, last } = deliver(page)
  await expand.focus()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveAttribute('data-level', '1')
  await expect(signature).toContainText('readonly id: string')
  await expect(level).toHaveText('Type detail level 1')
  // What the author wrote keeps its links beside what the compiler supplied.
  await expect(signature.getByRole('link', { name: 'Parcel' })).toHaveAttribute('href', /\/interfaces\/index\.Parcel\.html$/)
  await expect(expand).toBeFocused()
  await expect(reset).toBeVisible()
  await expect(collapse).toBeEnabled()

  await page.keyboard.press('Enter')
  await expect(signature).toContainText('readonly street: string')
  await expect(expand).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveAttribute('data-level', '3')
  await expect(signature).toContainText('readonly region: Region')
  await expect(note).toHaveText('Expanded as far as the reader shows.')

  // The last level keeps the control where the reader's focus is, and says it has no more to do.
  await expect(expand).toBeDisabled()
  await expect(last).toBeDisabled()
  await expect(expand).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveAttribute('data-level', '3')

  await reset.focus()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveText(compact)
  await expect(level).toHaveText('Compact definition')
  await expect(note).toHaveCount(0)
  await expect(reset).toHaveCount(0)
  await expect(expand).toBeFocused()
})

test('the final level is asked for once, and levels already read are shown again without asking', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    if (expansion.test(request.url())) asked.push(request.url())
  })
  const { signature, collapse, expand, last } = deliver(page)
  await last.click()
  await expect(signature).toHaveAttribute('data-level', '3')
  await collapse.click()
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).not.toContainText('readonly region: Region')
  await collapse.click()
  await expect(signature).toHaveAttribute('data-level', '1')
  await expand.click()
  await expect(signature).toHaveAttribute('data-level', '2')
  expect(asked).toHaveLength(1)
})

test('a level that is still loading is announced, leaves the definition as it is, and takes no further command', async ({ page }) => {
  const { definition, body, signature, controls, expand, last } = deliver(page)
  const held = await hold(page, expansion)
  await expand.click()
  await held.waiting
  await expect(definition).toHaveAttribute('data-request', 'pending')
  await expect(body).toHaveAttribute('aria-busy', 'true')
  await expect(controls.getByRole('status')).toHaveText('Loading types…')
  await expect(signature).toHaveText(compact)

  await last.click()
  const answered = page.waitForResponse(expansion)
  held.release()
  await answered
  // The answer is for the level the reader asked for first; the command given meanwhile was not taken.
  await expect(signature).toHaveAttribute('data-level', '1')
  await expect(body).toHaveAttribute('aria-busy', 'false')
  await expect(controls.getByRole('status')).toHaveText('')
  expect(held.count()).toBe(1)
})

test.describe('when the reader cannot answer', () => {
  test.use({ expectedConsoleErrors: [/503|409|Service Unavailable|Conflict/] })

  test('a failed level says so under the definition, and loads when asked again', async ({ page }) => {
    const { signature, note, expand } = deliver(page)
    const failure = await failOnce(page, expansion)
    await expand.click()
    await expect(note).toHaveText('Type information unavailable. Try expanding again.')
    await expect(note).toHaveAttribute('role', 'alert')
    await expect(signature).toHaveText(compact)

    await expand.click()
    await expect(signature).toHaveAttribute('data-level', '1')
    await expect(note).toHaveCount(0)
    expect(failure.attempts()).toBe(2)
  })

  test('an answer refused because the sources changed is never shown', async ({ page }) => {
    const { signature, note, expand } = deliver(page)
    await page.route(expansion, (route) => route.fulfill({ status: 409, contentType: 'application/json', body: '{}' }))
    await expand.click()
    await expect(note).toHaveText('This definition has changed. Update the page to keep inspecting.')
    await expect(signature).toHaveText(compact)
    await expect(signature).toHaveAttribute('data-level', '0')
  })
})

test('Copy takes the level shown', async ({ page }) => {
  await page.addInitScript(() => {
    const copied: string[] = []
    Object.assign(window, { copied })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
  })
  await page.reload()
  const { definition, signature, expand } = deliver(page)
  const copy = definition.getByRole('button', { name: 'Copy definition of deliver' })
  await copy.click()
  await expect(definition.locator('.copy-status')).toHaveText('Definition copied')
  await expand.click()
  await expect(signature).toHaveAttribute('data-level', '1')
  await copy.click()
  const copied = await page.evaluate(() => (window as unknown as { copied: string[] }).copied)
  expect(copied[0]).toBe(compact)
  expect(copied[1]).toBe(await signature.textContent())
  expect(copied[1]).toContain('readonly id: string')
})

test('the source menu opens from its button, and Escape returns focus to it', async ({ page }) => {
  const { definition } = deliver(page)
  const source = definition.getByRole('button', { name: 'Source for deliver' })
  await source.focus()
  await page.keyboard.press('Enter')
  const link = definition.locator('.source-popover').getByRole('link')
  await expect(link).toBeVisible()
  await expect(link).toContainText('src/index.ts:38')
  await page.keyboard.press('Escape')
  await expect(link).toBeHidden()
  await expect(source).toBeFocused()

  await source.click()
  await link.click()
  await expect(page).toHaveURL(/files\/src\/index\.ts\.html#L38$/)
})
