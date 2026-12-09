import { actionNodes, type IconNode } from '../vendor/lucide/action-nodes.ts'
import siteIcons from '../vendor/lucide/site-icons.json' with { type: 'json' }

export type SiteIcon = keyof typeof siteIcons

/** The section glyphs: they connect header sections with cross-section links in content. */
export const sectionIcons = {
  guide: 'compass',
  api: 'book-open',
  source: 'code-xml',
} as const satisfies Record<string, SiteIcon>

export function siteIcon(name: SiteIcon, size: 14 | 16 | 18): string {
  // The vendored strings keep upstream's surrounding line breaks; inside a link they
  // would render as spaces beside the glyph.
  return siteIcons[name]
    .trim()
    .replace('<svg', '<svg aria-hidden="true" focusable="false"')
    .replace('width="24"', `width="${size}"`)
    .replace('height="24"', `height="${size}"`)
    .replace('stroke-width="2"', 'stroke-width="1.6"')
}

export type ActionIcon = keyof typeof actionNodes

/** The pinned action glyphs used by declaration and navigation controls. */
export function actionIcon(name: ActionIcon): string {
  const nodes: IconNode = actionNodes[name]
  const content = nodes
    .map(
      ([tag, attributes]) =>
        `<${tag} ${Object.entries(attributes)
          .map(([key, value]) => `${key}="${value}"`)
          .join(' ')}></${tag}>`,
    )
    .join('')
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`
}

/**
 * A Files row's glyph: a directory's folder, a `__tests__` directory's flask, as in
 * the original, or a file. The shapes are the original reader's `treeIcons`
 * (`site/file-tree.ts`), drawn once in reader.css as masks: a tree repeats them on
 * every row of every Files page, where inline SVG would be most of the page.
 */
export function treeIcon(entry: { readonly name: string; readonly directory: boolean }): string {
  const glyph = !entry.directory ? 'file' : entry.name === '__tests__' ? 'tests' : 'folder'
  return `<span class="tree-icon" data-glyph="${glyph}" aria-hidden="true"></span>`
}

/** The GitHub mark of the Files GitHub action: the drawing in vendor/github/github.svg, inlined (vendored-assets.test.ts keeps them the same). */
export const githubIcon = `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" width="14" height="14" fill="currentColor"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg>`
