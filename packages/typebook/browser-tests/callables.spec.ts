// How a page documents a function or a method with several signatures. In the fixture, `trace` has two
// overloads and an implementation that says something of both; `Ledger.find` is a method written the
// same way, and `ReceiptLedger` inherits it with `Receipt` in place of `Entry`. `locate` is overloaded
// like `trace` and returns an interface: `trace` returns `Receipt`, an alias the compiler does not
// offer to unfold at the compact level, so its definitions have no control to expand.
import type { Locator, Page } from '@playwright/test'
import { expect, expectNoSidewaysScroll, phone, test } from './reader.ts'

const expansion = /\/_reader\/expansion\?/
/** A function's overload: its definition, and what is documented beneath it. */
const overload = (page: Page, id: string) => page.locator('main section.overload', { has: page.locator(`#${id}`) })
const definition = (page: Page, id: string) => page.locator(`harness-declaration#${id}`)
const expand = (within: Locator) => within.locator('harness-expansion-controls').getByRole('button', { name: 'Expand type', exact: true })
const row = (page: Page, id: string) => page.locator(`main li.member#${id}`)
/** A part of a row or an overload, by its label: the content that follows it. */
const part = (within: Locator, label: string) => within.locator(`h3.member-part:text-is("${label}") + *`)

test('each overload of a function is a definition with its own summary, parameters, return and example, after what introduces them all', async ({ page }) => {
  await page.goto('functions/index.trace.html')
  // What the implementation says introduces both; its signature is not a third definition.
  await expect(page.locator('main .prose.summary')).toHaveText('Both calls read the same ledger.')
  await expect(page.locator('main harness-declaration')).toHaveCount(2)
  await expect(page.locator('main')).not.toContainText('string | readonly string[]')

  const one = overload(page, 'index-trace')
  await expect(definition(page, 'index-trace').locator('.signature')).toHaveText('trace(id: string): Receipt')
  await expect(one.locator('.overload-documentation > .prose')).toHaveText('Trace one parcel by its id.')
  await expect(part(one, 'Parameters').locator('.parameter-signature')).toHaveText(['id: string'])
  await expect(part(one, 'Parameters').locator('.prose')).toHaveText(['The id printed on the parcel.'])
  await expect(one.locator('.overload-documentation')).toContainText('The receipt its courier handed back.')
  await expect(one.locator('.example pre')).toHaveText("trace('p-1')")

  const several = overload(page, 'index-trace-2')
  await expect(definition(page, 'index-trace-2').locator('.signature')).toHaveText('trace(ids: readonly string[]): readonly Receipt[]')
  await expect(several.locator('.overload-documentation > .prose')).toHaveText('Trace several parcels at once.')
  await expect(part(several, 'Parameters').locator('.parameter-signature')).toHaveText(['ids: readonly string[]'])
  await expect(part(several, 'Parameters').locator('.prose')).toHaveText(['The ids to look for, as they were asked.'])
  await expect(several.locator('.overload-documentation')).toContainText('One receipt for each id.')
  await expect(several.locator('.example pre')).toHaveText("trace(['p-1', 'p-2'])")
  // Nothing of one overload is said under the other.
  await expect(one).not.toContainText('several parcels')
  await expect(several).not.toContainText('one parcel')

  // On this page, in the outline rail, names each overload by its parameters and leads to its definition.
  const outline = page.locator('#page-menu')
  await expect(outline.getByRole('link', { name: 'trace(id)' })).toHaveAttribute('href', '#index-trace')
  await outline.getByRole('link', { name: 'trace(ids)' }).click()
  await expect(page).toHaveURL(/\/functions\/index\.trace\.html#index-trace-2$/)
  await expect(definition(page, 'index-trace-2')).toBeInViewport()

  // Each definition leads to the line its own overload is written on.
  await definition(page, 'index-trace-2').getByRole('button', { name: 'Source for trace(ids)' }).click()
  const source = page.locator('#index-trace-2-source a')
  await expect(source).toContainText('src/index.ts:160')
  await source.click()
  await expect(page).toHaveURL(/\/files\/src\/index\.ts\.html#L160$/)
  await expect(page.locator('.source-line:target')).toContainText('export function trace(ids: readonly string[]): readonly Receipt[]')
})

test('expanding one overload asks for that overload alone, and it keeps its own invocation above its own documentation', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    if (expansion.test(request.url())) asked.push(new URL(request.url()).searchParams.get('declaration') ?? '')
  })
  await page.goto('functions/index.locate.html')
  const first = definition(page, 'index-locate')
  const second = definition(page, 'index-locate-2')
  await expect(expand(second)).toBeEnabled()
  expect(asked, 'showing both overloads asked for no further level').toEqual([])

  // By the keyboard: the second overload's own control.
  await expand(second).focus()
  await page.keyboard.press('Enter')
  await expect(second.locator('.signature')).toHaveAttribute('data-level', '1')
  // Its authored invocation stays; only what it returns is unfolded.
  await expect(second.locator('.signature')).toContainText('locate(ids: readonly string[]): readonly {')
  await expect(second.locator('.signature')).toContainText('readonly street: string')
  expect(asked, 'one request, for the overload the reader chose').toEqual(['index.locate:2'])
  // The other overload is as it was, and nothing was asked about it.
  await expect(first.locator('.signature')).toHaveAttribute('data-level', '0')
  await expect(first.locator('.signature')).toHaveText('locate(id: string): Address')
  // The expanded definition still heads its own documentation.
  await expect(overload(page, 'index-locate-2').locator('.overload-documentation > .prose')).toHaveText('Locate where several parcels are going.')

  await expand(first).click()
  await expect(first.locator('.signature')).toHaveAttribute('data-level', '1')
  await expect(first.locator('.signature')).toContainText('locate(id: string): {')
  expect(asked).toEqual(['index.locate:2', 'index.locate'])
  await expect(second.locator('.signature')).toHaveAttribute('data-level', '1')
})

test('each overload of a method is a row with its own documentation, after a row that says what introduces them', async ({ page }) => {
  await page.goto('classes/index.Ledger.html')
  const introduction = page.locator('main li.member-introduction')
  await expect(introduction.locator('.member-signature')).toHaveText('find')
  await expect(introduction.locator('.prose')).toHaveText('Every lookup reads the ledger once.')

  const one = row(page, 'find')
  await expect(one.locator('.member-signature')).toHaveText('find(key: string): Entry')
  await expect(one.locator(':scope > .prose')).toHaveText('Look up one record.')
  await expect(part(one, 'Parameters').locator('.parameter-signature')).toHaveText(['key: string'])
  await expect(part(one, 'Parameters').locator('.prose')).toHaveText(['The key the record was filed under.'])
  await expect(part(one, 'Returns')).toHaveText('The record.')
  await expect(one.locator('.example pre')).toHaveText("ledger.find('p-1')")
  await expect(one.locator('.member-source a')).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L178$/)

  const several = row(page, 'find-2')
  await expect(several.locator('.member-signature')).toHaveText('find(keys: readonly string[]): readonly Entry[]')
  await expect(several.locator(':scope > .prose')).toHaveText('Look up several records.')
  await expect(part(several, 'Parameters').locator('.prose')).toHaveText(['The keys to look under.'])
  await expect(part(several, 'Returns')).toHaveText('One record for each key.')
  await expect(several.locator('.example')).toHaveCount(0)
  await expect(several.locator('.member-source a')).toHaveAttribute('href', /\/files\/src\/index\.ts\.html#L184$/)
  // The implementation they share is not a row, and neither is the private field.
  await expect(page.locator('main li.member > .member-signature')).toHaveText([
    'new Ledger<Entry>(): Ledger<Entry>',
    'find',
    'find(key: string): Entry',
    'find(keys: readonly string[]): readonly Entry[]',
    'file(entry: Entry): this',
  ])

  // A method written once is one row: its summary, then what its author said of its parameters and return.
  const file = row(page, 'file')
  await expect(file.locator('.member-signature')).toHaveText('file(entry: Entry): this')
  await expect(file.locator(':scope > .prose')).toHaveText('File a record.')
  await expect(part(file, 'Returns')).toHaveText('The ledger, to file another.')

  await page.locator('#page-menu').getByRole('link', { name: 'find(keys)' }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Ledger\.html#find-2$/)
  await expect(page.locator('main li.member:target .member-signature')).toHaveText('find(keys: readonly string[]): readonly Entry[]')
})

test('an inherited method reads as the class that inherits it, and each overload leads to its own origin', async ({ page }) => {
  await page.goto('classes/index.ReceiptLedger.html')
  const one = row(page, 'find')
  const several = row(page, 'find-2')
  // `Entry` is `Receipt` here, in the compiler's words for the substituted type: an alias argument reads as what it
  // names. The prose and the example are the origin's, as written there.
  const receipt = 'Readonly<{ parcel: Parcel; signedBy: string; }>'
  await expect(one.locator('.member-signature')).toHaveText(`find(key: string): ${receipt}`)
  await expect(several.locator('.member-signature')).toHaveText(`find(keys: readonly string[]): readonly ${receipt}[]`)
  await expect(row(page, 'file').locator('.member-signature')).toHaveText(`file(entry: ${receipt}): this`)
  await expect(one.locator('.member-relationships')).toHaveText('from Ledger')
  await expect(one.locator(':scope > .prose')).toHaveText('Look up one record.')
  await expect(one.locator('.example pre')).toHaveText("ledger.find('p-1')")
  await expect(one.getByRole('link', { name: 'Ledger', exact: true })).toHaveAttribute('href', /index\.Ledger\.html#find$/)

  await several.getByRole('link', { name: 'Ledger', exact: true }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Ledger\.html#find-2$/)
  const written = page.locator('main li.member:target')
  await expect(written).toBeInViewport()
  await expect(written.locator('.member-signature')).toHaveText('find(keys: readonly string[]): readonly Entry[]')
  await expect(written.locator('.member-relationships')).toHaveCount(0)
})

test('on a phone, overloads and their documentation stay within the window', async ({ page }) => {
  await page.setViewportSize(phone)
  for (const address of ['functions/index.trace.html', 'classes/index.Ledger.html', 'classes/index.ReceiptLedger.html']) {
    await page.goto(address)
    await expect(page.locator('main .member-part').first()).toBeVisible()
    await expectNoSidewaysScroll(page)
  }
})

test('search finds an overloaded function by any overload, and leads to its page', async ({ page }) => {
  await page.goto('search.html?q=Trace+several+parcels+at+once')
  const result = page.locator('main harness-documentation-search [data-record="symbol:index.trace"]')
  await expect(result.locator('a.primary')).toHaveAttribute('href', /\/functions\/index\.trace\.html$/)
})
