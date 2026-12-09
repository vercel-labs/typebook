// End-to-end browser proof for availability recovery and truthful expansion limits.
// Runs against an isolated worker-scoped copy of the browser fixture with appended
// availability controls — real reader pages, real native compiler answers, zero mocks.
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { availabilityAdditionsSource } from '../test/support/availability-fixture.ts'
import { startFixtureServer } from './fixture-server.ts'
import { expect, test as base } from './reader.ts'

const test = base.extend<{}, { availabilityOrigin: string }>({
  availabilityOrigin: [
    async ({}, use) => {
      const server = await startFixtureServer({
        port: 0,
        prepare(root) {
          appendFileSync(path.join(root, 'src/index.ts'), availabilityAdditionsSource)
        },
      })
      try {
        await use(server.origin)
      } finally {
        await server.stop()
      }
    },
    { scope: 'worker' },
  ],
})

const expansionEndpoint = /\/_reader\/expansion\?/

function declaration(page: Page, address: string) {
  const root = page.locator(`harness-declaration[data-declaration=${JSON.stringify(address)}]`)
  const controls = root.locator('harness-expansion-controls')
  return {
    root,
    signature: root.locator('.signature'),
    controlsWrapper: root.locator('.expansion-controls'),
    note: root.locator(':scope > .expansion-limit'),
    expand: controls.getByRole('button', { name: 'Expand type', exact: true }),
    collapse: controls.getByRole('button', { name: 'Collapse type', exact: true }),
    last: controls.getByRole('button', { name: 'Expand to final level', exact: true }),
  }
}

function trackExpansionDeclarations(page: Page): string[] {
  const asked: string[] = []
  page.on('request', (request) => {
    if (expansionEndpoint.test(request.url())) {
      asked.push(new URL(request.url()).searchParams.get('declaration') ?? '')
    }
  })
  return asked
}

async function expectNoTooLargeNote(note: Locator): Promise<void> {
  if ((await note.count()) > 0) {
    await expect(note).not.toContainText(/too large/i)
  }
}

/**
 * Verifies the landed target itself (its hash-owned supporting/reference section container,
 * or the standalone page title and own definition when unhashed) is authored `Parcel`.
 */
async function expectLandedOnParcel(page: Page): Promise<void> {
  const landed = new URL(page.url())
  const hash = landed.hash ? decodeURIComponent(landed.hash.slice(1)) : ''
  if (hash) {
    const container = page.locator(`main :is(section.supporting-type, section.reference-section):has(> h2[id=${JSON.stringify(hash)}])`)
    await expect(container).toHaveCount(1)
    await expect(container.locator(`:scope > h2[id=${JSON.stringify(hash)}] code`)).toHaveText('Parcel')
    await expect(container.locator(':scope > .declaration > harness-declaration[data-declaration="index.Parcel"]')).toHaveCount(1)
    await expect(container.locator(':scope > .summary')).toContainText('Something to deliver.')
    await expect(container.locator(':scope > .declaration')).toContainText('readonly destination: Address')
    await expect(container.locator(':scope > .summary')).not.toContainText('DECOY-PARCEL-MARKER')
    return
  }
  await expect(page.locator('main .page-title h1')).toHaveText('Parcel')
  await expect(page.locator('main > .declaration > harness-declaration[data-declaration="index.Parcel"]')).toHaveCount(1)
  await expect(page.locator('main > .summary')).toContainText('Something to deliver.')
  await expect(page.locator('main > .declaration')).toContainText('readonly destination: Address')
  await expect(page.locator('main > .summary')).not.toContainText('DECOY-PARCEL-MARKER')
}

test('Receipt trace overloads expand independently on demand and retained links reach authored Parcel instead of decoy', async ({ page, availabilityOrigin }) => {
  const asked = trackExpansionDeclarations(page)

  await page.goto(`${availabilityOrigin}functions/index.trace.html`)
  const first = declaration(page, 'index.trace')
  const second = declaration(page, 'index.trace:2')

  await expect(first.signature).toHaveText('trace(id: string): Receipt')
  await expect(second.signature).toHaveText('trace(ids: readonly string[]): readonly Receipt[]')
  await expect(first.expand).toBeEnabled()
  await expect(second.expand).toBeEnabled()
  expect(asked, 'initial trace page load asks for zero expansion levels').toEqual([])

  // Expand the second overload: invocation stays intact, return unfolds, sibling stays untouched.
  await second.expand.click()
  await expect(second.signature).toHaveAttribute('data-level', '1')
  await expect(second.signature).toContainText('trace(ids: readonly string[]): readonly ')
  await expect(second.signature).toContainText('parcel')
  await expect(second.signature).toContainText('signedBy: string')
  await expect(second.signature).not.toContainText('trace(id: string)')
  await expect(first.signature).toHaveAttribute('data-level', '0')
  await expect(first.signature).toHaveText('trace(id: string): Receipt')
  expect(asked, 'only the selected second overload was requested').toEqual(['index.trace:2'])

  // Final-level expansion unfolds nested Address detail without assuming an exact click count.
  await expect(second.last).toBeEnabled()
  await second.last.click()
  await expect(second.signature).toContainText('trace(ids: readonly string[]): readonly ')
  await expect(second.signature).toContainText('street: string')
  await expect(second.signature).toContainText('city')
  await expect(first.signature).toHaveAttribute('data-level', '0')

  // Verify wrong-destination decoy exists as its own page and does not present Parcel,
  // then follow the retained Parcel link after expanding dispatchReceipt:2.
  await page.goto(`${availabilityOrigin}interfaces/index.ParcelDecoy.html`)
  await expect(page.locator('main .page-title h1')).toHaveText('ParcelDecoy')
  await expect(page.locator('main > .summary')).toContainText('DECOY-PARCEL-MARKER')
  await expect(page.locator('main > .declaration > harness-declaration[data-declaration="index.Parcel"]')).toHaveCount(0)

  await page.goto(`${availabilityOrigin}functions/index.dispatchReceipt.html`)
  const dispatchUrl = page.url()
  const dispatch2 = declaration(page, 'index.dispatchReceipt:2')
  await expect(dispatch2.expand).toBeEnabled()
  await dispatch2.expand.click()
  await expect(dispatch2.signature).toHaveAttribute('data-level', '1')
  await expect(dispatch2.signature).toContainText('signedBy: string')

  const parcelLink = dispatch2.signature.getByRole('link', { name: 'Parcel', exact: true })
  await expect(parcelLink).toBeVisible()
  await parcelLink.click()
  await expect(page).not.toHaveURL(dispatchUrl)
  await expectLandedOnParcel(page)
})

test('computed detail and later false negatives expand while formatting-only controls and flat interfaces stay hidden', async ({ page, availabilityOrigin }) => {
  const asked = trackExpansionDeclarations(page)

  // Computed template literal with no identifier change.
  await page.goto(`${availabilityOrigin}functions/index.slug.html`)
  const slugDef = declaration(page, 'index.slug')
  await expect(slugDef.expand).toBeEnabled()
  expect(asked).toEqual([])
  await slugDef.expand.click()
  await expect(slugDef.signature).toHaveAttribute('data-level', '1')
  await expect(slugDef.signature).toContainText('"a-x"')
  await expect(slugDef.signature).toContainText('"b-x"')

  // Computed string literal containing a space.
  await page.goto(`${availabilityOrigin}functions/index.spacedLiteral.html`)
  const spaced = declaration(page, 'index.spacedLiteral')
  await expect(spaced.expand).toBeEnabled()
  await spaced.expand.click()
  await expect(spaced.signature).toContainText('"a b"')

  // Formatting-only negative controls and flat bare-header interface hide expansion controls.
  for (const [pageUrl, address] of [
    ['functions/index.statusOf.html', 'index.statusOf'],
    ['functions/index.punctUnion.html', 'index.punctUnion'],
    ['interfaces/index.Region.html', 'index.Region'],
  ] as const) {
    await page.goto(`${availabilityOrigin}${pageUrl}`)
    const def = declaration(page, address)
    await expect(def.signature).toBeVisible()
    await expect(def.controlsWrapper).toBeHidden()
  }

  // Later false-negative flag at verbosity 1: openEnvelope continues expanding into Receipt.
  await page.goto(`${availabilityOrigin}functions/index.openEnvelope.html`)
  const openEnv = declaration(page, 'index.openEnvelope')
  await expect(openEnv.last).toBeEnabled()
  await openEnv.last.click()
  await expect(openEnv.signature).toContainText('signedBy: string')
  await expect(openEnv.signature).toContainText('parcel')
})

test('truthful browser limits distinguish compact-fittable, over-budget size, short recursion, and reader depth', async ({ page, availabilityOrigin }) => {
  const asked = trackExpansionDeclarations(page)

  // 1. Compact-truncated (>12k, omitting field500..field598) but complete-fittable (<192k) expands completely with no size limit note.
  await page.goto(`${availabilityOrigin}functions/index.wideRecord.html`)
  const wide = declaration(page, 'index.wideRecord')
  await expect(wide.expand).toBeEnabled()
  expect(asked, 'wideRecord page load asks zero expansion requests').toEqual([])
  await wide.expand.click()
  await expect(wide.signature).toHaveAttribute('data-level', '1')
  await expect(wide.signature).toContainText('field000: string')
  await expect(wide.signature).toContainText('field550: string')
  await expect(wide.signature).toContainText('field599: string')
  await expect(wide.signature).not.toContainText(/\.\.\.\s*\(?\d+\s+more\b/)
  await expect(wide.note).toHaveCount(0)

  // 2. Over complete budget (>192k) reports the truthful size limit and never displays truncated output.
  await page.goto(`${availabilityOrigin}types/index.OversizedMapped.html`)
  const oversized = declaration(page, 'index.OversizedMapped')
  await expect(oversized.last).toBeEnabled()
  await oversized.last.click()
  await expect(oversized.note).toHaveText('The next level is too large to show completely.')
  await expect(oversized.signature).not.toContainText(/\.\.\.\s*\(?\d+\s+more\b/)

  // 3. Short recursive view (~89 chars) unfolds without claiming the next level is too large.
  await page.goto(`${availabilityOrigin}functions/index.tree.html`)
  const treeDef = declaration(page, 'index.tree')
  await expect(treeDef.expand).toBeEnabled()
  await treeDef.expand.click()
  await expect(treeDef.signature).toHaveAttribute('data-level', '1')
  await expect(treeDef.signature).toContainText('label: string')
  await expect(treeDef.signature).toContainText('children:')
  await expectNoTooLargeNote(treeDef.note)

  // 4. Deep nested chain hits the reader depth bound with truthful depth wording.
  await page.goto(`${availabilityOrigin}functions/index.deepChain.html`)
  const deep = declaration(page, 'index.deepChain')
  await expect(deep.last).toBeEnabled()
  await deep.last.click()
  await expect(deep.note).toHaveText('Expanded as far as the reader shows.')
  await expect(deep.expand).toBeDisabled()
  await expect(deep.last).toBeDisabled()
})

test('stepping back and forth through loaded trace levels reuses cached answers without extra requests', async ({ page, availabilityOrigin }) => {
  await page.goto(`${availabilityOrigin}functions/index.trace.html`)
  const asked = trackExpansionDeclarations(page)
  const second = declaration(page, 'index.trace:2')

  await second.last.click()
  await expect(second.signature).toContainText('street: string')
  expect(asked).toEqual(['index.trace:2'])

  await second.collapse.click()
  await second.expand.click()
  expect(asked, 'collapsing and re-expanding cached levels makes no additional server requests').toEqual(['index.trace:2'])
})
