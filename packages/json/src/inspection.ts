import { visibleEvidenceReader, type EvidenceReader } from '@design-axioms/instruments/json'

export { visibleEvidenceReader, type EvidenceReader }

const SELECTOR = 'axm-json, axm-prose, typebook-json, typebook-prose'

export function evidenceReaders(root: ParentNode = document): EvidenceReader[] {
  return [...root.querySelectorAll<EvidenceReader>(SELECTOR)]
}
