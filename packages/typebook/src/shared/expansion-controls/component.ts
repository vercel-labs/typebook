import { LitElement, html, nothing, svg, unsafeCSS } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import { repeat } from 'lit/directives/repeat.js'
import { expansionControls, type ExpansionAction } from './expansion-state.ts'
import type { ExpansionControlsState } from './state.ts'
import styles from './expansion-controls.css'
import { typesPending } from '../types-pending.ts'

const resetIcon = svg`<path d="M3 11a9 9 0 1 1 2.4 6.1M3 3v8h8" />`

@customElement('harness-expansion-controls')
export class ExpansionControls extends LitElement {
  static override readonly styles = unsafeCSS(styles)

  @property({ attribute: false }) accessor expansion:
    | ExpansionControlsState
    | undefined

  #focusedControl: HTMLButtonElement | undefined

  override willUpdate(): void {
    this.#focusedControl = undefined
    const focused = this.shadowRoot?.activeElement
    if (focused instanceof HTMLButtonElement) this.#focusedControl = focused
  }

  override render() {
    const state = this.expansion
    if (!state) return nothing
    let availability
    if ('count' in state) availability = state.count
    else availability = state.availability

    // Keep the status span before the buttons so "Loading types…" extends into open
    // space to the left without pushing buttons or leaving a wide empty gap when idle.
    return html`<span class="pending" role="status">${state.pending ? typesPending : ''}</span>${repeat(
      expansionControls(state.level, availability).filter(
        ({ hidden }) => !hidden,
      ),
      ({ action }) => action,
      ({ action, command, disabled }) => {
        const description = state.descriptions[action]
        const targets: HTMLElement[] = []
        if (state.target) targets.push(state.target)
        let tabIndex = 0
        if (disabled) tabIndex = -1
        return html`<button
          type="button"
          data-action=${action}
          aria-label=${description.label}
          title=${description.title}
          .ariaControlsElements=${targets}
          aria-disabled=${String(disabled)}
          tabindex=${tabIndex}
          command=${command}
          .commandForElement=${state.target}
        >${expansionIcon(action)}</button>`
      },
    )}`
  }

  override updated(): void {
    const removed = this.#focusedControl
    this.#focusedControl = undefined
    if (!removed || removed.isConnected) return

    const preferred = this.renderRoot.querySelector<HTMLButtonElement>(
      'button[data-action="-1"]:not([aria-disabled="true"])',
    )
    const fallback = this.renderRoot.querySelector<HTMLButtonElement>(
      'button[data-action="1"]:not([aria-disabled="true"])',
    )
    if (preferred) preferred.focus()
    else fallback?.focus()
  }
}

function expansionIcon(action: ExpansionAction) {
  if (action === 'first') {
    return html`<svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >${resetIcon}</svg>`
  }
  if (action === '-1') return '−'
  if (action === '1') return '+'
  return '++'
}
