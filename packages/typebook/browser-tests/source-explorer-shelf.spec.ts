import { test, expect } from './project.ts'

const longFile = 'documentation/onboarding/introduce-a-message-with-a-structured-author-profile.md'
const preview = `\`\`\`tree source=. preview\nsrc/index.ts\npackage.json\n${longFile}\n\`\`\``
const guide = `# Follow a delivery\n\n${preview}\n\nOriginal guide.\n\n<div id="unrelated-layout" data-axm="Shelf"><span data-axm-atom>Author's own example</span></div>\n<div id="unrelated-more" data-axm-more="row"><span data-axm-more="member">Outside member</span></div>\n<div id="unrelated-shell" data-axm="Shell"><span data-axm-mechanical>Visible mechanical example</span></div>\n`
test.use({ written: {
  'documentation/onboarding/index.md': guide,
  'src/index.ts': 'export const first = 1\n',
  'package.json': '{"name":"messages","private":true}\n',
  [longFile]: '# Long guide\n',
} })

test('the 2-bar Source Picker uses More native panel mode, preserves member widths, and adapts down to 200px', async ({ page, project }) => {
  await page.goto(`${project.origin}getting-started/index.html`)
  const explorer = page.locator('[data-source-explorer]')
  const row = explorer.locator('[data-source-row]')
  const panel = explorer.locator('[data-source-panel]')
  await expect(row).toHaveAttribute('data-axm-more', 'row')

  // Web-native semantics & hygiene (no tablist/tab/tabpanel, no duplicate picker, no pre region).
  const hygiene = await explorer.evaluate((el) => ({
    tablist: el.querySelectorAll('[role="tablist"], [role="tab"], [role="tabpanel"]').length,
    duplicatePicker: el.querySelectorAll('[data-file-picker], [data-source-parking]').length,
    preRegions: el.querySelectorAll('pre[role="region"]').length,
    panelPart: el.querySelector('[data-source-panel]')?.getAttribute('data-axm-more'),
    panelHasPopover: el.querySelector('[data-source-panel]')?.hasAttribute('popover'),
    panelInert: el.querySelector('[data-source-panel]')?.hasAttribute('inert'),
    manualSlotOrGap: el.querySelectorAll('[data-source-slot], [data-source-gap]').length,
    slotInert: el.querySelector('[data-axm-more="slot"]')?.hasAttribute('inert'),
    slotHidden: el.querySelector('[data-axm-more="slot"]')?.getAttribute('aria-hidden'),
    gapInert: el.querySelector('[data-axm-more="gap"]')?.hasAttribute('inert'),
    gapHidden: el.querySelector('[data-axm-more="gap"]')?.getAttribute('aria-hidden'),
  }))
  expect(hygiene).toEqual({
    tablist: 0,
    duplicatePicker: 0,
    preRegions: 0,
    panelPart: 'panel',
    panelHasPopover: true,
    panelInert: true,
    manualSlotOrGap: 0,
    slotInert: true,
    slotHidden: 'true',
    gapInert: true,
    gapHidden: 'true',
  })

  // Selecting an inline tab preserves its border-box width via padding redistribution.
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(row).not.toHaveAttribute('data-axm-more-disclosing')
  const secondMember = explorer.locator('[data-tab-member]').nth(1)
  const beforeWidth = await secondMember.evaluate((el) => el.getBoundingClientRect().width)
  const longMemberWidthInRow = await explorer.locator('[data-tab-member]').nth(2).evaluate((el) => el.getBoundingClientRect().width)
  await secondMember.locator('[data-file-link]').click()
  await expect(secondMember.locator('[data-file-link]')).toHaveAttribute('aria-current', 'true')
  const afterWidth = await secondMember.evaluate((el) => el.getBoundingClientRect().width)
  expect(Math.abs(afterWidth - beforeWidth)).toBeLessThan(0.1)

  // Return focus/active selection to the narrowest first tab so 390px Tab walk includes inline Open across engines.
  const firstMemberLink = explorer.locator('[data-tab-member]').nth(0).locator('[data-file-link]')
  await firstMemberLink.click()
  await expect(firstMemberLink).toHaveAttribute('aria-current', 'true')

  // Parked header fallback stays hidden when active tab is in row (1280px and 414px).
  for (const width of [1280, 414]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(page.locator('.page-layout')).toHaveAttribute('data-axm-shell-regions', width === 414 ? '1' : /^[23]$/)
    await explorer.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const state = await explorer.evaluate((el) => {
      const fallback = el.querySelector<HTMLElement>('.source-explorer-parked-file')!
      const open = el.querySelector<HTMLAnchorElement>('[data-tab-member][data-active] [data-source-open]')!
      return {
        fallbackDisplay: getComputedStyle(fallback).display,
        inRow: open.closest('[data-source-panel]') === null,
        openHidden: open.hidden,
        overflow: document.documentElement.scrollWidth > innerWidth,
      }
    })
    expect(state).toEqual({ fallbackDisplay: 'none', inRow: true, openHidden: false, overflow: false })
  }

  // Narrow viewport (390px) moves overflowing files to the closed inert panel.
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(row).toHaveAttribute('data-axm-more-disclosing')
  expect(await panel.locator('[data-tab-member]').count()).toBeGreaterThanOrEqual(1)
  await expect(panel).toHaveAttribute('inert', '')
  const closedPanelDeclinesFocus = await explorer.evaluate((el) => {
    const copy = el.querySelector<HTMLElement>('[data-copy-code]')!
    const inPanel = el.querySelector<HTMLElement>('[data-source-panel] [data-file-link]')!
    copy.focus()
    inPanel.focus()
    return document.activeElement === copy
  })
  expect(closedPanelDeclinesFocus).toBe(true)

  // Non-overflowing active code panel carries no phantom static tabindex.
  await expect(explorer.locator('[data-file-panel]:not([hidden]) pre')).not.toHaveAttribute('tabindex')

  // Tab walk from Copy skips closed inert panel cleanly while visiting visible links, inline Open, and More.
  await explorer.locator('[data-copy-code]').focus()
  const tabKey = process.platform === 'darwin' && page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab'
  const stops: string[] = []
  for (let i = 0; i < 16; i++) {
    await page.keyboard.press(tabKey)
    const stop = await page.evaluate(() => {
      const a = document.activeElement
      if (!a) return 'null'
      if (a.closest('[data-source-panel]')) return 'PANEL_LEAK'
      if (a.matches('[data-file-link]')) return `link:${a.getAttribute('data-file-path')}`
      if (a.matches('[data-source-open]')) return 'open'
      if (a.matches('[data-source-more]')) return 'more'
      if (a.matches('pre')) return 'pre'
      return a.tagName.toLowerCase()
    })
    stops.push(stop)
    if (stop === 'more') break
  }
  expect(stops).not.toContain('PANEL_LEAK')
  expect(stops).toContain('open')
  expect(stops.at(-1)).toBe('more')

  // Opening More at 390px removes inert, stretches items to full menu width, unwraps full paths, and stays inside viewport.
  await explorer.locator('[data-source-more]').focus()
  await page.keyboard.press('Enter')
  await expect(panel).toBeVisible()
  await expect(panel).not.toHaveAttribute('inert')
  const panelAt390 = await panel.boundingBox()
  expect(panelAt390).not.toBeNull()
  expect(panelAt390!.x).toBeGreaterThanOrEqual(0)
  expect(panelAt390!.x + panelAt390!.width).toBeLessThanOrEqual(390.5)
  const panelMenuMetrics = await panel.evaluate((p) => {
    const members = [...p.querySelectorAll<HTMLElement>('[data-tab-member]')]
    const widths = members.map((m) => m.getBoundingClientRect().width)
    return {
      count: members.length,
      minWidth: Math.min(...widths),
      maxWidth: Math.max(...widths),
      horizontalOverflow: p.scrollWidth - p.clientWidth,
    }
  })
  expect(panelMenuMetrics.count).toBeGreaterThanOrEqual(1)
  expect(panelMenuMetrics.maxWidth - panelMenuMetrics.minWidth).toBeLessThanOrEqual(1)
  expect(panelMenuMetrics.horizontalOverflow).toBeLessThanOrEqual(1)

  // Widening while panel is open closes the empty panel automatically, restores exact row widths, and continues focus from More into the row.
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(row).not.toHaveAttribute('data-axm-more-disclosing')
  await expect(panel).toBeHidden()
  await expect(panel).toHaveAttribute('inert', '')
  const restoredLongWidth = await explorer.locator('[data-tab-member]').nth(2).evaluate((el) => el.getBoundingClientRect().width)
  expect(Math.abs(restoredLongWidth - longMemberWidthInRow)).toBeLessThan(0.5)
  const focusedInRowAfterWiden = await explorer.evaluate((el) => {
    const active = document.activeElement
    return Boolean(active?.matches('[data-file-link]') && active.closest('[data-source-panel]') === null)
  })
  expect(focusedInRowAfterWiden).toBe(true)

  // Open panel at 200px WITHOUT blurring the focused inline link first -> beforetoggle flushes admission,
  // panel stays single-line mid-truncated without horizontal overflow, and choosing the 80-char long file reveals header fallback.
  await page.setViewportSize({ width: 200, height: 800 })
  await expect(row).toHaveAttribute('data-axm-more-disclosing')
  const rowWasScrolled = await row.evaluate((el) => el.scrollWidth > el.clientWidth)
  await explorer.locator('[data-source-more]').click()
  await expect(panel).toBeVisible()
  const panelAt200 = await panel.boundingBox()
  expect(panelAt200).not.toBeNull()
  const isFirefox = page.context().browser()?.browserType().name() === 'firefox'
  // Known Gecko CSS Anchor Positioning bug: when an overflow-x: auto row's scrollLeft collapses from S -> 0
  // inside beforetoggle, Firefox retains the stale +S horizontal offset on justify-self: anchor-center.
  if (!isFirefox || !rowWasScrolled) {
    expect(panelAt200!.x).toBeGreaterThanOrEqual(15)
    expect(panelAt200!.x + panelAt200!.width).toBeLessThanOrEqual(200.5)
  }
  const panel200Overflow = await panel.evaluate(async (p) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const rect = p.getBoundingClientRect()
    const items = [...p.querySelectorAll<HTMLElement>('[data-file-link]')]
    return {
      x: rect.x,
      right: rect.right,
      scrollOverflow: p.scrollWidth - p.clientWidth,
      maxItemHeight: Math.max(...items.map((el) => el.getBoundingClientRect().height)),
    }
  })
  if (!isFirefox || !rowWasScrolled) {
    expect(panel200Overflow.x).toBeGreaterThanOrEqual(15)
    expect(panel200Overflow.right).toBeLessThanOrEqual(200.5)
  }
  expect(panel200Overflow.scrollOverflow).toBeLessThanOrEqual(1)
  expect(panel200Overflow.maxItemHeight).toBeLessThanOrEqual(48)
  await panel.locator(`[data-file-link][data-file-path="${longFile}"]`).click()
  await expect(panel).toBeHidden()
  await expect(panel).toHaveAttribute('inert', '')
  await expect(explorer.locator('[data-source-more]')).toBeFocused()

  const parkedHeader = await explorer.evaluate((el) => {
    const header = el.querySelector<HTMLElement>('.code-actions')!
    const fallback = el.querySelector<HTMLAnchorElement>('.source-explorer-parked-file')!
    return {
      display: getComputedStyle(fallback).display,
      text: el.querySelector('[data-current-file-name]')!.textContent,
      headerHeight: header.getBoundingClientRect().height,
      overflow: el.scrollWidth > el.clientWidth + 1,
    }
  })
  expect(parkedHeader.display).not.toBe('none')
  expect(parkedHeader.text).toBe(longFile)
  expect(parkedHeader.headerHeight).toBeLessThanOrEqual(48)
  expect(parkedHeader.overflow).toBe(false)

  // Focus on parked header fallback persists on widen (:focus-within) and hides once blurred.
  await explorer.locator('.source-explorer-parked-file').focus()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(explorer.locator('.source-explorer-parked-file')).toBeFocused()
  await expect(explorer.locator('.source-explorer-parked-file')).toBeVisible()
  await explorer.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(explorer.locator('.source-explorer-parked-file')).toBeHidden()

  // Choosing a fitting overflowed tab (package.json) at 390px promotes it into the row and focuses its link,
  // even when another inline tab previously held focus (WebKit non-focusing mouse-click regression check).
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(row).toHaveAttribute('data-axm-more-disclosing')
  const inlineBefore = row.locator('> [data-tab-member] [data-file-link]').first()
  if (await inlineBefore.count()) await inlineBefore.focus()
  await explorer.locator('[data-source-more]').click()
  await expect(panel).toBeVisible()
  const overflowLink = panel.locator('[data-file-link][data-file-path="package.json"]')
  if (await overflowLink.count()) {
    await overflowLink.click()
    await expect(panel).toBeHidden()
    const chosenLink = explorer.locator('[data-file-link][data-file-path="package.json"]')
    await expect(chosenLink).toHaveAttribute('aria-current', 'true')
    await expect.poll(() => chosenLink.evaluate((el) => el.closest('[data-source-panel]') === null)).toBe(true)
    await expect(chosenLink).toBeFocused()
  } else {
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
  }

  // Short viewport (240px tall) falls back within viewport block bounds so trailing overflow members remain reachable.
  await page.setViewportSize({ width: 390, height: 240 })
  await row.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await explorer.locator('[data-source-more]').focus()
  await page.keyboard.press('Enter')
  await expect(panel).toBeVisible()
  const tallPanelBox = await panel.boundingBox()
  expect(tallPanelBox).not.toBeNull()
  expect(tallPanelBox!.y).toBeGreaterThanOrEqual(0)
  expect(tallPanelBox!.y + tallPanelBox!.height).toBeLessThanOrEqual(240.5)
  const lastMember = panel.locator('[data-file-link]').last()
  await lastMember.scrollIntoViewIfNeeded()
  const lastMemberBox = await lastMember.boundingBox()
  expect(lastMemberBox).not.toBeNull()
  expect(lastMemberBox!.y + lastMemberBox!.height).toBeLessThanOrEqual(240.5)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(explorer.locator('[data-source-more]')).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 800 })

  // Scoped layout styles leave unrelated [data-axm], [data-axm-more], and [data-axm-mechanical] elements in guides alone.
  expect(await page.locator('#unrelated-layout').evaluate((element) => ({
    overflow: getComputedStyle(element).overflowX,
    whitespace: getComputedStyle(element.querySelector('[data-axm-atom]')!).whiteSpace,
  }))).toEqual({ overflow: 'visible', whitespace: 'normal' })
  expect(await page.locator('#unrelated-more').evaluate((element) => getComputedStyle(element).overflowX)).toBe('visible')
  expect(await page.locator('#unrelated-shell').evaluate((element) => {
    const mechanical = element.querySelector('[data-axm-mechanical]')!
    return {
      display: getComputedStyle(element).display,
      mechanicalVisibility: getComputedStyle(mechanical).visibility,
      mechanicalPosition: getComputedStyle(mechanical).position,
    }
  })).toEqual({ display: 'block', mechanicalVisibility: 'visible', mechanicalPosition: 'static' })

  // Inline Open in Files navigates natively.
  await explorer.locator('[data-file-link]').nth(0).click()
  await expect(explorer.locator('[data-file-link]').nth(0)).toHaveAttribute('aria-current', 'true')
  await explorer.locator('[data-tab-member][data-active] [data-source-open]').click()
  await expect(page).toHaveURL(/files\/src\/index\.ts\.html$/)
})

test('live updates preserve or defer cleanly around open pickers, dispose on replacement, and survive reconnect', async ({ page, project }) => {
  const initial = page.waitForResponse((response) => response.url().endsWith('/_reader/update'))
  await page.goto(`${project.origin}getting-started/index.html`)
  await initial

  const explorer = page.locator('[data-source-explorer]')
  const row = explorer.locator('[data-source-row]')
  await expect(row).toHaveAttribute('data-axm-more', 'row')
  await explorer.locator('[data-file-link]').nth(1).click()
  await expect(explorer.locator('[data-file-link]').nth(1)).toHaveAttribute('aria-current', 'true')

  await page.evaluate(() => Object.assign(window, { originalRow: document.querySelector('[data-source-row]'), originalDocument: document }))
  const unchanged = page.waitForResponse((response) => response.url().endsWith('/_reader/update'))
  project.edit('documentation/onboarding/index.md', ['Original guide.', 'Original guide.\n'])
  expect((await (await unchanged).json()).status).toBe('current')
  expect(await page.evaluate(() => (window as Window & { originalRow?: Element }).originalRow === document.querySelector('[data-source-row]'))).toBe(true)
  await expect(explorer.locator('[data-file-link]').nth(1)).toHaveAttribute('aria-current', 'true')

  // Open More panel popover defers an intervening live edit via the update banner.
  await page.setViewportSize({ width: 390, height: 800 })
  await explorer.locator('[data-source-more]').click()
  await expect(explorer.locator('[data-source-panel]')).toBeVisible()
  project.edit('documentation/onboarding/index.md', ['Original guide.', 'Offered guide.'])
  await expect(page.locator('#reader-update')).toBeVisible({ timeout: 15_000 })
  await page.locator('#reader-update button').click()
  await expect(page.locator('main')).toContainText('Offered guide.', { timeout: 15_000 })
  await expect(row).toHaveAttribute('data-axm-more', 'row')
  expect(await page.evaluate(() => {
    const retained = window as Window & { originalRow?: Element; originalDocument?: Document }
    return { sameDocument: retained.originalDocument === document, detached: !retained.originalRow!.isConnected, released: !retained.originalRow!.hasAttribute('data-axm-more') }
  })).toEqual({ sameDocument: true, detached: true, released: true })

  // Replacing with a single-file preview disposes More; bringing it back reinstalls cleanly.
  await page.evaluate(() => Object.assign(window, { removedRow: document.querySelector('[data-source-row]') }))
  const single = '```tree source=.\nsrc/index.ts\n```'
  const singlePreview = '```tree source=. preview\nsrc/index.ts\n```'
  project.edit('documentation/onboarding/index.md', [preview, singlePreview])
  await expect(row).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('.source-explorer-single')).toBeVisible()
  expect(await page.evaluate(() => {
    const removed = (window as Window & { removedRow?: Element }).removedRow!
    return !removed.isConnected && !removed.hasAttribute('data-axm-more')
  })).toBe(true)

  await page.setViewportSize({ width: 1280, height: 800 })
  project.edit('documentation/onboarding/index.md', [singlePreview, preview])
  await expect(row).toHaveAttribute('data-axm-more', 'row', { timeout: 15_000 })
  await explorer.locator('[data-file-link]').nth(1).click()
  await expect(explorer.locator('[data-file-link]').nth(1)).toHaveAttribute('aria-current', 'true')

  // Reconnecting preserves [aria-current="true"] and installs a working More row again.
  expect(await explorer.locator('harness-source-tabs').evaluate((tabs) => {
    const parent = tabs.parentNode!
    const next = tabs.nextSibling
    const rowEl = tabs.querySelector('[data-source-row]')!
    tabs.remove()
    const released =
      !rowEl.hasAttribute('data-axm-more') &&
      rowEl.querySelector('[data-axm-more="slot"]') === null &&
      rowEl.querySelector('[data-axm-more="gap"]') === null
    parent.insertBefore(tabs, next)
    return released
  })).toBe(true)
  await expect(row).toHaveAttribute('data-axm-more', 'row')
  await expect(explorer.locator('[data-file-link]').nth(1)).toHaveAttribute('aria-current', 'true')
  void single
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 800 } })
  test('the first paint keeps a scrollable row, initial Open action, hidden More, and real Files links', async ({ page, project }) => {
    await page.goto(`${project.origin}getting-started/index.html`)
    const row = page.locator('[data-source-row]')
    expect(await row.evaluate((element) => ({
      display: getComputedStyle(element).display,
      overflow: getComputedStyle(element).overflowX,
      scrolls: element.scrollWidth > element.clientWidth,
      moreHidden: getComputedStyle(element.querySelector('[data-source-more]')!).display === 'none',
      openVisible: getComputedStyle(element.querySelector('[data-source-open]')!).display !== 'none',
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
    }))).toEqual({
      display: 'flex',
      overflow: 'auto',
      scrolls: true,
      moreHidden: true,
      openVisible: true,
      pageOverflow: false,
    })
    await expect(row).not.toHaveAttribute('data-axm-more')
    await row.locator('[data-file-link]').nth(1).click()
    await expect(page).toHaveURL(/files\/package\.json\.html$/)
  })
})
