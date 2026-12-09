import { expansionLimitText, type ExpansionLimit as InspectionLimit } from '../expansion-limit.ts'
import type { InspectionFragment, InspectionTemplate } from './content.ts'
import type { InspectionContinuationAddress } from './model.ts'
import type { ReadingView } from './reading-sequence.ts'

export interface InspectionLevelAnswer extends InspectionContinuationAddress {
  readonly view: AnsweredView
  readonly limit: InspectionLimit | null
  readonly ended?: boolean
}

/**
 * A further reading level, asked of the reader when the reader expands to it.
 * A level offered on a display the compiler had cut may not come: the answer
 * is then the level before it again (`ended`), saying why it is the last.
 */
export async function loadDemandView(address: string): Promise<ReadingView<InspectionFragment>> {
  const response = await fetch(address)
  if (!response.ok) throw new Error(`Inspection level: HTTP ${response.status}`)
  const answer = (await response.json()) as InspectionLevelAnswer
  return {
    view: inspectionTemplate(answer.view, answer.limit),
    next: answer.next && new URL(answer.next, address).href,
    multiple: answer.multiple,
    ...(answer.ended && { ended: true }),
  }
}

/** One level as the reader answers it: highlighted markup, its text, and an overload count kept apart. */
export interface AnsweredView {
  readonly html: string
  readonly text: string
  readonly annotation?: string
  /** The compiler left members out of this level: it is the compact display, which a reader has not asked to see whole or which is too large to complete. */
  readonly partial?: boolean
}

export type { ExpansionLimit as InspectionLimit } from '../expansion-limit.ts'

/** What the reader says under a level about what it does not show. */
export function inspectionNotice(view: AnsweredView, limit: InspectionLimit | null): InspectionTemplate['notice'] {
  // That the type is too large is said once its complete display was asked, and not before.
  if (view.partial) return { text: limit === 'size' ? 'Some members are left out: this type is too large to show completely.' : 'Some members are left out.', about: 'shown' }
  return limit ? { text: expansionLimitText(limit), about: 'next' } : undefined
}

export async function prepareInspectionFragment(_fragment: InspectionFragment): Promise<void> {}

export function inspectionTemplate(view: AnsweredView, limit: InspectionLimit | null = null): InspectionTemplate {
  const template = document.createElement('template')
  // The reader renders this markup from compiler text and documentation it highlights or escapes.
  template.innerHTML = view.html
  const notice = inspectionNotice(view, limit)
  return {
    template,
    text: view.text,
    interactive: template.content.querySelector('a[href], button:not(:disabled)') !== null,
    ...(view.annotation && { annotation: view.annotation }),
    ...(notice && { notice }),
  }
}
