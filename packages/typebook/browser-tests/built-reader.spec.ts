import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from './reader.ts'
import { buildSite } from '../src/build.ts'
import { startDevelopmentReader } from '../src/development-reader.ts'

for (const fixed of [false, true]) test(`a built ${fixed ? 'fixed' : 'live'} reader preserves its update policy and selected configuration`, async ({ page }) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'typebook-built-browser-'))
  const root = path.join(directory, 'project')
  const built = path.join(directory, 'site')
  cpSync(path.join(import.meta.dirname, 'fixture'), root, { recursive: true })
  execFileSync('git', ['init', '-q', root])
  writeFileSync(path.join(root, 'team.json'), JSON.stringify({ name: 'Team preview', typedoc: 'documentation/typedoc.json' }))
  let reader: Awaited<ReturnType<typeof startDevelopmentReader>> | undefined
  try {
    await buildSite({ root, out: built, settingsFile: 'team.json', fixedSources: fixed })
    reader = await startDevelopmentReader({ root, built, port: 0, host: '127.0.0.1', fixedSources: fixed })
    const address = reader.server.address()
    if (!address || typeof address === 'string') throw new Error('The built reader did not open a TCP port')
    const origin = `http://127.0.0.1:${address.port}`
    const requests: string[] = []
    page.on('request', request => requests.push(new URL(request.url()).pathname))
    const updated = fixed ? undefined : page.waitForResponse(response => response.url() === `${origin}/_reader/update`)
    await page.goto(`${origin}/functions/index.deliver.html?from=built#index-deliver`)
    await expect(page).toHaveTitle(/Team preview/)
    if (updated) await updated
    const definition = page.locator('#index-deliver')
    await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
    await expect(definition.locator('.signature')).toHaveAttribute('data-level', '1')
    if (fixed) {
      // Re-entering a hosted page never subscribes or asks its query function for updates.
      await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'))
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      })
      await definition.getByRole('button', { name: 'Expand type', exact: true }).click()
      await expect(definition.locator('.signature')).toHaveAttribute('data-level', '2')
      expect(requests.filter(route => /\/_reader\/(events|update)$/.test(route))).toEqual([])
    } else {
      expect(requests).toContain('/_reader/events')
      const source = path.join(root, 'src/index.ts')
      writeFileSync(source, readFileSync(source, 'utf8').replace('Deliver a parcel and return its receipt.', 'Deliver from the selected built configuration.'))
      reader.tree.refresh(['src/index.ts'])
      await expect(page.locator('main > .summary')).toHaveText('Deliver from the selected built configuration.')
      await expect(definition.locator('.signature')).toHaveAttribute('data-level', '1')
      await expect(page).toHaveURL(`${origin}/functions/index.deliver.html?from=built#index-deliver`)
    }
  } finally {
    await page.close()
    await reader?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
