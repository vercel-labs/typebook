/**
 * The live reader's update protocol, shared by the development server and the
 * page script so both sides are checked against the same names. Each side also
 * validates what it receives: the other end may be an older page or server.
 */
import type { ExpansionLimit } from './shared/expansion-limit.ts'

/** The live stream releases its connection, then the browser renews it. */
export const revisionStreamRenewalMs = 5_000
export const revisionStreamRetryMs = 1_000

/** Which source state the displayed page and its inspections belong to. */
export interface ReaderContext {
  /** The page's site path. */
  readonly page: string
  /** Fingerprint of the page as displayed. */
  readonly visible: string
  /** Fingerprint of the compiler state its definitions were answered from, or `none`. */
  readonly inspection: string
  /** Fingerprint of the page's bundled `_client/*` assets, when present. */
  readonly client?: string | undefined
}

/** A rendered expansion view, ready to replace a definition's signature. */
export interface PreparedView {
  readonly level: number
  readonly html: string
  readonly text: string
  readonly next: boolean
  /** On the last view, when a deeper level exists that the reader does not offer: why. */
  readonly limit?: ExpansionLimit
}

/** The reader's place in one definition, carried across live updates. */
export interface DeclarationState {
  readonly name: string
  readonly level: number
}

export interface UpdateRequest extends ReaderContext {
  readonly declarations: readonly DeclarationState[]
}

/** A definition's reading level carried into the prepared page. */
export interface PreparedDeclaration {
  readonly name: string
  readonly level: number
  /** False when the requested level no longer exists, so keeping it needs the reader's consent. */
  readonly restored: boolean
  readonly view: PreparedView | null
}

/** The page and its inspection context, prepared together from one source state. */
export interface PreparedPage extends ReaderContext {
  readonly status: 'prepared'
  readonly revision: number
  readonly title: string
  readonly main: string
  readonly navigation: string
  readonly outline: string
  readonly declarations: readonly PreparedDeclaration[]
}

export type UpdateAnswer =
  | { readonly status: 'current' }
  | { readonly status: 'missing' }
  /** Bundled client scripts/styles or interactive stage markup changed; a full reload is required. */
  | { readonly status: 'reload' }
  /** The page's declaration is now presented elsewhere; `hashes` maps member anchors there. */
  | { readonly status: 'moved'; readonly to: string; readonly hashes: Readonly<Record<string, string>> }
  | PreparedPage

/** Why a value could not be read as a protocol message. */
export class ProtocolError extends Error {}

type Fields = Readonly<Record<string, unknown>>

function record(value: unknown, what: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ProtocolError(`${what} is not an object`)
  return value as Fields
}

function string(value: Fields, key: string, what: string): string {
  const field = value[key]
  if (typeof field !== 'string') throw new ProtocolError(`${what}.${key} is not a string`)
  return field
}

function number(value: Fields, key: string, what: string): number {
  const field = value[key]
  if (typeof field !== 'number' || !Number.isFinite(field)) throw new ProtocolError(`${what}.${key} is not a number`)
  return field
}

function boolean(value: Fields, key: string, what: string): boolean {
  const field = value[key]
  if (typeof field !== 'boolean') throw new ProtocolError(`${what}.${key} is not a boolean`)
  return field
}

function array(value: Fields, key: string, what: string): readonly unknown[] {
  const field = value[key]
  if (!Array.isArray(field)) throw new ProtocolError(`${what}.${key} is not an array`)
  return field
}

function context(value: Fields, what: string): ReaderContext {
  const client = value['client']
  if (client !== undefined && typeof client !== 'string') throw new ProtocolError(`${what}.client is not a string`)
  return {
    page: string(value, 'page', what),
    visible: string(value, 'visible', what),
    inspection: string(value, 'inspection', what),
    ...(client !== undefined ? { client } : {}),
  }
}

/** Bound restoration work before preparing any type displays. */
export const maximumUpdateExpansions = 32

/** Bound caller-supplied paths before page or source admission, allowing URL-encoded file names. */
export const maximumQueryPathLength = 16_384

export function parseUpdateRequest(value: unknown): UpdateRequest {
  const request = record(value, 'update request')
  const requested = context(request, 'update request')
  if (requested.page.length > maximumQueryPathLength) throw new ProtocolError('The page path is too long')
  const entries = array(request, 'declarations', 'update request')
  const names = new Set<string>()
  let expansions = 0
  return {
    ...requested,
    declarations: entries.map((entry, index) => {
      const what = `declaration ${index}`
      const declaration = record(entry, what)
      const name = string(declaration, 'name', what)
      const level = number(declaration, 'level', what)
      if (names.has(name)) throw new ProtocolError(`Duplicate declaration state: ${name}`)
      if (!Number.isInteger(level) || level < 0 || level > 8) throw new ProtocolError(`${what}.level must be an integer from 0 to 8`)
      if (level > 0 && ++expansions > maximumUpdateExpansions) throw new ProtocolError('Too many expanded declarations in one update')
      names.add(name)
      return { name, level }
    }),
  }
}

function view(value: unknown, what: string): PreparedView | null {
  if (value === null) return null
  const prepared = record(value, what)
  return {
    level: number(prepared, 'level', what),
    html: string(prepared, 'html', what),
    text: string(prepared, 'text', what),
    next: boolean(prepared, 'next', what),
    ...limit(prepared, what),
  }
}

function limit(prepared: Fields, what: string): { readonly limit?: ExpansionLimit } {
  const value = prepared['limit']
  if (value === undefined) return {}
  if (value === 'size' || value === 'depth') return { limit: value }
  throw new ProtocolError(`${what}.limit ${JSON.stringify(value)} is not known`)
}

export function parseUpdateAnswer(value: unknown): UpdateAnswer {
  const answer = record(value, 'update answer')
  const status = string(answer, 'status', 'update answer')
  if (status === 'current' || status === 'missing' || status === 'reload') return { status }
  if (status === 'moved') {
    const hashes = record(answer['hashes'], 'update answer.hashes')
    return {
      status,
      to: string(answer, 'to', 'update answer'),
      hashes: Object.fromEntries(Object.keys(hashes).map((key) => [key, string(hashes, key, 'update answer.hashes')])),
    }
  }
  if (status !== 'prepared') throw new ProtocolError(`update answer.status ${JSON.stringify(status)} is not known`)
  return {
    status,
    ...context(answer, 'update answer'),
    revision: number(answer, 'revision', 'update answer'),
    title: string(answer, 'title', 'update answer'),
    main: string(answer, 'main', 'update answer'),
    navigation: string(answer, 'navigation', 'update answer'),
    outline: string(answer, 'outline', 'update answer'),
    declarations: array(answer, 'declarations', 'update answer').map((entry, index) => {
      const what = `prepared declaration ${index}`
      const declaration = record(entry, what)
      return {
        name: string(declaration, 'name', what),
        level: number(declaration, 'level', what),
        restored: boolean(declaration, 'restored', what),
        view: view(declaration['view'], `${what}.view`),
      }
    }),
  }
}
