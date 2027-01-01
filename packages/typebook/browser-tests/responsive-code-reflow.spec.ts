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

export type Output<T> = T extends {
  _zod: {
    output: unknown
  }
}
  ? T['_zod']['output']
  : never

// #region options-highlight
export function introduceDigest(
  author: DigestAuthor,
  options: { includeTimestamps: boolean; separator: string } = { includeTimestamps: true, separator: ' — ' },
): Output<{ _zod: { output: string } }> {
  // #region prefix-callout
  const prefix = options.includeTimestamps ? \`[now]\${options.separator}\${author.name}\` : author.name
  // #endregion prefix-callout
  void deliver
  return \`\${prefix} (\${author.profile.handle})\`
}
// #endregion options-highlight
// #endregion digest

export type VerificationBanner<T extends string> = \`\${T}
  PendingVerification
  Completed\`

export type ShortRecord = {
  readonly alpha: string
  readonly beta: number
}

export type Pair<A, B> = readonly [A, B]

export type ClippedBudgetSchema = {
  first: Record<'AlphaLongName' | 'BetaLongName', 'GammaLongName' | 'DeltaLongName'>
  second: Pair<'MediumTypeNameOne', 'MediumTypeNameTwo'>
}

export const sampleSchema: ClippedBudgetSchema | undefined = undefined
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

test('type-inspector signatures collapse single-member wrappers and reflow cleanly via Wadler-Lindig groups at narrow widths', async ({ page, project }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${project.origin}getting-started/index.html`)
  await page.evaluate(() => document.fonts.ready)

  const excerptPre = page.locator('figure.source-excerpt pre')

  // 1. Inspect `Output`: single-member `{ _zod: { output: unknown } }` collapses onto one line on wide screens
  const outputToken = excerptPre.locator('.inspectable[data-at]', { hasText: 'Output' }).first()
  await outputToken.scrollIntoViewIfNeeded()
  await outputToken.focus()
  const preview = page.locator('harness-type-inspector:popover-open')
  await expect(preview).toBeVisible()
  await expect(preview.locator('.signature')).toContainText('type Output<T> = T extends { _zod: { output: unknown } }')

  // 2. Narrow to a 320px phone and open the inline inspector for `introduceDigest`
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 900 })
  const fnToken = excerptPre.locator('.inspectable[data-at]', { hasText: 'introduceDigest' }).first()
  await fnToken.scrollIntoViewIfNeeded()
  await fnToken.focus()
  await expect(preview).toBeVisible()
  await preview.getByRole('button', { name: 'Show full type' }).click()

  const inline = page.locator('harness-type-inspector[data-mode="inline"]')
  await expect(inline).toBeVisible()
  const sigPre = inline.locator('.signature pre.highlighted')

  // Wadler-Lindig groups break inside the inspector Shadow DOM with zero horizontal overflow
  await expect.poll(() => sigPre.locator('[data-axm-inline="group"][data-axm-inline-state="break"]').count()).toBeGreaterThan(0)
  await expect.poll(() => sigPre.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

  // Identifiers stay unbroken on single line boxes (no mid-word overflow-wrap splits)
  const rectCounts = await sigPre.evaluate((el) => {
    const rectsFor = (needle: string): number[] => {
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
      introduceDigest: rectsFor('introduceDigest'),
      includeTimestamps: rectsFor('includeTimestamps'),
      DigestAuthor: rectsFor('DigestAuthor'),
    }
  })
  expect(rectCounts.introduceDigest).toEqual([1])
  expect(rectCounts.includeTimestamps).toEqual([1])
  expect(rectCounts.DigestAuthor).toEqual([1])

  // Copy button returns the exact normalized signature text
  const copied = await captureCopy(page, inline.getByRole('button', { name: 'Copy type' }))
  expect(copied).toContain('function introduceDigest(')
  expect(copied).toContain('includeTimestamps: boolean')

  // Multi-level expansion (`+` then `-`) re-hydrates `installInline` cleanly on each newly rendered level
  const expandBtn = inline.getByRole('button', { name: 'Expand type', exact: true })
  await expandBtn.click()
  await expect(inline.locator('.signature')).toContainText('readonly handle: string')
  await expect.poll(() => inline.locator('.signature pre.highlighted').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect.poll(() => inline.locator('.signature pre.highlighted [data-axm-inline="group"][data-axm-inline-state="break"]').count()).toBeGreaterThan(0)
  await inline.getByRole('button', { name: 'Collapse type', exact: true }).click()
  await expect.poll(() => inline.locator('.signature pre.highlighted').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test('popover inspector sizes indented lines accurately at desktop width without cascade-breaking or latching on resize', async ({ page, project }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${project.origin}files/src/reflow-example.ts.html`)
  await page.evaluate(() => document.fonts.ready)

  const preview = page.locator('harness-type-inspector:popover-open')

  // 1. Ungrouped indented line in a max-content popover never splits identifiers mid-word on desktop
  const statusTok = page.locator('.source-listing .inspectable[data-at]', { hasText: 'VerificationBanner' }).first()
  await statusTok.focus()
  await expect(preview).toBeVisible()
  await expect(preview.locator('.signature')).toContainText('PendingVerification')
  expect(
    await preview.locator('.signature pre.highlighted .wl-l', { hasText: 'PendingVerification' }).locator('[data-axm-inline="group"]').count(),
  ).toBe(0)
  const ungroupedLineRects = await preview.locator('.signature pre.highlighted').evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (walker.nextNode()) {
      const text = walker.currentNode.nodeValue ?? ''
      const at = text.indexOf('PendingVerification')
      if (at >= 0) {
        range.setStart(walker.currentNode, at)
        range.setEnd(walker.currentNode, at + 'PendingVerification'.length)
        return range.getClientRects().length
      }
    }
    return 0
  })
  expect(ungroupedLineRects).toBe(1)

  // 2. Short grouped indented record in a max-content popover stays completely flat at desktop width
  const recordTok = page.locator('.source-listing .inspectable[data-at]', { hasText: 'ShortRecord' }).first()
  await recordTok.focus()
  await expect(preview).toBeVisible()
  await expect(preview.locator('.signature')).toContainText('readonly alpha: string')
  await expect(preview.locator('.signature [data-axm-inline="group"][data-axm-inline-state="break"]')).toHaveCount(0)

  // 3. Clipped 60-col popover breaks only the line over 60ch — no shrink-feedback cascade onto shorter sibling lines
  const schemaTok = page.locator('.source-listing .inspectable[data-at]', { hasText: 'ClippedBudgetSchema' }).last()
  await schemaTok.focus()
  await expect(preview).toBeVisible()
  await expect(preview).toHaveAttribute('data-clipped', '')
  await expect.poll(() =>
    preview.locator('.signature pre.highlighted').evaluate((el) => {
      const lines = [...el.querySelectorAll(':scope > code > .wl-l')]
      const first = lines.find((l) => l.textContent?.includes('AlphaLongName'))
      const second = lines.find((l) => l.textContent?.includes('MediumTypeNameOne'))
      return {
        firstBroken: first?.querySelectorAll('[data-axm-inline="group"][data-axm-inline-state="break"]').length ?? 0,
        secondBroken: second?.querySelectorAll('[data-axm-inline="group"][data-axm-inline-state="break"]').length ?? 0,
      }
    }),
  ).toEqual({ firstBroken: expect.any(Number), secondBroken: 0 })
  expect(
    await preview.locator('.signature pre.highlighted .wl-l', { hasText: 'AlphaLongName' }).locator('[data-axm-inline="group"][data-axm-inline-state="break"]').count(),
  ).toBeGreaterThan(0)

  // 4. Unclipped popover opened at 320px breaks, then unbreaks when reopened at 1280px (no permanent narrow latch)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 900 })
  const outputTok = page.locator('.source-listing .inspectable[data-at]', { hasText: 'Output' }).first()
  await outputTok.scrollIntoViewIfNeeded()
  await outputTok.focus()
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.locator('.signature [data-axm-inline="group"][data-axm-inline-state="break"]').count()).toBeGreaterThan(0)
  await page.setViewportSize({ width: 1280, height: 900 })
  // Window resize dismisses the active popover while `outputTok` keeps focus;
  // reopening at 1280px must unbreak back to 1 flat line.
  await expect(preview).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.locator('.signature [data-axm-inline="group"][data-axm-inline-state="break"]').count()).toBe(0)
})
