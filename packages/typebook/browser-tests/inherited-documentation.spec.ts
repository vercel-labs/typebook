// What a page says of a method that says nothing itself. In the fixture, `AuditedLedger` replaces
// `Ledger<Entry>`'s `file` with the same call, and its two `find` overloads with one signature,
// without a comment on either.
import { expect, expectNoSidewaysScroll, phone, test } from './reader.ts'

test('an override of the same call that says nothing is documented by the signature it replaces', async ({ page }) => {
  await page.goto('classes/index.AuditedLedger.html')
  const file = page.locator('main li.member#file')
  await expect(file.locator(':scope > .member-signature')).toHaveText('override file(entry: Parcel): this')
  await expect(file.locator(':scope > .member-relationships')).toHaveText('overrides Ledger')
  // The summary, the parameter and the return are the base's words, said of this signature's own parameter.
  await expect(file.locator(':scope > .prose')).toHaveText('File a record.')
  await expect(file.locator('.parameter-signature')).toHaveText(['entry: Parcel'])
  await expect(file.locator('.parameters .prose')).toHaveText(['The record to keep.'])
  await expect(file.locator('h3.member-part:text-is("Returns") + *')).toHaveText('The ledger, to file another.')
  await expect(file.locator('.inherited-documentation')).toHaveCount(0)
  // Its source line is the override's own.
  await expect(file.locator('.member-source a')).toContainText('src/index.ts:228')
})

test('one signature that replaces several keeps its own, and each parent overload explains itself and leads to its own row', async ({ page }) => {
  await page.goto('classes/index.AuditedLedger.html')
  const find = page.locator('main li.member#find')
  await expect(find.locator(':scope > .member-signature')).toHaveText('override find(key: string | readonly string[]): never')
  await expect(find.locator(':scope > .prose')).toHaveCount(0)
  await expect(find.locator('h3.member-part').first()).toHaveText('Documentation from Ledger')

  // What the base's implementation says of both overloads, then each overload as the base wrote it.
  const inherited = find.locator('ul.inherited-documentation > li')
  await expect(inherited.locator(':scope > .member-signature')).toHaveText(['find', 'find(key: string): Entry', 'find(keys: readonly string[]): readonly Entry[]'])
  await expect(inherited.locator(':scope > .member-relationships')).toHaveText(['from Ledger', 'from Ledger', 'from Ledger'])
  await expect(inherited.nth(0).locator(':scope > .prose')).toHaveText('Every lookup reads the ledger once.')
  await expect(inherited.nth(1).locator(':scope > .prose')).toHaveText('Look up one record.')
  await expect(inherited.nth(1).locator('.parameters .prose')).toHaveText(['The key the record was filed under.'])
  await expect(inherited.nth(1).locator('.example pre')).toHaveText("ledger.find('p-1')")
  await expect(inherited.nth(2).locator(':scope > .prose')).toHaveText('Look up several records.')
  await expect(inherited.nth(2).locator('.parameters .prose')).toHaveText(['The keys to look under.'])
  await expect(inherited.nth(2).locator('.example')).toHaveCount(0)

  // They are the base's rows, not this page's: the class has one `find`, here and in the outline.
  await expect(page.locator('main #find-2')).toHaveCount(0)
  await expect(page.locator('#page-menu a[href^="#find"]')).toHaveCount(1)

  // By the keyboard: the second overload's origin is its own row on the base's page.
  await inherited.nth(2).getByRole('link', { name: 'Ledger', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/classes\/index\.Ledger\.html#find-2$/)
  const written = page.locator('main li.member:target')
  await expect(written).toBeInViewport()
  await expect(written.locator('.member-signature')).toHaveText('find(keys: readonly string[]): readonly Entry[]')
})

test('on a phone, inherited documentation stays within the window', async ({ page }) => {
  await page.setViewportSize(phone)
  await page.goto('classes/index.AuditedLedger.html')
  await expect(page.locator('main ul.inherited-documentation > li').last()).toBeVisible()
  await expectNoSidewaysScroll(page)
})
