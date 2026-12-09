/** The first block the reader can see, named relative to the nearest identified block before it. */
export interface ReadingAnchor {
  readonly id: string | undefined
  readonly offset: number
  readonly top: number
}

const blocks = 'h1, h2, h3, h4, h5, h6, p, li, pre, figure, table, blockquote, section, [id]'

export function readingAnchor(main: HTMLElement): ReadingAnchor | undefined {
  const header = document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0
  const list = [...main.querySelectorAll<HTMLElement>(blocks)]
  const index = list.findIndex((element) => element.getBoundingClientRect().bottom > header + 1)
  if (index < 0) return undefined
  let base = index
  while (base >= 0 && !list[base]!.id) base--
  return {
    id: base >= 0 ? list[base]!.id : undefined,
    offset: index - base,
    top: list[index]!.getBoundingClientRect().top,
  }
}

/** Scrolls so the same block sits where it was; a missing block falls back to its identified neighbor. */
export function restoreReadingAnchor(main: HTMLElement, anchor: ReadingAnchor | undefined): void {
  if (!anchor) return
  const list = [...main.querySelectorAll<HTMLElement>(blocks)]
  let base = -1
  if (anchor.id !== undefined) {
    base = list.findIndex((element) => element.id === anchor.id)
    if (base < 0) return
  }
  const target = list[Math.min(base + anchor.offset, list.length - 1)]
  if (!target) return
  scrollBy({ top: target.getBoundingClientRect().top - anchor.top, behavior: 'instant' })
}
