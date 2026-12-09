// Live updates: an author saves a source file while a reader has a page open.
// The reader's watcher notices, the open page asks for its current version, and
// its content is replaced in place. When replacing it would take something from
// the reader, the page keeps what it shows and offers the update instead.
//
// Each check here edits the project, so each serves a copy of its own, with
// its own reader and compiler, on its own port. No other check reads it.
import type { Locator, Page } from '@playwright/test'
import { expect, test, type OwnProject } from './project.ts'
import { hold } from './reader.ts'

const expansion = /\/_reader\/expansion\?/
const compact = 'deliver(parcel: Parcel, signedBy: string): Receipt'
const summaries = {
  earlier: 'Deliver a parcel and return its receipt.',
  edited: 'Deliver a parcel to its door and return its receipt.',
} as const
/** An author's edit that shows in the page's prose and, from level 2, in `deliver`'s definition. */
const doorAndPostcode = [
  ['  readonly street: string\n', '  readonly street: string\n  readonly postcode: string\n'],
  [`/** ${summaries.earlier} */`, `/** ${summaries.edited} */`],
] as const

/**
 * Opens a page and waits until it is listening for source changes, so an edit
 * made next is one the page hears about.
 */
async function open(page: Page, project: OwnProject, address: string): Promise<void> {
  const listening = page.waitForResponse((response) => response.url() === `${project.origin}_reader/events`)
  await page.goto(project.origin + address)
  await listening
}

function deliver(page: Page) {
  const definition = page.locator('#index-deliver')
  const controls = definition.locator('harness-expansion-controls')
  return {
    definition,
    body: definition.locator('.definition-body'),
    signature: definition.locator('.signature'),
    level: definition.locator('.expansion-status'),
    /** What the definition says when a request ended without its level. */
    note: definition.locator(':scope > .expansion-limit'),
    controls,
    reset: controls.getByRole('button', { name: 'Reset to compact definition', exact: true }),
    collapse: controls.getByRole('button', { name: 'Collapse type', exact: true }),
    expand: controls.getByRole('button', { name: 'Expand type', exact: true }),
    copy: definition.getByRole('button', { name: 'Copy definition of deliver' }),
    copied: definition.locator('.copy-status'),
    /** The source menu's button, the menu it opens, and the link the menu holds. */
    source: definition.getByRole('button', { name: 'Source for deliver' }),
    sourceMenu: definition.locator('.source-popover'),
    sourceLink: definition.locator('.source-popover').getByRole('link'),
  }
}

/** The compiler state the page says its definitions were answered from. */
function inspection(page: Page): Promise<string> {
  return page.evaluate(() => (JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="reader-context"]')!.content) as { inspection: string }).inspection)
}

/** Where the page says its sources changed while it kept the earlier version, and the button that takes the change. */
function offer(page: Page) {
  const region = page.locator('#reader-update')
  return { region, said: region.locator('span'), accept: region.getByRole('button', { name: 'Update page', exact: true }) }
}

/** The page's requests for its current version: how many it has made, and whether each has its answer. */
function versionRequests(page: Page, project: OwnProject) {
  const address = `${project.origin}_reader/update`
  let made = 0
  let ended = 0
  page.on('request', (request) => void (request.url() === address && made++))
  page.on('requestfinished', (request) => void (request.url() === address && ended++))
  page.on('requestfailed', (request) => void (request.url() === address && ended++))
  return { made: () => made, answered: () => made === ended }
}

/** The middle of a word of an element's text, where a reader would point at it. */
function middleOf(target: Locator, word: string): Promise<{ readonly x: number; readonly y: number }> {
  return target.evaluate((element, word) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const at = text.textContent!.indexOf(word)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(text, at)
      range.setEnd(text, at + word.length)
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }
    throw new Error(`${JSON.stringify(word)} is not in the element's text`)
  }, word)
}

/** The text the reader has selected within an element; empty when nothing of it is selected. */
function selectedIn(target: Locator): Promise<string> {
  return target.evaluate((element) => {
    const selection = getSelection()
    return selection && !selection.isCollapsed && element.isConnected && element.contains(selection.anchorNode) ? selection.toString().trim() : ''
  })
}

test('a saved source file replaces the open page in place, at the level the reader had reached, with its controls working', async ({ page, project }) => {
  await open(page, project, 'functions/index.deliver.html')
  const { definition, body, signature, level, controls, reset, collapse, expand } = deliver(page)
  await expand.focus()
  await page.keyboard.press('Enter')
  await expect(signature).toHaveAttribute('data-level', '1')
  await page.keyboard.press('Enter')
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly street: string')
  await expect(signature).not.toContainText('postcode')
  const earlier = { element: await definition.elementHandle(), inspection: await inspection(page) }
  await page.evaluate(() => void Object.assign(window, { openedBeforeTheEdit: true }))

  project.edit('src/index.ts', ...doorAndPostcode)

  // The page shows the edit: in its prose, and in the level the reader was at.
  await expect(page.locator('main > .summary')).toHaveText(summaries.edited, { timeout: 15_000 })
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly postcode: string')
  await expect(level).toHaveText('Type detail level 2')
  // Its content was replaced, in the document the reader already had, without being asked.
  expect(await earlier.element!.evaluate((element) => element.isConnected)).toBe(false)
  expect(await page.evaluate(() => 'openedBeforeTheEdit' in window)).toBe(true)
  await expect(page.locator('#reader-update')).toBeHidden()
  const current = await inspection(page)
  expect(current).not.toBe(earlier.inspection)

  // The controls belong to the new definition: they offer what its level offers, name it as
  // what they change, and the control the reader was on has focus again.
  await expect(reset).toBeVisible()
  await expect(collapse).toBeEnabled()
  await expect(expand).toBeEnabled()
  await expect(expand).toBeFocused()
  const targeted = await controls.evaluate(
    (host, target) =>
      target.isConnected &&
      [...host.shadowRoot!.querySelectorAll('button')].every((button) => button.commandForElement === target && button.ariaControlsElements?.[0] === target),
    (await body.elementHandle())!,
  )
  expect(targeted).toBe(true)

  // The next level is asked of the sources as they are now, and every control works.
  const asked = page.waitForRequest(/\/_reader\/expansion\?/)
  await page.keyboard.press('Enter')
  expect(new URL((await asked).url()).searchParams.get('inspection')).toBe(current)
  await expect(signature).toHaveAttribute('data-level', '3')
  await expect(signature).toContainText('readonly postcode: string')
  await expect(signature).toContainText('readonly region: Region')
  await collapse.click()
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).not.toContainText('readonly region: Region')
  await reset.click()
  await expect(signature).toHaveText(compact)
  await expect(level).toHaveText('Compact definition')
  await expect(reset).toHaveCount(0)
})

test('an edit saved while the reader has text selected is offered and changes nothing; Update page shows it, in a page that works and updates itself again', async ({ page, project }) => {
  await open(page, project, 'functions/index.deliver.html')
  const { definition, signature, level, expand } = deliver(page)
  const { region, said, accept } = offer(page)
  const summary = page.locator('main > .summary')
  await expand.click()
  await expect(signature).toHaveAttribute('data-level', '1')
  await expand.click()
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly street: string')

  // The reader selects a word of the summary with the pointer, as they would to copy it.
  const word = await middleOf(summary, 'return')
  await page.mouse.dblclick(word.x, word.y)
  expect(await selectedIn(summary)).toBe('return')
  const earlier = { definition: await definition.elementHandle(), summary: await summary.elementHandle(), inspection: await inspection(page) }
  await page.evaluate(() => void Object.assign(window, { openedBeforeTheEdit: true }))

  project.edit('src/index.ts', ...doorAndPostcode)

  // The page says the sources changed, and keeps everything the reader had: their selection, in the text they selected it in.
  await expect(region).toBeVisible({ timeout: 15_000 })
  await expect(said).toHaveText('The sources changed. This page shows the earlier version.')
  await expect(accept).toBeVisible()
  expect(await selectedIn(summary)).toBe('return')
  await expect(summary).toHaveText(summaries.earlier)
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).not.toContainText('postcode')
  expect(await earlier.summary!.evaluate((element) => element.isConnected)).toBe(true)
  expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(true)
  expect(await inspection(page)).toBe(earlier.inspection)

  // The reader takes the update: the same document now shows the edit, at the level they were reading.
  await accept.click()
  await expect(summary).toHaveText(summaries.edited)
  await expect(region).toBeHidden()
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly postcode: string')
  await expect(level).toHaveText('Type detail level 2')
  expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(false)
  expect(await page.evaluate(() => 'openedBeforeTheEdit' in window)).toBe(true)
  const current = await inspection(page)
  expect(current).not.toBe(earlier.inspection)

  // The page works: the next level is asked of the sources as they are now.
  const asked = page.waitForRequest(expansion)
  await expand.click()
  expect(new URL((await asked).url()).searchParams.get('inspection')).toBe(current)
  await expect(signature).toHaveAttribute('data-level', '3')
  await expect(signature).toContainText('readonly postcode: string')
  await expect(signature).toContainText('readonly region: Region')

  // Nothing is in the way of the next edit, so it is applied without being offered.
  project.edit('src/index.ts', ['to its door and return', 'to its door, then return'])
  await expect(summary).toHaveText('Deliver a parcel to its door, then return its receipt.', { timeout: 15_000 })
  await expect(region).toBeHidden()
  await expect(signature).toHaveAttribute('data-level', '3')
})

test('an edit saved while the reader has a menu open is offered and leaves the menu open; after Update page the menu and the controls belong to the current page', async ({ page, project }) => {
  await open(page, project, 'functions/index.deliver.html')
  const { definition, signature, level, expand, source, sourceMenu, sourceLink } = deliver(page)
  const { region, accept } = offer(page)
  const summary = page.locator('main > .summary')
  await expand.click()
  await expect(signature).toHaveAttribute('data-level', '1')
  const atLevel1 = (await signature.textContent())!

  // The reader opens the definition's source menu from the keyboard. It names the line the definition is on.
  await source.focus()
  await page.keyboard.press('Enter')
  await expect(sourceLink).toBeVisible()
  await expect(sourceLink).toContainText('src/index.ts:38')
  const earlier = { definition: await definition.elementHandle(), menu: await sourceMenu.elementHandle(), inspection: await inspection(page) }

  // The author adds a line above the definition.
  project.edit('src/index.ts', ...doorAndPostcode)

  // The page offers the update. The menu is the one the reader opened, still open, in the page they were reading.
  await expect(region).toBeVisible({ timeout: 15_000 })
  await expect(accept).toBeVisible()
  expect(await earlier.menu!.evaluate((menu) => menu.isConnected && menu.matches(':popover-open'))).toBe(true)
  await expect(sourceLink).toBeVisible()
  await expect(sourceLink).toContainText('src/index.ts:38')
  await expect(source).toBeFocused()
  await expect(summary).toHaveText(summaries.earlier)
  await expect(signature).toHaveText(atLevel1)
  expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(true)
  expect(await inspection(page)).toBe(earlier.inspection)

  // Closing the menu returns to its button. The update waits to be taken; closing the menu does not take it.
  await page.keyboard.press('Escape')
  await expect(sourceLink).toBeHidden()
  await expect(source).toBeFocused()
  await expect(region).toBeVisible()
  await expect(summary).toHaveText(summaries.earlier)
  expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(true)

  // The reader takes the update: the edit, at the level they had.
  await accept.click()
  await expect(summary).toHaveText(summaries.edited)
  await expect(region).toBeHidden()
  await expect(signature).toHaveAttribute('data-level', '1')
  await expect(level).toHaveText('Type detail level 1')
  expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(false)
  const current = await inspection(page)
  expect(current).not.toBe(earlier.inspection)

  // The menu is the current page's: it opens from its button, names the line the definition is on now, and closes back to its button.
  await source.focus()
  await page.keyboard.press('Enter')
  await expect(sourceLink).toBeVisible()
  await expect(sourceLink).toContainText('src/index.ts:39')
  await page.keyboard.press('Escape')
  await expect(sourceLink).toBeHidden()
  await expect(source).toBeFocused()

  // So are the level controls, which ask the current sources; and the menu's link leads to the definition where it is now.
  const asked = page.waitForRequest(expansion)
  await expand.click()
  expect(new URL((await asked).url()).searchParams.get('inspection')).toBe(current)
  await expect(signature).toHaveAttribute('data-level', '2')
  await expect(signature).toContainText('readonly postcode: string')
  await source.click()
  await sourceLink.click()
  await expect(page).toHaveURL(/files\/src\/index\.ts\.html#L39$/)
})

test.describe('when a level is asked of sources that have since changed', () => {
  // The reader refuses that level, and a browser logs the refusal.
  test.use({ expectedConsoleErrors: [/409|Conflict/] })

  test('an edit saved while a level is loading is offered; the level is refused and says why; Update page shows the edit, and the level can be asked again', async ({ page, project }) => {
    const versions = versionRequests(page, project)
    await open(page, project, 'functions/index.deliver.html')
    const { definition, body, signature, level, note, controls, expand } = deliver(page)
    const { region, accept } = offer(page)
    const summary = page.locator('main > .summary')
    await expand.click()
    await expect(signature).toHaveAttribute('data-level', '1')
    const atLevel1 = (await signature.textContent())!
    const earlier = { definition: await definition.elementHandle(), inspection: await inspection(page) }

    // The reader asks for the next level, and its answer is still on its way when the author saves.
    const held = await hold(page, expansion)
    await expand.click()
    await held.waiting
    await expect(controls.getByRole('status')).toHaveText('Loading types…')
    project.edit('src/index.ts', ...doorAndPostcode)

    // The page offers the update and leaves the definition waiting for its answer, as the reader left it.
    await expect(region).toBeVisible({ timeout: 15_000 })
    await expect(accept).toBeVisible()
    await expect(body).toHaveAttribute('aria-busy', 'true')
    await expect(controls.getByRole('status')).toHaveText('Loading types…')
    await expect(signature).toHaveText(atLevel1)
    await expect(summary).toHaveText(summaries.earlier)
    expect(await earlier.definition!.evaluate((element) => element.isConnected)).toBe(true)

    // The request reaches the reader, which no longer has the sources it was asked of. The definition
    // stays at the level it showed and says what to do; the page asks for its version once more, and
    // the offer stands.
    const refused = page.waitForResponse(expansion)
    const before = versions.made()
    held.release()
    expect((await refused).status()).toBe(409)
    await expect(note).toHaveText('This definition has changed. Update the page to keep inspecting.')
    await expect(note).toHaveAttribute('role', 'alert')
    await expect(body).toHaveAttribute('aria-busy', 'false')
    await expect(signature).toHaveText(atLevel1)
    await expect.poll(() => versions.made() > before && versions.answered(), 'the page asked again, and has its answer').toBe(true)
    await expect(region).toBeVisible()
    await expect(summary).toHaveText(summaries.earlier)
    expect(await inspection(page)).toBe(earlier.inspection)

    // The reader takes the update: the edit, at the level they had, with nothing left of the refusal.
    await accept.click()
    await expect(summary).toHaveText(summaries.edited)
    await expect(region).toBeHidden()
    await expect(note).toHaveCount(0)
    await expect(definition).toHaveAttribute('data-request', 'settled')
    await expect(signature).toHaveAttribute('data-level', '1')
    await expect(level).toHaveText('Type detail level 1')
    const current = await inspection(page)
    expect(current).not.toBe(earlier.inspection)

    // The level they asked for is there to ask for again, from the sources as they are now.
    const asked = page.waitForRequest(expansion)
    await expand.click()
    expect(new URL((await asked).url()).searchParams.get('inspection')).toBe(current)
    await expect(signature).toHaveAttribute('data-level', '2')
    await expect(signature).toContainText('readonly postcode: string')
    expect(held.count()).toBe(2)
  })
})

/** A page whose clipboard is the check's: each write waits for the check to say how it ended. */
type HeldClipboard = typeof window & { clipboardWrites: { readonly text: string; readonly settle: (succeeded: boolean) => void }[] }

for (const ending of ['succeeds', 'fails'] as const) {
  test(`a Copy still waiting when the page is replaced says nothing there when it ${ending}, and Copy then takes what the page shows`, async ({ page, project }) => {
    await page.addInitScript(() => {
      const writes: HeldClipboard['clipboardWrites'] = []
      const writeText = (text: string) =>
        new Promise<void>((resolve, reject) => {
          writes.push({ text, settle: (succeeded) => (succeeded ? resolve() : reject(new Error('The clipboard refused'))) })
        })
      Object.assign(window, { clipboardWrites: writes })
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    })
    const written = () => page.evaluate(() => (window as HeldClipboard).clipboardWrites.map((write) => write.text))
    /** Ends a write, and returns once the page has had its turn to react. */
    const settle = (index: number, succeeded: boolean) =>
      page.evaluate(
        async ({ index, succeeded }) => {
          ;(window as HeldClipboard).clipboardWrites[index]!.settle(succeeded)
          await new Promise((resolve) => setTimeout(resolve, 0))
        },
        { index, succeeded },
      )
    await open(page, project, 'functions/index.deliver.html')
    const { signature, copy, copied } = deliver(page)
    const quiet = async () => {
      await expect(copied).toHaveText('')
      await expect(copy).not.toHaveAttribute('data-copied')
      await expect(copy).toHaveAttribute('title', 'Copy definition')
    }

    await copy.click()
    await expect.poll(written).toEqual([compact])

    project.edit('src/index.ts', ['signedBy: string): Receipt {', "signedBy: string, note = ''): Receipt {"])
    await expect(signature).toContainText('note', { timeout: 15_000 })
    const shown = (await signature.textContent())!
    expect(shown).not.toBe(compact)

    // The page that replaced the definition never heard of the earlier Copy, however it ends.
    await quiet()
    await settle(0, ending === 'succeeds')
    await quiet()
    expect(await written()).toEqual([compact])

    await copy.click()
    await expect.poll(written).toEqual([compact, shown])
    await settle(1, true)
    await expect(copied).toHaveText('Definition copied')
    await expect(copy).toHaveAttribute('data-copied', 'true')
  })
}
