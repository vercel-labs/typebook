// What a member's row says of the types its class extends and implements, and where its links lead.
// `Rider` in the fixture overrides `Walker`'s `report` and names `Courier` as a contract.
// `Hub` overrides `Yard`'s static members and inherits one; `report` is a member of both sides of each.
import { expect, expectNoSidewaysScroll, phone, test } from './reader.ts'

test('a member says what it overrides and implements, and each type leads to its own member', async ({ page }) => {
  await page.goto('classes/index.Rider.html')
  const row = page.locator('main li.member', { hasText: 'report' })
  await expect(row.locator('.member-relationships')).toHaveText('overrides Walker · implements Courier')

  await row.getByRole('link', { name: 'Walker' }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Walker\.html#report$/)
  // The link arrives at the member, which says what it relates to in turn.
  const overridden = page.locator('main li.member:target')
  await expect(overridden).toBeInViewport()
  await expect(overridden.locator('.member-signature')).toHaveText('report(): string')
  await expect(overridden.locator('.member-relationships')).toHaveText('implements Courier')

  await overridden.getByRole('link', { name: 'Courier' }).click()
  await expect(page).toHaveURL(/#(?:[\w-]+-)?report$/)
  const contract = page.locator('main li.member:target')
  await expect(contract).toBeInViewport()
  await expect(contract.locator('.member-signature')).toHaveText('report(): string')
  // Where the member is first written, there is nothing to relate it to.
  await expect(contract.locator('.member-relationships')).toHaveCount(0)
})

test('on a phone, a member and its relationships stay within the window', async ({ page }) => {
  await page.setViewportSize(phone)
  await page.goto('classes/index.Rider.html')
  await expect(page.locator('main .member-relationships')).toHaveText('overrides Walker · implements Courier')
  await expectNoSidewaysScroll(page)
})

test("a class's static members are listed apart from its instances', and each side's member leads to its own", async ({ page }) => {
  await page.goto('classes/index.Hub.html')
  const main = page.locator('main')
  await expect(main.locator('.member-section > h2')).toHaveText(['Constructors', 'Methods', 'Static properties', 'Static methods'])

  // One name, two members: each row is written as TypeScript writes it and says what it overrides.
  const instance = main.locator('li.member#report')
  const own = main.locator('li.member#static-report')
  await expect(instance.locator('.member-signature')).toHaveText('override report(): string')
  await expect(own.locator('.member-signature')).toHaveText('static override report(): string')
  await expect(instance.locator('.member-relationships')).toHaveText('overrides Yard')
  await expect(own.locator('.member-relationships')).toHaveText('overrides Yard')
  // A static member Hub does not write again is Yard's, with Yard's documentation.
  const inherited = main.locator('li.member#static-open')
  await expect(inherited.locator('.member-signature')).toHaveText('static open: number')
  await expect(inherited.locator('.member-relationships')).toHaveText('from Yard')
  await expect(inherited.locator('.prose')).toHaveText('How many yards are open.')

  // The static member leads to the static member, in view and marked as the one arrived at.
  await own.getByRole('link', { name: 'Yard' }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Yard\.html#static-report$/)
  const target = page.locator('main li.member:target')
  await expect(target).toBeInViewport()
  await expect(target.locator('.member-signature')).toHaveText('static report(): string')
  await expect(target.locator('.prose')).toHaveText('Say how many yards are open.')
  await expect(target.locator('.member-relationships')).toHaveCount(0)

  // And the instance member to the instance member.
  await page.goBack()
  await instance.getByRole('link', { name: 'Yard' }).click()
  await expect(page).toHaveURL(/\/classes\/index\.Yard\.html#report$/)
  await expect(target.locator('.member-signature')).toHaveText('report(): string')
  await expect(target.locator('.prose')).toHaveText('Say what this yard holds.')
})

test('the outline tells the two members of one name apart, and each entry arrives at its own row', async ({ page }) => {
  await page.goto('classes/index.Yard.html')
  const outline = page.locator('#page-menu nav.page-outline')
  // Each entry is its kind's icon and the member's name; the class's own members follow the label.
  await expect(outline.locator('li code, li.outline-label span')).toHaveText(['constructor', 'report', 'Static members', 'open', 'start', 'report'])
  const entries = outline.locator('a', { has: page.locator('code', { hasText: /^report$/ }) })
  await expect(entries).toHaveCount(2)

  await entries.nth(1).click()
  await expect(page).toHaveURL(/#static-report$/)
  const target = page.locator('main li.member:target')
  await expect(target).toBeInViewport()
  await expect(target.locator('.member-signature')).toHaveText('static report(): string')

  await entries.nth(0).click()
  await expect(page).toHaveURL(/#report$/)
  await expect(target.locator('.member-signature')).toHaveText('report(): string')
})

test('search tells a static member from an instance member of the same name, and each result opens its own row', async ({ page }) => {
  await page.goto('search.html?q=Yard.report')
  const results = page.locator('main harness-documentation-search .results a.primary')
  // Two results for one qualified name: the class's own says static, as its row does.
  await expect(results).toHaveCount(2)
  const instance = results.filter({ hasText: /^\s*report\s*$/ })
  const own = results.filter({ hasText: /^\s*static report\s*$/ })
  await expect(instance).toHaveCount(1)
  await expect(own).toHaveCount(1)
  await expect(own).toHaveAccessibleName('API reference: static index.Yard.report')
  await expect(instance).toHaveAccessibleName('API reference: index.Yard.report')

  await own.click()
  await expect(page).toHaveURL(/\/classes\/index\.Yard\.html#static-report$/)
  const target = page.locator('main li.member:target')
  await expect(target).toBeInViewport()
  await expect(target.locator('.member-signature')).toHaveText('static report(): string')

  await page.goBack()
  await instance.click()
  await expect(page).toHaveURL(/\/classes\/index\.Yard\.html#report$/)
  await expect(target.locator('.member-signature')).toHaveText('report(): string')
})

test('on a phone, static members and their relationships stay within the window', async ({ page }) => {
  await page.setViewportSize(phone)
  await page.goto('classes/index.Hub.html')
  const start = page.locator('main li.member#static-start')
  await expect(start.locator(':scope > .member-signature')).toHaveText('static override start(): Hub')
  // The parent explains its different return type in an attributed row, below the child's own call.
  await expect(start.locator('.inherited-documentation > li > .member-signature')).toHaveText('static start(): Yard')
  await expectNoSidewaysScroll(page)
})
