import type { SearchResult } from '../../search/catalog.ts'

/** Names need a description; prose-only matches need the passage that found them. */
export function supportingText(result: SearchResult): string {
  if (result.primary.kind === 'guide' && result.record.kind === 'symbol')
    return result.excerpt
  const nameMatch = result.evidence.some((evidence) => evidence.kind !== 'text')
  if (nameMatch && result.record.summary) return result.record.summary
  return result.excerpt
}

export function matchReason(result: SearchResult): string {
  const correction = result.evidence.find(
    (item) => item.kind === 'corrected-owner',
  )
  if (correction?.kind === 'corrected-owner')
    return `Suggested owner: ${correction.owner}`
  const strong = result.evidence.some((item) =>
    ['exact', 'prefix', 'initials', 'title', 'text'].includes(item.kind),
  )
  if (strong) return ''
  if (result.evidence.some((item) => item.kind === 'spelling'))
    return 'Similar spelling'
  if (
    result.evidence.some(
      (item) => item.kind === 'subsequence' && item.score < 0.5,
    )
  )
    return 'Partial name match'
  return ''
}

export function nameRefinement(
  result: SearchResult | null,
  query: string,
): string | null {
  if (
    !result ||
    result.record.kind !== 'symbol' ||
    /[\s./\\]/.test(query.trim())
  )
    return null
  if (result.record.name.toLowerCase() === query.trim().toLowerCase())
    return null
  if (
    result.evidence.some(
      (item) => !['subsequence', 'spelling'].includes(item.kind),
    )
  )
    return null
  if (!result.evidence.length) return null
  return result.record.name
}
