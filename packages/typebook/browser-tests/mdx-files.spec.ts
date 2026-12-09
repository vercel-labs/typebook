import { expect, test } from './project.ts'
import { excludedMdxFiles, markdownFile, mdxFile, mdxFiles, mdxSource } from '../test/fixtures/mdx-files.ts'

test.use({ written: mdxFiles })

test('a Markdown link opens the MDX source, with JSX and expressions still written', async ({ page, project }) => {
  await page.goto(`${project.origin}files/${markdownFile}.html`)
  const link = page.getByRole('main').getByRole('link', { name: `File: ${mdxFile}`, exact: true })
  await expect(link).toHaveText('migration guide')
  await link.click()
  await expect(page).toHaveURL(`${project.origin}files/${mdxFile}.html`)
  await expect(page.locator('h1.file-title')).toHaveText(mdxFile)
  await expect(page.locator('.source-listing .line-text')).toHaveText(mdxSource.trimEnd().split('\n'))
  await expect(page.locator('callout')).toHaveCount(0)
  const files = page.getByRole('navigation', { name: 'Files', exact: true })
  await expect(files.getByRole('link', { name: 'migration.mdx', exact: true })).toBeVisible()
  for (const file of excludedMdxFiles) {
    await expect(files.getByRole('link', { name: file.split('/').at(-1)!, exact: true })).toHaveCount(0)
    for (const route of [`files/${file}.html`, `_media/${file}`])
      expect((await page.request.get(`${project.origin}${route}`)).status()).toBe(404)
  }
})
