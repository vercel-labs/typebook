import { html, render } from 'lit'
import { createRef, ref } from 'lit/directives/ref.js'
import { ifDefined } from 'lit/directives/if-defined.js'
import './component.ts'
import type { TypeInspector } from './component.ts'
import {
  describeInspection,
  type InspectionContent,
  type InspectionMode,
} from './content.ts'

/** Each call creates one inspection; its element owns only the selected level. */
export function createInspector(
  content: InspectionContent,
  mode: InspectionMode,
  origin: HTMLElement,
): TypeInspector {
  const presentation = describeInspection(content, mode)
  const element = createRef<TypeInspector>()
  const mount = document.createDocumentFragment()
  let popover: string | undefined
  let tabIndex: number | undefined
  if (mode === 'preview') popover = 'auto'
  else tabIndex = -1
  render(
    html`
    <harness-type-inspector
      ${ref(element)}
      .inspection=${{ presentation, origin }}
      aria-label=${`Type of ${content.name}`}
      role=${presentation.role}
      data-mode=${mode}
      data-clipped=${ifDefined(presentation.clipped ? '' : undefined)}
      popover=${ifDefined(popover)}
      tabindex=${ifDefined(tabIndex)}
    ></harness-type-inspector>
  `,
    mount,
  )
  return element.value!
}
