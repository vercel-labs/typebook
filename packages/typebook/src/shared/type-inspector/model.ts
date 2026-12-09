// From the original reader's model/inspection.ts: the parts the inspector reads.
// Its published asset and slice records are not used; this reader answers on demand.

export interface InspectionSubject {
  readonly name: string
  readonly kind: string
  readonly owner: string | null
}

export interface InspectionContinuationAddress {
  readonly next: string | null
  /** This name has at least two distinct expansions from its initial preview. */
  readonly multiple: boolean
}
