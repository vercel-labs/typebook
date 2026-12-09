// Search: the header's modal and the full page share one view and one lazily
// started worker over the catalog of what the reader presents.
import type { Page } from '@playwright/test'
import { expect, test } from './reader.ts'

const trigger = (page: Page) => page.getByRole('link', { name: 'Search documentation', exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Search documentation' })
const query = (page: Page) => dialog(page).getByRole('searchbox')
/** Each result's own destination; a result's related destinations are separate links. */
const results = (page: Page) => dialog(page).locator('.results a.primary')

async function open(page: Page): Promise<void> {
  await trigger(page).focus()
  await page.keyboard.press('Enter')
  await expect(query(page)).toBeFocused()
}

test.describe('the modal', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('index.html')
  })

  test('opens from the header with the query focused, and loads the catalog once, when a reader first asks', async ({ page }) => {
    const loaded: string[] = []
    page.on('request', (request) => {
      if (/\/_reader\/search-(catalog|worker\.js)$/.test(request.url())) loaded.push(new URL(request.url()).pathname)
    })
    await page.reload()
    await trigger(page).click()
    await expect(query(page)).toBeFocused()
    expect(loaded, 'opening search loads nothing').toEqual([])

    await query(page).fill('deliver')
    const first = dialog(page).locator('.results > li').first()
    await expect(first.locator('a.primary')).toHaveText('deliver')
    await expect(first.locator('a.primary mark')).toHaveText('deliver')
    await expect(first.locator('a.primary')).toHaveAttribute('href', /\/functions\/index\.deliver\.html$/)
    // A result's other destinations are links of their own.
    await expect(first.getByRole('link', { name: 'Source definition: index.deliver in src/index.ts' })).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L38$/)
    await expect(dialog(page).getByRole('link', { name: 'Open search page' })).toHaveAttribute('href', /\/search\.html\?q=deliver$/)
    await expect(dialog(page).getByRole('status')).toHaveText(/^\d+ results$/)

    await query(page).fill('deliv')
    await expect(results(page).first()).toHaveText('deliver')
    expect(loaded.sort()).toEqual(['/_reader/search-catalog', '/_reader/search-worker.js'])
  })

  test('arrow keys move between the query and the results, and Enter opens the first result', async ({ page }) => {
    await open(page)
    await query(page).fill('deliver')
    await expect(results(page).first()).toHaveText('deliver')
    await page.keyboard.press('ArrowDown')
    await expect(results(page).nth(0)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(results(page).nth(1)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(query(page)).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/functions\/index\.deliver\.html$/)
  })

  test('Escape closes from a result and returns to the header; reopening keeps the query', async ({ page }) => {
    await open(page)
    await query(page).fill('deliver')
    await expect(results(page).first()).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(results(page).first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(query(page)).toBeFocused()
    await expect(query(page)).toHaveValue('deliver')
    await expect(results(page).first()).toHaveText('deliver')
  })

  test('a result on the page being read closes the modal and goes to its place', async ({ page }) => {
    await page.goto('getting-started/index.html')
    await open(page)
    await query(page).fill('Sign for it')
    await dialog(page).getByRole('link', { name: 'Guide: Sign for it' }).click()
    await expect(page).toHaveURL(/\/getting-started\/index\.html#sign-for-it$/)
    await expect(dialog(page)).toBeHidden()
  })

  test('a query that finds nothing says so and leaves no earlier result', async ({ page }) => {
    await open(page)
    await query(page).fill('deliver')
    await expect(results(page).first()).toBeVisible()
    await query(page).fill('zzzz')
    await expect(dialog(page).getByRole('status')).toHaveText('No results. Try a shorter name or describe what you want to do.')
    await expect(results(page)).toHaveCount(0)
    await query(page).fill('')
    await expect(dialog(page).getByRole('status')).toHaveText('Enter a symbol, task, or file name.')
    await expect(results(page)).toHaveCount(0)
  })
})

test('the shortcuts leave text entry alone, and Close and the backdrop dismiss', async ({ page }) => {
  await page.goto('search.html')
  const typing = page.locator('main').getByRole('searchbox')
  await typing.fill('typing')
  await typing.press('/')
  await expect(typing).toHaveValue('typing/')
  await expect(dialog(page)).toBeHidden()

  await typing.press('Control+k')
  await expect(dialog(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog(page)).toBeHidden()

  await typing.blur()
  await page.keyboard.press('/')
  await expect(dialog(page)).toBeVisible()
  await page.mouse.click(2, 2)
  await expect(dialog(page)).toBeHidden()
})

// A dialog's light dismissal is the browser's where `closedby` is supported; the reader
// supplies it where it is not (shared/compat). Both must treat a reader the same way.
for (const mode of ['native', 'fallback'] as const) {
  test.describe(`${mode} dismissal`, () => {
    test.beforeEach(async ({ page }) => {
      if (mode === 'fallback')
        await page.addInitScript(() => {
          Reflect.deleteProperty(HTMLDialogElement.prototype, 'closedBy')
        })
      await page.goto('index.html')
      await open(page)
      await expect(dialog(page)).toHaveAttribute('closedby', 'any')
      // Turn off the engine's own light dismissal as well as its feature marker.
      if (mode === 'fallback') await dialog(page).evaluate((element) => element.setAttribute('closedby', 'closerequest'))
    })

    test('a click outside and Escape close it and return focus to the header', async ({ page }) => {
      await page.mouse.click(2, 2)
      await expect(dialog(page)).toBeHidden()
      await expect(trigger(page)).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(query(page)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toBeHidden()
      await expect(trigger(page)).toBeFocused()
    })

    test('a drag that crosses its edge leaves it open', async ({ page }) => {
      const input = (await query(page).boundingBox())!
      const x = input.x + input.width / 2
      const y = input.y + input.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(2, 2)
      await page.mouse.up()
      await expect(dialog(page)).toBeVisible()
      await page.mouse.down()
      await page.mouse.move(x, y)
      await page.mouse.up()
      await expect(dialog(page)).toBeVisible()
      await page.mouse.click(2, 2)
      await expect(dialog(page)).toBeHidden()
    })

    test('a close request the page cancels leaves it open', async ({ page }) => {
      await dialog(page).evaluate((element) => element.addEventListener('cancel', (event) => event.preventDefault(), { once: true }))
      await page.mouse.click(2, 2)
      await expect(dialog(page)).toBeVisible()
      await page.mouse.click(2, 2)
      await expect(dialog(page)).toBeHidden()
    })

    test('a link opened in another tab or window leaves it open', async ({ page }) => {
      const link = dialog(page).getByRole('link', { name: 'Open search page' })
      await link.evaluate((element) => element.addEventListener('click', (event) => event.preventDefault()))
      for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
        await link.dispatchEvent('click', { [modifier]: true })
        await expect(dialog(page)).toBeVisible()
      }
      await link.dispatchEvent('click')
      await expect(dialog(page)).toBeHidden()
    })

    if (mode === 'fallback') {
      test('a cancelled pointer and a reopened dialog forget the gesture that began outside', async ({ page }) => {
        await page.mouse.move(2, 2)
        await page.mouse.down()
        await dialog(page).dispatchEvent('pointercancel')
        await page.mouse.up()
        await expect(dialog(page)).toBeVisible()
        await page.mouse.down()
        await dialog(page).evaluate((element: HTMLDialogElement) => {
          element.close()
          element.showModal()
        })
        await page.mouse.up()
        await expect(dialog(page)).toBeVisible()
        await page.mouse.click(2, 2)
        await expect(dialog(page)).toBeHidden()
      })

      test('a dialog taken out of the search component is no longer dismissed for it', async ({ page }) => {
        await dialog(page).evaluate((element: HTMLDialogElement) => {
          const host = (element.getRootNode() as ShadowRoot).host
          element.close()
          host.remove()
          document.body.append(element)
          element.showModal()
        })
        await page.mouse.click(2, 2)
        await expect(dialog(page)).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog(page)).toBeHidden()
      })
    }
  })
}

test.describe('the search page', () => {
  const view = (page: Page) => page.locator('main harness-documentation-search')
  const input = (page: Page) => view(page).getByRole('searchbox')
  const found = (page: Page) => view(page).locator('.results a.primary')

  test('keeps its query in the address, so a reload returns to the same results', async ({ page }) => {
    await page.goto('search.html?q=deliver')
    await expect(input(page)).toHaveValue('deliver')
    await expect(found(page).first()).toHaveText('deliver')

    await input(page).fill('index.ts')
    await expect(view(page).getByRole('status')).toHaveText('1 result')
    await expect(found(page)).toHaveAccessibleName('File: src/index.ts')
    await expect(page).toHaveURL(/\/search\.html\?q=index\.ts$/)
    await page.reload()
    await expect(input(page)).toHaveValue('index.ts')
    await expect(found(page)).toHaveAccessibleName('File: src/index.ts')

    // In the page, Escape from a result returns to the query.
    await input(page).focus()
    await page.keyboard.press('ArrowDown')
    await expect(found(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(input(page)).toBeFocused()
  })

  test('an answer that arrives after a newer query never replaces it, and neither does its failure', async ({ page }) => {
    await page.goto('search.html')
    await expect(view(page).getByRole('status')).toHaveText('Enter a symbol, task, or file name.')
    // The page's own view, answered when the check says, so answers can arrive out of order.
    await view(page).evaluate((element) => {
      type Search = (query: string) => Promise<readonly unknown[]>
      const configurable = element as unknown as { configure(configuration: { search: Search; baseUrl: URL; initialQuery: string }): void }
      configurable.configure({
        baseUrl: new URL('./', location.href),
        initialQuery: '',
        search: (query) =>
          new Promise((resolve, reject) => {
            const settle = (event: Event) => {
              const detail = (event as CustomEvent<{ query: string; fail: boolean }>).detail
              if (detail.query !== query) return
              removeEventListener('settle-search', settle)
              if (detail.fail) return reject(new Error('The check failed this search'))
              const destination = { kind: 'guide', label: query, url: `documents/${query}.html` }
              resolve([
                {
                  reference: { id: query, title: query, items: [destination] },
                  record: { kind: 'guide', id: query, title: query, summary: query, destination },
                  primary: destination,
                  primaryWithin: null,
                  related: [],
                  evidence: [],
                  excerpt: query,
                },
              ])
            }
            addEventListener('settle-search', settle)
          }),
      })
    })
    const settle = (query: string, fail = false) =>
      page.evaluate((detail) => void dispatchEvent(new CustomEvent('settle-search', { detail })), { query, fail })
    const list = view(page).locator('.results')

    await input(page).fill('old')
    await input(page).fill('current')
    await expect(list).toHaveAttribute('aria-busy', 'true')
    await settle('current')
    await expect(found(page)).toHaveText('current')
    await settle('old')
    await expect(found(page)).toHaveText('current')

    await input(page).fill('failing-old')
    await input(page).fill('pending')
    await settle('failing-old', true)
    await expect(view(page).getByRole('alert')).toHaveCount(0)
    // Enter goes to a result of the query shown, and there is none yet.
    await input(page).press('Enter')
    await expect(page).toHaveURL(/\/search\.html\?q=pending$/)
    await expect(found(page)).toHaveCount(0)

    await settle('pending', true)
    await expect(view(page).getByRole('alert')).toContainText('Search could not load.')
    await input(page).fill('recovered')
    await settle('recovered')
    await expect(view(page).getByRole('alert')).toHaveCount(0)
    await expect(found(page)).toHaveText('recovered')

    await input(page).fill('cleared')
    await input(page).fill('')
    await settle('cleared')
    await expect(found(page)).toHaveCount(0)
    await expect(list).toHaveAttribute('aria-busy', 'false')
  })
})
