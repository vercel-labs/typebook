import { escapeHtml } from '../html.ts'
import { renderSlice, type NameMark, type TextLink } from '../highlight.ts'

export type DocMark = NameMark | TextLink

export type DocNode =
  | { readonly kind: 'slice'; readonly start: number; readonly end: number }
  | {
      readonly kind: 'break'
      readonly origStart: number
      readonly origEnd: number
      readonly flat: string
      readonly indent: number
      readonly visualOnly?: boolean
    }
  | { readonly kind: 'group'; readonly children: readonly DocNode[] }

export interface LineDoc {
  readonly lineIndex: number
  readonly baseIndent: string
  readonly leadingColumns: number
  readonly continuationColumns: number
  readonly nodes: readonly DocNode[]
}

/** Measures indentation columns matching `tab-size: 2`. */
export function indentColumns(prefix: string): number {
  let column = 0
  for (const ch of prefix) column += ch === '\t' ? 2 - (column % 2) : 1
  return column
}

/**
 * Serializes a `LineDoc`'s Wadler-Lindig tree to HTML:
 * - Every `[data-axm-inline="group"]` is an inline Switcher group (`flat` by default, `data-axm-inline-state="break"` when broken).
 * - Every `[data-axm-inline="break"]` is owned by its enclosing group, rendering breaks via CSS `::before`/`::after`
 *   so raw HTML `textContent`, search indexing, and canonical Copy remain identical to the authored source.
 */
export function renderLineDoc(
  line: LineDoc,
  code: string,
  styles: readonly string[] | undefined,
  marks: readonly DocMark[],
): string {
  const sorted = [...marks].sort((a, b) => a.start - b.start)
  const renderNodes = (nodes: readonly DocNode[]): string =>
    nodes
      .map((node) => {
        if (node.kind === 'slice') {
          return renderSlice(code, styles, marks, node.start, node.end, sorted)
        }
        if (node.kind === 'group') {
          return `<span data-axm-inline="group">${renderNodes(node.children)}</span>`
        }
        if (node.visualOnly) {
          return `<span data-axm-inline="break" data-axm-indent="${node.indent}"></span>`
        }
        const orig = code.slice(node.origStart, node.origEnd)
        const flat = node.flat
        if (orig === flat) {
          const flatSpan = flat ? `<span data-axm-inline="flat">${escapeHtml(flat)}</span>` : ''
          return `<span data-axm-inline="break" data-axm-indent="${node.indent}">${flatSpan}</span>`
        }
        const flatSpan = flat ? `<span data-axm-inline="flat" data-uncopied>${escapeHtml(flat)}</span>` : ''
        const origSpan = orig ? `<span data-axm-inline="source">${escapeHtml(orig)}</span>` : ''
        return `<span data-axm-inline="break" data-axm-indent="${node.indent}">${origSpan}${flatSpan}</span>`
      })
      .join('')

  return renderNodes(line.nodes)
}
