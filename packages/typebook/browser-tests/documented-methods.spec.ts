import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startFixtureServer, type FixtureServer } from './fixture-server.ts'
import { expect, test as base } from './reader.ts'

// The store calls its records module "models". A different published module actually has
// that name, and the subclass imports it. Both destinations work as URLs.
const files = {
  'records.ts': `/** An entry from the ledger. */
export interface Entry { readonly key: string }`,
  'models.ts': `/** An entry from the unrelated directory. */
export interface Entry { readonly directory: string }`,
  'store.ts': `/**
 * Look up {@link models.Entry | the published record type}.
 * @packageDocumentation
 */
import type * as models from './records'
import type { Entry as StoredEntry } from './records'

/**
 * A store of {@link StoredEntry | ledger entries}.
 * @orientation ledger.storage
 * @see {@link models.Entry | ledger records}
 * @see StoredEntry
 */
export class Store {
  /** Read one {@link StoredEntry | ledger record}. */
  read(key: string): StoredEntry
  /**
   * Read a batch in the requested order.
   * @param keys - Keys for the {@link models.Entry | requested records}.
   * @returns An array of {@link StoredEntry | ledger records}.
   */
  read(keys: readonly string[]): readonly StoredEntry[]
  read(key: string | readonly string[]): StoredEntry | readonly StoredEntry[] {
    return typeof key === 'string' ? { key } : key.map((item) => ({ key: item }))
  }
}`,
  'child.ts': `import { Store } from './store'
import type * as models from './models'
export abstract class Child extends Store { abstract directory: models.Entry }`,
}

const test = base.extend<{}, { store: FixtureServer }>({
  store: [
    async ({}, use) => {
      const server = await startFixtureServer({
        port: 0,
        prepare(root) {
          for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, 'src', file), text)
          const config = path.join(root, 'documentation/typebook.json')
          writeFileSync(config, JSON.stringify({
            ...JSON.parse(readFileSync(config, 'utf8')),
            orientationPatterns: { ledger: { title: 'Reading records', roles: [{ id: 'storage', label: 'Storage', question: 'Where are entries kept?' }] } },
          }))
          writeFileSync(path.join(root, 'documentation/onboarding/index.md'), "---\nimports: |\n  import { Store } from '../../src/store.ts'\n---\n# Reading records\n\nUse :orientation[Store] to look up a record.")
          writeFileSync(path.join(root, 'documentation/typedoc.json'), JSON.stringify({
            entryPoints: Object.keys(files).map((file) => `../src/${file}`),
            tsconfig: '../tsconfig.json',
          }))
        },
      })
      try {
        await use(server)
      } finally {
        await server.stop()
      }
    },
    { scope: 'worker' },
  ],
})

test('symbol links open the declaration imported by the author, including from inherited overloads', async ({ page, store }) => {
  const examples = [
    ['modules/store', 'main > .prose', 'the published record type'],
    ['modules/store', '.api-index-entry dd', 'ledger entries'],
    ['classes/store.Store', '.see-also', 'ledger records'],
    ['classes/store.Store', '.see-also', 'StoredEntry'],
    ['classes/child.Child', '#read > .prose', 'ledger record'],
    ['classes/child.Child', '#read-2 .parameters', 'requested records'],
    ['classes/child.Child', '#read-2 .callable-parts', 'ledger records'],
  ] as const
  for (const [address, section, label] of examples) {
    await page.goto(`${store.origin}${address}.html`)
    await page.locator(`${section} a`).filter({ hasText: label }).click()
    await expect(page.locator('main .summary')).toHaveText('An entry from the ledger.')
  }

  await page.goto(`${store.origin}getting-started/index.html`)
  const orientation = page.locator('harness-orientation-map')
  await orientation.locator('button.trigger').click()
  await orientation.getByRole('dialog').locator('a').filter({ hasText: 'ledger entries' }).click()
  await expect(page.locator('main .summary')).toHaveText('An entry from the ledger.')
})

test('a symbol link in the source inspector opens the authored import at its declaration', async ({ page, store }) => {
  await page.goto(`${store.origin}files/src/store.ts.html`)
  const at = files['store.ts'].indexOf('read(key:')
  await page.locator(`.inspectable[data-at="${at}"]`).focus()
  await page.getByRole('button', { name: 'Show full type' }).click()
  const documentation = page.locator('harness-type-inspector[data-mode="inline"] .documentation')
  await documentation.getByRole('link', { name: 'ledger record' }).click()
  await expect(page).toHaveURL(`${store.origin}files/src/records.ts.html#L2`)
  await expect(page.locator('#L2')).toContainText('export interface Entry { readonly key: string }')
})

test('expanding the second read keeps its invocation and docs, and leaves the first read alone', async ({ page, store }) => {
  const requests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/_reader/expansion') requests.push(url.searchParams.get('declaration')!)
  })
  await page.goto(`${store.origin}classes/store.Store.html#read-2`)
  const one = page.locator('li#read')
  const batch = page.locator('li#read-2')
  const oneSignature = one.locator('.member-signature')
  const batchSignature = batch.locator('.member-signature')
  await expect(oneSignature).toContainText('read(key: string)')
  const compactOne = await oneSignature.innerText()
  await expect(batchSignature).toContainText('read(keys: readonly string[])')
  const compactBatch = await batchSignature.innerText()
  expect(requests).toHaveLength(0)

  await batch.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(batchSignature).toHaveText(/read\(keys: readonly string\[\]\): readonly \{\s*readonly key: string\s*\}\[\]/)
  await expect(batch).toContainText('Read a batch in the requested order.')
  await expect(oneSignature).toHaveText(compactOne)
  expect(requests).toHaveLength(1)

  await one.getByRole('button', { name: 'Expand type', exact: true }).click()
  await expect(oneSignature).toHaveText(/read\(key: string\): \{\s*readonly key: string\s*\}/)
  await expect(one).toContainText('Read one ledger record.')
  expect(requests).toHaveLength(2)
  expect(new Set(requests).size).toBe(2)
  await batch.getByRole('button', { name: 'Collapse type', exact: true }).click()
  await expect(batchSignature).toHaveText(compactBatch)
  await expect(oneSignature).toContainText('readonly key: string')
})

test('retargeting the author’s namespace import updates an open row and preserves focus and expansion', async ({ page, store }) => {
  await page.goto(`${store.origin}classes/store.Store.html#read-2`)
  const batch = page.locator('li#read-2')
  const linked = batch.getByRole('link').filter({ hasText: 'requested records' })
  await expect(linked).toHaveAttribute('href', /records\.Entry\.html$/)
  await batch.getByRole('button', { name: 'Expand type', exact: true }).click()
  // Retarget an already expanded row, after the requested view has arrived.
  await expect(batch.locator('.member-signature')).toContainText('readonly key: string')
  const collapse = batch.getByRole('button', { name: 'Collapse type', exact: true })
  await collapse.focus()
  const file = path.join(store.root, 'src/store.ts')
  try {
    writeFileSync(file, files['store.ts'].replace("models from './records'", "models from './models'"))
    await expect(linked).toHaveAttribute('href', /models\.Entry\.html$/, { timeout: 15_000 })
    await expect(collapse).toBeFocused()
    await expect(batch.locator('.member-signature')).toContainText('readonly key: string')
    await expect(page.locator('#read .member-signature')).not.toContainText('readonly key: string')
    await linked.click()
    await expect(page.locator('main .summary')).toHaveText('An entry from the unrelated directory.')
  } finally {
    writeFileSync(file, files['store.ts'])
  }
})
