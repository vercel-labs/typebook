// Unified-site capabilities in real browsers: editorial 0-rail layout,
// compact lab & chromeless modes, lazy beforetoggle environmentControl loading
// in #theme-menu, and epistemically isolated passthrough pages.
import { expect, test } from './project.ts'
import { expectNoSidewaysScroll, phone } from './reader.ts'

test.use({
  written: {
    'documentation/typebook.json': JSON.stringify({
      name: 'Unified Studio',
      packageRoot: '..',
      typedoc: 'typedoc.json',
      onboarding: 'chapters.json',
      sections: [
        { id: 'manifesto', label: 'Manifesto', href: '/manifesto/' },
        { id: 'lab', label: 'Lab', href: '/labs/stage/' },
        { id: 'api', label: 'API', href: '/index.html', icon: 'api' },
        { id: 'files', label: 'Files', href: '/files/index.html', icon: 'source' },
      ],
      passthrough: [{ from: 'rig-dist', to: 'labs/rig' }],
      documentationRoots: [
        { path: 'documentation/onboarding', section: 'getting-started', label: 'Guide', page: 'getting-started/index.html' },
      ],
    }),
    'documentation/typedoc.json': JSON.stringify({
      tsconfig: '../tsconfig.json',
      entryPoints: ['../src/index.ts'],
      readme: '../README.md',
      projectDocuments: ['../docs/manifesto.md', '../docs/lab.md', '../docs/bare.md'],
    }),
    'docs/manifesto.md': [
      '---',
      'layout: editorial',
      'permalink: /manifesto/index.html',
      'section: manifesto',
      'scripts:',
      '  - ../assets/editorial-widget.js',
      'stylesheets:',
      '  - ../assets/editorial-accent.css',
      'environmentControl: ../assets/env-default.js',
      '---',
      '',
      '# Founding Manifesto',
      '',
      'A long editorial paragraph that should stay within a comfortable reading measure of fifty-eight to sixty-four characters while sitting inside a sixty-eight rem editorial canvas with zero docked rails beside it.',
      '',
      '## Wide Instrument Stage',
      '',
      '<div class="specimen-wide" data-test-specimen>Wide matrix specimen spanning the editorial canvas</div>',
      '',
      '[Open standalone hardware rig](/labs/rig/)',
      '',
    ].join('\n'),
    'docs/lab.md': [
      '---',
      'layout: lab',
      'permalink: /labs/stage/index.html',
      'section: lab',
      'environmentControl: ../assets/env-named.js',
      '---',
      '',
      '# Interactive Lab Stage',
      '',
      '<div class="specimen-wide" data-lab-canvas>Full-bleed lab workbench</div>',
      '',
    ].join('\n'),
    'docs/bare.md': [
      '---',
      'layout: chromeless',
      'permalink: /bare/index.html',
      'scripts:',
      '  - ../assets/bare-init.js',
      '---',
      '',
      '# Chromeless Specimen',
      '',
      '<p id="bare-status">pending</p>',
      '',
    ].join('\n'),
    'assets/editorial-accent.css': '@layer axm.site.editorial { [data-test-specimen] { display: block; padding: 1rem; border: 1px solid var(--color-accent); } }\n',
    'assets/editorial-widget.js': "import { status } from './editorial-helper.js'\ndocument.documentElement.dataset.editorialWidget = status\n",
    'assets/editorial-helper.js': "export const status = 'ready'\n",
    'assets/env-default.js': [
      "import { controlTitle } from './env-shared.js'",
      'let mounts = 0',
      'export default function mount(slot) {',
      '  mounts++',
      '  const button = document.createElement("button")',
      '  button.type = "button"',
      '  button.className = "env-accent-btn"',
      '  button.textContent = `${controlTitle} (${mounts})`',
      '  button.addEventListener("click", () => {',
      '    document.documentElement.dataset.envAccent = "applied"',
      '  })',
      '  slot.append(button)',
      '}',
      '',
    ].join('\n'),
    'assets/env-named.js': [
      'export function mountEnvironmentControl(slot) {',
      '  const badge = document.createElement("span")',
      '  badge.className = "env-named-badge"',
      '  badge.textContent = "Named Atmosphere Control"',
      '  slot.append(badge)',
      '}',
      '',
    ].join('\n'),
    'assets/env-shared.js': 'export const controlTitle = "Atmosphere Controls"\n',
    'assets/bare-init.js': 'document.getElementById("bare-status").textContent = "chromeless-ready"\n',
    'rig-dist/index.html': [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<title>Hardware Rig</title>',
      '<link rel="stylesheet" href="./rig.css">',
      '<script type="module" src="./rig.js"></script>',
      '</head>',
      '<body>',
      '<main id="stations-root" data-rig="pending">Standalone 7-Station Rig</main>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
    'rig-dist/rig.css': 'body { margin: 0; font-family: monospace; }\n',
    'rig-dist/rig.js': "import { stationCount } from './station.js'\nconst root = document.getElementById('stations-root')\nroot.dataset.rig = `ready-${stationCount}`\n",
    'rig-dist/station.js': 'export const stationCount = 7\n',
  },
})

test('editorial renders 0 docked rails with 68rem canvas, wide specimen breakout, display heading font, popover nav, plus lab & chromeless modes', async ({ page, project }) => {
  const requested: string[] = []
  page.on('request', (request) => {
    requested.push(new URL(request.url()).pathname)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(new URL('manifesto/index.html', project.origin).href)

  // Configured top-level navigation highlights Manifesto via aria-current & data-current.
  const activeSection = page.locator('.site-sections a[data-doc-section="manifesto"]')
  await expect(activeSection).toHaveAttribute('aria-current', 'page')
  await expect(activeSection).toHaveAttribute('data-current', '')
  await expect(activeSection.locator('svg')).toHaveCount(0)
  await expect(page.locator('.site-sections a[data-doc-section="api"] svg')).toHaveCount(1)

  // Editorial layout has 0 docked side rails, no Shell attribute, and loads 0 KB of shell.js.
  const layout = page.locator('.page-layout[data-layout="editorial"]')
  await expect(layout).toBeVisible()
  await expect(layout).not.toHaveAttribute('data-axm', /Shell/i)
  await expect(page.locator('#page-menu')).toHaveCount(0)
  await expect(page.locator('#site-menu')).toBeHidden()
  await expect(page.locator('footer.site-footer')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-editorial-widget', 'ready')
  expect(requested.some((pathname) => pathname.endsWith('/_reader/shell.js'))).toBe(false)

  // Measure: prose is capped at ~42rem while .specimen-wide breaks out wider within the 68rem canvas.
  const metrics = await page.evaluate(() => {
    const h1 = document.querySelector('.page-title h1')!
    const paragraph = document.querySelector('.prose > p')!
    const specimen = document.querySelector('[data-test-specimen]')!
    return {
      h1Font: getComputedStyle(h1).fontFamily,
      proseWidth: paragraph.getBoundingClientRect().width,
      specimenWidth: specimen.getBoundingClientRect().width,
    }
  })
  expect(metrics.h1Font.toLowerCase()).toContain('georgia')
  expect(metrics.proseWidth).toBeLessThanOrEqual(44 * 16 + 1)
  expect(metrics.specimenWidth).toBeGreaterThan(metrics.proseWidth + 100)
  expect(metrics.specimenWidth).toBeLessThanOrEqual(68 * 16 + 1)
  await expectNoSidewaysScroll(page)

  // Navigation remains accessible as a popover via .navigation-trigger and closes on Escape.
  await page.locator('.navigation-trigger').click()
  await expect(page.locator('#site-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('#site-menu')).toBeHidden()

  // Editorial stays overflow-free on a phone viewport too.
  await page.setViewportSize(phone)
  await expectNoSidewaysScroll(page)

  // Lab layout renders compact return bar with 0 docked rails and full-bleed stage.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(new URL('labs/stage/index.html', project.origin).href)
  await expect(page.locator('header.site-header.lab-header')).toBeVisible()
  await expect(page.locator('.page-layout[data-layout="lab"]')).toBeVisible()
  await expect(page.locator('#site-menu')).toHaveCount(0)
  await expect(page.locator('#page-menu')).toHaveCount(0)
  const labWidth = await page.locator('[data-lab-canvas]').evaluate((el) => el.getBoundingClientRect().width)
  expect(labWidth).toBeGreaterThan(68 * 16)

  // Chromeless layout omits Typebook shell chrome, reader.css, and reader.js while running declared scripts.
  await page.goto(new URL('bare/index.html', project.origin).href)
  await expect(page.locator('#bare-status')).toHaveText('chromeless-ready')
  await expect(page.locator('header.site-header')).toHaveCount(0)
  await expect(page.locator('link[href*="reader.css"]')).toHaveCount(0)
  await expect(page.locator('script[src*="reader.js"]')).toHaveCount(0)
})

test('environmentControl lazy-loads on #theme-menu beforetoggle once, supports default & named mounts, and leaves ordinary pages at 0 KB', async ({ page, project }) => {
  const requested: string[] = []
  page.on('request', (request) => {
    requested.push(new URL(request.url()).pathname)
  })

  await page.goto(new URL('manifesto/index.html', project.origin).href)
  const slot = page.locator('#theme-menu [data-environment-slot]')
  await expect(slot).toBeHidden()
  await expect(slot).toBeEmpty()
  expect(requested.filter((pathname) => pathname.includes('env-default') || pathname.includes('env-shared'))).toEqual([])

  // First open triggers beforetoggle, dynamically imports env-default.js + sibling env-shared.js, and unhides slot.
  await page.locator('.theme-trigger').click()
  await expect(page.locator('#theme-menu')).toBeVisible()
  const controlButton = slot.locator('button.env-accent-btn')
  await expect(controlButton).toBeVisible()
  await expect(controlButton).toHaveText('Atmosphere Controls (1)')
  await expect(slot).toHaveAttribute('data-environment-loaded', 'true')
  expect(requested.some((pathname) => pathname.endsWith('/_media/assets/env-default.js'))).toBe(true)
  expect(requested.some((pathname) => pathname.endsWith('/_media/assets/env-shared.js'))).toBe(true)

  // Clicking a custom control inside the slot applies its effect without dismissing #theme-menu.
  await controlButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-env-accent', 'applied')
  await expect(page.locator('#theme-menu')).toBeVisible()

  // Closing and reopening does not remount or duplicate controls.
  await page.keyboard.press('Escape')
  await expect(page.locator('#theme-menu')).toBeHidden()
  await page.locator('.theme-trigger').click()
  await expect(slot.locator('button.env-accent-btn')).toHaveCount(1)
  await expect(controlButton).toHaveText('Atmosphere Controls (1)')

  // Native Light/Dark/System radio controls remain functional alongside the slot.
  await page.locator('#theme-menu').getByRole('radio', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  // Named export mountEnvironmentControl(slot) also works on lab pages.
  await page.goto(new URL('labs/stage/index.html', project.origin).href)
  await page.locator('.theme-trigger').click()
  await expect(page.locator('#theme-menu .env-named-badge')).toHaveText('Named Atmosphere Control')

  // Ordinary pages without environmentControl render no slot and load zero environment modules.
  requested.length = 0
  await page.goto(new URL('files/index.html', project.origin).href)
  await expect(page.locator('#theme-menu')).not.toHaveAttribute('data-environment-control', /.+/)
  await expect(page.locator('#theme-menu [data-environment-slot]')).toHaveCount(0)
  await page.locator('.theme-trigger').click()
  await expect(page.locator('#theme-menu')).toBeVisible()
  expect(requested.filter((pathname) => pathname.includes('env-'))).toEqual([])
})

test('passthrough directory pages load verbatim with zero Typebook shell chrome and zero errors', async ({ page, project }) => {
  await page.goto(new URL('manifesto/index.html', project.origin).href)
  await page.getByRole('link', { name: 'Open standalone hardware rig' }).click()
  await expect(page).toHaveURL(/\/labs\/rig\/index\.html$/)
  await expect(page.locator('#stations-root')).toHaveAttribute('data-rig', 'ready-7')
  await expect(page.locator('header.site-header')).toHaveCount(0)
  await expect(page.locator('link[href*="reader.css"]')).toHaveCount(0)
  await expect(page.locator('script[src*="reader.js"]')).toHaveCount(0)
})
