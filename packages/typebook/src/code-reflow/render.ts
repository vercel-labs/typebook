import { escapeHtml } from '../html.ts'
import { renderSlice, type CodeHighlighterBase } from '../highlight-core.ts'
import { sourceLines } from '../source-lines.ts'
import { indentColumns, renderLineDoc, type DocMark, type LineDoc } from './doc.ts'
import { buildTsLineDocs } from './ts-groups.ts'

export interface RenderCodeLinesOptions {
  readonly code: string
  readonly language: string | undefined
  readonly highlighter: CodeHighlighterBase
  /** Optional precomputed per-character styles (e.g. contextual member highlighting). */
  readonly styles?: readonly string[] | undefined
  readonly marks: readonly DocMark[]
  readonly syntactic: boolean
  readonly wrapLines: boolean
  readonly emphasized?: ReadonlySet<number>
}

/**
 * Renders code lines for guide `.code-block` panels, Files `.source-listing`
 * pages, and type-inspector signatures:
 * - Layer 1 (universal 0-JS hanging-indent): wraps each line in `.wl-l` with
 *   `--wl-lead` / `--wl-cont` columns and `.wl-indent` leading whitespace.
 * - Layer 2 (build-time Wadler-Lindig for TS/JS): emits `[data-axm-inline="group"]`
 *   and `[data-axm-inline="break"]` inline-Switcher slots while keeping Shiki, `twoslash`, callouts,
 *   highlights, and canonical Copy 100% intact.
 */
export function renderReflowLines(options: RenderCodeLinesOptions): readonly string[] {
  const { code, language, highlighter, marks, syntactic, wrapLines, emphasized } = options
  const styles = options.styles ?? highlighter.stylesOf(code, language)
  const sorted = [...marks].sort((a, b) => a.start - b.start)
  const rawLines = sourceLines(code)
  const docs = syntactic ? buildTsLineDocs(code) : undefined

  return rawLines.map(({ start, end }, index) => {
    const lineText = code.slice(start, end)
    if (!lineText) return ''

    const doc = docs?.[index]
    const leading = doc?.baseIndent ?? (/^[\t ]*/.exec(lineText)?.[0] ?? '')
    const leadingCols = doc?.leadingColumns ?? indentColumns(leading)
    const commentMatch = /^[\t ]*(?:\/{2,}|\/\*+|\*(?!\/))[\t ]*/.exec(lineText)
    const continuationCols = doc?.continuationColumns ?? (commentMatch ? indentColumns(commentMatch[0]) : leadingCols)

    let inner: string
    if (doc && hasGroup(doc)) {
      const first = doc.nodes[0]
      if (wrapLines && first?.kind === 'slice' && leading.length > 0 && first.start === start && first.end >= start + leading.length) {
        const indentEnd = start + leading.length
        const restDoc: LineDoc = {
          ...doc,
          nodes: [
            ...(indentEnd < first.end ? [{ kind: 'slice' as const, start: indentEnd, end: first.end }] : []),
            ...doc.nodes.slice(1),
          ],
        }
        inner = `<span class="wl-indent">${escapeHtml(leading)}</span>${renderLineDoc(restDoc, code, styles, marks)}`
      } else {
        inner = renderLineDoc(doc, code, styles, marks)
      }
    } else if (wrapLines && leading.length > 0) {
      inner = `<span class="wl-indent">${escapeHtml(leading)}</span>${renderSlice(code, styles, marks, start + leading.length, end, sorted)}`
    } else {
      inner = renderSlice(code, styles, marks, start, end, sorted)
    }

    if (!wrapLines) return inner
    const styleAttr = `style="--wl-lead:${leadingCols}ch;--wl-cont:${continuationCols}ch"`
    const wrapped = emphasized?.has(index) ? `<span class="code-emphasis">${inner}</span>` : inner
    return `<span class="wl-l" ${styleAttr}>${wrapped}</span>`
  })
}

function hasGroup(line: LineDoc): boolean {
  return line.nodes.some((node) => node.kind === 'group')
}
