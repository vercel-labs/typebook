import { selectionWords } from '../declaration-selection.ts'
import { parseSelector } from '@typebook/declaration-selection'
import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { escapeHtml } from '../html.ts'
import { parseSourceRegions } from './source-regions.ts'
/** Shared colors for numbered code and screenshot annotations. */
export const targetColors = ['#225ab5', '#7940ae', '#16794a', '#a8471d']

/** A named target, numbered within one excerpt. Its selector names contents or a marker pair. */
export interface CodeCallout {
  readonly key: string
  readonly selector: string
  readonly number: number
  readonly color: string
  references: number
}
export interface LocatedCallout {
  readonly target: CodeCallout
  readonly lines: readonly number[]
}
interface Registry {
  readonly excerpts: Set<string>
  readonly targets: Map<string, CodeCallout>
}
const registries = new WeakMap<object, Registry>()
function registry(env: object): Registry {
  let value = registries.get(env)
  if (!value) { value = { excerpts: new Set(), targets: new Map() }; registries.set(env, value) }
  return value
}
function validKey(key: string): boolean {
  const slash = key.indexOf('/')
  if (slash < 0 || !/^[a-zA-Z][\w.-]*$/.test(key.slice(0, slash))) return false
  const target = key.slice(slash + 1)
  return /^(?:region=)?[\w.-]+(?::markers)?$/.test(target) || parseSelector(target.replace(/^declaration=/, '')).ok
}

function referenceEnd(source: string, start: number): number {
  let depth = 1, quoted = false, escaped = false
  for (let at = start; at < source.length; at++) {
    const char = source[at]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === '[') depth++
    else if (char === ']' && --depth === 0) return at
  }
  return -1
}
const targetId = (target: CodeCallout) => `code-callout-${target.key}`
const referenceId = (target: CodeCallout, occurrence: number) => `code-callout-ref-${target.key}/${occurrence}`
const href = (id: string) => `#${encodeURIComponent(id)}`
const label = (target: CodeCallout) => `Callout ${target.number}: ${target.selector.replace(':markers', ' markers')}`

/** Captions have their own token stream; code callouts belong to the page's excerpts. */
export function rejectCaptionCallouts(md: MarkdownIt, body: string, caption: string): void {
  const tokens: Token[] = []
  const env = {}
  md.block.parse(body, md, env, tokens)
  for (const token of tokens) {
    if (token.type === 'source_import' && (token.meta.id || token.meta.callouts))
      throw new Error(`Code callouts are not supported in ${caption} captions`)
    if (token.type !== 'inline') continue
    const children: Token[] = []
    md.inline.parse(token.content, md, env, children)
    if (children.some((child) => child.type === 'code_callout_reference'))
      throw new Error(`Code callouts are not supported in ${caption} captions`)
  }
}

/** Register all excerpts before resolving prose, so an explanation may precede its code. */
export function codeCallouts(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'code_callout_reference', (state, silent) => {
    if (!state.src.startsWith(':callout[', state.pos)) return false
    const end = referenceEnd(state.src, state.pos + 9)
    if (end < 0) return false
    const key = state.src.slice(state.pos + 9, end)
    if (!validKey(key)) throw new Error(`Invalid code callout reference: ${key}`)
    if (!silent) state.push('code_callout_reference', '', 0).content = key
    state.pos = end + 1
    return true
  })
  md.core.ruler.after('inline', 'code_callouts', (state) => {
    const { excerpts, targets } = registry(state.env)
    for (const token of state.tokens) {
      if (token.type !== 'source_import') continue
      const { id, callouts } = token.meta as { id?: string; callouts?: string }
      if (!id && !callouts) continue
      if (!id || !callouts) throw new Error('Code callouts require both id= and callouts=')
      if (!/^[a-zA-Z][\w.-]*$/.test(id)) throw new Error(`Invalid code callout excerpt id: ${id}`)
      if (excerpts.has(id)) throw new Error(`Duplicate code callout excerpt id: ${id}`)
      excerpts.add(id)
      for (const [index, selector] of selectionWords(callouts, /,/).entries()) {
        const key = `${id}/${selector}`
        if (!validKey(key)) throw new Error(`Invalid code callout target: ${key}`)
        if (targets.has(key)) throw new Error(`Duplicate code callout target: ${key}`)
        targets.set(key, { key, selector, number: index + 1, color: targetColors[index % targetColors.length]!, references: 0 })
      }
    }
    const visit = (tokens: readonly Token[]) => {
      let linkDepth = 0
      for (const token of tokens) {
        if (token.type === 'link_open') linkDepth++
        if (token.type === 'link_close') linkDepth--
        if (token.type === 'code_callout_reference') {
          if (linkDepth) throw new Error('A code callout reference cannot be inside another link')
          const target = targets.get(token.content)
          if (!target) throw new Error(`Unknown code callout: ${token.content}`)
          token.meta = { target, occurrence: ++target.references }
        }
        if (token.children) visit(token.children)
      }
    }
    visit(state.tokens)
    // A leading callout labels the whole explanation. Give that paragraph a
    // hanging indent; references occurring later remain part of the sentence.
    for (let index = 0; index < state.tokens.length - 1; index++) {
      const opening = state.tokens[index]!
      const content = state.tokens[index + 1]!
      if (opening.type === 'paragraph_open' && content.type === 'inline' && content.children?.[0]?.type === 'code_callout_reference') {
        opening.attrJoin('class', 'code-callout-explanation')
      }
    }
  })
  md.renderer.rules.code_callout_reference = (tokens, index) => {
    const { target, occurrence } = tokens[index]!.meta as { target: CodeCallout; occurrence: number }
    return `<a class="code-callout-reference" id="${escapeHtml(referenceId(target, occurrence))}" href="${href(targetId(target))}" style="--annotation-color:${target.color}" aria-label="${escapeHtml(label(target))} — show in code"><span>${target.number}</span></a>`
  }
}

/** Map named source targets through the very same file lines used for inspection. */
export function locateCallouts(env: object, id: string, selectors: string, source: string, shown: readonly number[], file: string, declarationLines?: (selector: string) => readonly number[] | undefined): readonly LocatedCallout[] {
  let parsed: ReturnType<typeof parseSourceRegions> | undefined
  return selectionWords(selectors, /,/).map((selector) => {
    const target = registry(env).targets.get(`${id}/${selector}`)!
    const boundary = selector.endsWith(':markers')
    const name = boundary ? selector.slice(0, -8) : selector
    const selected = declarationLines?.(selector)
    const { regions, markers } = selected ? { regions: new Map(), markers: new Set<number>() } : (parsed ??= parseSourceRegions(source, file))
    const region = regions.get(name.replace(/^region=/, ''))
    if (!selected && !region) throw new Error(`${file}: missing callout region ${name}; available regions: ${[...regions.keys()].join(', ')}`)
    const sourceLines = selected ?? (boundary ? [region!.start - 1, region!.end]
      : Array.from({ length: region!.end - region!.start }, (_, index) => region!.start + index).filter((line) => !markers.has(line)))
    if (!sourceLines.length) throw new Error(`${file}: empty callout target ${selector}`)
    const lines = sourceLines.map((line) => shown.indexOf(line))
    if (lines.some((line) => line < 0)) throw new Error(`${file}: callout ${selector} must be visible inside the excerpt${boundary ? '; use markers to show region comments' : ''}`)
    return { target, lines }
  })
}

/** Mark each boundary or the start of each content run with the target's number. */
export function calloutLines(lines: readonly string[], callouts: readonly LocatedCallout[], source: string, emphasized?: ReadonlySet<number>): readonly string[] {
  const sourceLines = source.split(/\r?\n/)
  const starts = callouts.map(({ target, lines }) => ({ target, lines: target.selector.endsWith(':markers') ? lines : lines.filter((line, index) => index === 0 || lines[index - 1] !== line - 1) }))
  const columns = calloutColumns(callouts)
  return lines.map((markup, index) => {
    const covering = callouts.filter((entry) => entry.lines.includes(index)).sort((a, b) => a.lines.length - b.lines.length)
    const badges = starts.filter((entry) => entry.lines.includes(index)).map(({ target, lines }) => {
      const id = lines[0] === index ? targetId(target) : `${targetId(target)}/line-${index}`
      const attributes = `class="code-callout-badge" id="${escapeHtml(id)}" style="--annotation-color:${target.color}"`
      return target.references
        ? `<a ${attributes} href="${href(referenceId(target, 1))}" aria-label="${escapeHtml(label(target))} — return to explanation">${target.number}</a>`
        : `<span ${attributes} aria-label="${escapeHtml(label(target))}">${target.number}</span>`
    }).join('')
    const color = covering[0]?.target.color
    // Let the browser measure the original whitespace, including tabs, in the
    // code font. The badges end just before the first character without moving it.
    const indent = sourceLines[index]?.match(/^[\t ]*/)?.[0] ?? ''
    const gutter = badges ? `<span class="code-callout-gutter" data-uncopied><span class="code-callout-indent" aria-hidden="true">${indent}</span><span class="code-callout-badges">${badges}</span></span>` : ''
    return `<span class="code-callout-line${emphasized?.has(index) ? ' code-emphasis' : ''}${color ? ' code-callout-marked' : ''}" style="--callout-columns:${columns}${color ? `;--annotation-color:${color}` : ''}">${gutter}${markup}</span>`
  })
}

/** The summary of a folded block reserves the same badge gutter as its lines. */
export function calloutColumns(callouts: readonly LocatedCallout[]): number {
  const counts = new Map<number, number>()
  for (const { target, lines } of callouts)
    for (const [index, line] of lines.entries())
      if (target.selector.endsWith(':markers') || index === 0 || lines[index - 1] !== line - 1)
        counts.set(line, (counts.get(line) ?? 0) + 1)
  return Math.max(1, ...counts.values())
}
