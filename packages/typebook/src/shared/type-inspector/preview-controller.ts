import type { TypeInspector } from './component.ts'

let activePreview: PreviewController | null = null
let restoringFocus = false
let nextPlaceholderId = 0

export function dismissTypePreview(): void {
  activePreview?.hide()
}

export function dismissTypePreviewOnScroll(): void {
  activePreview?.dismissOnScroll()
}

function withoutReopening(run: () => void): void {
  restoringFocus = true
  try {
    run()
  } finally {
    restoringFocus = false
  }
}

/** Owns the interaction region formed by a token and its lazy preview. */
export class PreviewController {
  readonly #trigger: HTMLElement
  readonly #create: () => TypeInspector | null | Promise<TypeInspector | null>
  readonly #lifetime = new AbortController()
  #inspector: TypeInspector | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #opening = 0
  #pending: Promise<TypeInspector | null> | null = null
  /**
   * What stands in for the preview while it cannot be shown: its first answer
   * is outstanding (Loading types), or it failed (Retry). One at a time, removed
   * when the preview opens, is hidden, or the name is unbound.
   */
  #placeholder: TypeInspector | null = null
  /** The observer's viewport excludes reserved scrollbar gutters, which clientWidth can include. */
  #viewport: DOMRectReadOnly | null = null
  /** CSS anchor placement can settle after the scroll event. Observe the open
   * preview's actual visibility rather than assuming a fixed number of frames. */
  readonly #leavingWindow = new IntersectionObserver(
    (entries) => {
      const latest = entries.findLast((entry) => entry.target === this.#preview)
      if (latest) {
        this.#viewport = latest.rootBounds
        this.#keepInWindow()
      }
    },
    { threshold: 1 },
  )

  get #preview(): TypeInspector | null {
    return this.#placeholder ?? this.#inspector
  }

  constructor(
    trigger: HTMLElement,
    create: () => TypeInspector | null | Promise<TypeInspector | null>,
  ) {
    this.#trigger = trigger
    this.#create = create
    const signal = this.#lifetime.signal
    for (const event of ['pointerenter', 'focus', 'click'])
      trigger.addEventListener(event, () => void this.show(), { signal })
    for (const event of ['pointerleave', 'blur'])
      trigger.addEventListener(event, () => this.#scheduleHide(), { signal })
    trigger.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          void this.show()
        } else if (event.key === 'Escape') {
          this.hide()
        } else if (event.key === 'Tab' && !event.shiftKey) {
          // WebKit does not yet follow the invoker into this shadow root.
          if (this.#preview?.matches(':popover-open')) {
            const control = this.#preview.firstControl
            if (control) {
              event.preventDefault()
              control.focus()
            }
          }
        }
      },
      { signal },
    )
  }

  async #createPreview(): Promise<TypeInspector | null> {
    const inspector = await this.#create()
    if (
      this.#lifetime.signal.aborted ||
      !this.#trigger.isConnected ||
      !inspector
    )
      return null
    this.#attachPreview(inspector)
    return inspector
  }

  #attachPreview(inspector: TypeInspector): void {
    const signal = this.#lifetime.signal
    const trigger = this.#trigger
    trigger.setAttribute('aria-controls', inspector.id)
    trigger.setAttribute('aria-expanded', 'false')
    inspector.addEventListener('inspector-navigate', () => this.hide(), {
      signal,
    })
    inspector.addEventListener(
      'pointerenter',
      () => clearTimeout(this.#timer),
      { signal },
    )
    for (const event of ['pointerleave', 'focusout'])
      inspector.addEventListener(event, () => this.#scheduleHide(), { signal })
    inspector.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          this.hide()
          this.returnFocus()
        } else if (
          event.key === 'Tab' &&
          event.shiftKey &&
          inspector.shadowRoot?.activeElement === inspector.firstControl
        ) {
          event.preventDefault()
          this.returnFocus()
        }
      },
      { signal },
    )
    inspector.addEventListener(
      'beforetoggle',
      (event) => {
        const open = event.newState === 'open'
        trigger.setAttribute('aria-expanded', String(open))
        if (!open) {
          this.#opening++
          trigger.removeAttribute('aria-describedby')
          this.#leavingWindow.unobserve(inspector)
          if (activePreview === this) activePreview = null
        }
      },
      { signal },
    )
    document.body.append(inspector)
  }

  async show(): Promise<void> {
    if (restoringFocus || this.#lifetime.signal.aborted) return
    clearTimeout(this.#timer)
    if (activePreview !== this) dismissTypePreview()
    // Identity records which preview owns a pending open operation.
    // oxlint-disable-next-line unicorn/no-this-assignment, typescript/no-this-alias
    activePreview = this
    const opening = ++this.#opening
    let inspector = this.#inspector
    if (!inspector) {
      this.#pending ??= this.#createPreview().finally(() => {
        this.#pending = null
      })
      void this.#showPlaceholder(opening, (placeholder) => {
        placeholder.pending = true
        placeholder.setAttribute('aria-label', 'Loading types')
      })
      try {
        inspector = await this.#pending
        this.#inspector = inspector
      } catch {
        await this.#showPlaceholder(opening, (placeholder) => {
          placeholder.setAttribute('aria-label', 'Type information unavailable')
          placeholder.retryLoad = () => {
            this.returnFocus()
            void this.show()
          }
        })
        return
      }
    }
    this.#removePlaceholder()
    if (!inspector) return
    await inspector.updateComplete
    if (
      opening !== this.#opening ||
      activePreview !== this ||
      !inspector.isConnected ||
      !this.#trigger.isConnected
    )
      return
    if (!inspector.matches(':popover-open'))
      inspector.showPopover({ source: this.#trigger })
    this.#trigger.setAttribute('aria-describedby', inspector.id)
    this.#opened(inspector)
  }

  /**
   * Shows a placeholder for the opening that is still current, in place of any
   * earlier one; it never takes focus. `describe` makes it pending or failed.
   */
  async #showPlaceholder(opening: number, describe: (placeholder: TypeInspector) => void): Promise<void> {
    if (opening !== this.#opening || !this.#trigger.isConnected || this.#lifetime.signal.aborted) return
    this.#removePlaceholder()
    const placeholder = document.createElement('harness-type-inspector') as TypeInspector
    placeholder.id = `type-info-status-${nextPlaceholderId++}`
    placeholder.popover = 'auto'
    placeholder.setAttribute('role', 'dialog')
    describe(placeholder)
    this.#placeholder = placeholder
    this.#attachPreview(placeholder)
    await placeholder.updateComplete
    if (opening !== this.#opening || activePreview !== this || this.#placeholder !== placeholder || !this.#trigger.isConnected) return
    placeholder.showPopover({ source: this.#trigger })
    this.#trigger.setAttribute('aria-describedby', placeholder.id)
    this.#opened(placeholder)
  }

  #opened(preview: TypeInspector): void {
    this.#viewport = null
    this.#leavingWindow.disconnect()
    this.#leavingWindow.observe(preview)
    this.#keepInWindow()
  }

  /**
   * Moves the open preview back into the window when its placement leaves it.
   * The browser places a preview against the whole box of its name. A name
   * scrolled partly out of its listing has an edge the window does not show,
   * and a window shorter than the preview has no room above or below the
   * name. The preview is moved the least that brings it in, over the name if
   * need be; its own content scrolls when it is taller than the window.
   *
   * Called when a preview is shown, when a scroll leaves it open, and whenever
   * the browser's placement takes part of it out of the window.
   */
  #keepInWindow(): void {
    const preview = this.#preview
    if (!preview?.matches(':popover-open')) return
    preview.style.translate = ''
    const box = preview.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const viewport = this.#viewport ?? { left: 0, top: 0, width: clientWidth, height: clientHeight }
    const x = offsetInto(box.left - viewport.left, box.right - viewport.left, viewport.width)
    const y = offsetInto(box.top - viewport.top, box.bottom - viewport.top, viewport.height)
    if (x || y) preview.style.translate = `${x}px ${y}px`
  }

  /**
   * Removed rather than hidden: hiding would run the closing a reader does
   * (beforetoggle), which ends the opening the preview is about to complete.
   */
  #removePlaceholder(): void {
    const placeholder = this.#placeholder
    if (!placeholder) return
    this.#placeholder = null
    if (placeholder.matches(':popover-open')) {
      this.#trigger.setAttribute('aria-expanded', 'false')
      if (this.#trigger.getAttribute('aria-describedby') === placeholder.id) this.#trigger.removeAttribute('aria-describedby')
    }
    this.#leavingWindow.unobserve(placeholder)
    placeholder.remove()
  }

  hide(): void {
    this.#removePlaceholder()
    this.#opening++
    clearTimeout(this.#timer)
    withoutReopening(() => {
      if (this.#inspector?.matches(':popover-open'))
        this.#inspector.hidePopover()
    })
    if (activePreview === this) activePreview = null
  }

  dismissOnScroll(): void {
    // Focusing a token or a control can scroll it into view; the preview follows its name.
    if (
      this.#trigger.matches(':focus') ||
      this.#preview?.matches(':focus-within')
    )
      return this.#keepInWindow()
    this.hide()
  }

  #scheduleHide(): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      if (
        !this.#trigger.matches(':hover, :focus') &&
        !this.#preview?.matches(':hover, :focus-within')
      )
        this.hide()
    }, 180)
  }

  returnFocus(): void {
    withoutReopening(() => this.#trigger.focus({ preventScroll: true }))
  }

  dispose(): void {
    this.hide()
    this.#lifetime.abort()
    this.#removePlaceholder()
    this.#leavingWindow.disconnect()
    this.#inspector?.remove()
    this.#inspector = null
    for (const attribute of [
      'aria-controls',
      'aria-expanded',
      'aria-describedby',
    ])
      this.#trigger.removeAttribute(attribute)
  }
}

/** Keep a pixel inside each edge when there is room, so fractional layout
 * rounding cannot leave the observer just below full visibility after a correction. */
function offsetInto(start: number, end: number, size: number): number {
  const span = end - start
  if (span > size) return -start
  const inset = Math.min(1, (size - span) / 2)
  if (start < inset) return inset - start
  return end > size - inset ? size - inset - end : 0
}
