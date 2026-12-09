import { expect, test } from './project.ts'

test.use({
  appended: {
    'documentation/onboarding/index.md': `

## Follow the delivery

When the parcel arrives, [sign for the parcel](#sign-for-it).
Read the [delivery implementation](source:src/index.ts#symbol=deliver) for details.
`,
  },
})

for (const colorScheme of ['light', 'dark'] as const) {
  for (const contrast of ['no-preference', 'more'] as const) {
    test(`prose links are recognizable at rest and usable by keyboard: ${colorScheme}, contrast ${contrast}`, async ({ page, project, browserName }) => {
      await page.emulateMedia({ colorScheme, contrast })
      await page.goto(`${project.origin}getting-started/index.html`)
      const link = page.getByRole('link', { name: 'sign for the parcel', exact: true })
      await link.scrollIntoViewIfNeeded()
      await page.mouse.move(1, 1)
      await expect(link).not.toBeFocused()
      await expect(link).toHaveCSS('text-decoration-line', 'underline')

      // Navigation and source references have their own persistent cues.
      const source = page.getByRole('link', { name: 'File: src/index.ts', exact: true })
      await expect(source.locator('svg')).toBeVisible()
      await expect(source).toHaveCSS('text-decoration-line', 'none')
      const navigation = page.getByRole('navigation', { name: 'Documentation sections' })
      await expect(navigation.getByRole('link', { name: 'Files', exact: true })).toHaveCSS('text-decoration-line', 'none')

      // Safari on macOS uses Option+Tab to include links in keyboard navigation.
      // Move backward from the following reference to the ordinary prose link.
      await source.focus()
      await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Shift+Tab' : 'Shift+Tab')
      await expect(link).toBeFocused()
      await expect(link).toHaveCSS('outline-style', 'solid')
      expect(Number.parseFloat(await link.evaluate((element) => getComputedStyle(element).outlineWidth))).toBeGreaterThan(0)
      await expect(link).toHaveCSS('text-decoration-line', 'underline')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/#sign-for-it$/)
      await expect(page.getByRole('heading', { name: 'Sign for it', exact: true })).toBeInViewport()
    })
  }
}
