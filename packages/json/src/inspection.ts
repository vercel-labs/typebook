import type { EvidenceReader } from '@design-axioms/instruments/json'

export type { EvidenceReader }

const SELECTOR = 'axm-json, axm-prose, typebook-json, typebook-prose'

export function evidenceReaders(root: ParentNode = document): EvidenceReader[] {
  return [...root.querySelectorAll<EvidenceReader>(SELECTOR)]
}

export function visibleEvidenceReader(root: ParentNode = document): EvidenceReader | null {
  return evidenceReaders(root).find((reader) => reader.getClientRects().length > 0) ?? null
}
