// The page around the content: navigation beside it or over it, a phone's width,
// and the reader's theme reaching the components that render in shadow roots.
import type { Page } from '@playwright/test'
import { expect, expectNoSidewaysScroll, expectWithinViewport, phone, test, themeColor } from './reader.ts'

const navigationButton = (page: Page) => page.locator('.navigation-trigger')
const outlineButton = (page: Page) => page.locator('.outline-trigger')
const documentation = (page: Page) => page.locator('#site-menu')
const thisPage = (page: Page) => page.locator('#page-menu')
const preview = (page: Page) => page.locator('harness-type-inspector:popover-open')

test.describe('navigation', () => {
  test('beside the content on a wide window, the header button collapses and re-docks it in place for the session', async ({ page }) => {
    await page.goto('getting-started/index.html')
    await expect(documentation(page)).toBeVisible()
    await expect(navigationButton(page)).toHaveAccessibleName('Navigation')
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'true')

    await navigationButton(page).click()
    await expect(documentation(page)).toBeHidden()
    await expect(navigationButton(page)).toHaveAccessibleName('Navigation')
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'false')

    await page.goto('functions/index.deliver.html')
    await expect(documentation(page)).toBeHidden()
    await navigationButton(page).click()
    await expect(documentation(page)).toBeVisible()
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'true')
  })

  test('on a phone it opens over the content from the header button, and Escape closes it', async ({ page }) => {
    await page.setViewportSize(phone)
    await page.goto('getting-started/index.html')
    await expect(documentation(page)).toBeHidden()
    await expect(navigationButton(page)).toHaveAccessibleName('Navigation')
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'false')

    await navigationButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(documentation(page)).toBeVisible()
    await expectWithinViewport(page, documentation(page))
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(documentation(page)).toBeHidden()
    await expect(navigationButton(page)).toBeFocused()
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'false')
  })

  test('on a phone, On this page opens over the content from its header button, and following a link closes it', async ({ page }) => {
    await page.setViewportSize(phone)
    await page.goto('getting-started/index.html')
    await expect(outlineButton(page)).toBeVisible()
    await outlineButton(page).click()
    await expect(thisPage(page)).toBeVisible()
    await expect(outlineButton(page)).toHaveAttribute('aria-expanded', 'true')

    await thisPage(page).getByRole('link', { name: 'Sign for it' }).click()
    await expect(thisPage(page)).toBeHidden()
    await expect(page).toHaveURL(/#sign-for-it$/)
    await expect(page.locator('#sign-for-it')).toBeInViewport()
  })

  test('widening the window closes the navigation that was open over the content', async ({ page }) => {
    await page.setViewportSize(phone)
    await page.goto('getting-started/index.html')
    await navigationButton(page).click()
    await expect(documentation(page)).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(documentation(page)).toBeVisible()
    await expect.poll(() => documentation(page).evaluate((panel) => panel.matches(':popover-open'))).toBe(false)
    await expect(navigationButton(page)).toHaveAccessibleName('Navigation')
    await expect(navigationButton(page)).toHaveAttribute('aria-expanded', 'true')
  })
})

test.describe('on a phone', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(phone)
  })

  test('a guide with an excerpt, a wide signature, and the Files source stay within the window', async ({ page }) => {
    for (const address of ['getting-started/index.html', 'functions/index.describeRoute.html', 'files/src/index.ts.html', 'index.html']) {
      await page.goto(address)
      await expect(page.locator('main')).toBeVisible()
      await expectNoSidewaysScroll(page)
    }
  })

  test('a definition expanded to its last level scrolls within itself, with its controls in reach', async ({ page }) => {
    await page.goto('functions/index.deliver.html')
    const definition = page.locator('#index-deliver')
    const last = definition.getByRole('button', { name: 'Expand to final level', exact: true })
    await last.click()
    await expect(definition.locator('.signature')).toHaveAttribute('data-level', '3')
    await expectNoSidewaysScroll(page)
    await expectWithinViewport(page, definition)
    for (const name of ['Reset to compact definition', 'Collapse type']) await expectWithinViewport(page, definition.getByRole('button', { name, exact: true }))
    await definition.getByRole('button', { name: 'Reset to compact definition', exact: true }).click()
    await expect(definition.locator('.signature')).toHaveAttribute('data-level', '0')
  })

  test('a preview and the full type below its line fit the window', async ({ page }) => {
    await page.goto('files/src/index.ts.html')
    // `deliver`'s signature is wider than the window: its preview takes the window's width less a margin.
    await page.locator('.source-listing .inspectable[data-at="779"]').focus()
    await expect(preview(page).locator('.signature')).toContainText('function deliver(')
    await expectWithinViewport(page, preview(page))
    expect((await preview(page).boundingBox())!.width).toBeLessThanOrEqual(phone.width - 24 + 0.5)
    await page.keyboard.press('Escape')

    // `destination` in `const destination`, a name that is wholly in view.
    await page.locator('.source-listing .inspectable[data-at="840"]').focus()
    await expect(preview(page).locator('.signature')).toHaveText('const destination: Address')
    await expectWithinViewport(page, preview(page))
    await preview(page).getByRole('button', { name: 'Show full type' }).click()
    const inline = page.locator('harness-type-inspector[data-mode="inline"]')
    await inline.getByRole('button', { name: 'Fully expand type' }).click()
    await expect(inline.locator('.signature')).toContainText('readonly code: string')
    await expectWithinViewport(page, inline)
    await expectNoSidewaysScroll(page)
  })

  test('search fits the window, in the modal and in its page', async ({ page }) => {
    await page.goto('index.html')
    await page.getByRole('link', { name: 'Search documentation', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Search documentation' })
    await dialog.getByRole('searchbox').fill('deliver')
    await expect(dialog.locator('.results a.primary').first()).toBeVisible()
    await expectWithinViewport(page, dialog)
    await expectNoSidewaysScroll(page)

    await page.goto('search.html?q=Parcel')
    await expect(page.locator('main harness-documentation-search .results a.primary').first()).toBeVisible()
    await expectNoSidewaysScroll(page)
  })
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('pages are complete documents: definitions, source, Files and their links', async ({ page }) => {
    await page.goto('functions/index.deliver.html')
    await expect(page.locator('#index-deliver .signature')).toHaveText('deliver(parcel: Parcel, signedBy: string): Receipt')
    // Controls that need the reader's script are not offered.
    await expect(page.locator('#index-deliver .expansion-controls')).toBeHidden()
    await expect(page.locator('#index-deliver .copy-definition')).toBeHidden()

    await page.getByRole('navigation', { name: 'Documentation sections' }).getByRole('link', { name: 'Files' }).click()
    await expect(page).toHaveURL(/\/files\/index\.html$/)
    await navigationButton(page).click()
    const tree = page.getByRole('navigation', { name: 'Files', exact: true })
    const icon = tree.locator('.tree-icon[data-glyph="folder"]').first()
    await expect(icon).toBeVisible()
    expect((await icon.boundingBox())!.width).toBeGreaterThan(0)
    await tree.getByRole('link', { name: 'src', exact: true }).click()
    await expect(page).toHaveURL(/\/files\/src\/index\.html$/)
    await navigationButton(page).click()
    await tree.getByRole('link', { name: 'index.ts', exact: true }).click()
    await expect(page).toHaveURL(/\/files\/src\/index\.ts\.html$/)
    await expect(page.locator('#L38')).toContainText('export function deliver')

    await page.getByRole('link', { name: 'Search documentation', exact: true }).click()
    await expect(page).toHaveURL(/\/search\.html$/)
  })
})

test.describe('themes', () => {
  const themeButton = (page: Page) => page.locator('.theme-trigger')
  const choose = async (page: Page, theme: 'Light' | 'Dark' | 'System') => {
    await themeButton(page).click()
    await page.locator('#theme-menu').getByRole('button', { name: theme }).click()
    await expect(page.locator('#theme-menu')).toBeHidden()
    await expect(themeButton(page)).toHaveAccessibleName(`Theme: ${theme}`)
  }

  test('the choice applies at once, is kept for the next page, and System returns to the window\'s own', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('index.html')
    await expect(themeButton(page)).toHaveAccessibleName('Theme: System')
    const light = await themeColor(page, '--color-background')

    await choose(page, 'Dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const dark = await themeColor(page, '--color-background')
    expect(dark).not.toBe(light)
    await themeButton(page).click()
    await expect(page.locator('#theme-menu').getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')

    await page.goto('functions/index.deliver.html')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(themeButton(page)).toHaveAccessibleName('Theme: Dark')

    await choose(page, 'System')
    await expect(page.locator('html')).not.toHaveAttribute('data-theme')
    expect(await themeColor(page, '--color-background')).toBe(light)
    await page.emulateMedia({ colorScheme: 'dark' })
    expect(await themeColor(page, '--color-background')).toBe(dark)
  })

  for (const theme of ['Light', 'Dark'] as const) {
    test(`${theme}: the expansion controls, the inspector and search take the page's colors inside their shadow roots`, async ({ page }) => {
      // The window's own scheme is the other one, so only the reader's choice can give these colors.
      await page.emulateMedia({ colorScheme: theme === 'Light' ? 'dark' : 'light' })
      await page.goto('functions/index.deliver.html')
      await choose(page, theme)
      const expected = {
        background: await themeColor(page, '--color-background'),
        surface: await themeColor(page, '--code-ui-bg'),
        muted: await themeColor(page, '--code-ui-muted'),
      }
      await page.emulateMedia({ colorScheme: theme === 'Light' ? 'light' : 'dark' })
      expect(await themeColor(page, '--color-background'), 'the choice, not the window, decides').toBe(expected.background)
      await page.emulateMedia({ colorScheme: theme === 'Light' ? 'dark' : 'light' })

      const controls = page.locator('#index-deliver harness-expansion-controls')
      await expect(controls.getByRole('button', { name: 'Expand type', exact: true })).toHaveCSS('color', expected.muted)

      await page.getByRole('link', { name: 'Search documentation', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Search documentation' })
      await expect(dialog).toHaveCSS('background-color', expected.background)
      await page.keyboard.press('Escape')

      await page.goto('files/src/index.ts.html')
      await page.locator('.source-listing .inspectable[data-at="861"]').focus()
      await expect(preview(page).locator('.surface')).toHaveCSS('background-color', expected.surface)
      // Highlighted code has a color for each theme.
      const token = preview(page).locator('.signature span[style*="--shiki"]').first()
      const [lightColor, darkColor] = await token.evaluate((span) => [span.style.getPropertyValue('--shiki-light'), span.style.getPropertyValue('--shiki-dark')])
      expect(lightColor).not.toBe(darkColor)
      const probe = await page.evaluate((color) => {
        const span = document.createElement('span')
        span.style.color = color
        document.body.append(span)
        const computed = getComputedStyle(span).color
        span.remove()
        return computed
      }, theme === 'Light' ? lightColor! : darkColor!)
      await expect(token).toHaveCSS('color', probe)
    })
  }
})
