import type { Locator, Page } from '@playwright/test'
import { test, expect } from './project.ts'

const source = `// license stays visible
// #region input
import {
  deliver,
} from './index.ts'
// #endregion input

// #region body
export const send = deliver
// #endregion body
`
const shown = "// license stays visible\nimport {\n  deliver,\n} from './index.ts'\n\nexport const send = deliver"
const guide = `# Import composition

An ordinary example:

\`\`\`ts
import { deliver } from './index.ts'

export const send = deliver
\`\`\`

## Files together

\`\`\`tree source=src preview
folding.ts
second.ts
\`\`\`

## Explained code

<<< src/folding.ts id=explained callouts=input,body highlight=input

:callout[explained/input] Where the function comes from.

:callout[explained/body] What we expose.

End of the guide.
`

test.use({ written: {
  'src/folding.ts': source,
  'src/second.ts': source.replace('send', 'second'),
  'src/single-import.ts': "import { deliver } from './index.ts'\nexport const send = deliver\n",
  'src/long-imports.ts': ['import {', ...Array.from({ length: 150 }, (_, i) => `  deliver as deliver${i},`), "} from './index.ts'", '', ...Array.from({ length: 120 }, (_, i) => `export const after${i} = deliver0`)].join('\n'),
  'documentation/onboarding/index.md': guide,
} })

async function captureCopy(page: Page, button: Locator): Promise<string | undefined> {
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => Object.assign(window, { copiedSource: text }),
  } }))
  await button.click()
  return page.evaluate(() => (window as Window & { copiedSource?: string }).copiedSource)
}

async function textBox(locator: Locator, text: string): Promise<{ left: number; top: number }> {
  return locator.evaluate((element, text) => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const at = node.textContent!.indexOf(text)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + text.length)
      const box = range.getBoundingClientRect()
      return { left: box.left, top: box.top }
    }
    throw new Error(`Missing ${text}`)
  }, text)
}

async function textLeft(locator: Locator, text: string): Promise<number> {
  return (await textBox(locator, text)).left
}

test('examples and previews share highlighted folds, complete copying, aligned code and independent tab choices', async ({ page, project }) => {
  await page.goto(`${project.origin}getting-started/index.html`)
  await expect(page.locator('.page-layout')).toHaveAttribute('data-axm-shell-regions', /./)
  const example = page.locator('.chapter > .code-block').first()
  await expect(example.locator('.import-fold-summary')).toHaveText('import { … }')
  await expect(example.locator('.import-fold-summary [style]')).not.toHaveCount(0)
  const summaryBox = await textBox(example.locator('.import-fold-summary'), 'import')
  const bodyBox = await textBox(example.locator('.import-fold-body'), 'export')
  const lineHeight = await example.locator('pre').evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))
  expect(Math.abs(bodyBox.top - summaryBox.top - 2 * lineHeight)).toBeLessThan(1)
  const summaryLeft = summaryBox.left
  expect(Math.abs(summaryLeft - await textLeft(example.locator('.import-fold-body'), 'export'))).toBeLessThan(1)

  const explorer = page.locator('.source-explorer')
  const copy = explorer.getByRole('button', { name: 'Copy code' })
  const first = explorer.locator('[data-file-panel]').nth(0)
  const second = explorer.locator('[data-file-panel]').nth(1)
  const toggle = first.locator('[data-import-toggle]')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const importLeft = await textLeft(first.locator('.import-fold-content'), 'import')
  expect(Math.abs(importLeft - await textLeft(first.locator('.import-fold-body').last(), 'export'))).toBeLessThan(1)
  expect(await captureCopy(page, copy)).toBe(shown)
  await expect(first.locator('pre')).not.toContainText('#region')
  await expect(first.locator(`.inspectable[data-at="${source.indexOf('deliver,')}"]`)).toHaveText('deliver')
  await explorer.locator('[data-file-link]').nth(1).click()
  await expect(copy).toHaveText('Copy')
  await expect(second.locator('[data-import-toggle]')).toHaveAttribute('aria-expanded', 'false')
  expect(await captureCopy(page, copy)).toBe(shown.replace('send', 'second'))
  const open = explorer.getByRole('link', { name: 'Open second.ts in Files', exact: true })
  await expect(open).toHaveAttribute('href', /files\/src\/second\.ts\.html$/)
  await expect(explorer.locator('[data-file-link][aria-current="true"] + [data-source-open]')).toHaveCount(1)
  await expect(explorer.locator('.code-actions [data-source-open]')).toHaveCount(0)
  await explorer.locator('[data-file-link]').nth(1).focus()
  await page.keyboard.press(process.platform === 'darwin' && page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(open).toBeFocused()
  await explorer.locator('[data-file-link]').nth(0).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await toggle.press('Space')
  expect(await captureCopy(page, copy)).toBe(shown)
  await explorer.getByRole('link', { name: 'Open folding.ts in Files', exact: true }).click()
  await expect(page).toHaveURL(/files\/src\/folding\.ts\.html$/)
  await expect(page.locator('#L9')).toContainText('export const send = deliver')
})

test('callouts reveal imports before focus, preserve annotation alignment, and survive a live edit', async ({ page, project }) => {
  const listening = page.waitForResponse(`${project.origin}_reader/events`)
  await page.goto(`${project.origin}getting-started/index.html`)
  await listening
  await expect(page.locator('.page-layout')).toHaveAttribute('data-axm-shell-regions', /./)
  const excerpt = page.locator('.source-excerpt')
  const toggle = excerpt.locator('[data-import-toggle]')
  const badge = excerpt.locator('.code-callout-badge').first()
  const explanation = page.locator('.code-callout-reference').first()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(excerpt.locator('.code-callout-line.code-emphasis.code-callout-marked')).toHaveCount(3)
  const importLeft = await textLeft(excerpt.locator('.import-fold-content'), 'import')
  const exportLeft = await textLeft(excerpt.locator('.import-fold-body').last(), 'export')
  expect(Math.abs(importLeft - exportLeft)).toBeLessThan(1)
  await toggle.click()
  expect(Math.abs(await textLeft(excerpt.locator('.import-fold-summary'), 'import') - exportLeft)).toBeLessThan(1)
  await explanation.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(badge).toBeFocused()
  await badge.click()
  await expect(explanation).toBeFocused()
  await toggle.click()
  await explanation.click() // same target hash remains useful on another visit
  await expect(badge).toBeFocused()
  await page.goBack()
  await expect(explanation).toBeVisible()
  await page.goForward()
  await expect(badge).toBeVisible()
  await page.goto(`${project.origin}getting-started/index.html#${encodeURIComponent(await badge.getAttribute('id') ?? '')}`)
  await expect(badge).toBeVisible()
  await toggle.focus()
  await toggle.press('Enter')
  await expect(toggle).toBeFocused()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  project.edit('documentation/onboarding/index.md', ['End of the guide.', 'The guide was updated.'])
  await expect(page.locator('.chapter')).toContainText('The guide was updated.', { timeout: 15_000 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toBeFocused()
  await page.evaluate(() => history.replaceState(history.state, '', location.href))
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // Inserting another example must not transfer this choice to a different block.
  project.edit('documentation/onboarding/index.md', ['An ordinary example:', 'Another example:\n\n```ts\nimport \"extra\"\n```\n\nAn ordinary example:'])
  await expect(page.locator('.chapter')).toContainText('Another example:', { timeout: 15_000 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // Editing the source itself keeps the source-backed fold's identity.
  project.edit('src/folding.ts', ['export const send = deliver', 'export const changed = deliver'])
  await expect(excerpt).toContainText('changed', { timeout: 15_000 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
})

test('Files keeps exact line addresses, reveals a folded destination and copies every original line', async ({ page, project }) => {
  const url = `${project.origin}files/src/folding.ts.html`
  await page.goto(url)
  const toggle = page.locator('[data-import-toggle]')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#L1')).toBeVisible()
  await expect(page.locator('#L4')).toBeHidden()
  await expect(page.locator('.import-fold-summary .line-number')).toHaveText('3')
  await page.locator('.import-fold-summary .line-number').click()
  await expect(page.locator('#L3')).toBeVisible()
  await toggle.click()
  expect(await captureCopy(page, page.getByRole('button', { name: 'Copy complete source' }))).toBe(source)
  await page.goto(`${url}#L4`)
  await expect(page.locator('.page-layout')).toHaveAttribute('data-axm-shell-regions', /./)
  await expect(page.locator('#L4')).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const imports = await textLeft(page.locator('#L3 .line-text'), 'import')
  expect(Math.abs(imports - await textLeft(page.locator('#L9 .line-text'), 'export'))).toBeLessThan(1)
  await toggle.click()
  expect(Math.abs(imports - await textLeft(page.locator('.import-fold-summary'), 'import'))).toBeLessThan(1)
  await page.evaluate(() => { location.hash = '#L3' })
  await expect(page.locator('#L3')).toBeVisible()
})

test('cold line links below a large import fold stay in view, and Files leaves one-line imports alone', async ({ page, project }) => {
  await page.goto(`${project.origin}files/src/long-imports.ts.html#L200`)
  await expect(page.locator('[data-import-toggle]')).toHaveAttribute('aria-expanded', 'false')
  const target = page.locator('#L200')
  await expect(target).toHaveText(/export const after46/)
  await expect(target).toBeInViewport()
  expect(await target.evaluate((element) => element.matches(':target'))).toBe(true)
  const position = await target.boundingBox()
  const header = await page.locator('.site-header').boundingBox()
  expect(position!.y).toBeGreaterThanOrEqual(header ? header.y + header.height : 0)
  await page.goto(`${project.origin}files/src/single-import.ts.html`)
  await expect(page.locator('[data-import-toggle]')).toHaveCount(0)
  await expect(page.locator('#L1')).toContainText('import { deliver }')
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('imports and callouts remain readable in guides and Files', async ({ page, project }) => {
    await page.goto(`${project.origin}getting-started/index.html`)
    await expect(page.locator('.source-excerpt .import-fold-content')).toBeVisible()
    await expect(page.locator('.source-excerpt [data-import-toggle]')).toBeHidden()
    await expect(page.locator('.source-excerpt .code-callout-badge').first()).toBeVisible()
    await page.goto(`${project.origin}files/src/folding.ts.html#L4`)
    await expect(page.locator('#L4')).toBeVisible()
  })
})


test.describe('several documentation fragments on one page', () => {
  const example = '/** Read this example.\n * ```ts\n * import { deliver } from "./index.ts"\n * export const send = deliver\n * ```\n */'
  test.use({ appended: { 'src/index.ts': `\nexport class Repeated {\n${example}\nfirst(): void {}\n${example}\nsecond(): void {}\n}\n` } })
  test('each identical example has its own control and choice', async ({ page, project }) => {
    await page.goto(`${project.origin}classes/index.Repeated.html`)
    const controls = page.locator('[data-import-toggle]')
    await expect(controls).toHaveCount(2)
    const ids = await controls.evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-controls')))
    expect(new Set(ids).size).toBe(2)
    const duplicates = await page.locator('[id]').evaluateAll((elements) => {
      const ids = elements.map((element) => element.id)
      return ids.filter((id, index) => ids.indexOf(id) !== index && id.startsWith('imports-'))
    })
    expect(duplicates).toEqual([])
    await controls.nth(1).click()
    await expect(controls.nth(1)).toHaveAttribute('aria-expanded', 'true')
    await expect(controls.nth(0)).toHaveAttribute('aria-expanded', 'false')
  })
})
