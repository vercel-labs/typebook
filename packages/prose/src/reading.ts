import { structuredString } from '@typebook/json/structured-string'

export type ProseSourceKind =
  | 'html'
  | 'javascript'
  | 'typescript'
  | 'css'
  | 'code'
  | 'terminal'
  | 'command'

export interface ProseSourceBlock {
  readonly kind: 'source'
  readonly text: string
  readonly label: string
  readonly sourceKind: ProseSourceKind
}

export interface ProseItem {
  readonly text: string
  readonly value: number | null
}

export type ProseBlock =
  | { readonly kind: 'paragraph' | 'literal'; readonly text: string }
  | {
      readonly kind: 'heading'
      readonly level: 4 | 5 | 6
      readonly text: string
    }
  | {
      readonly kind: 'list'
      readonly ordered: boolean
      readonly items: readonly ProseItem[]
    }
  | { readonly kind: 'json'; readonly text: string }
  | ProseSourceBlock

type ReadingBlock =
  | Exclude<ProseBlock, { kind: 'list' }>
  | { kind: 'list'; ordered: boolean; items: ProseItem[] }

function appendReadingBlocks(blocks: ReadingBlock[], text: string): void {
  for (const paragraph of text.split(/\r?\n[ \t]*\r?\n/)) {
    if (!paragraph.trim()) continue
    if (structuredString(paragraph) !== null) {
      blocks.push({ kind: 'json', text: paragraph })
      continue
    }
    const lines = paragraph.split(/\r?\n/)
    let prose: string[] = []
    const flush = () => {
      // A final line ending delimits the paragraph, just as a blank-line
      // separator does. Keep authored spaces and interior line breaks intact.
      while (prose.at(-1)?.trim() === '') prose.pop()
      if (prose.length)
        blocks.push({ kind: 'paragraph', text: prose.join('\n') })
      prose = []
    }
    for (const line of lines) {
      const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line)
      const item = /^(?:([-*+])|(\d+)\.)[ \t]+(.+)$/.exec(line)
      if (heading) {
        flush()
        let level: 4 | 5 | 6 = 4
        if (heading[1]!.length === 2) level = 5
        if (heading[1]!.length > 2) level = 6
        blocks.push({ kind: 'heading', level, text: heading[2]! })
      } else if (item) {
        flush()
        const ordered = item[2] !== undefined
        let value: number | null = null
        if (ordered) value = Number(item[2])
        const row = { text: item[3]!, value }
        const previous = blocks.at(-1)
        if (previous?.kind === 'list' && previous.ordered === ordered)
          previous.items.push(row)
        else blocks.push({ kind: 'list', ordered, items: [row] })
      } else {
        prose.push(line)
      }
    }
    flush()
  }
}

/** A conservative reading projection; unfamiliar syntax remains literal text. */
export function proseBlocks(text: string): readonly ProseBlock[] {
  if (text.length > 512_000) return [{ kind: 'literal', text }]
  const blocks: ReadingBlock[] = []
  const lines = text.split('\n')
  let start = 0
  for (let index = 0; index < lines.length; index++) {
    const opening = /^```([\w-]*)[ \t\r]*$/.exec(lines[index]!)
    if (!opening) continue
    let end = index + 1
    while (end < lines.length && !/^```[ \t\r]*$/.test(lines[end]!)) end++
    if (end === lines.length) break
    const before = lines.slice(start, index).join('\n')
    if (before.trim()) appendReadingBlocks(blocks, before.trimEnd())
    const language = opening[1]!.toLowerCase()
    let sourceKind: ProseSourceKind = 'code'
    if (['js', 'javascript', 'jsx'].includes(language))
      sourceKind = 'javascript'
    if (['ts', 'typescript', 'tsx'].includes(language))
      sourceKind = 'typescript'
    if (language === 'html') sourceKind = 'html'
    if (language === 'css') sourceKind = 'css'
    let source = ''
    if (end > index + 1) source = lines.slice(index + 1, end).join('\n') + '\n'
    if (language === 'json' && structuredString(source) !== null)
      blocks.push({ kind: 'json', text: source })
    else
      blocks.push({
        kind: 'source',
        text: source,
        label: language || 'Code',
        sourceKind,
      })
    index = end
    start = end + 1
  }
  const tail = lines.slice(start).join('\n')
  if (tail || !blocks.length) appendReadingBlocks(blocks, tail)
  return blocks
}
