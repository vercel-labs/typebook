import MiniSearch from 'minisearch'
import type {
  DocumentationDestination,
  MatchEvidence,
  SearchCatalog,
  SearchRecord,
  SearchResult,
  SearchResultRecord,
} from './catalog.ts'
import { SymbolMatcher, type Candidate } from './matching.ts'
import { GuideTitles } from './guide-titles.ts'
import { words } from './terms.ts'
import { documentationDestinations } from './model/related-documentation.ts'
import { DocumentationRelationships } from './model/relationships.ts'
import { matchingPassage } from './passages.ts'

export interface DocumentationSearch {
  search(query: string): readonly SearchResult[]
}

export function createDocumentationSearch(
  catalog: SearchCatalog,
): DocumentationSearch {
  return new CatalogSearch(catalog)
}

class CatalogSearch implements DocumentationSearch {
  readonly #records: ReadonlyMap<string, SearchRecord>
  readonly #relationships: DocumentationRelationships
  readonly #symbols: SymbolMatcher
  readonly #titles: GuideTitles
  readonly #prose: MiniSearch

  constructor(catalog: SearchCatalog) {
    this.#records = new Map(
      catalog.records.map((record) => [record.id, record]),
    )
    this.#relationships = new DocumentationRelationships(catalog.records)
    this.#symbols = new SymbolMatcher(catalog.records)
    this.#titles = new GuideTitles(catalog.records)
    this.#prose = new MiniSearch({
      fields: ['title', 'summary', 'text', 'qualifiedName'],
      tokenize: words,
      searchOptions: {
        boost: { title: 4, qualifiedName: 4, summary: 2 },
        combineWith: 'AND',
      },
    })
    this.#prose.addAll([...catalog.records])
  }

  search(input: string): readonly SearchResult[] {
    const query = input.trim()
    if (!query) return []
    const identifiers = identifierQueries(query, this.#symbols)
    const candidates = identifiers.flatMap((identifier) =>
      this.#symbols.search(identifier),
    )
    // A qualified lookup never drops the owner through prose matching.
    const scopedLookup =
      identifiers.length === 1 &&
      identifiers[0] === query &&
      /[.\\/]/.test(query)
    if (!scopedLookup) {
      candidates.push(...this.#titles.search(query))
      const symbolIntent = identifiers.length > 0
      for (const match of this.#prose.search(query, {
        prefix: (_term, index, terms) => index === terms.length - 1,
        fuzzy: (term) => {
          if (term.length >= 6) return 1
          return false
        },
      })) {
        const record = this.#records.get(String(match.id))
        if (!record) continue
        let tier = 2
        if (symbolIntent) tier = 6
        candidates.push({
          record,
          evidence: [{ kind: 'text', terms: match.terms }],
          tier,
          score: match.score,
        })
      }
    }
    const merged = mergeCandidates(candidates)
    const results = merged.map((candidate) =>
      this.#result(candidate, identifiers),
    )
    return collapseGuides(results, identifiers.length === 0)
  }

  #result(candidate: Candidate, identifiers: readonly string[]): SearchResult {
    const { record, evidence } = candidate
    let primary = record.destination
    let primaryWithin: DocumentationDestination | null = null
    if (record.kind === 'guide') primaryWithin = record.within
    const reference = this.#relationships.reference(record.id)
    let description: string | null = null
    if (record.kind === 'symbol') {
      const guides = this.#relationships.guidesFor(record)
      const exactName = identifiers.some(
        (identifier) => identifier.toLowerCase() === record.name.toLowerCase(),
      )
      const dedicatedGuide = guides[0]
      if (exactName && dedicatedGuide) {
        primary = dedicatedGuide.destination
        primaryWithin = dedicatedGuide.within
        description = dedicatedGuide.summary
      }
    }
    const related = uniqueDestinations(
      documentationDestinations(reference),
    ).filter((destination) => destination.url !== primary.url)
    const terms = evidence.flatMap((match) => {
      if (match.kind === 'text') return match.terms
      return []
    })
    let passageTerms = terms
    if (evidence.some((match) => match.kind === 'title')) passageTerms = []
    return {
      reference,
      record: resultRecord(record),
      evidence,
      primary,
      primaryWithin,
      related,
      excerpt: description ?? excerpt(record, passageTerms),
    }
  }
}

function resultRecord(record: SearchRecord): SearchResultRecord {
  const summary = {
    id: record.id,
    title: record.title,
    summary: record.summary,
    destination: record.destination,
  }
  if (record.kind === 'symbol') {
    return {
      ...summary,
      kind: record.kind,
      name: record.name,
      qualifiedName: record.qualifiedName,
      owner: record.owner,
      ...(record.static ? { static: true as const } : {}),
    }
  }
  if (record.kind === 'file')
    return { ...summary, kind: record.kind, path: record.path }
  return { ...summary, kind: record.kind }
}

function identifierQueries(
  query: string,
  symbols: SymbolMatcher,
): readonly string[] {
  if (!/\s/.test(query)) return [query]
  return query.split(/\s+/).filter((term) => {
    if (/[a-z][A-Z]|[.\\/]/.test(term)) return true
    return symbols
      .search(term)
      .some(
        (candidate) =>
          candidate.record.kind === 'symbol' &&
          /[a-z][A-Z]/.test(candidate.record.name) &&
          candidate.evidence.some((match) => match.kind === 'exact'),
      )
  })
}

function mergeCandidates(
  candidates: readonly Candidate[],
): readonly Candidate[] {
  const merged = new Map<string, Candidate>()
  for (const candidate of candidates) {
    const previous = merged.get(candidate.record.id)
    if (!previous) {
      merged.set(candidate.record.id, candidate)
      continue
    }
    let best = previous
    if (compareCandidates(previous, candidate) > 0) best = candidate
    merged.set(candidate.record.id, {
      ...best,
      evidence: uniqueEvidence([...previous.evidence, ...candidate.evidence]),
    })
  }
  return [...merged.values()].sort(compareCandidates)
}

function compareCandidates(left: Candidate, right: Candidate): number {
  return (
    left.tier - right.tier ||
    right.score - left.score ||
    left.record.title.length - right.record.title.length ||
    left.record.id.localeCompare(right.record.id)
  )
}

function uniqueDestinations(
  destinations: readonly DocumentationDestination[],
): readonly DocumentationDestination[] {
  return [
    ...new Map(
      destinations.map((destination) => [destination.url, destination]),
    ).values(),
  ]
}

function uniqueEvidence(
  evidence: readonly MatchEvidence[],
): readonly MatchEvidence[] {
  return [
    ...new Map(
      evidence.map((match) => [JSON.stringify(match), match]),
    ).values(),
  ]
}

function collapseGuides(
  results: readonly SearchResult[],
  preferExplanation: boolean,
): readonly SearchResult[] {
  const grouped = new Set<string>()
  const ranked = results.map((result, rank) => ({ result, rank }))
  const guides = new Map(
    ranked
      .filter(({ result }) => result.record.kind === 'guide')
      .map((entry) => [entry.result.primary.url, entry]),
  )
  const composed = ranked.map(({ result, rank }) => {
    if (result.record.kind !== 'symbol') return { result, rank }
    const evidence = [...result.evidence]
    let text = result.excerpt
    let primary = result.primary
    let primaryWithin = result.primaryWithin
    let explanationRank = Infinity
    const destinations = [result.primary, ...result.related]
    for (const destination of [result.primary, ...result.related]) {
      if (destination.kind !== 'guide') continue
      const guide = guides.get(destination.url)
      if (!guide || grouped.has(destination.url)) continue
      grouped.add(destination.url)
      evidence.push(...guide.result.evidence)
      if (
        guide.rank < rank ||
        (preferExplanation && guide.rank < explanationRank)
      ) {
        explanationRank = guide.rank
        rank = Math.min(rank, guide.rank)
        primary = guide.result.primary
        primaryWithin = guide.result.primaryWithin
        text = guide.result.excerpt
      } else if (primary.url === destination.url) {
        text = guide.result.excerpt
      }
    }
    return {
      rank,
      result: {
        ...result,
        primary,
        primaryWithin,
        related: uniqueDestinations(destinations).filter(
          (destination) => destination.url !== primary.url,
        ),
        evidence: uniqueEvidence(evidence),
        excerpt: text,
      },
    }
  })
  return composed
    .filter(
      ({ result }) =>
        result.record.kind !== 'guide' || !grouped.has(result.primary.url),
    )
    .sort((left, right) => left.rank - right.rank)
    .map(({ result }) => result)
}

function excerpt(record: SearchRecord, terms: readonly string[]): string {
  if (!terms.length && record.summary) return record.summary
  let paragraphs: readonly string[] = [record.text]
  if (record.kind === 'guide') paragraphs = record.paragraphs
  return matchingPassage(paragraphs, terms) || record.summary
}
