import { AxmProseElement, defineAxmProse } from '@design-axioms/instruments/prose'

export { AxmProseElement, defineAxmProse }

/** Backward-compatible `<typebook-prose>` alias for `<axm-prose>`. */
export class TypebookProseElement extends AxmProseElement {}

defineAxmProse()
if (typeof customElements !== 'undefined' && !customElements.get('typebook-prose'))
  customElements.define('typebook-prose', TypebookProseElement)
