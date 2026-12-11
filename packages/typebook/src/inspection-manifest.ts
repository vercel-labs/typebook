import { readFile } from 'node:fs/promises'
import path from 'node:path'

/** Written beside the query function: verified `visible`, `inspection`, and offered offsets per built page. */
export const inspectionManifestFile = 'inspection-manifest.json'

export interface PageInspectionEntry {
  readonly visible: string
  readonly inspection: string
  /** Delta-encoded sorted UTF-16 offsets offered by this page, keyed by `data-inspection-file`. */
  readonly offers?: Readonly<Record<string, readonly number[]>> | undefined
}

export interface InspectionManifest {
  readonly format: 1
  readonly pages: Readonly<Record<string, PageInspectionEntry>>
  /** Pre-extracted code for checked (`twoslash`) examples referenced in `offers`, keyed by `<doc>#example-<n>`. */
  readonly examples?: Readonly<Record<string, string>> | undefined
}

/** Fast, O(1) lookup over a built site's `InspectionManifest` with lazy per-(page, file) offset decoding. */
export interface InspectionLookup {
  readonly page: (route: string) => PageInspectionEntry | undefined
  readonly offers: (route: string, file: string, at: number) => boolean
  readonly examples: Readonly<Record<string, string>>
}

const contextMeta = /<meta\s+name="reader-context"\s+content="([^"]+)"/
const mainOpen = /<main\b[^>]*\bdata-reader-part="main"[^>]*>/
const inspectionFileAttr = 'data-inspection-file="'

/**
 * Extracts a built HTML page's `reader-context` (`page`, `visible`, `inspection`)
 * and every offered `(file, at)` pair inside `<main data-reader-part="main">`,
 * using the exact boundary semantics of `offers()` in `reader-answers.ts`.
 */
export function extractPageInspection(html: string): {
  readonly page: string
  readonly entry: PageInspectionEntry
  readonly files: readonly string[]
} | undefined {
  const metaMatch = contextMeta.exec(html)
  if (!metaMatch) return undefined
  const context = JSON.parse(decodeHtmlAttribute(metaMatch[1]!)) as {
    readonly page?: unknown
    readonly visible?: unknown
    readonly inspection?: unknown
  }
  if (typeof context.page !== 'string' || typeof context.visible !== 'string' || typeof context.inspection !== 'string') return undefined
  const main = extractMainContent(html)
  const collected = new Map<string, Set<number>>()
  for (let start = main.indexOf(inspectionFileAttr); start >= 0; start = main.indexOf(inspectionFileAttr, start + 1)) {
    const valueStart = start + inspectionFileAttr.length
    const valueEnd = main.indexOf('"', valueStart)
    if (valueEnd < 0) break
    const file = decodeHtmlAttribute(main.slice(valueStart, valueEnd))
    const next = main.indexOf(inspectionFileAttr, valueEnd)
    const slice = main.slice(valueEnd, next < 0 ? undefined : next)
    let set = collected.get(file)
    for (const match of slice.matchAll(/data-at="(\d+)"/g)) {
      if (!set) {
        set = new Set<number>()
        collected.set(file, set)
      }
      set.add(Number(match[1]))
    }
  }
  const files = [...collected.keys()].sort()
  const offers: Record<string, number[]> = {}
  for (const file of files) {
    const sorted = [...collected.get(file)!].sort((a, b) => a - b)
    if (sorted.length) offers[file] = encodeDeltas(sorted)
  }
  return {
    page: context.page,
    entry: {
      visible: context.visible,
      inspection: context.inspection,
      ...(Object.keys(offers).length ? { offers } : {}),
    },
    files,
  }
}

/** Creates an O(1) lookup table over an `InspectionManifest`, lazily decoding delta arrays into sets on demand. */
export function createInspectionLookup(manifest: InspectionManifest): InspectionLookup {
  const decoded = new Map<string, ReadonlySet<number>>()
  const examples = manifest.examples ?? {}
  return {
    examples,
    page(route) {
      return Object.hasOwn(manifest.pages, route) ? manifest.pages[route] : undefined
    },
    offers(route, file, at) {
      if (!Object.hasOwn(manifest.pages, route)) return false
      const offers = manifest.pages[route]!.offers
      if (!offers || !Object.hasOwn(offers, file)) return false
      const key = `${route}\0${file}`
      let set = decoded.get(key)
      if (!set) {
        set = decodeDeltas(offers[file]!)
        decoded.set(key, set)
      }
      return set.has(at)
    },
  }
}

export async function readInspectionManifest(directory: string): Promise<InspectionManifest> {
  const file = path.join(directory, inspectionManifestFile)
  let manifest: InspectionManifest
  try {
    manifest = JSON.parse(await readFile(file, 'utf8')) as InspectionManifest
  } catch (error) {
    throw new Error(`${file} could not be read`, { cause: error })
  }
  if (manifest.format !== 1) throw new Error(`${file} has format ${String(manifest.format)}; this function reads format 1`)
  return manifest
}

function extractMainContent(html: string): string {
  const match = mainOpen.exec(html)
  if (!match) return html
  const bodyStart = match.index + match[0].length
  const closeAt = html.lastIndexOf('</main>')
  return closeAt > bodyStart ? html.slice(bodyStart, closeAt) : html.slice(bodyStart)
}

function encodeDeltas(sorted: readonly number[]): number[] {
  const deltas = new Array<number>(sorted.length)
  let previous = 0
  for (let index = 0; index < sorted.length; index++) {
    const value = sorted[index]!
    deltas[index] = value - previous
    previous = value
  }
  return deltas
}

function decodeDeltas(deltas: readonly number[]): ReadonlySet<number> {
  const offsets = new Set<number>()
  let current = 0
  for (const delta of deltas) {
    current += delta
    offsets.add(current)
  }
  return offsets
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}
