// Valid JSON guide blocks and JSON files in Files upgrade `<typebook-json>` from `./json-view.js`
// and toggle cleanly between Rendered and Source views (with `#L` deep links opening Source).
import { expect, test } from './project.ts'

test.use({
  written: {
    'documentation/onboarding/index.md': [
      '# JSON check',
      '',
      '```json',
      '{',
      '  "name": "typebook-demo",',
      '  "scripts": {',
      '    "build": "typebook build ."',
      '  },',
      '  "nested": {',
      '    "enabled": true,',
      '    "items": ["alpha", "beta"]',
      '  }',
      '}',
      '```',
      '',
      '```json',
      '{',
      '  // JSONC with a comment falls back to normal highlighted source',
      '  "commented": true',
      '}',
      '```',
      '',
      '```diff md',
      ' Run `npm test`.',
      '-Keep old notes.',
      '+Keep updated notes.',
      '+',
      '+```json',
      '+{"passed": 3}',
      '+```',
      '```',
      '',
    ].join('\n'),
    'data/config.json': JSON.stringify({
      title: 'Typebook Config',
      options: { strict: true, retries: 2 },
      payload: '{"embedded": 42}',
    }, null, 2) + '\n',
    'data/tsconfig-commented.json': '{\n  // comment\n  "compilerOptions": { "strict": true }\n}\n',
  },
})

test('guide JSON fences upgrade <axm-json>, toggle Rendered/Source, and keep JSONC on code blocks', async ({ page, project }) => {
  const pageErrors: Error[] = []
  page.on('pageerror', (error) => { pageErrors.push(error) })

  await page.goto(`${project.origin}getting-started/index.html`)

  const block = page.locator('[data-json-block]').first()
  const viewer = block.locator('axm-json')
  const renderedBtn = block.getByRole('button', { name: 'Rendered', exact: true })
  const sourceBtn = block.getByRole('button', { name: 'Source', exact: true })

  await expect(block).toBeVisible()
  await expect(renderedBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(sourceBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(viewer).toBeVisible()
  await expect(viewer.locator('.json-properties')).toContainText('typebook-demo')

  // Both a standalone JSON block and a prose diff (which also renders `<axm-json>`)
  // load cleanly on the same page without duplicate custom-element registration errors.
  const diffFigure = page.locator('[data-prose-diff]').first()
  const prose = diffFigure.locator('axm-prose')
  await expect(prose).toBeVisible()
  await expect(prose.locator('ins')).toContainText('updated')
  await expect(prose.locator('axm-json .json-properties')).toContainText('3')
  expect(pageErrors).toEqual([])

  // Switch to Source view and confirm Shiki-highlighted source is shown.
  await sourceBtn.click()
  await expect(sourceBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(renderedBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(block.locator('[data-json-panel="source"]')).toBeVisible()
  await expect(block.locator('[data-json-panel="rendered"]')).toBeHidden()
  await expect(block.locator('[data-json-panel="source"] pre')).toContainText('"name": "typebook-demo"')

  // Switch back to Rendered.
  await renderedBtn.click()
  await expect(renderedBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(block.locator('[data-json-panel="rendered"]')).toBeVisible()
  await expect(block.locator('[data-json-panel="source"]')).toBeHidden()

  // The second fence contains a JSONC comment, so there is only 1 interactive [data-json-block]
  // and the commented fence remains a normal .code-block.
  await expect(page.locator('[data-json-block]')).toHaveCount(1)
  await expect(page.locator('.prose > .code-block pre')).toContainText('JSONC with a comment')
})

test('JSON files in Files open Rendered via <axm-json>, toggle to Source, and honor #L deep links', async ({ page, project }) => {
  await page.goto(`${project.origin}files/data/config.json.html`)

  const rendered = page.locator('#file-rendered')
  const source = page.locator('#file-source')
  const viewer = rendered.locator('axm-json')
  const renderedBtn = page.locator('.markdown-views').getByRole('button', { name: 'Rendered', exact: true })
  const sourceBtn = page.locator('.markdown-views').getByRole('button', { name: 'Source', exact: true })

  await expect(rendered).toBeVisible()
  await expect(source).toBeHidden()
  await expect(renderedBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(viewer.locator('.json-label')).toHaveText('config.json')
  await expect(viewer.locator('.json-properties').first()).toContainText('Typebook Config')
  await expect(viewer.locator('.json-string-type')).toContainText('JSON string')
  await expect(viewer.locator('.json-string-structure .json-properties')).toContainText('42')

  await sourceBtn.click()
  await expect(source).toBeVisible()
  await expect(rendered).toBeHidden()
  await expect(source.locator('#L1')).toBeVisible()

  // Direct #L2 deep link opens Source immediately so the target line is visible.
  await page.goto(`${project.origin}files/data/config.json.html#L2`)
  await expect(source).toBeVisible()
  await expect(rendered).toBeHidden()
  await expect(sourceBtn).toHaveAttribute('aria-pressed', 'true')

  // JSONC file with comments stays on plain Source listing (no Rendered toggle).
  await page.goto(`${project.origin}files/data/tsconfig-commented.json.html`)
  await expect(page.locator('.markdown-views')).toHaveCount(0)
  await expect(page.locator('.source-listing')).toContainText('compilerOptions')
})

test.describe('bare <typebook-json> and <typebook-prose> on custom pages', () => {
  test.use({
    written: {
      'documentation/typebook.json': JSON.stringify({
        name: 'Parcels',
        packageRoot: '..',
        typedoc: 'typedoc.json',
        onboarding: 'chapters.json',
        pages: [
          {
            route: '/inspector/',
            source: 'site/inspector.html',
            title: 'Inspector',
            layout: 'stage',
            section: 'home',
            scripts: ['site/inspector.ts'],
          },
        ],
        documentationRoots: [
          {
            path: 'documentation/onboarding',
            section: 'getting-started',
            label: 'Guide',
            page: 'getting-started/index.html',
          },
        ],
      }),
      'site/inspector.html': [
        '<section class="custom-stage">',
        '  <typebook-json id="bare-json"></typebook-json>',
        '  <typebook-prose id="bare-prose"></typebook-prose>',
        '</section>',
      ].join('\n'),
      'site/inspector.ts': [
        'const jsonEl = document.getElementById("bare-json") as HTMLElement & { value: unknown; label: string | null; identity: string | null }',
        'const proseEl = document.getElementById("bare-prose") as HTMLElement & { text: string; previous: string | null }',
        'jsonEl.label = "Live Cut"',
        'jsonEl.identity = "clip:0"',
        'jsonEl.value = { schemaVersion: 1, rate: 4, nested: { spotlight: "hero" } }',
        'proseEl.previous = "Keep old copy."',
        'proseEl.text = "Keep sharper copy."',
      ].join('\n'),
    },
  })

  test('bare <typebook-json> and <typebook-prose> auto-upgrade and inherit Typebook theme tokens', async ({ page, project }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => { pageErrors.push(error) })

    await page.goto(`${project.origin}inspector/index.html`)

    const jsonEl = page.locator('#bare-json')
    const proseEl = page.locator('#bare-prose')

    await expect(jsonEl.locator('.json-label')).toHaveText('Live Cut')
    await expect(jsonEl.locator('.json-properties').first()).toContainText('schemaVersion')
    await expect(proseEl.locator('ins')).toContainText('sharper')
    expect(pageErrors).toEqual([])

    // Verify bare elements inherit Typebook's solved theme tokens (including link accent & subtle surface) and track light/dark toggles.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    const lightTokens = await jsonEl.evaluate((el) => {
      const style = getComputedStyle(el)
      const num = el.shadowRoot?.querySelector('.json-number')
      const numColor = num ? getComputedStyle(num).color : ''
      const borderColor = getComputedStyle(document.documentElement).getPropertyValue('--axm-border-interactive').trim()
      return {
        scheme: style.getPropertyValue('--typebook-evidence-scheme').trim(),
        subtle: style.getPropertyValue('--axm-surface-subtle').trim(),
        link: style.getPropertyValue('--axm-text-link').trim(),
        numColor,
        borderColor,
      }
    })
    const lightProseScheme = await proseEl.evaluate((el) => getComputedStyle(el).getPropertyValue('--typebook-evidence-scheme').trim())
    expect(lightTokens.scheme).toBe('light')
    expect(lightProseScheme).toBe('light')
    expect(lightTokens.subtle).not.toBe('')
    expect(lightTokens.link).not.toBe('')
    expect(lightTokens.numColor).not.toBe(lightTokens.borderColor)

    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    const darkScheme = await jsonEl.evaluate((el) => getComputedStyle(el).getPropertyValue('--typebook-evidence-scheme').trim())
    const darkProseScheme = await proseEl.evaluate((el) => getComputedStyle(el).getPropertyValue('--typebook-evidence-scheme').trim())
    expect(darkScheme).toBe('dark')
    expect(darkProseScheme).toBe('dark')
  })
})
