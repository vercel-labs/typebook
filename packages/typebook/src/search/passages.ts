/** Prefer a complete paragraph containing the query evidence, then a complete sentence if it is long. */
export function matchingPassage(
  paragraphs: readonly string[],
  terms: readonly string[],
): string {
  const query = [...new Set(terms.map((term) => term.toLowerCase()))]
  function coverage(text: string): number {
    const normalized = text.toLowerCase()
    return query.filter((term) => normalized.includes(term)).length
  }
  function best(units: readonly string[]): string {
    let selected = units[0] ?? ''
    for (const unit of units) {
      if (coverage(unit) > coverage(selected)) selected = unit
    }
    return selected
  }
  const paragraph = best(paragraphs)
  if (paragraph.length <= 280) return paragraph
  const sentences = [
    ...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(paragraph),
  ].map(({ segment }) => segment.trim())
  return best(sentences)
}
