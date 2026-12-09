import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env['READER_BROWSER_PORT'] ?? 4329)
const ci = Boolean(process.env['CI'])

/**
 * The reader's browser checks: its interactions in a real page, served by the
 * reader from `browser-tests/fixture` with the native compiler answering.
 * `browser-tests/README.md` lists what they hold and what they leave out.
 *
 * `globalSetup` serves the fixture at `baseURL` for the whole run and stops
 * that reader afterwards. A check that edits the project serves a copy of its own.
 */
export default defineConfig({
  testDir: './browser-tests',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  // GitHub's 2-vCPU runner defaults to 1 serial worker; 2 keeps browsers busy across I/O waits.
  ...(ci ? { workers: 2 } : {}),
  forbidOnly: ci,
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  globalSetup: './browser-tests/global-setup.ts',
})
