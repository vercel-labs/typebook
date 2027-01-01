import { AxmJsonElement, defineAxmJson } from '@design-axioms/instruments/json'

export { AxmJsonElement, defineAxmJson }

/** Backward-compatible `<typebook-json>` alias for `<axm-json>`. */
export class TypebookJsonElement extends AxmJsonElement {}

defineAxmJson()
if (typeof customElements !== 'undefined' && !customElements.get('typebook-json'))
  customElements.define('typebook-json', TypebookJsonElement)
