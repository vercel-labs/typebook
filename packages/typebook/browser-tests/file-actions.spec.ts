import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startFixtureServer } from './fixture-server.ts'
import { expect, expectNoSidewaysScroll, phone, test } from './reader.ts'

async function startParcelsWithGithub(prepareExtra?: (root: string, config: Record<string, unknown>) => void) {
  return startFixtureServer({
    port: 0,
    revision: '0123abc',
    prepare(root) {
      const file = path.join(root, 'documentation/typebook.json')
      const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      config.githubRepository = 'example/parcels'
      prepareExtra?.(root, config)
      writeFileSync(file, JSON.stringify(config))
    },
  })
}

test('Files heading Switcher keeps actions whole below breadcrumb at 540px, preserves focus across live edits, and syncs its divider', async ({
  page,
  browserName,
}) => {
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  const server = await startParcelsWithGithub()
  try {
    const source = 'documentation/onboarding/index.md'
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(new URL(`files/${source}.html`, server.origin).href)
    const heading = page.locator('.file-heading[data-axm="Switcher"]')
    const actions = page.getByRole('navigation', { name: 'File actions' })
    const links = actions.getByRole('link')

    await expect(links).toHaveCount(2)
    await expect(links.last()).toHaveAttribute('href', `https://github.com/example/parcels/blob/0123abc/${source}`)
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    const dividerAt1280 = await actions.evaluate((el) => {
      const style = getComputedStyle(el, '::before')
      return { content: style.content, width: style.width }
    })
    expect(dividerAt1280.content).not.toBe('none')
    expect(dividerAt1280.width).toBe('1px')

    await links.first().focus()
    await page.keyboard.press(tab)
    await expect(links.last()).toBeFocused()

    // Intermediate width where breadcrumb + actions no longer fit side-by-side (527px > 508px/493px),
    // so outer Switcher stacks while inner File actions remain one horizontal row below breadcrumb.
    await page.setViewportSize({ width: 540, height: 900 })
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    const dividerAt560 = await actions.evaluate((el) => getComputedStyle(el, '::before').content)
    expect(dividerAt560).toBe('none')
    const [crumbBox, first560, last560] = await Promise.all([
      heading.locator('.breadcrumb').boundingBox(),
      links.first().boundingBox(),
      links.last().boundingBox(),
    ])
    expect(first560!.y).toBeGreaterThanOrEqual(crumbBox!.y + crumbBox!.height - 1)
    expect(Math.abs(first560!.y - last560!.y)).toBeLessThan(4)
    await expect(links.last()).toBeFocused()

    // Live edit replaces the heading cleanly: old registration is released and new one settles identically.
    const oldHeading = await heading.elementHandle()
    appendFileSync(path.join(server.root, source), '\nA change to the file while its actions have focus.\n')
    await expect(page.locator('.file-rendered')).toContainText('while its actions have focus')
    expect(
      await oldHeading!.evaluate((el) => ({
        connected: el.isConnected,
        mechanical: el.querySelectorAll('[data-axm-mechanical]').length,
        arrangement: el.getAttribute('data-axm-arrangement'),
      })),
    ).toEqual({ connected: false, mechanical: 0, arrangement: null })
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(links.last()).toBeFocused()

    // Bidirectional convergence between 1280px, 230px, and 540px (zero hysteresis).
    await page.setViewportSize({ width: 230, height: 900 })
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
    await page.setViewportSize({ width: 540, height: 900 })
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(links.last()).toBeFocused()

    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    await page.keyboard.press(`Shift+${tab}`)
    await expect(links.first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/getting-started\/index\.html$/)
  } finally {
    await page.close()
    await server.stop()
  }
})

test('deep breadcrumb and long document labels stack without orphan divider at 720px and wrap cleanly down to 230px', async ({
  page,
}) => {
  const docsDir = 'packages/declaration-selection/nested/selectors'
  const deepFile = `${docsDir}/compute-selection.ts`
  const longDocLabel = 'Select declarations and overload families from a source tree'
  const server = await startParcelsWithGithub((root, config) => {
    mkdirSync(path.join(root, path.dirname(deepFile)), { recursive: true })
    writeFileSync(path.join(root, deepFile), 'export const selectDeclarations = () => 1\n')
    const roots = Array.isArray(config.documentationRoots) ? [...config.documentationRoots] : []
    roots.push({
      path: docsDir,
      section: 'getting-started',
      label: longDocLabel,
      page: 'getting-started/index.html',
    })
    config.documentationRoots = roots
  })
  try {
    await page.setViewportSize({ width: 720, height: 900 })
    await page.goto(new URL(`files/${docsDir}/index.html`, server.origin).href)
    const heading = page.locator('.file-heading[data-axm="Switcher"]')
    const actions = page.getByRole('navigation', { name: 'File actions' })
    const docLink = actions.getByRole('link').first()

    await expect(actions.getByRole('link')).toHaveCount(2)
    await expect(docLink).toHaveText(longDocLabel)

    // Above 700px where the old @media rule fired, deep path + long doc stacks cleanly with NO orphan divider.
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
    expect(await actions.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')

    // On phones (360px and 230px), inner Switcher stacks and wrapping atom stays within viewport with zero overflow.
    for (const width of [phone.width, 360, 230]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(heading).toHaveAttribute('data-axm-arrangement', 'column')
      await expect(actions).toHaveAttribute('data-axm-arrangement', 'column')
      await expectNoSidewaysScroll(page)
      const linkBox = await docLink.boundingBox()
      expect(linkBox).not.toBeNull()
      expect(linkBox!.x + linkBox!.width).toBeLessThanOrEqual(width + 0.5)
    }
  } finally {
    await page.close()
    await server.stop()
  }
})

test('Files actions retain their wrapping links before enhancement and without JavaScript', async ({ browser }) => {
  const server = await startParcelsWithGithub()
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: phone })
  try {
    const page = await context.newPage()
    await page.goto(new URL('files/documentation/onboarding/index.md.html', server.origin).href)
    const actions = page.getByRole('navigation', { name: 'File actions' })
    await expect(actions.getByRole('link')).toHaveCount(2)
    await expect(actions).toHaveCSS('flex-direction', 'column')
    await expectNoSidewaysScroll(page)
    await actions.getByRole('link').first().click()
    await expect(page).toHaveURL(/\/getting-started\/index\.html$/)
  } finally {
    await context.close()
    await server.stop()
  }
})

test('Files heading stays single-row before reader.js hydrates so wide loads never flash stacked', async ({ page }) => {
  const server = await startParcelsWithGithub()
  let releaseScript!: () => void
  const scriptGate = new Promise<void>((resolve) => {
    releaseScript = resolve
  })
  let scriptSeen!: () => void
  const sawScript = new Promise<void>((resolve) => {
    scriptSeen = resolve
  })
  try {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/_reader/reader.js', async (route) => {
      scriptSeen()
      await scriptGate
      await route.continue()
    })

    const navigation = page.goto(new URL('files/documentation/onboarding/index.md.html', server.origin).href)
    await sawScript
    const heading = page.locator('.file-heading[data-axm="Switcher"]')
    const actions = page.getByRole('navigation', { name: 'File actions' })
    const views = page.locator('.markdown-views')
    await expect(heading).toBeVisible()
    await expect(views).toBeVisible()

    // Before reader.js arrives, data-axm-arrangement is unset yet wide container CSS already lays out a single row with divider.
    expect(await heading.getAttribute('data-axm-arrangement')).toBeNull()
    expect(await actions.getAttribute('data-axm-arrangement')).toBeNull()
    await expect(heading).toHaveCSS('flex-direction', 'row')
    await expect(actions).toHaveCSS('flex-direction', 'row')
    const preDivider = await actions.evaluate((el) => getComputedStyle(el, '::before').width)
    expect(preDivider).toBe('1px')
    const beforeHeading = await heading.boundingBox()
    const beforeViews = await views.boundingBox()

    releaseScript()
    await navigation
    await expect(heading).toHaveAttribute('data-axm-arrangement', 'row')
    await expect(actions).toHaveAttribute('data-axm-arrangement', 'row')
    const afterHeading = await heading.boundingBox()
    const afterViews = await views.boundingBox()

    expect(Math.abs(afterHeading!.height - beforeHeading!.height)).toBeLessThan(1)
    expect(Math.abs(afterViews!.y - beforeViews!.y)).toBeLessThan(1)
  } finally {
    releaseScript()
    await page.close()
    await server.stop()
  }
})
