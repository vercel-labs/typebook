import type { Locator } from '@playwright/test'
import { expectNoSidewaysScroll } from './reader.ts'
import { expect, test } from './project.ts'

const labels = [
  'Make the plugin understand the workspace',
  'Read the authentication configuration',
  'Write a configuration specification',
  'Prepare the documentation',
  'Configure the API / SDK',
] as const
const headings = ['Give the instruction workspace input', ...labels.slice(1)] as const
const pages = labels.map((title, i) => ({ id: `wrapping-${i}`, title, step: `0${i + 1}` }))

test.use({
  written: {
    'documentation/chapters.json': JSON.stringify({ pages }),
    ...Object.fromEntries(pages.map(({ id, title }) => [
      `documentation/onboarding/${id}.md`,
      `# ${title}\n\n${headings.map(heading => `## ${heading}\n\nA paragraph to read.\n`).join('\n')}`,
    ])),
  },
})

/** Read the lines the browser actually drew, including text inside inline spans. */
async function lines(label: Locator): Promise<string[]> {
  return label.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const rows = new Map<number, string>()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let start = 0; start < (node.textContent?.length ?? 0); start++) {
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + 1)
        const y = Math.round(range.getBoundingClientRect().top)
        rows.set(y, (rows.get(y) ?? '') + node.textContent![start])
      }
    }
    return [...rows.values()].map(row => row.trim()).filter(Boolean)
  })
}

test('short prose endings stay together while longer labels retain natural lines', async ({ page, project }) => {
  await page.setViewportSize({ width: 1279, height: 800 })
  await page.goto(`${project.origin}getting-started/wrapping-0.html`)
  await page.evaluate(() => document.fonts.ready)
  const chapters = page.locator('.chapter-list')
  const workspace = chapters.getByRole('link', { name: `01 ${labels[0]}`, exact: true }).locator('.navigation-label')
  expect(await lines(workspace)).toEqual(['Make the plugin understand', 'the workspace'])
  for (const index of [1, 2]) {
    const label = chapters.getByRole('link', { name: `0${index + 1} ${labels[index]}`, exact: true }).locator('.navigation-label')
    expect(await lines(label)).toHaveLength(2)
  }
  const outline = page.locator('.page-outline').getByRole('link', { name: headings[0], exact: true })
  expect(await lines(outline)).toEqual(['Give the instruction', 'workspace input'])
  await expectNoSidewaysScroll(page)
})

test('a phone keeps its navigation links and lets narrow cards wrap freely', async ({ page, project }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto(`${project.origin}getting-started/wrapping-0.html`)
  await page.getByRole('button', { name: 'Navigation', exact: true }).click()
  await expect(page.locator('.chapter-list').getByRole('link', { name: `01 ${labels[0]}`, exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'On this page', exact: true }).click()
  await page.locator('#page-menu').getByRole('link', { name: labels[1], exact: true }).click()
  await expect(page.locator('#page-menu')).toBeHidden()
  await expect(page).toHaveURL(/#read-the-authentication-configuration$/)
  await expect(page.getByRole('heading', { name: labels[1], exact: true })).toBeInViewport()
  await expectNoSidewaysScroll(page)
  await page.locator(".chapter-nav a[rel='next']").click()
  await expect(page).toHaveURL(/\/getting-started\/wrapping-1\.html$/)
  await page.setViewportSize({ width: 220, height: 740 })
  await expect(page.locator('.chapter-nav .navigation-ending')).toHaveCSS('white-space', 'normal')
  await expectNoSidewaysScroll(page)
})

test('keyboard focus and link text continue through the inline ending', async ({ page, project }) => {
  await page.goto(`${project.origin}getting-started/wrapping-1.html`)
  const previous = page.locator('.chapter-nav').getByRole('link', { name: `← Previous ${labels[0]}`, exact: true })
  await previous.focus()
  await expect(previous).toBeFocused()
  await expect(previous).toHaveCSS('text-decoration-line', 'underline')
  await expect(previous.locator('.navigation-ending')).toHaveCSS('display', 'inline')
  expect(await previous.locator('.navigation-label').textContent()).toBe(labels[0])
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/getting-started\/wrapping-0.html$/)
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('chapter text and the way forward remain ordinary links', async ({ page, project }) => {
    await page.goto(`${project.origin}getting-started/wrapping-0.html`)
    const next = page.locator('.chapter-nav').getByRole('link', { name: `Continue → ${labels[1]}`, exact: true })
    await next.click()
    await expect(page).toHaveURL(/\/getting-started\/wrapping-1.html$/)
    await expect(page.getByRole('heading', { level: 1, name: labels[1] })).toBeVisible()
  })
})
