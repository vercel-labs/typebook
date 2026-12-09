/** The selected name's range in the source text the reader was looking at. */
export interface SourceOccurrence {
  readonly text: string
  readonly start: number
  readonly end: number
}

/**
 * Carry a name through an edit outside it. The common prefix and suffix bound
 * the changed interval. When they overlap, the edit could belong anywhere in
 * that overlap, so only occurrences wholly outside it have a known successor.
 * Edits touching the name or surrounding it on both sides close the inspection.
 */
export function mapOccurrence(before: SourceOccurrence, text: string): SourceOccurrence | undefined {
  if (before.text === text) return before
  const limit = Math.min(before.text.length, text.length)
  let prefix = 0
  while (prefix < limit && before.text[prefix] === text[prefix]) prefix++
  let suffix = 0
  while (suffix < limit && before.text[before.text.length - suffix - 1] === text[text.length - suffix - 1]) suffix++
  // Repeated text can put the edit anywhere in the overlap in either version.
  // Only the prefix and suffix outside every possible edit retain an identity.
  const retainedPrefix = Math.min(prefix, limit - suffix)
  const retainedSuffix = Math.min(suffix, limit - prefix)
  if (before.end <= retainedPrefix) return { ...before, text }
  if (before.start < before.text.length - retainedSuffix) return undefined
  const shift = text.length - before.text.length
  return { text, start: before.start + shift, end: before.end + shift }
}

/** Source text without the line-number links, callout badges, or open inspectors. */
function sourceFrame(code: Element): { text: string; names: Map<HTMLElement, { start: number; end: number }> } {
  let text = ''
  const names = new Map<HTMLElement, { start: number; end: number }>()
  function visit(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? ''
      return
    }
    if (!(node instanceof HTMLElement) || node.matches('.line-number, [data-uncopied], harness-type-inspector')) return
    const start = text.length
    for (const child of node.childNodes) visit(child)
    if (node.matches('.inspectable[data-at]')) names.set(node, { start, end: text.length })
  }
  visit(code)
  return { text, names }
}

/** Captured only when an open inspection needs to survive navigation or replacement. */
export function sourceOccurrence(trigger: HTMLElement): SourceOccurrence | undefined {
  const code = trigger.closest('pre code')
  if (!code) return undefined
  const { text, names } = sourceFrame(code)
  const range = names.get(trigger)
  return range && { text, ...range }
}

/** Find the uniquely retained occurrence in a Files page or a guide's source excerpt. */
export function retainedOccurrence(file: string, before: SourceOccurrence): HTMLElement | undefined {
  const matches: HTMLElement[] = []
  for (const frame of document.querySelectorAll<HTMLElement>('[data-inspection-file]')) {
    if (frame.dataset.inspectionFile !== file) continue
    for (const code of frame.querySelectorAll('pre code')) {
      const { text, names } = sourceFrame(code)
      const mapped = mapOccurrence(before, text)
      if (!mapped) continue
      for (const [name, range] of names) {
        if (range.start === mapped.start && range.end === mapped.end) matches.push(name)
      }
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}
