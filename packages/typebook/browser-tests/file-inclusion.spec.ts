// A file the project includes by name (`files.include`) is read where a page links it. This
// check's own project has a package directory whose README links its license, a name the reader
// does not publish by default, beside a backup the setting does not name.
import { readFileSync } from 'node:fs'
import { expect, test } from './project.ts'

/** The fixture's own settings, with the one this check is about. */
const settings = {
  ...(JSON.parse(readFileSync(new URL('./fixture/documentation/typebook.json', import.meta.url), 'utf8')) as object),
  files: { include: ['**/LICENSE.private'] },
}

test.use({
  written: {
    'documentation/typebook.json': JSON.stringify(settings),
    'packages/labels/README.md': '# Labels\n\nLabels are printed under [LICENSE.private](LICENSE.private).\n',
    'packages/labels/LICENSE.private': 'Labels may be printed by members only.\n',
    'packages/labels/LICENSE.private.bak': 'An earlier draft of the terms.\n',
  },
})

test("a directory README's link to an included file opens its text, and Files lists it without its backup", async ({ page, project }) => {
  await page.goto(`${project.origin}files/packages/labels/index.html`)
  await expect(page.getByRole('heading', { name: 'Labels', exact: true })).toBeVisible()

  // A link into Files is named for the file it opens; a reader sees the text the README gave it.
  const license = page.getByRole('main').getByRole('link', { name: 'File: packages/labels/LICENSE.private', exact: true })
  await expect(license).toHaveText('LICENSE.private')
  await license.click()
  await expect(page).toHaveURL(/\/files\/packages\/labels\/LICENSE\.private\.html$/)
  await expect(page.locator('h1.file-title')).toHaveText('packages/labels/LICENSE.private')
  await expect(page.locator('#L1')).toContainText('Labels may be printed by members only.')

  const tree = page.getByRole('navigation', { name: 'Files', exact: true })
  await expect(tree.getByRole('link', { name: 'LICENSE.private', exact: true })).toBeVisible()
  await expect(tree.getByRole('link', { name: 'LICENSE.private.bak', exact: true })).toHaveCount(0)

  // The backup has no page and is not sent as it is either.
  for (const route of ['files/packages/labels/LICENSE.private.bak.html', '_media/packages/labels/LICENSE.private.bak']) {
    const response = await page.request.get(`${project.origin}${route}`)
    expect(response.status(), route).toBe(404)
    expect(await response.text(), route).not.toContain('An earlier draft')
  }
})
