// The type inspector on names in source: `parcel.destination` in the fixture's
// `deliver` has a type with three further levels and a definition to go to.
import type { Locator, Page } from '@playwright/test'
import { expect, expectWithinWindow, failOnce, hold, phone, test } from './reader.ts'

const inspection = /\/_reader\/inspection\?/
const compact = 'Parcel.destination: Address'

/** The preview that is open, if any: one at a time. */
const preview = (page: Page) => page.locator('harness-type-inspector:popover-open')
/** The full inspection below a name's line. */
const inline = (page: Page) => page.locator('harness-type-inspector[data-mode="inline"]')
/** `destination` in `parcel.destination`, and `parcel` before it, in Files. */
const destination = (page: Page) => page.locator('.source-listing .inspectable[data-at="861"]')
const parcel = (page: Page) => page.locator('.source-listing .inspectable[data-at="854"]')
const showFullType = (page: Page) => preview(page).getByRole('button', { name: 'Show full type' })
const expand = (page: Page) => inline(page).getByRole('button', { name: 'Expand type', exact: true })

async function openInline(page: Page): Promise<void> {
  await destination(page).focus()
  await showFullType(page).click()
  await expect(inline(page).locator('.signature')).toHaveText(compact)
}

test.beforeEach(async ({ page }) => {
  await page.goto('files/src/index.ts.html')
})

test('a name is asked about when a reader first reaches it, and one preview is open at a time', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    if (inspection.test(request.url())) asked.push(request.url())
  })
  await page.reload()
  await expect(destination(page)).toBeVisible()
  await expect(page.locator('harness-type-inspector')).toHaveCount(0)
  expect(asked, 'showing the page asks about no name').toEqual([])

  await destination(page).focus()
  await expect(preview(page)).toHaveAttribute('aria-label', 'Type of destination')
  await expect(preview(page)).toHaveAttribute('role', 'dialog')
  await expect(preview(page).locator('.signature')).toHaveText(compact)
  await expect(destination(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(destination(page)).toHaveAttribute('aria-describedby', (await preview(page).getAttribute('id'))!)
  expect(asked).toHaveLength(1)

  await parcel(page).focus()
  await expect(preview(page)).toHaveAttribute('aria-label', 'Type of parcel')
  await expect(preview(page)).toHaveCount(1)
  await expect(destination(page)).toHaveAttribute('aria-expanded', 'false')
  expect(asked).toHaveLength(2)
})

test('the keyboard enters the preview and returns to the name; Escape closes it without reopening', async ({ page }) => {
  const name = destination(page)
  await name.focus()
  // A preview has its controls once its answer has arrived; until then it says it is loading, and Tab moves on from the name.
  await expect(showFullType(page)).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(showFullType(page)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(name).toBeFocused()
  await expect(preview(page)).toBeVisible()
  await expect(name).toHaveAttribute('aria-expanded', 'true')

  await page.keyboard.press('Tab')
  await expect(showFullType(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(name).toBeFocused()
  await expect(preview(page)).toHaveCount(0)
  await expect(name).toHaveAttribute('aria-expanded', 'false')

  await page.keyboard.press('Enter')
  await expect(preview(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview(page)).toHaveCount(0)
  await page.keyboard.press('Space')
  await expect(preview(page)).toBeVisible()
})

test('the full type opens below its line with focus, keeps focus through its levels, and closing returns to the name', async ({ page }) => {
  const name = destination(page)
  await name.focus()
  await expect(showFullType(page)).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(inline(page)).toBeFocused()
  await expect(inline(page)).toHaveAttribute('role', 'region')
  await expect(preview(page)).toHaveCount(0)
  expect(await inline(page).evaluate((element) => element.previousElementSibling?.id)).toBe('L39')

  const signature = inline(page).locator('.signature')
  // The level controls sit in a shadow root inside the inspector's, and still name the content they change.
  const targeted = await expand(page).evaluate((button: HTMLButtonElement, shown) => {
    const target = button.commandForElement
    return target !== null && target.contains(shown) && button.ariaControlsElements?.[0] === target
  }, await signature.elementHandle())
  expect(targeted).toBe(true)
  await expect(inline(page).getByRole('button', { name: 'Collapse type' })).toBeDisabled()
  await expand(page).focus()
  await page.keyboard.press('Enter')
  await expect(signature).toContainText('readonly street: string')
  await expect(expand(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(signature).toContainText('readonly region: Region')
  await page.keyboard.press('Enter')
  await expect(signature).toContainText('readonly code: string')
  await expect(expand(page)).toBeDisabled()
  await expect(expand(page)).toBeFocused()

  const reset = inline(page).getByRole('button', { name: 'Reset type' })
  await reset.focus()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveText(compact)
  await expect(reset).toHaveCount(0)
  await expect(expand(page)).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(inline(page)).toHaveCount(0)
  await expect(name).toBeFocused()
  await expect(preview(page)).toHaveCount(0)

  await page.keyboard.press('Enter')
  await showFullType(page).click()
  await inline(page).getByRole('button', { name: 'Close type inspector' }).click()
  await expect(inline(page)).toHaveCount(0)
  await expect(name).toBeFocused()
  await expect(preview(page)).toHaveCount(0)
})

test('one full type is open in a file at a time, and closing it leaves the source as it was', async ({ page }) => {
  const source = page.locator('.source-listing pre code')
  const written = await source.textContent()
  await openInline(page)
  await parcel(page).focus()
  await showFullType(page).click()
  await expect(inline(page)).toHaveCount(1)
  await expect(inline(page)).toHaveAttribute('aria-label', 'Type of parcel')
  expect(await inline(page).evaluate((element) => element.previousElementSibling?.id)).toBe('L39')
  await inline(page).getByRole('button', { name: 'Close type inspector' }).click()
  await expect(inline(page)).toHaveCount(0)
  expect(await source.textContent()).toBe(written)
})

test('a preview dismissed before its answer arrives stays closed', async ({ page }) => {
  const name = destination(page)
  const held = await hold(page, inspection)
  await name.focus()
  await held.waiting
  // Until the answer, the name says its types are loading.
  await expect(page.locator('harness-type-inspector[data-pending]')).toHaveAttribute('aria-label', 'Loading types')
  await page.keyboard.press('Escape')
  await expect(page.locator('harness-type-inspector[data-pending]')).toHaveCount(0)
  held.release()

  // The answer arrives and is kept for the name, unopened.
  await expect(page.locator('harness-type-inspector[data-mode="preview"]')).toHaveCount(1)
  await expect(preview(page)).toHaveCount(0)
  await expect(name).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(preview(page).locator('.signature')).toHaveText(compact)
})

test('when a reader moves on before the first answer, only the name they are on opens', async ({ page }) => {
  const held = await hold(page, inspection)
  await destination(page).focus()
  await held.waiting
  await parcel(page).focus()
  held.release()
  await expect(preview(page)).toHaveAttribute('aria-label', 'Type of parcel')
  await expect(destination(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(preview(page)).toHaveCount(1)
})

test('a name removed before its answer arrives gets no preview', async ({ page }) => {
  const held = await hold(page, inspection)
  await destination(page).focus()
  await held.waiting
  await destination(page).evaluate((name) => name.remove())
  const answered = page.waitForResponse(inspection)
  held.release()
  await answered
  // Long enough for a preview that was going to open to have opened.
  await page.waitForTimeout(250)
  await expect(page.locator('harness-type-inspector')).toHaveCount(0)
})

test('a level asked for and then collapsed is not shown when its answer arrives', async ({ page }) => {
  await openInline(page)
  const signature = inline(page).locator('.signature')
  const held = await hold(page, inspection)
  await expand(page).click()
  await held.waiting
  await expect(signature).toHaveAttribute('aria-busy', 'true')
  await expect(signature).toHaveText(compact)

  await inline(page).getByRole('button', { name: 'Collapse type' }).click()
  await expect(signature).toHaveAttribute('aria-busy', 'false')
  const answered = page.waitForResponse(inspection)
  held.release()
  await answered
  await page.waitForTimeout(250)
  await expect(signature).toHaveText(compact)
})

test.describe('when the reader cannot answer', () => {
  test.use({ expectedConsoleErrors: [/503|Service Unavailable/] })

  test('a preview that fails to load offers Retry, and Retry loads it', async ({ page }) => {
    const name = destination(page)
    const failure = await failOnce(page, inspection)
    await name.focus()
    await expect(preview(page).getByRole('alert')).toHaveText('Type information could not be loaded.')
    await page.keyboard.press('Tab')
    const retry = preview(page).getByRole('button', { name: 'Retry' })
    await expect(retry).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(preview(page).locator('.signature')).toHaveText(compact)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(failure.attempts()).toBe(2)
  })

  test('a level that fails to load keeps the level shown and retries in place', async ({ page }) => {
    await openInline(page)
    const signature = inline(page).locator('.signature')
    const failure = await failOnce(page, inspection)
    await expand(page).click()
    await expect(inline(page).getByRole('alert')).toContainText('Type information could not be loaded.')
    await expect(signature).toHaveText(compact)
    await inline(page).getByRole('button', { name: 'Retry' }).click()
    await expect(signature).toContainText('readonly street: string')
    await expect(inline(page).getByRole('alert')).toHaveCount(0)
    expect(failure.attempts()).toBe(2)
  })
})

test('scrolling the page dismisses a preview opened by the pointer, and keeps one opened by focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 })
  const name = destination(page)
  await name.scrollIntoViewIfNeeded()
  await name.hover()
  await expect(preview(page)).toBeVisible()
  await expect(name).not.toBeFocused()
  // The page scrolls by less than the name is tall, so the name stays under the pointer:
  // the pointer has not left, and only the scroll can close the preview.
  const pointer = await name.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })
  const scrolled = await page.evaluate(() => {
    const from = scrollY
    scrollBy(0, 4)
    return scrollY - from
  })
  expect(scrolled, 'the page scrolled').toBe(4)
  expect(await name.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), pointer), 'the name is still under the pointer').toBe(true)
  await expect(preview(page)).toHaveCount(0)
  await expect(name).toHaveAttribute('aria-expanded', 'false')

  // Focusing a name that is out of view scrolls it into view; that scroll is not the reader leaving.
  await page.mouse.move(0, 0)
  await page.evaluate(() => scrollTo(0, 0))
  expect(await name.evaluate((element) => element.getBoundingClientRect().top > innerHeight)).toBe(true)
  await name.focus()
  await expect(preview(page).locator('.signature')).toHaveText(compact)
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await expect(name).toHaveAttribute('aria-expanded', 'true')
})

test('the pointer can cross from a name to its preview, and leaving both closes it', async ({ page }) => {
  const name = destination(page)
  // Bring the name into view first: scrolling under a pointer preview dismisses it.
  await name.scrollIntoViewIfNeeded()
  await name.hover()
  await expect(preview(page)).toBeVisible()
  const surface = (await preview(page).locator('.surface').boundingBox())!
  const from = (await name.boundingBox())!
  // The gap between the name and the preview, for longer than the delay that closes it.
  await page.mouse.move(from.x + 2, (from.y + from.height + surface.y) / 2)
  await page.waitForTimeout(300)
  await expect(preview(page)).toBeVisible()
  await page.mouse.move(surface.x + 8, surface.y + 8)
  await page.waitForTimeout(300)
  await expect(preview(page)).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(preview(page)).toHaveCount(0)
})

test('the definition link goes to the declaration and closes the preview', async ({ page }) => {
  await destination(page).focus()
  const definition = preview(page).getByRole('link', { name: 'Go to definition' })
  await definition.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/files\/src\/index\.ts\.html#L30$/)
  await expect(preview(page)).toHaveCount(0)
})

test('a name in a guide excerpt is inspected as in its file, and its full type opens below the excerpt', async ({ page }) => {
  await page.goto('getting-started/index.html')
  const excerpt = page.locator('figure.source-excerpt')
  await excerpt.locator('.inspectable[data-at="861"]').focus()
  await expect(preview(page).locator('.signature')).toHaveText(compact)
  await expect(preview(page).getByRole('link', { name: 'Go to definition' })).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L30$/)
  await showFullType(page).click()
  const opened = excerpt.locator('harness-type-inspector[data-mode="inline"]')
  await expect(opened).toBeFocused()
  expect(await opened.evaluate((element) => element.previousElementSibling?.className)).toBe('code-block')
})

// The browser places a preview against its name's whole box, wherever that is. The reader keeps
// the preview in the window when the name's box, or the window's height, would take it out.
//
// Each window here has its size before the page opens. A window that changes size dismisses any
// preview, and a page told of a change a moment late would dismiss the one a check had just opened.
test.describe('a preview stays within the window', () => {
  const listing = (page: Page) => page.locator('.source-listing pre')

  /** Scrolls the listing sideways so that one of its edges crosses the name, at the name's middle when there is room to scroll. */
  async function cutByListing(page: Page, name: Locator, edge: 'left' | 'right'): Promise<void> {
    await name.evaluate((element, edge) => {
      const pre = element.closest('pre')!
      // Responsive source-listing reflow wraps ordinary lines to fit the viewport.
      // Put this listing in flat unwrapped measurement mode when needed so popover
      // clamping and scroll-following stay tested for scrollports that do overflow.
      const code = pre.querySelector<HTMLElement>('code')
      const line = element.closest<HTMLElement>('.source-line')
      if (line) {
        line.setAttribute('data-axm-measuring', 'flat')
        line.style.whiteSpace = 'pre'
      }
      if (code) {
        code.style.minWidth = `${Math.ceil(pre.clientWidth * 3)}px`
      }
      pre.scrollLeft = 0
      const target = element.getBoundingClientRect()
      const port = pre.getBoundingClientRect()
      const middle = (target.left + target.right) / 2
      pre.scrollLeft = edge === 'right' ? middle - port.right : middle - port.left
    }, edge)
    // The scroll is told to the page in the next frame; a pointer preview opened before then would be dismissed by it.
    await frames(page, 2)
    const [box, port] = [(await name.boundingBox())!, (await listing(page).boundingBox())!]
    expect(edge === 'left' ? box.x < port.x : box.x + box.width > port.x + port.width, `the listing hides the ${edge} of the name`).toBe(true)
  }

  /** Lets the page draw itself a number of times. */
  function frames(page: Page, count: number): Promise<void> {
    return page.evaluate(async (count) => {
      for (let drawn = 0; drawn < count; drawn++) await new Promise((resolve) => requestAnimationFrame(resolve))
    }, count)
  }

  /** Points at the part of the name the listing shows. */
  async function pointAtVisiblePart(page: Page, name: Locator): Promise<void> {
    const [box, port] = [(await name.boundingBox())!, (await listing(page).boundingBox())!]
    const left = Math.max(box.x, port.x)
    const right = Math.min(box.x + box.width, port.x + port.width)
    await page.mouse.move((left + right) / 2, box.y + box.height / 2)
  }

  test.describe('on a phone', () => {
    test.use({ viewport: phone })

    for (const edge of ['left', 'right'] as const) {
      test(`a name its listing has scrolled partly out of view, at the ${edge}, has a preview wholly in the window`, async ({ page }) => {
        const name = destination(page)
        await name.scrollIntoViewIfNeeded()
        await cutByListing(page, name, edge)
        await pointAtVisiblePart(page, name)
        await expect(preview(page).locator('.signature')).toHaveText(compact)
        await expectWithinWindow(page, preview(page))
        // What the preview offers can be used from there.
        await showFullType(page).click()
        await expect(inline(page)).toBeFocused()
        await expect(inline(page).locator('.signature')).toHaveText(compact)
      })
    }

    test('a preview opened from the keyboard follows its name as the listing scrolls, and stays in the window', async ({ page }) => {
      const name = destination(page)
      await name.focus()
      await expect(preview(page).locator('.signature')).toHaveText(compact)
      await expectWithinWindow(page, preview(page))
      // Let the initial placement settle before moving the name underneath it.
      await frames(page, 4)
      await cutByListing(page, name, 'left')
      await expect(preview(page).locator('.signature')).toHaveText(compact)
      await expect(name).toHaveAttribute('aria-expanded', 'true')
      // The browser places the preview by its name again, which one engine does a frame or two after
      // the scroll. Once it is there, the reader has it in the window, and it stays.
      await expect(async () => {
        const [by, shown] = [(await name.boundingBox())!, (await preview(page).boundingBox())!]
        expect(shown.x, 'the preview has followed its name').toBeLessThan(by.x + by.width)
        await expectWithinWindow(page, preview(page))
      }).toPass({ timeout: 5_000 })
      await frames(page, 4)
      await expectWithinWindow(page, preview(page))
      await expect(preview(page).locator('.signature')).toHaveText(compact)
      // Small further scrolls must also keep an already-corrected preview in view.
      // These movements are smaller than one percent of the preview's width.
      for (const distance of [1, 1, 2, 1]) {
        const moved = await listing(page).evaluate((element, distance) => {
          const before = element.scrollLeft
          element.scrollLeft += distance
          return element.scrollLeft - before
        }, distance)
        expect(moved, 'the listing moved again').toBeGreaterThan(0)
        await frames(page, 4)
        await expectWithinWindow(page, preview(page))
      }
    })
  })

  test.describe('in a window 350 pixels by 130', () => {
    test.use({ viewport: { width: 350, height: 130 } })

    test('in a window too short for a preview above or below its name, the preview takes the window and scrolls within itself', async ({ page }) => {
      // A short preview first: one line and its actions, which still has no room on either side of its name.
      await page.locator('.source-listing .inspectable[data-at="840"]').focus()
      await expect(preview(page).locator('.signature')).toHaveText('const destination: Address')
      await expectWithinWindow(page, preview(page))
      await page.keyboard.press('Escape')

      // Then one whose documentation is longer than the window is tall.
      await page.locator('.source-listing .inspectable', { hasText: /^patience$/ }).focus()
      const surface = preview(page).locator('.surface')
      await expect(preview(page).locator('.documentation')).toContainText('before it goes back to its sender')
      await expectWithinWindow(page, preview(page))
      expect(await surface.evaluate((element) => element.scrollHeight > element.clientHeight), 'the preview holds more than it shows').toBe(true)

      const shown = (await surface.boundingBox())!
      await page.mouse.move(shown.x + shown.width / 2, shown.y + shown.height / 2)
      await page.mouse.wheel(0, 60)
      await expect.poll(() => surface.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      await expect(preview(page)).toBeVisible()
      await expectWithinWindow(page, preview(page))

      // The control at the preview's end is reached, and works.
      const definition = preview(page).getByRole('link', { name: 'Go to definition' })
      await definition.focus()
      await expect(definition).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/files\/src\/index\.ts\.html#L\d+$/)
      await expect(preview(page)).toHaveCount(0)
    })
  })
})
