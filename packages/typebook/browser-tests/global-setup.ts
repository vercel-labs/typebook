import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FullConfig } from '@playwright/test'
import { bundleAssets } from '../src/development-reader.ts'
import { startFixtureServer } from './fixture-server.ts'

/**
 * The reader every check reads without changing anything: one copy of the
 * fixture, served at the address the configuration gives the checks. Browser
 * assets are bundled once here and shared across every fixture server spawned
 * during the run so per-test servers skip redundant esbuild runs while keeping
 * process isolation. The function returned stops the shared reader and cleans
 * up the pre-bundled assets directory when the run ends.
 */
export default async function serveFixture(config: FullConfig): Promise<() => Promise<void>> {
  const address = config.projects[0]?.use.baseURL
  if (!address) throw new Error('The browser checks need a baseURL: the address their reader is served at')
  const assetsDir = mkdtempSync(path.join(tmpdir(), 'typebook-assets-'))
  try {
    for (const [name, asset] of await bundleAssets()) {
      const target = path.join(assetsDir, name)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, asset.body)
    }
    process.env['TYPEBOOK_BROWSER_ASSETS'] = assetsDir
    const reader = await startFixtureServer({ port: Number(new URL(address).port) })
    return async () => {
      try {
        await reader.stop()
      } finally {
        delete process.env['TYPEBOOK_BROWSER_ASSETS']
        rmSync(assetsDir, { recursive: true, force: true })
      }
    }
  } catch (error) {
    delete process.env['TYPEBOOK_BROWSER_ASSETS']
    rmSync(assetsDir, { recursive: true, force: true })
    throw error
  }
}
