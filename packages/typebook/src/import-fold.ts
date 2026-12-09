import { escapeHtml } from './html.ts'
import type { ImportLines } from './import-lines.ts'

/**
 * Fold already-decorated lines, without changing their source positions, links,
 * or copy text. Guides supply line separators; Files rows already own theirs.
 * The whole block shares a gutter, so the summary, imports and body align.
 */
export function foldImportLines(lines: readonly string[], imports: ImportLines, options: {
  readonly key: string
  readonly summary: string
  readonly separator: string
  readonly expanded?: boolean
}): string {
  const { separator, summary } = options
  const key = escapeHtml(options.key)
  const before = lines.slice(0, imports.start).join(separator) + (imports.start ? separator : '')
  const content = lines.slice(imports.start, imports.end + 1).join(separator) + (imports.end + 1 < lines.length ? separator : '')
  const after = lines.slice(imports.end + 1).join(separator)
  // Start readable without JavaScript. Enhancement applies the author's initial
  // choice or restores the reader's choice after a live edit.
  const fold = `<span class="import-fold" data-import-key="${key}"${options.expanded ? ' data-import-expanded' : ''}><button type="button" class="import-fold-toggle" data-import-toggle data-import-count="${imports.count}" data-uncopied hidden aria-expanded="true" aria-label="Collapse ${imports.count} import ${imports.count === 1 ? "declaration" : "declarations"}">▾</button><span class="import-fold-summary" data-uncopied hidden>${summary}</span><span class="import-fold-content">${content}</span></span>`
  return (before ? `<span class="import-fold-body">${before}</span>` : '') + fold +
    (after ? `<span class="import-fold-body">${after}</span>` : '')
}
