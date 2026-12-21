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

:::: markdown-example
\`\`\`ts
const veryLongUnwrappedTokenWithoutSpacesToForceHorizontalScrollInsideCodeBlock = "abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789"
\`\`\`
::::

\`\`\`json
{"short": 1}
\`\`\`
`

test.use({
  written: {
    'documentation/onboarding/index.md': GUIDE,
  },
})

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

  // Overflowing code <pre> inside .markdown-example-source gets tabindex="0", scrolls, and uses inset focus ring.
  const widePre = page.locator('.markdown-example-source .code-block pre.highlighted')
  await expect(widePre).toHaveAttribute('tabindex', '0')
  await widePre.focus()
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
