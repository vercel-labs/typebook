import type { SearchResult } from '../../search/catalog.ts'

export interface MatchSegment {
  readonly text: string
  readonly matched: boolean
}

/** Project retrieval evidence onto a visible label without running another matcher. */
export function matchSegments(
  result: SearchResult,
  label: string,
  query: string,
): readonly MatchSegment[] {
  const positions = new Set<number>()
  const record = result.record
  let target = ''
  if (record.kind === 'symbol') target = record.qualifiedName
  if (record.kind === 'file') target = record.path
  let offset = -1
  if (label === target) offset = 0
  else if (record.kind === 'symbol' && label === record.name)
    offset = target.length - record.name.length
  else if (record.kind === 'symbol' && label === record.owner) offset = 0
  else if (record.kind === 'file' && label === record.title)
    offset = target.length - label.length
  else if (
    record.kind === 'file' &&
    label === record.path.slice(0, record.path.lastIndexOf('/'))
  )
    offset = 0

  for (const evidence of result.evidence) {
    if (evidence.kind === 'title' && evidence.label === label) {
      for (const term of evidence.terms) markOccurrences(label, term, positions)
    }
    if (offset < 0) continue
    const targetPositions = new Set<number>()
    if (evidence.kind === 'exact' || evidence.kind === 'prefix') {
      for (const term of query.trim().replaceAll('\\', '/').split(/\s+/))
        markOccurrences(target, term, targetPositions)
    }
    if (evidence.kind === 'subsequence' && record.kind === 'symbol') {
      const nameOffset = target.length - record.name.length
      for (const position of evidence.positions)
        targetPositions.add(nameOffset + position)
    }
    for (const position of targetPositions) {
      const local = position - offset
      if (local >= 0 && local < label.length) positions.add(local)
    }
  }

  return segmentsFor(label, positions)
}

function segmentsFor(
  label: string,
  positions: ReadonlySet<number>,
): readonly MatchSegment[] {
  const segments: MatchSegment[] = []
  let start = 0
  for (let index = 1; index <= label.length; index++) {
    if (index < label.length && positions.has(index) === positions.has(start))
      continue
    segments.push({
      text: label.slice(start, index),
      matched: positions.has(start),
    })
    start = index
  }
  return segments
}

function markOccurrences(
  text: string,
  term: string,
  positions: Set<number>,
): void {
  if (!term) return
  const normalized = text.toLowerCase()
  const needle = term.toLowerCase()
  let start = normalized.indexOf(needle)
  while (start >= 0) {
    for (let index = start; index < start + term.length; index++)
      positions.add(index)
    start = normalized.indexOf(needle, start + term.length)
  }
}

/** Highlight only prose terms reported by retrieval, preserving the original text. */
export function passageSegments(
  result: SearchResult,
  text: string,
): readonly MatchSegment[] {
  const terms = new Set(
    result.evidence.flatMap((evidence) => {
      if (evidence.kind === 'text')
        return evidence.terms.map((term) => term.toLowerCase())
      return []
    }),
  )
  const positions = new Set<number>()
  for (const match of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
    if (!terms.has(match[0].toLowerCase())) continue
    for (
      let index = match.index;
      index < match.index + match[0].length;
      index++
    )
      positions.add(index)
  }
  return segmentsFor(text, positions)
}
