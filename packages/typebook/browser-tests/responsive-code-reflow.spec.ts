import type { Locator, Page } from '@playwright/test'
import { expect, test } from './project.ts'

const FORMAT_DIGEST = `// Long signatures and nested options re-break for narrower screens while Copy keeps this original source.
function formatDigest(
  author: { name: string; role: string },
  messages: readonly { text: string; sentAt: string }[],
  options: { includeTimestamps: boolean; separator: string } = { includeTimestamps: true, separator: ' — ' },
): string {
  return messages
    .map((message) => (options.includeTimestamps ? \`\${message.sentAt}\${options.separator}\${author.name}: \${message.text}\` : \`\${author.name}: \${message.text}\`))
    .join('\\n')
}`

const REFLOW_SOURCE = `// #region digest
import { deliver, type Address } from './index.ts'

export interface DigestAuthor {
  readonly name: string
  readonly profile: { readonly handle: string; readonly joined: number }
}

// #region options-highlight
export function introduceDigest(
  author: DigestAuthor,
  options: { includeTimestamps: boolean; separator: string } = { includeTimestamps: true, separator: ' — ' },
): string {
  // #region prefix-callout
  const prefix = options.includeTimestamps ? \`[now]\${options.separator}\${author.name}\` : author.name
  // #endregion prefix-callout
  void deliver
  return \`\${prefix} (\${author.profile.handle})\`
}
// #endregion options-highlight
// #endregion digest
`

const GUIDE = `---
title: Code reflow
---
# Code reflow

\`\`\`ts
${FORMAT_DIGEST}
\`\`\`

<<< src/reflow-example.ts#digest highlight=options-highlight id=reflow callouts=prefix-callout

:callout[reflow/prefix-callout] Template interpolations wrap cleanly inside callouts.

:::: markdown-example
// unindented comment inside markdown example that would otherwise get hanging-indent
* unindented list item inside markdown example with long prose that must stay pre-formatted

\`\`\`ts
const veryLongMarkdownExampleSourceLineForTestingScrollBehavior = { alpha: 1, beta: 2, gamma: 3 }
\`\`\`
::::

\`\`\`json
{
  "scripts": {
    "build-very-long-command": "node scripts/build-everything-for-production.mjs --strict"
  }
}
\`\`\`
`

test.use({
  written: {
    'src/reflow-example.ts': REFLOW_SOURCE,
    'documentation/onboarding/index.md': GUIDE,
  },
})

async function captureCopy(page: Page, button: Locator): Promise<string | undefined> {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => Object.assign(window, { __copiedText: text }),
      },
    })
  })
  await button.click()
  return page.evaluate(() => (window as Window & { __copiedText?: string }).__copiedText)
}

test('Wadler-Lindig + 0-JS hanging-indent reflow preserves DOM identity, twoslash hovers, callouts, Copy, and markdown-example-source', async ({ page, project }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${project.origin}getting-started/index.html`)
  await page.evaluate(() => document.fonts.ready)

  const digestBlock = page.locator('.prose > .code-block').first()
  const digestPre = digestBlock.locator('pre')
  const excerptFigure = page.locator('figure.source-excerpt')
  const excerptPre = excerptFigure.locator('pre')

  // Track exact DOM node identity of an inspectable `twoslash` span across viewport resizes
  await excerptPre.evaluate((pre) => {
    const token = pre.querySelector('.inspectable[data-at]')
    ;(window as Window & { __reflowToken?: Element | null }).__reflowToken = token
  })

  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => digestPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await expect.poll(() => excerptPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

    const sameNode = await excerptPre.evaluate(
      (pre) => pre.querySelector('.inspectable[data-at]') === (window as Window & { __reflowToken?: Element | null }).__reflowToken,
    )
    expect(sameNode).toBe(true)

    expect(await captureCopy(page, digestBlock.locator('[data-copy-code]'))).toBe(FORMAT_DIGEST)
  }

  // At 320px, confirm every occurrence of `includeTimestamps` and `separator` renders in one unbroken line box
  const lineBoxCounts320 = await digestPre.evaluate((el) => {
    const allRectsFor = (needle: string): number[] => {
      const counts: number[] = []
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      while (walker.nextNode()) {
        const text = walker.currentNode.nodeValue ?? ''
        const at = text.indexOf(needle)
        if (at >= 0) {
          range.setStart(walker.currentNode, at)
          range.setEnd(walker.currentNode, at + needle.length)
          counts.push(range.getClientRects().length)
        }
      }
      return counts
    }
    return {
      includeTimestamps: allRectsFor('includeTimestamps'),
      separator: allRectsFor('separator'),
    }
  })
  expect(lineBoxCounts320.includeTimestamps.length).toBeGreaterThanOrEqual(3)
  expect(lineBoxCounts320.includeTimestamps.every((c) => c === 1)).toBe(true)
  expect(lineBoxCounts320.separator.length).toBeGreaterThanOrEqual(3)
  expect(lineBoxCounts320.separator.every((c) => c === 1)).toBe(true)

  // At 390px, confirm `=> (` breaks cleanly before `options.includeTimestamps` in rendered layout
  await page.setViewportSize({ width: 390, height: 900 })
  await expect
    .poll(() =>
      digestPre.evaluate((el) => {
        const spans = [...el.querySelectorAll('span')]
        const arrowSpan = spans.find((s) => s.textContent === '=>')
        const condSpan = spans.find((s) => s.textContent === 'options' && s.closest('[data-axm-inline="group"]')?.textContent?.includes('includeTimestamps'))
        if (!arrowSpan || !condSpan) return false
        return condSpan.getBoundingClientRect().top > arrowSpan.getBoundingClientRect().top + 8
      }),
    )
    .toBe(true)

  // Confirm live `twoslash` hover popover still opens on a reflowed inspectable token inside callouts/highlights
  const handleToken = excerptPre.locator('.inspectable[data-at]', { hasText: 'handle' }).first()
  await handleToken.scrollIntoViewIfNeeded()
  await handleToken.hover()
  const popover = page.locator('harness-type-inspector:popover-open')
  await expect(popover).toBeVisible()
  await expect(popover).toContainText('string')

  // Expand folded imports at 390px and confirm they reflow cleanly with zero horizontal overflow
  await excerptPre.locator('.import-fold-toggle').click()
  await expect.poll(() => excerptPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

  // Confirm `.markdown-example-source` keeps `white-space: pre`, `overflow-wrap: normal`, and zero added padding/text-indent
  const exampleSourcePre = page.locator('.markdown-example-source pre.highlighted')
  const exampleStyles = await exampleSourcePre.evaluate((el) => {
    const cs = getComputedStyle(el)
    const lines = [...el.querySelectorAll('.wl-l')].map((line) => {
      const lcs = getComputedStyle(line)
      return {
        display: lcs.display,
        paddingInlineStart: lcs.paddingInlineStart,
        textIndent: lcs.textIndent,
      }
    })
    return { whiteSpace: cs.whiteSpace, overflowWrap: cs.overflowWrap, lines }
  })
  expect(exampleStyles.whiteSpace).toBe('pre')
  expect(exampleStyles.overflowWrap).toBe('normal')
  expect(exampleStyles.lines.length).toBeGreaterThan(0)
  for (const line of exampleStyles.lines) {
    expect(line).toEqual({ display: 'inline', paddingInlineStart: '0px', textIndent: '0px' })
  }

  // Confirm non-TS (`json`) code block wraps via Layer 1 hanging-indent with zero horizontal overflow at 390px
  const jsonPre = page.locator('.prose > .code-block').last().locator('pre')
  expect(await jsonPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

  // Confirm live-update DOM replacement re-connects code reflow cleanly
  project.edit('documentation/onboarding/index.md', ['# Code reflow', '# Code reflow updated'])
  await expect(page.locator('h1')).toHaveText('Code reflow updated')
  await expect.poll(() => digestPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})
