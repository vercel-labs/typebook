import type { PublishedGuide, SearchRecord } from './catalog.ts'
import type { Candidate } from './matching.ts'
import { words } from './terms.ts'

/** Complete words in a visible title are stronger evidence than an incidental abbreviation. */
export class GuideTitles {
  readonly #titles: readonly {
    readonly record: PublishedGuide
    readonly label: string
    readonly terms: ReadonlySet<string>
  }[]

  constructor(records: readonly SearchRecord[]) {
    this.#titles = records.flatMap((record) => {
      if (record.kind !== 'guide') return []
      return [...new Set([record.title, ...record.navigationLabels])].map(
        (label) => ({
          record,
          label,
          terms: new Set(words(label)),
        }),
      )
    })
  }

  search(query: string): readonly Candidate<PublishedGuide>[] {
    const terms = [...new Set(words(query))]
    if (!terms.length) return []
    return this.#titles.flatMap((title) => {
      if (!terms.every((term) => title.terms.has(term))) return []
      let tier = 0.5
      let score = terms.length / title.terms.size
      if (terms.length === title.terms.size) {
        // A complete guide or navigation label introduces the concept before same-name members.
        tier = 0
        score = 2
      }
      return [
        {
          record: title.record,
          evidence: [{ kind: 'title' as const, label: title.label, terms }],
          tier,
          score,
        },
      ]
    })
  }
}
