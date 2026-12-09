// How a class page says the class is constructed. In the fixture, `Depot` documents two overloads,
// `SortingDepot` and `ParcelShelf` inherit theirs, `Round` is abstract with a protected constructor,
// `Stamp`'s is private, and nobody wrote `Walker`'s.
import type { Locator, Page } from '@playwright/test'
import { expect, expectNoSidewaysScroll, phone, test, themeColor } from './reader.ts'

const expansion = /\/_reader\/expansion\?/
const section = (page: Page) => page.locator('main section.constructors')
const rows = (page: Page) => section(page).locator('li.constructor')
const signature = (page: Page, position: number) => rows(page).nth(position).locator('.constructor-signature')
/** A row's parameters: each as written, then what its author said about it. */
const parameters = (row: Locator) => row.locator('.parameters > li')

test('each overload is a row with its own summary, parameters, example and source line, and the outline leads to each', async ({ page }) => {
  await page.goto('classes/index.Depot.html')
  await expect(section(page).getByRole('heading', { name: 'Constructors' })).toBeVisible()
  // The implementation the two overloads share is not a third way to construct a depot.
  await expect(rows(page)).toHaveCount(2)

  const byName = rows(page).nth(0)
  await expect(byName.locator('.constructor-signature')).toHaveText('new Depot(name: string, capacity?: number): Depot')
  await expect(byName.locator(':scope > .prose')).toHaveText('Open a depot by name.')
  await expect(parameters(byName).locator('.parameter-signature')).toHaveText(['name: string', 'capacity?: number'])
  await expect(parameters(byName).locator('.prose')).toHaveText(['The name couriers know the depot by.', 'How many parcels it holds at once. Defaults to 100.'])
  await expect(byName.locator('.example pre')).toHaveText("const depot = new Depot('North', 250)")

  const fromSettings = rows(page).nth(1)
  await expect(fromSettings.locator('.constructor-signature')).toHaveText('new Depot(options: DepotOptions): Depot')
  await expect(fromSettings.locator(':scope > .prose')).toHaveText('Open a depot from its settings.')
  await expect(parameters(fromSettings).locator('.parameter-signature')).toHaveText(['options: DepotOptions'])
  await expect(parameters(fromSettings).locator('.prose')).toHaveText(['Everything the depot is opened with.'])
  await expect(fromSettings.locator('.example')).toHaveCount(0)

  // On this page, in the outline rail, names each overload by its parameters and leads to its row.
  const outline = page.locator('#page-menu')
  await expect(outline.getByRole('link', { name: 'constructor(name, capacity)' })).toHaveAttribute('href', '#constructor')
  await outline.getByRole('link', { name: 'constructor(options)' }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Depot\.html#constructor-2$/)
  const reached = page.locator('main li.constructor:target')
  await expect(reached).toBeInViewport()
  await expect(reached.locator('.constructor-signature')).toHaveText('new Depot(options: DepotOptions): Depot')

  // Each row leads to the line its own overload is written on.
  await expect(byName.locator('.member-source a')).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L95$/)
  await fromSettings.locator('.member-source a').click()
  await expect(page).toHaveURL(/\/files\/src\/index\.ts\.html#L100$/)
  await expect(page.locator('.source-line:target')).toContainText('constructor(options: DepotOptions)')
})

test('a class that writes no constructor shows the inherited ones as its own calls, with their origin, prose and example as written there', async ({ page }) => {
  await page.goto('classes/index.SortingDepot.html')
  await expect(rows(page)).toHaveCount(2)
  await expect(signature(page, 0)).toHaveText('new SortingDepot(name: string, capacity?: number): SortingDepot')
  await expect(signature(page, 1)).toHaveText('new SortingDepot(options: DepotOptions): SortingDepot')
  await expect(rows(page).locator('.member-relationships')).toHaveText(['from Depot', 'from Depot'])
  // The example is Depot's own, unchanged: it constructs a Depot.
  await expect(rows(page).nth(0).locator('.example pre')).toHaveText("const depot = new Depot('North', 250)")
  await expect(rows(page).nth(0).locator('.member-source a')).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L95$/)

  // The origin leads to the same overload where Depot documents it, by the keyboard as by a pointer.
  await expect(rows(page).nth(0).getByRole('link', { name: 'Depot', exact: true })).toHaveAttribute('href', /index\.Depot\.html#constructor$/)
  const origin = rows(page).nth(1).getByRole('link', { name: 'Depot', exact: true })
  await origin.focus()
  await expect(origin).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/classes\/index\.Depot\.html#constructor-2$/)
  const written = page.locator('main li.constructor:target')
  await expect(written).toBeInViewport()
  await expect(written.locator('.constructor-signature')).toHaveText('new Depot(options: DepotOptions): Depot')
  await expect(written.locator('.member-relationships')).toHaveCount(0)

  // An inherited parameter takes the type the class gives its base's type parameter.
  await page.goto('classes/index.Shelf.html')
  await expect(signature(page, 0)).toHaveText('new Shelf<Item>(first: Item): Shelf<Item>')
  await page.goto('classes/index.ParcelShelf.html')
  await expect(signature(page, 0)).toHaveText('new ParcelShelf(first: Parcel): ParcelShelf')
  await expect(rows(page).locator('.member-relationships')).toHaveText('from Shelf')
  await expect(parameters(rows(page)).locator('.parameter-signature')).toHaveText(['first: Parcel'])
  await expect(parameters(rows(page)).locator('.prose')).toHaveText(['What the shelf holds first.'])
})

test('a page says in words who may construct the class, and shows `new` only where a caller can write it', async ({ page }) => {
  await page.goto('classes/index.Round.html')
  await expect(section(page).locator('.construction-access')).toHaveText(
    'Round is abstract and its constructor is protected: only a subclass can call it, through super.',
  )
  await expect(rows(page)).toHaveCount(1)
  await expect(signature(page, 0)).toHaveText('protected constructor(startsAt: string)')
  await expect(parameters(rows(page)).locator('.parameter-signature')).toHaveText(['startsAt: string'])
  await expect(parameters(rows(page)).locator('.prose')).toHaveText(['The name of the depot the trip leaves from.'])
  await expect(section(page)).not.toContainText('new Round')

  // A private constructor is the class's own business: one sentence, no signature, no outline entry.
  await page.goto('classes/index.Stamp.html')
  await expect(section(page).locator('.construction-access')).toHaveText('Stamp has a private constructor: it is called only from inside Stamp.')
  await expect(rows(page)).toHaveCount(0)
  await expect(section(page)).not.toContainText('serial')
  await expect(page.locator('nav.page-outline a[href^="#constructor"]')).toHaveCount(0)

  // A constructor nobody wrote is still how the class is constructed; it has no prose and no source line.
  await page.goto('classes/index.Walker.html')
  await expect(section(page).locator('.construction-access')).toHaveCount(0)
  await expect(rows(page)).toHaveCount(1)
  await expect(signature(page, 0)).toHaveText('new Walker(): Walker')
  await expect(rows(page).locator('.prose, .member-source, .member-relationships')).toHaveCount(0)
})

test('showing constructors asks for no further level; the definition and a parameter type expand where a reader asks', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    if (expansion.test(request.url())) asked.push(new URL(request.url()).search)
  })
  await page.goto('classes/index.Depot.html')
  await expect(rows(page)).toHaveCount(2)
  const definition = page.locator('#index-depot')
  await expect(definition.locator('.signature')).toHaveText('class Depot')
  expect(asked, 'the page with its constructors asked for no further level').toEqual([])

  // The class definition's own control still unfolds it, constructors included, and the rows stay.
  await definition.locator('harness-expansion-controls').getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(definition.locator('.signature')).toContainText('constructor(options: DepotOptions)')
  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain('index.Depot')
  await expect(rows(page)).toHaveCount(2)

  // A parameter's type leads to its own definition, whose levels are its own to ask for.
  await rows(page).nth(1).locator('.constructor-signature').getByRole('link', { name: 'DepotOptions' }).click()
  await expect(page).toHaveURL(/#supporting-DepotOptions$/)
  await expect(page.locator('harness-declaration[data-declaration="index.DepotOptions"]')).toBeInViewport()
  expect(asked, 'following the link asked for nothing more').toHaveLength(1)
})

test('on a phone, constructors and their examples stay within the window', async ({ page }) => {
  await page.setViewportSize(phone)
  for (const address of ['classes/index.Depot.html', 'classes/index.SortingDepot.html', 'classes/index.Round.html']) {
    await page.goto(address)
    await expect(rows(page).first()).toBeVisible()
    await expectNoSidewaysScroll(page)
  }
})

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: what a page says about construction takes the theme's quiet text color`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('classes/index.Round.html')
    const aside = await themeColor(page, '--color-text-aside')
    await expect(section(page).locator('.construction-access')).toHaveCSS('color', aside)
    await expect(rows(page).locator('.member-source a')).toHaveCSS('color', aside)
    await page.emulateMedia({ colorScheme: scheme === 'light' ? 'dark' : 'light' })
    expect(await themeColor(page, '--color-text-aside'), 'the other scheme has another color').not.toBe(aside)
  })
}

test('search finds a documented constructor by what its author said, and leads to its row', async ({ page }) => {
  await page.goto('search.html?q=Open+a+depot+from+its+settings')
  const result = page.locator('main harness-documentation-search [data-record="symbol:index.Depot.constructor-2"]')
  await expect(result.locator('a.primary')).toHaveAttribute('href', /\/classes\/index\.Depot\.html#constructor-2$/)
  await result.locator('a.primary').click()
  await expect(page).toHaveURL(/\/classes\/index\.Depot\.html#constructor-2$/)
  await expect(page.locator('main li.constructor:target .constructor-signature')).toHaveText('new Depot(options: DepotOptions): Depot')
})
