import type {
  DocumentationRecord,
  PublishedGuide,
  PublishedSymbol,
} from './catalog.ts'

import type {
  DocumentationReference,
  DocumentationItem,
  ApiBreadcrumbPart,
} from './related-documentation.ts'

/** Resolve authored explanation links once, with the same identities in either direction. */
export class DocumentationRelationships {
  readonly #records: ReadonlyMap<string, DocumentationRecord>
  readonly #symbols = new Map<string, PublishedSymbol>()
  readonly #names = new Map<string, PublishedSymbol>()
  readonly #guides = new Map<string, PublishedGuide[]>()

  constructor(records: readonly DocumentationRecord[]) {
    this.#records = new Map(records.map((record) => [record.id, record]))
    for (const record of records) {
      if (record.kind === 'symbol') {
        this.#symbols.set(record.id, record)
        this.#names.set(record.qualifiedName, record)
      }
      if (record.kind !== 'guide') continue
      for (const symbol of record.explains) {
        const guides = this.#guides.get(symbol) ?? []
        guides.push(record)
        this.#guides.set(symbol, guides)
      }
    }
  }

  /** Resolve a canonical catalog ID; unknown IDs indicate an invalid authored reference. */
  reference(id: string): DocumentationReference {
    const record = this.#records.get(id)
    if (!record) throw new Error(`Unknown documentation reference: ${id}`)
    const items: DocumentationItem[] = []
    if (record.kind === 'symbol') {
      items.push(this.#symbol(record))
      items.push(...this.guidesFor(record).map((guide) => guide.destination))
      if (record.source) items.push(record.source.destination)
    } else {
      items.push(record.destination)
      if (record.kind === 'guide') {
        for (const symbol of this.symbolsFor(record)) {
          items.push(this.#symbol(symbol))
          if (symbol.source) items.push(symbol.source.destination)
        }
      }
    }
    return { id: record.id, title: record.title, items }
  }

  #symbol(symbol: PublishedSymbol): DocumentationItem {
    if (symbol.destination.kind !== 'api') return symbol.destination
    const parts: ApiBreadcrumbPart[] = []
    if (symbol.owner)
      parts.push({
        label: this.ownerOf(symbol)?.title ?? symbol.owner,
        destination: this.ownerOf(symbol)?.destination ?? null,
      })
    parts.push({ label: symbol.title, destination: symbol.destination })
    return { kind: 'api-breadcrumb', parts }
  }

  ownerOf(symbol: PublishedSymbol): PublishedSymbol | null {
    if (!symbol.owner) return null
    return this.#names.get(symbol.owner) ?? null
  }

  guidesFor(symbol: PublishedSymbol): readonly PublishedGuide[] {
    return this.#guides.get(symbol.id) ?? []
  }

  symbolsFor(guide: PublishedGuide): readonly PublishedSymbol[] {
    return guide.explains.map((id) => {
      const symbol = this.#symbols.get(id)
      if (!symbol)
        throw new Error(`${guide.id}: unknown explained symbol ${id}`)
      return symbol
    })
  }
}
