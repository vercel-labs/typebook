import { expect, test } from './project.ts'

const GUIDE = `---
title: Scroll reachability
---
# Scroll reachability

<a id="before-wide-table" href="#wide">Before wide table</a>

| Property | Signature | Default | Behavior | Notes |
| --- | --- | --- | --- | --- |
| \`overflow-x\` | \`auto \\| scroll\` | \`auto\` | Horizontal scrollport | Long cell description that forces horizontal overflow on a phone viewport |
| \`tabindex\` | \`0 \\| -1\` | omitted | Conditional keyboard stop | Managed by the Baseline-holdout bridge |

| Short | Value |
| --- | --- |
| \`a\` | \`1\` |

| Linked | Description | Notes | Extra | More |
| --- | --- | --- | --- | --- |
| [Docs](#wide) | Very long linked table description that forces horizontal overflow on a phone viewport | Column 3 | Column 4 | Column 5 |

<a id="before-wide-code" href="#code">Before wide code</a>

:::: markdown-example
\`\`\`ts
const veryLongUnwrappedTokenWithoutSpacesToForceHorizontalScrollInsideCodeBlock = "abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789"
\`\`\`
::::

\`\`\`json
{"short": 1}
\`\`\`
`

const SIGNATURES = `
/** Wide primitive-only signature with an unbroken token that overflows on phone viewports without interactive type links. */
export function wideSig(
  unbrokenPrimitiveParameterExceedingPhoneWidth: string,
): string {
  return unbrokenPrimitiveParameterExceedingPhoneWidth
}

/** Short signature that fits without horizontal scroll. */
export function shortSignature(x: number): number {
  return x
}
`

test.use({
  written: {
    'documentation/onboarding/index.md': GUIDE,
  },
  appended: {
    'src/index.ts': SIGNATURES,
  },
})

async function tabToElement(page: import('@playwright/test').Page, target: import('@playwright/test').Locator, maxTabs = 12): Promise<void> {
  const handle = await target.elementHandle()
  if (!handle) throw new Error('Target element handle not found')
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab')
    const reached = await page.evaluate((el) => document.activeElement === el, handle)
    if (reached) return
  }
  throw new Error(`Did not reach target element within ${maxTabs} Tab presses`)
}

test('wide tables and overflowing code blocks are keyboard reachable without static tabindex on non-overflowing panels', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${project.origin}getting-started/index.html`)
  await page.evaluate(() => document.fonts.ready)

  const tables = page.locator('axiomatic-scroll.prose-table-wrap')
  const wideTable = tables.nth(0)
  const narrowTable = tables.nth(1)
  const linkedTable = tables.nth(2)

  // Bare overflowing table gets a dynamic keyboard stop, plain Tab reaches it, ArrowRight scrolls, and it carries no static role.
  await expect(wideTable).toHaveAttribute('tabindex', '0')
  await expect(wideTable).not.toHaveAttribute('role')
  await page.locator('#before-wide-table').focus()
  await page.keyboard.press('Tab')
  await expect(wideTable).toBeFocused()
  await page.keyboard.down('ArrowRight')
  await expect.poll(() => wideTable.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await page.keyboard.up('ArrowRight')

  // Narrow table fits without overflow -> no keyboard stop.
  await expect(narrowTable).not.toHaveAttribute('tabindex')

  // Wide table with a rendered link already has an eligible descendant -> no port stop.
  await expect(linkedTable).not.toHaveAttribute('tabindex')

  // Overflowing code <pre> inside .markdown-example-source gets tabindex="0", is reached via real Tab, scrolls, and uses inset focus ring.
  const widePre = page.locator('.markdown-example-source .code-block pre.highlighted')
  await expect(widePre).toHaveAttribute('tabindex', '0')
  await page.locator('#before-wide-code').focus()
  await tabToElement(page, widePre, 6)
  await expect(widePre).toBeFocused()
  await expect(widePre).toHaveCSS('outline-offset', '-2px')
  await page.keyboard.down('ArrowRight')
  await expect.poll(() => widePre.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await page.keyboard.up('ArrowRight')

  // Short JSON source block gets NO static tabindex="0", even after toggling to Source view.
  await page.getByRole('button', { name: 'Source' }).click()
  const jsonSourcePre = page.locator('.json-block-source .code-block pre.highlighted')
  await expect(jsonSourcePre).toBeVisible()
  await expect(jsonSourcePre).not.toHaveAttribute('tabindex')

  // Widening back to desktop removes the wide table's stop when it no longer overflows.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(wideTable).not.toHaveAttribute('tabindex')
})

test('overflowing API pre.signature blocks get conditional keyboard stops and inset focus rings', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${project.origin}functions/index.wideSig.html`)
  await page.evaluate(() => document.fonts.ready)

  const wideSig = page.locator('main pre.signature').first()
  await expect(wideSig).toHaveAttribute('tabindex', '0')
  // Move focus to the last focusable link before the signature, then reach the signature with real Tab.
  await page.locator('main a[href]').first().focus()
  await tabToElement(page, wideSig, 10)
  await expect(wideSig).toBeFocused()
  await expect(wideSig).toHaveCSS('outline-offset', '-2px')
  await page.keyboard.down('ArrowRight')
  await expect.poll(() => wideSig.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await page.keyboard.up('ArrowRight')

  // Widening to desktop preserves focus while active, then removes the stop once focus leaves and the signature fits.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(wideSig).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(wideSig).not.toHaveAttribute('tabindex')

  // A short signature never gets a static tabindex on phone viewports.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${project.origin}functions/index.shortSignature.html`)
  await page.evaluate(() => document.fonts.ready)
  const shortSig = page.locator('main pre.signature').first()
  await expect(shortSig).toBeVisible()
  await expect(shortSig).not.toHaveAttribute('tabindex')
})
