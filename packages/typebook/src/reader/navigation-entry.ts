import type { DeclarationState, ReaderContext } from '../reader-protocol.ts'
import type { OpenInspection } from './inspection.ts'
import type { ReadingAnchor } from './reading-position.ts'

/**
 * The reader's place in one navigation entry, kept in `history.state` when the
 * reader leaves the page. The back/forward cache keeps the page itself, so this
 * matters only when returning builds a new document: the record names reading
 * levels, a reading block and a focused control, never rendered markup. The new
 * document asks for those levels from the current sources, so nothing stale is
 * shown.
 */
export interface ReaderEntry {
  /** The page and source state the reader left. */
  readonly context: ReaderContext
  readonly declarations: readonly DeclarationState[]
  readonly anchor: ReadingAnchor | undefined
  readonly focus: string | undefined
  /** The name whose full inspection was open, and its reading level; asked again from the current sources. */
  readonly inspection?: OpenInspection | undefined
}

/** What a returning document restores from its entry. */
export interface EntryRestoration {
  /** Definitions to bring back to the level the reader had reached. */
  readonly levels: readonly DeclarationState[]
  readonly anchor: ReadingAnchor | undefined
  readonly focus: string | undefined
  readonly inspection: OpenInspection | undefined
  /**
   * The sources changed while the reader was away. Levels still apply where the
   * definition has them; the page shown is the current one.
   */
  readonly changed: boolean
}

const key = 'reader'

/** `history.state` with this page's entry recorded, keeping whatever else it holds. */
export function withEntry(state: unknown, entry: ReaderEntry): Record<string, unknown> {
  return { ...(isRecord(state) ? state : {}), [key]: entry }
}

/**
 * What to restore when this document was built for an entry the reader is
 * returning to. Only an entry recorded for the same page applies, and only
 * definitions still on the page are restored.
 */
export function entryRestoration(
  state: unknown,
  context: ReaderContext,
  present: ReadonlySet<string>,
): EntryRestoration | undefined {
  const entry = parseEntry(isRecord(state) ? state[key] : undefined)
  if (!entry || entry.context.page !== context.page) return undefined
  const levels = entry.declarations.filter((declaration) => declaration.level > 0 && present.has(declaration.name))
  if (!levels.length && !entry.anchor && !entry.focus && !entry.inspection) return undefined
  return {
    levels,
    anchor: entry.anchor,
    focus: entry.focus,
    // Older entries knew only an offset. It identifies a name only while the
    // displayed source is unchanged.
    inspection: entry.inspection?.occurrence || entry.context.visible === context.visible ? entry.inspection : undefined,
    changed: entry.context.visible !== context.visible || entry.context.inspection !== context.inspection,
  }
}

/** History state outlives this script's versions; anything unrecognized is ignored. */
export function parseEntry(entry: unknown): ReaderEntry | undefined {
  if (!isRecord(entry)) return undefined
  const context = entry['context']
  if (
    !isRecord(context) ||
    typeof context['page'] !== 'string' ||
    typeof context['visible'] !== 'string' ||
    typeof context['inspection'] !== 'string'
  )
    return undefined
  const items: unknown = entry['declarations']
  if (!Array.isArray(items)) return undefined
  const declarations: DeclarationState[] = []
  for (const item of items as readonly unknown[]) {
    if (!isRecord(item)) return undefined
    const name = item['name']
    const level = item['level']
    if (typeof name !== 'string' || typeof level !== 'number' || !Number.isInteger(level)) return undefined
    declarations.push({ name, level })
  }
  const anchor = parseAnchor(entry['anchor'])
  const focus = typeof entry['focus'] === 'string' ? entry['focus'] : undefined
  return {
    context: { page: context['page'], visible: context['visible'], inspection: context['inspection'] },
    declarations,
    anchor,
    focus,
    inspection: parseInspection(entry['inspection']),
  }
}

function parseInspection(inspection: unknown): OpenInspection | undefined {
  if (!isRecord(inspection)) return undefined
  const { file, at, level } = inspection
  if (typeof file !== 'string' || !Number.isInteger(at) || !Number.isInteger(level)) return undefined
  const occurrence = inspection['occurrence']
  if (occurrence === undefined) return { file, at: at as number, level: level as number }
  if (!isRecord(occurrence)) return undefined
  const { text, start, end } = occurrence
  if (
    typeof text !== 'string' || typeof start !== 'number' || typeof end !== 'number' ||
    !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > text.length
  ) return undefined
  return { file, at: at as number, level: level as number, occurrence: { text, start, end } }
}

function parseAnchor(anchor: unknown): ReadingAnchor | undefined {
  if (!isRecord(anchor)) return undefined
  const { id, offset, top } = anchor
  if ((id !== undefined && typeof id !== 'string') || typeof offset !== 'number' || typeof top !== 'number') return undefined
  return { id: typeof id === 'string' ? id : undefined, offset, top }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
