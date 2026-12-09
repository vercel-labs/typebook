import { LitElement, html, unsafeCSS } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import styles from './orientation-map.css'
import { orientationExplanation, orientationRole, orientationSpine, type OrientationMapModel } from './view.ts'

/**
 * A name's place in an orientation map, as the original reader's
 * `harness-orientation-map` (components/orientation-map/component.ts) presented it.
 * The name's own link stays in the page (the slot); beside it, a marker opens the
 * map with the name's role selected. The map is a native popover: Escape and a
 * click outside close it, and closing returns focus to the marker.
 */
@customElement('harness-orientation-map')
export class OrientationMap extends LitElement {
  static override readonly styles = [unsafeCSS(styles)]

  @property({ attribute: false }) accessor map: OrientationMapModel | undefined
  /** The role of the name this occurrence follows. */
  @property({ attribute: 'current-role' }) accessor currentRole = ''
  @state() accessor #selectedRole = ''

  readonly #opening = (event: ToggleEvent): void => {
    if (event.newState === 'open') {
      this.#selectedRole = this.currentRole
      return
    }
    const panel = event.target as HTMLElement
    if (!panel.contains(this.shadowRoot?.activeElement ?? null)) return
    queueMicrotask(() => {
      if (document.activeElement === document.body || document.activeElement === this)
        this.shadowRoot?.querySelector<HTMLElement>('.trigger')?.focus({ preventScroll: true })
    })
  }

  override render() {
    const map = this.map
    if (!map) return html`<slot></slot>`
    const current = map.roles.find((role) => role.id === this.currentRole)
    const selected = map.roles.find((role) => role.id === this.#selectedRole) ?? current
    if (!current || !selected) return html`<slot></slot>`
    const label = `${current.label} in ${map.title}`
    return html`
      <slot></slot>
      <button class="trigger" type="button" popovertarget="map" aria-haspopup="dialog" aria-label=${label} title=${label}
        >${orientationSpine(map, current.id)}</button
      >
      <div id="map" popover="auto" role="dialog" aria-labelledby="title" @beforetoggle=${this.#opening}>
        <header>
          <strong id="title">${map.title}</strong>
          <button class="close" type="button" popovertarget="map" popovertargetaction="hide" aria-label="Close orientation">×</button>
        </header>
        <div class="roles" role="group" aria-label="Roles in this pattern">
          ${map.roles.map((role) =>
            orientationRole(role, current.id, selected.id, (id) => {
              this.#selectedRole = id
            }),
          )}
        </div>
        ${orientationExplanation(selected)}
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'harness-orientation-map': OrientationMap
  }
}
