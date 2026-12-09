/** Published URLs are relative to the documentation root, independent of its mount point. */
export type DocumentationDestination =
  | {
      readonly kind: 'guide' | 'api' | 'file'
      readonly label: string
      readonly url: string
    }
  | {
      readonly kind: 'definition'
      readonly symbol: string
      readonly label: string
      readonly url: string
    }

export interface DeclarationRange {
  readonly start: number
  readonly end: number
  readonly startLine: number
  readonly endLine: number
}

export interface PublishedSource {
  readonly path: string
  readonly identity: string
  /**
   * Exact name and declaration ranges, when the catalog's producer has them.
   * The fresh reader knows a declaration's line, carried by `destination`;
   * search reads only `destination`, so it leaves these absent.
   */
  readonly name?: DeclarationRange
  readonly declaration?: DeclarationRange
  readonly destination: DocumentationDestination
}

interface PublishedRecord {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly text: string
  readonly destination: DocumentationDestination
}

export interface PublishedSymbol extends PublishedRecord {
  readonly kind: 'symbol'
  readonly name: string
  readonly qualifiedName: string
  readonly owner: string | null
  /**
   * A class's own member rather than its instances'. Code names both
   * `Class.member`, so a class with one of each has two records of one name
   * and qualified name; a result says `static` before this one's.
   */
  readonly static?: true
  readonly source: PublishedSource | null
}

export interface PublishedGuide extends PublishedRecord {
  readonly kind: 'guide'
  /** Containing guide page for a section; null for a whole page. */
  readonly within: DocumentationDestination | null
  readonly paragraphs: readonly string[]
  /** Reader-facing labels already used to navigate to this page. */
  readonly navigationLabels: readonly string[]
  /** Canonical symbol IDs explicitly explained by this guide. */
  readonly explains: readonly string[]
  /** Canonical symbols mentioned in prose, distinct from authored explanations. */
  readonly mentions?: readonly string[]
}

export interface PublishedFile extends PublishedRecord {
  readonly kind: 'file'
  readonly path: string
}

export type DocumentationRecord =
  | PublishedSymbol
  | PublishedGuide
  | PublishedFile

export interface DocumentationCatalog {
  readonly version: 4
  readonly records: readonly DocumentationRecord[]
}
