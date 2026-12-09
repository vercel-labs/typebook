import type { SearchResult } from '../../search/catalog.ts'

export interface ResultGroup {
  readonly kind: 'subject' | 'guides' | 'files'
  readonly name: string
  readonly overview: SearchResult | null
  readonly results: readonly SearchResult[]
}

export interface ResultComposition {
  readonly leading: SearchResult | null
  readonly groups: readonly ResultGroup[]
}

/** Keep the leading destination; order subjects by their first remaining match. */
export function composeResults(
  results: readonly SearchResult[],
): ResultComposition {
  const [leading, ...rest] = results
  const groups = new Map<
    string,
    {
      kind: ResultGroup['kind']
      name: string
      overview: SearchResult | null
      results: SearchResult[]
    }
  >()
  for (const result of rest) {
    const { kind, name } = subject(result)
    const key = `${kind}:${name}`
    let group = groups.get(key)
    if (!group) {
      group = { kind, name, overview: null, results: [] }
      groups.set(key, group)
    }
    if (result.record.kind === 'symbol' && result.record.qualifiedName === name)
      group.overview = result
    else group.results.push(result)
  }
  return { leading: leading ?? null, groups: [...groups.values()] }
}

function subject(result: SearchResult): Pick<ResultGroup, 'kind' | 'name'> {
  const record = result.record
  if (record.kind === 'symbol')
    return { kind: 'subject', name: record.owner?.split('.')[0] ?? record.name }
  if (record.kind === 'file') return { kind: 'files', name: 'Files' }
  return { kind: 'guides', name: 'Guides' }
}
