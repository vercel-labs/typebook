import type { HighlighterCore } from 'shiki/core'
import { escapeHtml } from './html.ts'
import { sourceLines } from './source-lines.ts'

/** A link over a range of highlighted text, in UTF-16 offsets of that text. */
export interface TextLink {
  readonly start: number
  readonly end: number
  readonly href: string
  readonly label?: string
}

/**
 * A name a reader can inspect: a focusable token carrying the offset of the
 * name in its source file, which is where the compiler is asked about it.
 */
export interface NameMark {
  readonly start: number
  readonly end: number
  readonly at: number
}

type Mark = TextLink | NameMark

export const supportedLanguages = [
  'typescript',
  'tsx',
  'javascript',
  'json',
  'jsonc',
  'shellscript',
  'markdown',
  'yaml',
  'css',
  'html',
  'diff',
] as const

const aliases: Readonly<Record<string, (typeof supportedLanguages)[number]>> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  sh: 'shellscript',
  bash: 'shellscript',
  shell: 'shellscript',
  console: 'shellscript',
  md: 'markdown',
  yml: 'yaml',
}

/** The highlighting of an authored file, for the parts of a fragment copied from it. */
export interface HighlightContext {
  readonly text: string
  readonly language: string | undefined
}

/** One color per character, as the `style` attribute of its token; empty where the grammar assigns none. */
type Styles = readonly string[]

/**
 * The same TextMate grammars and GitHub themes as the original reader. Each
 * highlighted text is remembered by its content, so unchanged code is never
 * tokenized again after an edit elsewhere.
 */
export class CodeHighlighterBase {
  readonly work = { highlighted: 0, reused: 0 }
  readonly #highlighter: HighlighterCore
  readonly #loaded: ReadonlySet<string>
  readonly #lines = new Map<string, readonly string[]>()
  readonly #styles = new Map<string, Styles>()

  protected constructor(highlighter: HighlighterCore) {
    this.#highlighter = highlighter
    this.#loaded = new Set(highlighter.getLoadedLanguages())
  }

  static fromHighlighter(highlighter: HighlighterCore): CodeHighlighterBase {
    return new CodeHighlighterBase(highlighter)
  }

  static language(name: string | undefined): string | undefined {
    if (!name) return undefined
    const lower = name.toLowerCase()
    if (lower === 'tree' || (supportedLanguages as readonly string[]).includes(lower)) return lower
    return aliases[lower]
  }

  /** Highlighted lines of markup, with links laid over their ranges. */
  lines(code: string, language: string | undefined, links: readonly Mark[] = []): readonly string[] {
    const lang = CodeHighlighterBase.language(language)
    const key = `${lang ?? 'text'}\0${JSON.stringify(links)}\0${code}`
    const remembered = this.#lines.get(key)
    if (remembered) {
      this.work.reused++
      return remembered
    }
    this.work.highlighted++
    const result = render(code, lang && this.#loaded.has(lang) ? this.#stylesOf(code, lang) : undefined, links)
    this.#lines.set(key, result)
    return result
  }

  html(code: string, language: string | undefined, links: readonly TextLink[] = []): string {
    return this.lines(code, language, links).join('\n')
  }

  /** Per-character dual-theme `--shiki-light`/`--shiki-dark` styles for `code`, cached by language and content. */
  stylesOf(code: string, language: string | undefined): Styles | undefined {
    const lang = CodeHighlighterBase.language(language)
    if (!lang || !this.#loaded.has(lang)) return undefined
    const key = `${lang}\0${code}`
    const had = this.#styles.has(key)
    const result = this.#stylesOf(code, lang)
    if (had) this.work.reused++
    else this.work.highlighted++
    return result
  }

  /** Per-character styles for a fragment highlighted in context, copying colors from matching authored spans. */
  fragmentStyles(
    code: string,
    language: string,
    origins: readonly { readonly start: number; readonly end: number; readonly offset: number; readonly context: HighlightContext }[],
  ): Styles | undefined {
    const lang = CodeHighlighterBase.language(language)
    if (!lang || !this.#loaded.has(lang)) return undefined
    this.work.highlighted++
    const styles = [...this.#stylesOf(code, lang)]
    for (const origin of origins) {
      const contextLang = CodeHighlighterBase.language(origin.context.language)
      const length = origin.end - origin.start
      if (!contextLang || !this.#loaded.has(contextLang)) continue
      if (origin.context.text.slice(origin.offset, origin.offset + length) !== code.slice(origin.start, origin.end)) continue
      const context = this.#stylesOf(origin.context.text, contextLang)
      for (let index = 0; index < length; index++) styles[origin.start + index] = context[origin.offset + index] ?? ''
    }
    return styles
  }

  /**
   * A fragment highlighted in context. Characters copied from an authored file
   * take the color they have there, so an excerpt such as `skillsDirectory?: string`
   * reads as the property it is rather than as a statement of its own. A copied
   * span is used only when the file still holds exactly those characters at that
   * offset; joining punctuation and compiler text are highlighted as written.
   */
  fragment(
    code: string,
    language: string,
    links: readonly TextLink[],
    origins: readonly { readonly start: number; readonly end: number; readonly offset: number; readonly context: HighlightContext }[],
  ): string {
    return render(code, this.fragmentStyles(code, language, origins), links).join('\n')
  }

  #stylesOf(code: string, lang: string): Styles {
    const key = `${lang}\0${code}`
    const remembered = this.#styles.get(key)
    if (remembered) return remembered
    const lines = sourceLines(code)
    // Shiki sees the same line boundaries as the displayed source. Styles are
    // copied back to original offsets so links and contextual fragments keep
    // referring to the caller's text, including CRLF's two code units.
    const normalized = lines.map(({ start, end }) => code.slice(start, end)).join('\n')
    const tokens = this.#highlighter.codeToTokensWithThemes(normalized, {
      lang,
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const styles: string[] = Array(code.length).fill('')
    for (const [index, line] of lines.entries()) {
      let at = line.start
      for (const token of tokens[index] ?? []) {
        const light = token.variants.light?.color
        const dark = token.variants.dark?.color
        const style = light && dark ? `--shiki-light:${light};--shiki-dark:${dark}` : ''
        for (let character = 0; character < token.content.length && at < line.end; character++) styles[at++] = style
      }
    }
    this.#styles.set(key, styles)
    return styles
  }
}

/** Renders a UTF-16 slice `[sliceStart, sliceEnd)` of `code` with precomputed Shiki styles and mark overlays. */
export function renderSlice(
  code: string,
  styles: Styles | undefined,
  links: readonly Mark[],
  sliceStart: number,
  sliceEnd: number,
  sorted: readonly Mark[] = [...links].sort((a, b) => a.start - b.start),
): string {
  if (sliceStart >= sliceEnd) return ''
  let markup = ''
  let cursor = sliceStart
  while (cursor < sliceEnd) {
    const style = styles?.[cursor] ?? ''
    let runEnd = cursor + 1
    while (runEnd < sliceEnd && (styles?.[runEnd] ?? '') === style) runEnd++
    const text = code.slice(cursor, runEnd)
    markup += splitByLinks(text, cursor, sorted, (part) =>
      style ? `<span style="${style}">${escapeCode(part)}</span>` : escapeCode(part),
    )
    cursor = runEnd
  }
  return wrapLinks(markup)
}

/** Lines of markup: runs of one color become spans, and links open and close over them. */
function render(code: string, styles: Styles | undefined, links: readonly Mark[]): readonly string[] {
  const sorted = [...links].sort((a, b) => a.start - b.start)
  return sourceLines(code).map(({ start, end }) => renderSlice(code, styles, links, start, end, sorted))
}

const linkStart = '\u0001'
const linkEnd = '\u0002'

/** Text as markup, with the characters that mark links written as references so source text can never be read as a mark. */
function escapeCode(text: string): string {
  return escapeHtml(text).replace(/[\u0001\u0002]/g, (character) => `&#${character.charCodeAt(0)};`)
}

/**
 * Splits a token at link boundaries and marks where links open and close. Links
 * are applied after the line is assembled so that one link can span tokens.
 */
function splitByLinks(
  text: string,
  offset: number,
  links: readonly Mark[],
  render: (text: string) => string,
): string {
  let markup = ''
  let position = 0
  const end = offset + text.length
  const boundaries = new Set<number>()
  for (const link of links) {
    if (link.end <= offset || link.start >= end) continue
    if (link.start > offset) boundaries.add(link.start - offset)
    if (link.end < end) boundaries.add(link.end - offset)
  }
  for (const boundary of [...boundaries].sort((a, b) => a - b)) {
    markup += piece(text.slice(position, boundary), offset + position, links, render)
    position = boundary
  }
  markup += piece(text.slice(position), offset + position, links, render)
  return markup
}

function piece(text: string, start: number, links: readonly Mark[], render: (text: string) => string): string {
  if (!text) return ''
  const link = links.find((candidate) => candidate.start <= start && start < candidate.end)
  if (!link) return render(text)
  const opens = link.start === start
  const closes = link.end === start + text.length
  let markup = render(text)
  const opening = 'at' in link ? { at: link.at } : { href: link.href, label: link.label ?? null }
  if (opens) markup = `${linkStart}${JSON.stringify(opening)}${linkEnd}${markup}`
  if (closes) markup += `${linkStart}${'at' in link ? '/name' : '/a'}${linkEnd}`
  return markup
}

function wrapLinks(line: string): string {
  return line.replace(new RegExp(`${linkStart}([^${linkEnd}]*)${linkEnd}`, 'g'), (_match, body: string) => {
    if (body === '/a') return '</a>'
    if (body === '/name') return '</span>'
    const opening = JSON.parse(body) as { at: number } | { href: string; label: string | null }
    if ('at' in opening) return `<span class="inspectable" tabindex="0" role="button" data-at="${opening.at}">`
    const name = opening.label ? ` aria-label="${escapeHtml(opening.label)}"` : ''
    return `<a href="${escapeHtml(opening.href)}"${name}>`
  })
}
