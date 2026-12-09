import type { ReaderContext } from '../reader-protocol.ts'

export type { ReaderContext } from '../reader-protocol.ts'

let current: ReaderContext | undefined

export function readerContext(): ReaderContext | undefined {
  if (current) return current
  const content = document.querySelector<HTMLMetaElement>('meta[name="reader-context"]')?.content
  if (!content) return undefined
  current = JSON.parse(content) as ReaderContext
  return current
}

/** Called only when a prepared page and its inspection context replace the old ones together. */
export function adoptContext(context: ReaderContext): void {
  current = context
  document.querySelector<HTMLMetaElement>('meta[name="reader-context"]')?.setAttribute('content', JSON.stringify(context))
}

// The reader's code is served at `<site>/_reader/reader.js`, beside its endpoints, wherever the site is.
const readerBase = new URL('./', import.meta.url)

export function endpoint(name: string): URL {
  return new URL(name, readerBase)
}

/** A page of the site, by its site path. */
export function siteUrl(page: string): URL {
  return new URL(`../${page}`, readerBase)
}
