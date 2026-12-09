import type {
  ExpansionAction,
  ExpansionAvailability,
} from './expansion-state.ts'

export interface ExpansionActionDescription {
  readonly label: string
  readonly title: string
}

/** The consumer owns the reading sequence and applies requested actions. */
export type ExpansionControlsState = {
  readonly level: number
  readonly descriptions: Readonly<
    Record<ExpansionAction, ExpansionActionDescription>
  >
  readonly target: HTMLElement | undefined
  /** The consumer's request for a level is outstanding; the controls say so beside them (types-pending.ts). */
  readonly pending?: boolean
} & (
  | { readonly count: number }
  | { readonly availability: ExpansionAvailability }
)
