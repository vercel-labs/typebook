import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'

type Node = DefaultTreeAdapterMap['node']

export interface GuideSection {
  readonly level: number
  readonly anchor: string
  readonly title: string
  readonly paragraphs: readonly string[]
}

const omitted = new Set([
  'pre',
  'script',
  'style',
  'template',
  'svg',
  'nav',
  'button',
])

function omitsProse(node: Node): boolean {
  if (omitted.has(node.nodeName)) return true
  if (!('attrs' in node)) return false
  const classes = node.attrs.find(({ name }) => name === 'class')?.value.split(/\s+/) ?? []
  // Example code, and a callout's kind label, are not prose to search.
  return (node.nodeName === 'figure' && classes.includes('code-example')) || classes.includes('alert-title')
}

/** Read authored prose in order, keeping headings and paragraphs separate from examples. */
export function guideContent(html: string): readonly GuideSection[] {
  const sections: {
    level: number
    anchor: string
    title: string
    paragraphs: string[]
  }[] = [{ level: 0, anchor: '', title: '', paragraphs: [] }]
  function text(node: Node): string {
    if (omitsProse(node)) return ''
    if (node.nodeName === '#text')
      return (node as DefaultTreeAdapterMap['textNode']).value
    if ('childNodes' in node) return node.childNodes.map(text).join('')
    return ''
  }
  function visit(node: Node): void {
    if (omitsProse(node)) return
    if (/^h[1-6]$/.test(node.nodeName) && 'attrs' in node) {
      const anchor = node.attrs.find(({ name }) => name === 'id')?.value
      if (anchor)
        sections.push({
          level: Number(node.nodeName.slice(1)),
          anchor,
          title: text(node).trim(),
          paragraphs: [],
        })
      return
    }
    if (node.nodeName === 'table') {
      const rows: string[][] = []
      let headers: string[] = []
      function row(current: Node) {
        if (current.nodeName === 'tr' && 'childNodes' in current) {
          const cells = current.childNodes.filter((child) =>
            ['td', 'th'].includes(child.nodeName),
          )
          const values = cells.map((cell) =>
            text(cell).replace(/\s+/g, ' ').trim(),
          )
          if (
            !rows.length &&
            !headers.length &&
            cells.every((cell) => cell.nodeName === 'th')
          )
            headers = values
          else rows.push(values)
          return
        }
        if ('childNodes' in current) current.childNodes.forEach(row)
      }
      row(node)
      for (const cells of rows) {
        const paragraph = cells
          .map((value, index) => {
            if (!value) return null
            if (headers[index]) return `${headers[index]}: ${value}`
            return value
          })
          .filter(Boolean)
          .join('; ')
        if (paragraph) sections.at(-1)!.paragraphs.push(paragraph)
      }
      return
    }
    if (['p', 'li', 'figcaption'].includes(node.nodeName)) {
      const paragraph = text(node).replace(/\s+/g, ' ').trim()
      if (paragraph) sections.at(-1)!.paragraphs.push(paragraph)
      return
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parseFragment(html))
  return sections
}
