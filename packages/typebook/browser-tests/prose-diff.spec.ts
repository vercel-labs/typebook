// Authored prose diffs upgrade `<typebook-prose>` from `./prose-diff.js` and toggle Before / Changes / After cleanly.
import { expect, test } from './project.ts'

test.use({
  written: {
    'documentation/onboarding/index.md': [
      '# Diff check',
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
  },
})

test('prose diffs render Changes, Before, and After via <typebook-prose> without external formatters', async ({ page, project }) => {
  await page.goto(`${project.origin}getting-started/index.html`)

  const figure = page.locator('[data-prose-diff]').first()
  const prose = figure.locator('typebook-prose')
  const beforeBtn = figure.getByRole('button', { name: 'Before', exact: true })
  const changesBtn = figure.getByRole('button', { name: 'Changes', exact: true })
  const afterBtn = figure.getByRole('button', { name: 'After', exact: true })

  await expect(prose).toBeVisible()
  await expect(changesBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(beforeBtn).toHaveAttribute('aria-pressed', 'false')

  // Changes view shows word-level removed/added revisions and nested <typebook-json>.
  await expect(prose.locator('del')).toContainText('old')
  await expect(prose.locator('ins')).toContainText('updated')
  await expect(prose.locator('typebook-json')).toBeVisible()

  await beforeBtn.click()
  await expect(beforeBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(changesBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(prose.locator('ins')).toHaveCount(0)
  await expect(prose.locator('del')).toHaveCount(0)
  await expect(prose.locator('.reading')).toContainText('Keep old notes.')

  await afterBtn.click()
  await expect(afterBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(prose.locator('.reading')).toContainText('Keep updated notes.')
})
