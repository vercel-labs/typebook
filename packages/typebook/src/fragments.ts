import type { CodeHighlighterBase, HighlightContext, TextLink } from './highlight-core.ts'

/** Where links on one page lead. */
export interface FragmentContext {
  readonly page: string
  readonly href: (target: LinkTarget) => string | undefined
}

/**
 * Highlighted fragment markup, read in the authored declarations it was copied
 * from (`contexts`, from the fragment's model), with links to where their
 * targets live.
 */
export function fragmentMarkup(
  highlighter: CodeHighlighterBase,
  fragment: Fragment,
  context: FragmentContext,
  contexts: readonly HighlightContext[],
): string {
  const links: TextLink[] = fragment.links.flatMap((link) => {
    const href = context.href(link.target)
    return href ? [{ start: link.start, end: link.end, href }] : []
  })
  const origins = fragment.origins.flatMap((origin) => {
    const source = contexts[origin.context]
    return source ? [{ start: origin.start, end: origin.end, offset: origin.offset, context: source }] : []
  })
  return highlighter.fragment(fragment.text, 'typescript', links, origins)
}

/**
 * A fragment is text the reader sees in a definition, with what it links to and
 * where its characters were copied from. Links name declarations rather than
 * URLs, so a fragment stays valid when a declaration's home moves; the page that
 * shows it decides the address. Origins let highlighting read each copied
 * character in its authored context, the declaration it was written in, instead
 * of re-guessing the syntax of a shortened excerpt. Origins are relative to that
 * declaration, so moving it within its file changes nothing.
 */
export interface Fragment {
  readonly text: string
  readonly links: readonly FragmentLink[]
  readonly origins: readonly SourceSpan[]
}

export type LinkTarget =
  /** A documented declaration, by canonical qualified name; with `member`, that member of it, by its anchor (`MemberModel.anchor`). */
  | { readonly kind: 'declaration'; readonly name: string; readonly member?: string }
  /** An element on the same page, such as a type parameter's description. */
  | { readonly kind: 'anchor'; readonly id: string }

export interface FragmentLink {
  readonly start: number
  readonly end: number
  readonly target: LinkTarget
}

/** Characters `[start, end)` of the fragment are the text of authored context `context`, at `offset`. */
export interface SourceSpan {
  readonly start: number
  readonly end: number
  /** Index into the contexts of the model that holds the fragment. */
  readonly context: number
  readonly offset: number
}

export function plainFragment(text: string): Fragment {
  return { text, links: [], origins: [] }
}

/** Builds a fragment from authored excerpts and the punctuation that joins them. */
export class FragmentBuilder {
  #text = ''
  #links: FragmentLink[] = []
  #origins: SourceSpan[] = []

  get length(): number {
    return this.#text.length
  }

  get current(): string {
    return this.#text
  }

  text(text: string): void {
    this.#text += text
  }

  /** One character copied from a context at `offset`, joined to the previous copy when contiguous. */
  copy(character: string, context: number, offset: number): void {
    const start = this.#text.length
    this.#text += character
    const last = this.#origins.at(-1)
    if (last && last.context === context && last.end === start && last.offset + (last.end - last.start) === offset)
      this.#origins[this.#origins.length - 1] = { ...last, end: start + character.length }
    else this.#origins.push({ start, end: start + character.length, context, offset })
  }

  link(start: number, end: number, target: LinkTarget): void {
    this.#links.push({ start, end, target })
  }

  fragment(fragment: Fragment): void {
    const shift = this.#text.length
    this.#text += fragment.text
    for (const link of fragment.links) this.#links.push({ ...link, start: link.start + shift, end: link.end + shift })
    for (const origin of fragment.origins)
      this.#origins.push({ ...origin, start: origin.start + shift, end: origin.end + shift })
  }

  build(): Fragment {
    return { text: this.#text, links: this.#links, origins: this.#origins }
  }
}

interface Range {
  readonly start: number
  readonly end: number
}

/**
 * The fragment without the given ranges. Links and origins keep pointing at the
 * same characters; an origin that a removal splits becomes two.
 */
export function deleteRanges(fragment: Fragment, ranges: readonly Range[]): Fragment {
  const removed = [...ranges].filter((range) => range.end > range.start).sort((a, b) => a.start - b.start)
  if (!removed.length) return fragment
  const position = (index: number) => {
    let shift = 0
    for (const range of removed) {
      if (range.end <= index) shift += range.end - range.start
      else if (range.start < index) shift += index - range.start
    }
    return index - shift
  }
  let text = ''
  let cursor = 0
  for (const range of removed) {
    text += fragment.text.slice(cursor, Math.max(cursor, range.start))
    cursor = Math.max(cursor, range.end)
  }
  text += fragment.text.slice(cursor)
  const kept = (start: number, end: number): Range[] => {
    const pieces: Range[] = []
    let from = start
    for (const range of removed) {
      if (range.end <= from || range.start >= end) continue
      if (range.start > from) pieces.push({ start: from, end: range.start })
      from = Math.max(from, range.end)
    }
    if (from < end) pieces.push({ start: from, end })
    return pieces
  }
  return {
    text,
    links: fragment.links.flatMap((link) => {
      const start = position(link.start)
      const end = position(link.end)
      return end > start ? [{ ...link, start, end }] : []
    }),
    origins: fragment.origins.flatMap((origin) =>
      kept(origin.start, origin.end).map((piece) => ({
        context: origin.context,
        start: position(piece.start),
        end: position(piece.end),
        offset: origin.offset + (piece.start - origin.start),
      })),
    ),
  }
}

/** Replaces `[start, end)`; what the replaced range linked and copied goes with it. */
export function replaceRange(fragment: Fragment, start: number, end: number, replacement: Fragment): Fragment {
  const before = deleteRanges(fragment, [{ start, end: fragment.text.length }])
  const after = deleteRanges(fragment, [{ start: 0, end }])
  const builder = new FragmentBuilder()
  builder.fragment(before)
  builder.fragment(replacement)
  builder.fragment(after)
  return builder.build()
}
