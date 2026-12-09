import fuzzysort from 'fuzzysort'
import SearchableMap from 'minisearch/SearchableMap'
import type { MatchEvidence, PublishedSymbol, SearchRecord } from './catalog.ts'

export interface Candidate<Record extends SearchRecord = SearchRecord> {
  readonly record: Record
  readonly evidence: readonly MatchEvidence[]
  readonly tier: number
  readonly score: number
}

interface PreparedSymbol {
  readonly record: PublishedSymbol
  readonly target: ReturnType<typeof fuzzysort.prepare>
}

/** Candidate lookup preserves scope; result composition decides where a match leads. */
export class SymbolMatcher {
  readonly #records: readonly SearchRecord[]
  readonly #symbols: readonly PreparedSymbol[]
  readonly #names = new SearchableMap<PublishedSymbol[]>()
  readonly #owners = new SearchableMap<PublishedSymbol[]>()

  constructor(records: readonly SearchRecord[]) {
    this.#records = records
    this.#symbols = records
      .filter((record) => record.kind === 'symbol')
      .map((record) => {
        append(this.#names, record.name.toLowerCase(), record)
        if (record.owner) {
          const parts = record.owner.split('.')
          for (let index = 0; index < parts.length; index++) {
            append(
              this.#owners,
              parts.slice(index).join('.').toLowerCase(),
              record,
            )
          }
        }
        return { record, target: fuzzysort.prepare(record.name) }
      })
  }

  search(query: string): readonly Candidate[] {
    if (!query || /\s/.test(query)) return []
    const normalized = query.toLowerCase().replaceAll('\\', '/')
    const files = this.#files(normalized)
    if (
      normalized.includes('/') ||
      files.some((candidate) => candidate.tier === 0)
    )
      return files

    const qualified = this.#symbols
      .filter(
        ({ record }) =>
          record.qualifiedName.toLowerCase() === normalized ||
          record.qualifiedName.toLowerCase().endsWith(`.${normalized}`),
      )
      .map(({ record }) =>
        candidate(record, { kind: 'exact', field: 'name' }, 0, 1),
      )

    const dot = query.lastIndexOf('.')
    if (dot < 0)
      return [
        ...qualified,
        ...this.#inNames(query, this.#symbols, false),
        ...files,
      ]
    if (qualified.length) return qualified

    const owner = normalized.slice(0, dot)
    const member = query.slice(dot + 1)
    const scoped = this.#owners.get(owner)
    if (scoped) return this.#inNames(member, this.#prepareScope(scoped), true)
    if (!owner || !member) return []

    return [...this.#owners.fuzzyGet(owner, editBudget(owner))].flatMap(
      ([, [records, distance]]) =>
        this.#inNames(member, this.#prepareScope(records), true).map(
          (match) => ({
            ...match,
            tier: Math.max(4, match.tier),
            score: match.score - distance,
            evidence: [
              ...match.evidence,
              {
                kind: 'corrected-owner' as const,
                owner: match.record.owner ?? owner,
                distance,
              },
            ],
          }),
        ),
    )
  }

  #prepareScope(
    records: readonly PublishedSymbol[],
  ): readonly PreparedSymbol[] {
    const ids = new Set(records.map((record) => record.id))
    return this.#symbols.filter(({ record }) => ids.has(record.id))
  }

  #files(query: string): readonly Candidate[] {
    const found: Candidate[] = []
    for (const record of this.#records) {
      if (record.kind !== 'file') continue
      const path = record.path.toLowerCase()
      if (path === query || path.endsWith(`/${query}`)) {
        found.push(candidate(record, { kind: 'exact', field: 'path' }, 0, 1))
      } else if (
        query.includes('/') &&
        (path.startsWith(query) || path.includes(`/${query}`))
      ) {
        found.push(candidate(record, { kind: 'prefix', field: 'path' }, 1, 1))
      }
    }
    return found
  }

  #inNames(
    query: string,
    symbols: readonly PreparedSymbol[],
    scoped: boolean,
  ): readonly Candidate<PublishedSymbol>[] {
    const found: Candidate<PublishedSymbol>[] = []
    const normalized = query.toLowerCase()
    const ids = new Set(symbols.map(({ record }) => record.id))
    if (!query) {
      return symbols.map(({ record }) =>
        candidate(record, { kind: 'prefix', field: 'name' }, 1, 1),
      )
    }

    for (const record of this.#names.get(normalized) ?? []) {
      if (ids.has(record.id))
        found.push(candidate(record, { kind: 'exact', field: 'name' }, 0, 1))
    }
    if (query.length >= 2 || scoped) {
      for (const records of this.#names.atPrefix(normalized).values()) {
        for (const record of records) {
          if (ids.has(record.id))
            found.push(
              candidate(record, { kind: 'prefix', field: 'name' }, 1, 1),
            )
        }
      }
    }
    if (query.length >= 2 && query === query.toUpperCase()) {
      for (const { record } of symbols) {
        if (initials(record.name).startsWith(normalized)) {
          found.push(
            candidate(record, { kind: 'initials', field: 'name' }, 2, 1),
          )
        }
      }
    }
    if (query.length >= 2) {
      for (const match of fuzzysort.go(query, symbols, {
        key: 'target',
        threshold: 0,
        limit: 0,
      })) {
        let tier = 5
        if (match.score >= 0.5) tier = 3
        found.push(
          candidate(
            match.obj.record,
            {
              kind: 'subsequence',
              positions: [...match.indexes],
              score: match.score,
            },
            tier,
            match.score,
          ),
        )
      }
    }

    let budget = editBudget(query)
    if (scoped && query.length >= 3) budget = Math.max(1, budget)
    for (const [, [records, distance]] of this.#names.fuzzyGet(
      normalized,
      budget,
    )) {
      if (!distance) continue
      for (const record of records) {
        if (ids.has(record.id))
          found.push(
            candidate(record, { kind: 'spelling', distance }, 4, -distance),
          )
      }
    }
    if (scoped && query.length >= 3) {
      for (const { record } of symbols) {
        if (adjacentTransposition(normalized, record.name.toLowerCase())) {
          found.push(
            candidate(record, { kind: 'spelling', distance: 2 }, 4, -2),
          )
        }
      }
    }
    return found
  }
}

function candidate<Record extends SearchRecord>(
  record: Record,
  evidence: MatchEvidence,
  tier: number,
  score: number,
): Candidate<Record> {
  return { record, evidence: [evidence], tier, score }
}

function append(
  map: SearchableMap<PublishedSymbol[]>,
  key: string,
  record: PublishedSymbol,
): void {
  const records = map.get(key)
  if (records) records.push(record)
  else map.set(key, [record])
}

function editBudget(query: string): number {
  if (query.length < 5) return 0
  if (query.length < 9) return 1
  return 2
}

function initials(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .toLowerCase()
}

function adjacentTransposition(query: string, name: string): boolean {
  if (query.length !== name.length) return false
  const index = [...query].findIndex((letter, at) => letter !== name[at])
  return (
    index >= 0 &&
    index < query.length - 1 &&
    query[index] === name[index + 1] &&
    query[index + 1] === name[index] &&
    query.slice(index + 2) === name.slice(index + 2)
  )
}
