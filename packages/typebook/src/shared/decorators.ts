import type { LitElement } from 'lit'

/** Render in the document so headings, styles, and fragment targets participate in the page. */
export function lightDOM<Element extends typeof LitElement>(
  element: Element,
  _context: ClassDecoratorContext<Element>,
): void {
  Object.defineProperty(element.prototype, 'createRenderRoot', {
    configurable: true,
    writable: true,
    value(this: LitElement) {
      return this
    },
  })
}
