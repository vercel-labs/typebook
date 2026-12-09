/**
 * Which view a Markdown file in Files shows, Rendered or Source, for one
 * navigation entry. The reader's choice is kept in the entry (`history.state`),
 * so reload, Back and Forward return to it. An entry the reader has made no
 * choice in follows its address: a source line (`#L12`) opens the source, so the
 * line it names is there to scroll to. Choosing Rendered drops such a line from
 * the entry's address, since the rendered view has no line to show; a link to a
 * line followed later is a new entry, and opens the source again.
 */
export type MarkdownView = 'rendered' | 'source'

const key = 'markdownView'

export function isSourceLine(hash: string): boolean {
  return /^#L\d+$/.test(hash)
}

export function markdownView(state: unknown, hash: string): MarkdownView {
  const stored = isRecord(state) ? state[key] : undefined
  if (stored === 'rendered' || stored === 'source') return stored
  return isSourceLine(hash) ? 'source' : 'rendered'
}

/** The entry's state and address once the reader chooses `view`, keeping whatever else the state holds. */
export function chooseMarkdownView(state: unknown, url: URL, view: MarkdownView): { readonly state: Record<string, unknown>; readonly url: string } {
  const address = new URL(url)
  if (view === 'rendered' && isSourceLine(address.hash)) address.hash = ''
  return { state: { ...(isRecord(state) ? state : {}), [key]: view }, url: address.href }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
