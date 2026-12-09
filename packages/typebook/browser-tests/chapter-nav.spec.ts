import { appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startFixtureServer } from './fixture-server.ts'
import { expect, expectNoSidewaysScroll, test } from './reader.ts'

const onboardingPages = [
  { id: 'index', title: 'Start here', step: '01' },
  { id: 'run', title: 'Run the reference apps', step: '02' },
  { id: 'finish', title: 'Make the plugin understand the workspace', step: '03' },
] as const

async function startSequenceServer() {
  return startFixtureServer({
    port: 0,
    prepare(root) {
      writeFileSync(path.join(root, 'documentation/chapters.json'), JSON.stringify({ pages: onboardingPages }))
      for (const page of onboardingPages) {
        writeFileSync(
          path.join(root, `documentation/onboarding/${page.id}.md`),
          `# ${page.title}\n\nGuidance for ${page.title}.\n`,
        )
      }
    },
  })
}

test('Chapter 1 renders a full-width start-aligned card without spacer or Switcher across viewports', async ({ page }) => {
  const server = await startSequenceServer()
  try {
    await page.goto(new URL('getting-started/index.html', server.origin).href)
    const nav = page.locator('.chapter-nav')
    const next = nav.locator("a[rel='next']")

    expect(await page.locator('axiomatic-layout').count()).toBe(0)
    expect(await nav.evaluate((el) => el.hasAttribute('data-axm'))).toBe(false)
    expect(await nav.locator('> span').count()).toBe(0)
    await expect(nav.locator('> a')).toHaveCount(1)
    await expect(next.locator('small')).toHaveText('Continue →')
    await expect(next.locator('.navigation-label')).toHaveText('Run the reference apps')

    for (const width of [1280, 360, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(page.locator('.page-layout')).toHaveAttribute('data-axm-shell-regions', width >= 1000 ? '2' : '1')
      const metrics = await nav.evaluate((el) => {
        const card = el.querySelector<HTMLAnchorElement>("a[rel='next']")!
        const navBox = el.getBoundingClientRect()
        const cardBox = card.getBoundingClientRect()
        const align = getComputedStyle(card).textAlign
        return { navW: navBox.width, cardW: cardBox.width, align }
      })
      expect(Math.abs(metrics.navW - metrics.cardW)).toBeLessThan(1.5)
      expect(['start', 'left']).toContain(metrics.align)
      await expectNoSidewaysScroll(page)
    }
  } finally {
    await page.close()
    await server.stop()
  }
})

test('Chapters 2+ switch between equal side-by-side tracks and stacked start-aligned cards without hysteresis', async ({
  page,
}) => {
  const server = await startSequenceServer()
  try {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(new URL('getting-started/run.html', server.origin).href)

    const host = page.locator('axiomatic-layout')
    const nav = host.locator('.chapter-nav[data-axm="Switcher"]')
    const prev = nav.locator("a[rel='prev']")
    const next = nav.locator("a[rel='next']")

    await expect(host).toHaveCount(1)
    await expect(nav).toHaveAttribute('data-axm-allocation', 'equal')
    await expect(nav).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(prev.locator('small')).toHaveText('← Previous')
    await expect(next.locator('small')).toHaveText('Continue →')

    const desktopBoxes = await Promise.all([prev.boundingBox(), next.boundingBox()])
    expect(desktopBoxes[0]).not.toBeNull()
    expect(desktopBoxes[1]).not.toBeNull()
    expect(Math.abs(desktopBoxes[0]!.y - desktopBoxes[1]!.y)).toBeLessThan(1.5)
    expect(Math.abs(desktopBoxes[0]!.width - desktopBoxes[1]!.width)).toBeLessThan(1.5)
    expect(Math.abs(desktopBoxes[0]!.height - desktopBoxes[1]!.height)).toBeLessThan(1.5)
    expect(desktopBoxes[0]!.x).toBeLessThan(desktopBoxes[1]!.x)

    const desktopAlign = await nav.evaluate((el) => {
      const prevEl = el.querySelector<HTMLElement>("a[rel='prev']")!
      const nextEl = el.querySelector<HTMLElement>("a[rel='next']")!
      const nextSmall = nextEl.querySelector<HTMLElement>('small')!
      return {
        prevAlign: getComputedStyle(prevEl).textAlign,
        nextAlign: getComputedStyle(nextEl).textAlign,
        smallAlignSelf: getComputedStyle(nextSmall).alignSelf,
      }
    })
    expect(['start', 'left']).toContain(desktopAlign.prevAlign)
    expect(['end', 'right']).toContain(desktopAlign.nextAlign)
    expect(desktopAlign.smallAlignSelf).toBe('flex-end')

    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 740 })
      await expect(nav).toHaveAttribute('data-axm-arrangement', 'column')
      await expectNoSidewaysScroll(page)

      const stacked = await Promise.all([nav.boundingBox(), prev.boundingBox(), next.boundingBox()])
      expect(stacked[1]!.y + stacked[1]!.height).toBeLessThanOrEqual(stacked[2]!.y + 1)
      expect(Math.abs(stacked[1]!.width - stacked[2]!.width)).toBeLessThan(1.5)
      expect(Math.abs(stacked[0]!.width - stacked[1]!.width)).toBeLessThan(1.5)

      const stackedAlign = await nav.evaluate((el) => {
        const prevEl = el.querySelector<HTMLElement>("a[rel='prev']")!
        const nextEl = el.querySelector<HTMLElement>("a[rel='next']")!
        const nextSmall = nextEl.querySelector<HTMLElement>('small')!
        return {
          prevAlign: getComputedStyle(prevEl).textAlign,
          nextAlign: getComputedStyle(nextEl).textAlign,
          smallLeftDelta: Math.abs(
            nextSmall.getBoundingClientRect().left - nextEl.querySelector('.navigation-label')!.getBoundingClientRect().left,
          ),
        }
      })
      expect(['start', 'left']).toContain(stackedAlign.prevAlign)
      expect(['start', 'left']).toContain(stackedAlign.nextAlign)
      expect(stackedAlign.smallLeftDelta).toBeLessThan(1.5)
    }

    // Widening back returns to equal side-by-side row without hysteresis.
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(nav).toHaveAttribute('data-axm-arrangement', 'row')

    await next.click()
    await expect(page).toHaveURL(/\/getting-started\/finish\.html$/)
    const finalNav = page.locator('axiomatic-layout .chapter-nav')
    await expect(finalNav.locator("a[rel='prev'] small")).toHaveText('← Previous')
    await expect(finalNav.locator("a[rel='next'] small")).toHaveText('Return →')
    await expect(finalNav.locator("a[rel='next'] .navigation-label")).toHaveText('API reference')
  } finally {
    await page.close()
    await server.stop()
  }
})

test('Live edits dispose and re-register <axiomatic-layout> cleanly while preserving focus', async ({ page }) => {
  const server = await startSequenceServer()
  try {
    await page.setViewportSize({ width: 320, height: 740 })
    await page.goto(new URL('getting-started/run.html', server.origin).href)
    const nav = page.locator('axiomatic-layout .chapter-nav')
    const next = nav.locator("a[rel='next']")

    await expect(nav).toHaveAttribute('data-axm-arrangement', 'column')
    await next.focus()
    await expect(next).toBeFocused()

    const oldNav = await nav.elementHandle()
    appendFileSync(path.join(server.root, 'documentation/onboarding/run.md'), '\nUpdated paragraph while footer link is focused.\n')
    await expect(page.locator('.prose.chapter')).toContainText('Updated paragraph while footer link is focused')

    expect(
      await oldNav!.evaluate((el) => ({
        connected: el.isConnected,
        mechanical: el.querySelectorAll('[data-axm-mechanical]').length,
        arrangement: el.getAttribute('data-axm-arrangement'),
      })),
    ).toEqual({ connected: false, mechanical: 0, arrangement: null })

    await expect(nav).toHaveAttribute('data-axm-arrangement', 'column')
    await expect(next).toBeFocused()
  } finally {
    await page.close()
    await server.stop()
  }
})

test('Chapter navigation works cleanly without JavaScript', async ({ browser }) => {
  const server = await startSequenceServer()
  const context = await browser.newContext({ javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(new URL('getting-started/run.html', server.origin).href)
      const nav = page.locator('.chapter-nav')
      await expect(nav).toHaveCSS('flex-direction', 'column')
      await expect(nav.locator("a[rel='next']")).toHaveCSS('text-align', /^(start|left)$/)
      await expectNoSidewaysScroll(page)
    }

    await page.goto(new URL('getting-started/index.html', server.origin).href)
    await expectNoSidewaysScroll(page)
    await page.locator(".chapter-nav a[rel='next']").click()
    await expect(page).toHaveURL(/\/getting-started\/run\.html$/)
    await page.locator(".chapter-nav a[rel='prev']").click()
    await expect(page).toHaveURL(/\/getting-started\/index\.html$/)
  } finally {
    await context.close()
    await server.stop()
  }
})
