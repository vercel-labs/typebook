// Core Axiomatic Shell (True 2-rail, 0.1.0-alpha.8) on .page-layout and core
// Axiomatic PairList on .api-index: 1px transition sweeps without hysteresis,
// symmetric wide collapse/re-dock + reload persistence, "On this page" trigger
// disclosure across 3/2/2-outline/1 widths, focus continuity, and SSR defaults.
import type { Locator, Page } from '@playwright/test'
import { expect, expectNoSidewaysScroll, phone, test } from './reader.ts'

async function painted(target: Locator): Promise<void> {
  await target.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
}

async function setViewportAndPaint(page: Page, width: number, height: number, target: Locator): Promise<void> {
  await page.setViewportSize({ width, height })
  await painted(target)
}

test.describe('core Shell (.page-layout)', () => {
  test('getting-started transitions 3 -> 2 -> 1 cleanly across 1px sweeps, persists collapse/re-dock, and preserves focus', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('getting-started/index.html')

    const shell = page.locator('.page-layout[data-axm="Shell"]')
    const siteMenu = page.locator('#site-menu')
    const pageMenu = page.locator('#page-menu')
    const navTrigger = page.locator('.navigation-trigger')
    const outlineTrigger = page.locator('.outline-trigger')

    await painted(shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '3')
    await expect(siteMenu).toHaveAttribute('data-axm-shell-state', 'docked')
    await expect(pageMenu).toHaveAttribute('data-axm-shell-state', 'docked')
    await expect(pageMenu.locator('.outline-heading')).toBeVisible()
    await expect(outlineTrigger).toBeHidden()
    await expect(navTrigger).toHaveAccessibleName('Navigation')
    await expect(navTrigger).toHaveAttribute('aria-expanded', 'true')
    await expect(navTrigger).toHaveAttribute('commandfor', 'site-menu')
    await expect(navTrigger).toHaveAttribute('popovertarget', 'site-menu')

    // Symmetric wide collapse to 2-outline, sessionStorage persistence across reload, and re-dock.
    await navTrigger.click()
    await painted(shell)
    await expect(shell).toHaveAttribute('data-axm-shell-collapsed', '')
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '2-outline')
    await expect(siteMenu).toHaveAttribute('data-axm-shell-state', 'disclosed')
    await expect(siteMenu).toBeHidden()
    await expect(pageMenu).toHaveAttribute('data-axm-shell-state', 'docked')
    await expect(outlineTrigger).toBeHidden()
    await expect(navTrigger).toHaveAccessibleName('Navigation')
    await expect(navTrigger).toHaveAttribute('aria-expanded', 'false')
    await expect(navTrigger).toHaveAttribute('commandfor', 'site-menu')

    await page.reload()
    await painted(shell)
    await expect(shell).toHaveAttribute('data-axm-shell-collapsed', '')
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '2-outline')
    await expect(siteMenu).toBeHidden()

    await navTrigger.click()
    await painted(shell)
    await expect(shell).not.toHaveAttribute('data-axm-shell-collapsed')
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '3')
    await expect(siteMenu).toBeVisible()
    expect(await siteMenu.evaluate((el) => el.matches(':popover-open'))).toBe(false)
    await expect(navTrigger).toHaveAccessibleName('Navigation')
    await expect(navTrigger).toHaveAttribute('aria-expanded', 'true')

    await page.reload()
    await painted(shell)
    await expect(shell).not.toHaveAttribute('data-axm-shell-collapsed')
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '3')

    // Compute exact viewport thresholds from Shell's own mechanical probes at 1100px (where 20vw <= 15rem).
    await setViewportAndPaint(page, 1100, 800, shell)
    const thresholds = await shell.evaluate((el) => {
      const slot = el.querySelector<HTMLElement>('[data-axm-mechanical="slot"]')!
      const slotStyle = getComputedStyle(slot)
      const slotContentWidth =
        slot.getBoundingClientRect().width -
        Number.parseFloat(slotStyle.paddingLeft) -
        Number.parseFloat(slotStyle.paddingRight)
      const chrome = window.innerWidth - slotContentWidth
      const probe = (name: string) => el.querySelector<HTMLElement>(`[data-axm-shell-probe="${name}"]`)!.getBoundingClientRect().width
      const proseMin = probe('prose-min')
      const nav = probe('nav-rail')
      const outline = probe('outline-rail')
      const gap = probe('gap')
      return {
        twoCol: Math.round(chrome + nav + proseMin + gap),
        threeCol: Math.round(chrome + nav + proseMin + outline + 2 * gap),
      }
    })

    // 1px sweep around 3 <-> 2 threshold (outlineTrigger hides at 3 and shows at 2).
    const threeSweep: string[] = []
    for (let w = thresholds.threeCol - 8; w <= thresholds.threeCol + 8; w++) {
      await setViewportAndPaint(page, w, 800, shell)
      threeSweep.push((await shell.getAttribute('data-axm-shell-regions'))!)
    }
    const firstThree = threeSweep.indexOf('3')
    expect(firstThree).toBeGreaterThan(0)
    expect(threeSweep.slice(0, firstThree).every((r) => r === '2')).toBe(true)
    expect(threeSweep.slice(firstThree).every((r) => r === '3')).toBe(true)

    // 1px sweep around 2 <-> 1 threshold.
    const twoSweep: string[] = []
    for (let w = thresholds.twoCol - 8; w <= thresholds.twoCol + 8; w++) {
      await setViewportAndPaint(page, w, 800, shell)
      twoSweep.push((await shell.getAttribute('data-axm-shell-regions'))!)
    }
    const firstTwo = twoSweep.indexOf('2')
    expect(firstTwo).toBeGreaterThan(0)
    expect(twoSweep.slice(0, firstTwo).every((r) => r === '1')).toBe(true)
    expect(twoSweep.slice(firstTwo).every((r) => r === '2')).toBe(true)

    // Focus continuity: disclosed #site-menu on phone -> docked on wide window keeps exact focused link.
    await setViewportAndPaint(page, phone.width, phone.height, shell)
    await expect(outlineTrigger).toBeVisible()
    await navTrigger.click()
    await expect(siteMenu).toBeVisible()
    const chapterLink = siteMenu.locator('a').first()
    await chapterLink.focus()
    await expect(chapterLink).toBeFocused()

    await setViewportAndPaint(page, 1280, 800, shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '3')
    await expect(chapterLink).toBeFocused()
    expect(await siteMenu.evaluate((el) => el.matches(':popover-open'))).toBe(false)

    // Focus continuity: docked #page-menu -> disclosed popover on 3 -> 2 keeps exact focused outline link.
    const outlineLink = pageMenu.locator('a').first()
    await outlineLink.focus()
    await expect(outlineLink).toBeFocused()

    await setViewportAndPaint(page, thresholds.threeCol - 20, 800, shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '2')
    expect(await pageMenu.evaluate((el) => el.matches(':popover-open'))).toBe(true)
    await expect(outlineTrigger).toBeVisible()
    await expect(outlineTrigger).toHaveAttribute('aria-expanded', 'true')
    await expect(outlineLink).toBeFocused()

    await page.keyboard.press('Escape')
    await painted(shell)
    await expect(pageMenu).toBeHidden()
    await expect(outlineTrigger).toHaveAttribute('aria-expanded', 'false')
  })

  test('api section uses True 2-rail Shell across 3 / 2 / 1 widths and discloses outline cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('modules/index.html')

    const shell = page.locator('.page-layout[data-axm="Shell"]')
    const siteMenu = page.locator('#site-menu')
    const pageMenu = page.locator('#page-menu')
    const navTrigger = page.locator('.navigation-trigger')
    const outlineTrigger = page.locator('.outline-trigger')

    await painted(shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '3')
    await expect(siteMenu).toHaveAttribute('data-axm-shell-state', 'docked')
    await expect(pageMenu).toHaveAttribute('data-axm-shell-state', 'docked')
    await expect(siteMenu.locator('.site-menu-header')).toBeVisible()
    await expect(outlineTrigger).toBeHidden()

    // Tablet width (1024px): left rail docked, outline disclosed via "On this page" header button.
    await setViewportAndPaint(page, 1024, 800, shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '2')
    await expect(siteMenu).toBeVisible()
    await expect(pageMenu).toBeHidden()
    await expect(outlineTrigger).toBeVisible()
    await expect(outlineTrigger).toHaveAttribute('aria-expanded', 'false')

    await outlineTrigger.click()
    await painted(shell)
    await expect(pageMenu).toBeVisible()
    await expect(outlineTrigger).toHaveAttribute('aria-expanded', 'true')
    await expectNoSidewaysScroll(page)

    await page.keyboard.press('Escape')
    await painted(shell)
    await expect(pageMenu).toBeHidden()

    // Narrow to phone (390px): both rails disclosed and open cleanly from their header buttons.
    await setViewportAndPaint(page, phone.width, phone.height, shell)
    await expect(shell).toHaveAttribute('data-axm-shell-regions', '1')
    await expect(siteMenu).toBeHidden()
    await expect(pageMenu).toBeHidden()
    await expect(navTrigger).toBeVisible()
    await expect(outlineTrigger).toBeVisible()

    await outlineTrigger.click()
    await expect(pageMenu).toBeVisible()
    await expectNoSidewaysScroll(page)
  })

  test('aligns 2-col and 3-col rails without load shift, compacts definition controls, and persists sidebar scroll', async ({ page }) => {
    const measureFrame = () =>
      page.evaluate(() => {
        const navGlyph = document.querySelector('.navigation-trigger svg')!.getBoundingClientRect()
        const siteMenu = document.querySelector('#site-menu')!.getBoundingClientRect()
        const content = document.querySelector('#content')!.getBoundingClientRect()
        const shifts = performance
          .getEntriesByType('layout-shift')
          .map((entry) => {
            const shift = entry as PerformanceEntry & {
              hadRecentInput?: boolean
              sources?: readonly { node?: Element | null }[]
            }
            return {
              hadRecentInput: Boolean(shift.hadRecentInput),
              nodes: (shift.sources ?? []).map((source) =>
                source.node
                  ? `${source.node.tagName.toLowerCase()}${source.node.id ? `#${source.node.id}` : ''}.${[...source.node.classList].join('.')}`
                  : '',
              ),
            }
          })
        return {
          glyphLeft: navGlyph.left,
          siteMenuLeft: siteMenu.left,
          contentLeft: content.left,
          shifts,
        }
      })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('getting-started/index.html')
    await painted(page.locator('.page-layout[data-axm="Shell"]'))
    const threeCol = await measureFrame()

    await page.goto('files/index.html')
    await painted(page.locator('.page-layout[data-axm="Shell"]'))
    const twoCol = await measureFrame()

    expect(Math.abs(twoCol.siteMenuLeft - threeCol.siteMenuLeft)).toBeLessThan(1)
    expect(Math.abs(twoCol.contentLeft - threeCol.contentLeft)).toBeLessThan(1)
    expect(Math.abs(threeCol.siteMenuLeft - threeCol.glyphLeft)).toBeLessThanOrEqual(2)

    for (const sample of [threeCol, twoCol]) {
      const shiftedSelectors = sample.shifts
        .filter((entry) => !entry.hadRecentInput)
        .flatMap((entry) => entry.nodes)
      expect(shiftedSelectors.some((node) => /#content|site-sections|header-actions/.test(node))).toBe(false)
    }

    // Compact definition toolbar (no reserved empty spacer between expansion buttons and source control).
    await page.goto('functions/index.deliver.html')
    await painted(page.locator('.page-layout[data-axm="Shell"]'))
    await expect(page.locator('#collapse-navigation')).toBeVisible()
    const controlGap = await page.locator('#index-deliver .definition-controls').evaluate((toolbar) => {
      const shadow = toolbar.querySelector('harness-expansion-controls')!.shadowRoot!
      const buttons = [...shadow.querySelectorAll('button')]
      const lastButton = buttons[buttons.length - 1]!.getBoundingClientRect()
      const sourceControl = toolbar.querySelector('.source-control')!.getBoundingClientRect()
      return sourceControl.left - lastButton.right
    })
    expect(controlGap).toBeLessThanOrEqual(16)

    // Sidebar scroll position persists across navigations within the same section.
    await page.setViewportSize({ width: 1280, height: 420 })
    await page.goto('modules/index.html')
    await painted(page.locator('.page-layout[data-axm="Shell"]'))
    await page.locator('#site-menu').evaluate((el) => {
      el.scrollTop = 48
    })
    await page.locator('#site-menu a[href*="functions/index.deliver.html"]').click()
    await expect(page).toHaveURL(/functions\/index\.deliver\.html$/)
    await expect.poll(() => page.locator('#site-menu').evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(40)
  })
})

test.describe('core PairList (.api-index)', () => {
  test('aligns keys and summaries on desktop, sweeps 1px cleanly without flap, and stacks atomically on narrow widths', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('modules/index.html')

    const list = page.locator('dl.api-index[data-axm="PairList"]').first()
    await painted(list)
    await expect(list).toHaveAttribute('data-axm-pairs-layout', 'aligned')

    const alignedBoxes = await list.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-axm-pair-row]')).map((row) => {
        const dt = row.querySelector('dt')!.getBoundingClientRect()
        const dd = row.querySelector('dd')!.getBoundingClientRect()
        return { dtRight: dt.right, ddLeft: dd.left }
      }),
    )
    expect(alignedBoxes.length).toBeGreaterThan(1)
    const firstDdLeft = alignedBoxes[0]!.ddLeft
    for (const box of alignedBoxes) {
      expect(Math.abs(box.ddLeft - firstDdLeft)).toBeLessThan(1)
      expect(box.ddLeft).toBeGreaterThan(box.dtRight)
    }

    // Narrow viewport into 1-col mode (< 700px padding) and compute the exact threshold for PairList's aligned <-> stacked transition.
    await setViewportAndPaint(page, 500, 800, list)
    const thresholdViewport = await list.evaluate((el) => {
      const slot = el.querySelector<HTMLElement>('[data-axm-mechanical="slot"]')!
      const chrome = window.innerWidth - slot.getBoundingClientRect().width
      const gap = Number.parseFloat(getComputedStyle(el).columnGap)
      const valueMin = el.querySelector<HTMLElement>('[data-axm-ruler="value-min"]')!.getBoundingClientRect().width
      const maxKey = Math.max(
        ...Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-axm-pair-row] > dt')).map((dt) => {
          const prev = dt.getAttribute('style')
          dt.style.setProperty('white-space', 'nowrap', 'important')
          dt.style.setProperty('inline-size', 'max-content', 'important')
          dt.style.setProperty('max-inline-size', 'none', 'important')
          const w = dt.getBoundingClientRect().width
          if (prev === null) dt.removeAttribute('style')
          else dt.setAttribute('style', prev)
          return w
        }),
      )
      return Math.round(chrome + maxKey + gap + valueMin)
    })

    // 1px sweep around PairList threshold: strictly monotonic stacked -> aligned.
    const sequence: string[] = []
    for (let w = thresholdViewport - 8; w <= thresholdViewport + 8; w++) {
      await setViewportAndPaint(page, w, 800, list)
      sequence.push((await list.getAttribute('data-axm-pairs-layout'))!)
    }
    const firstAligned = sequence.indexOf('aligned')
    expect(firstAligned).toBeGreaterThan(0)
    expect(sequence.slice(0, firstAligned).every((m) => m === 'stacked')).toBe(true)
    expect(sequence.slice(firstAligned).every((m) => m === 'aligned')).toBe(true)

    // On a phone, PairList stacks atomically with zero sideways scroll.
    await setViewportAndPaint(page, phone.width, phone.height, list)
    await expect(list).toHaveAttribute('data-axm-pairs-layout', 'stacked')
    const stackedBoxes = await list.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-axm-pair-row]')).map((row) => {
        const dt = row.querySelector('dt')!.getBoundingClientRect()
        const dd = row.querySelector('dd')!.getBoundingClientRect()
        return { dtLeft: dt.left, dtBottom: dt.bottom, ddLeft: dd.left, ddTop: dd.top }
      }),
    )
    for (const box of stackedBoxes) {
      expect(box.ddTop).toBeGreaterThanOrEqual(box.dtBottom - 1)
      expect(Math.abs(box.ddLeft - box.dtLeft)).toBeLessThan(1)
    }
    await expectNoSidewaysScroll(page)
  })

  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false })

    test('renders safe 1-column stack without sideways scroll', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('modules/index.html')
      const list = page.locator('dl.api-index[data-axm="PairList"]').first()
      expect(await list.getAttribute('data-axm-pairs-layout')).toBeNull()
      await expect(list).toHaveCSS('display', 'grid')
      const stacked = await list.evaluate((el) =>
        Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-axm-pair-row]')).map((row) => {
          const dt = row.querySelector('dt')!.getBoundingClientRect()
          const dd = row.querySelector('dd')!.getBoundingClientRect()
          return { dtBottom: dt.bottom, ddTop: dd.top }
        }),
      )
      for (const box of stacked) expect(box.ddTop).toBeGreaterThanOrEqual(box.dtBottom - 1)
      await expectNoSidewaysScroll(page)
    })
  })
})
