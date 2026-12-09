import { html } from 'lit'
import { classMap } from 'lit/directives/class-map.js'
import { templateContent } from 'lit/directives/template-content.js'
import { when } from 'lit/directives/when.js'

/**
 * The original reader's orientation map (components/orientation-map/view.ts, as
 * published Oct 18): a pattern's roles in their authored order, each filled by one
 * declaration with its summary.
 */
export interface OrientationMapModel {
  readonly title: string
  readonly roles: readonly OrientationRole[]
}

export interface OrientationRole {
  readonly id: string
  readonly label: string
  readonly question: string
  readonly symbol: string
  readonly href: string
  /** The member's JSDoc summary, rendered by the page. */
  readonly summary: HTMLTemplateElement
}

/** The compact marker: one dot per role, the current role filled. */
export function orientationSpine(map: OrientationMapModel, current: string) {
  return html`<span class="spine" aria-hidden="true"
    >${map.roles.map((role) => html`<span class=${classMap({ dot: true, current: role.id === current })}></span>`)}</span
  >`
}

export function orientationRole(role: OrientationRole, current: string, selected: string, select: (id: string) => void) {
  return html`<button class="role" type="button" aria-pressed=${String(role.id === selected)} @click=${() => select(role.id)}
    ><span class=${classMap({ dot: true, current: role.id === current })} aria-hidden="true"></span><span>${role.label}</span
    >${when(role.id === current, () => html`<span class="here">Here</span>`)}</button
  >`
}

export function orientationExplanation(role: OrientationRole) {
  return html`<section class="explanation" aria-live="polite" aria-atomic="true">
    <div class="question">${role.question}</div>
    <a class="symbol" href=${role.href}><code>${role.symbol}</code></a>
    <div class="summary">${templateContent(role.summary)}</div>
  </section>`
}
