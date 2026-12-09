import { createHash } from 'node:crypto'

/** A content identity. Equal fingerprints mean consumers may reuse what they derived. */
export type Fingerprint = string & { readonly __fingerprint: unique symbol }

/**
 * How current a compiler state is for the process that holds it: the state's
 * fingerprint, renamed each time this process reads again an installation the
 * state's project consumed, once the project has a state (`NativeCompiler`). A
 * remembered answer, and a page a reader has open, are valid while it is
 * unchanged. It names a reading, not content, so another process reading the
 * same files has another; a process that has read nothing again has the
 * fingerprint itself. It is never written to a build: a document written to
 * be kept names the fingerprint (`DocumentationSite.document`).
 */
export type Freshness = string & { readonly __freshness: unique symbol }

export function fingerprint(...parts: readonly string[]): Fingerprint {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(String(part.length)).update(':').update(part)
  return hash.digest('base64url').slice(0, 22) as Fingerprint
}

export function fingerprintValue(value: unknown): Fingerprint {
  // An absent answer, such as no page at an address, is a value too.
  return fingerprint(JSON.stringify(value) ?? 'undefined')
}
