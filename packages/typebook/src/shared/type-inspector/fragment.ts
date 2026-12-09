import { templateContent } from 'lit/directives/template-content.js'
import type { InspectionFragment } from './content.ts'

/**
 * A view or documentation section, rendered by the reader and delivered as a
 * template. (The original also rendered published token assets; this reader
 * answers on demand, so every fragment is a template.)
 */
export function inspectionFragment(fragment: InspectionFragment, _retry: () => void) {
  return templateContent(fragment.template)
}
