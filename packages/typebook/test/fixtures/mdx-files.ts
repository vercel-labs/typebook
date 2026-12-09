/** An authored Markdown link and its MDX target, with files publication must leave out. */
export const markdownFile = 'skills/example/SKILL.md'
export const mdxFile = 'skills/example/references/migration.mdx'
export const mdxSource = `# Migration guide

import { Callout } from './components.js'

Use the new API.

<Callout>Keep this note visible.</Callout>

The expression stays written: {1 + 1}
`
export const excludedMdxFiles = [
  'skills/example/references/migration.mdx.bak',
  'skills/example/references/ignored.mdx',
] as const

export const mdxFiles = {
  '.gitignore': 'ignored.mdx\n',
  [markdownFile]: '# Example skill\n\nRead the [migration guide](references/migration.mdx).\n',
  [mdxFile]: mdxSource,
  [excludedMdxFiles[0]]: 'An obsolete draft.\n',
  [excludedMdxFiles[1]]: 'An ignored draft.\n',
}
