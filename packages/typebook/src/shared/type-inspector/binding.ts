import type { TypeInspector } from './component.ts'
import { createInspector } from './view.ts'
import type { InspectionContent } from './content.ts'
import { PreviewController } from './preview-controller.ts'

export {
  dismissTypePreview,
  dismissTypePreviewOnScroll,
} from './preview-controller.ts'

export interface InspectionHost {
  readonly mountInline: (inspector: TypeInspector) => void
}

let nextId = 0

/** A bound name: its inline inspection can be reopened where a reader left it. */
export interface InspectionBinding {
  readonly dispose: () => void
  /** The open inline inspector, if any. */
  readonly inline: () => TypeInspector | null
  /**
   * Opens the inline inspector at `level` with content loaded now. Used to
   * return to an inspection after the page or its sources changed; with
   * `focus: false`, focus and scrolling are left to the caller.
   */
  readonly reopen: (level: number, options: { readonly focus: boolean }) => Promise<TypeInspector | null>
}

/** Bind lazily: large source pages only construct inspectors that are visited. */
export function bindTypeInspector(
  trigger: HTMLElement,
  load: () => InspectionContent | null | Promise<InspectionContent | null>,
  host: InspectionHost,
): InspectionBinding {
  const lifetime = new AbortController()
  const signal = lifetime.signal
  let inline: TypeInspector | null = null
  let inlineOpening = 0
  // The content most recently loaded for this name; the trigger's commands act on it.
  let content: InspectionContent | null = null
  const controller = new PreviewController(trigger, initialize)
  // Installed for the binding's lifetime: an inline inspector opened by
  // `reopen` (without a preview) closes and expands like any other.
  trigger.addEventListener(
    'command',
    (event) => {
      if (!(event instanceof CommandEvent)) return
      if (event.command === '--open-inspection' && content) void openInline(content)
      else if (event.command === '--close-inspection') closeInline()
    },
    { signal },
  )

  async function openInline(loaded: InspectionContent, focus = true): Promise<TypeInspector | null> {
    inlineOpening++
    if (signal.aborted || !trigger.isConnected) return null
    inline?.remove()
    const inspector = createInspector(loaded, 'inline', trigger)
    inline = inspector
    inspector.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeInline()
      }
    })
    host.mountInline(inspector)
    controller.hide()
    await inspector.updateComplete
    if (!inspector.isConnected || signal.aborted) return null
    if (!focus) return inspector
    inspector.focus({ preventScroll: true })
    inspector.scrollIntoView({ block: 'nearest' })
    return inspector
  }

  function closeInline(): void {
    inlineOpening++
    inline?.remove()
    inline = null
    controller.returnFocus()
  }

  async function initialize(): Promise<TypeInspector | null> {
    const loaded = await load()
    if (signal.aborted || !trigger.isConnected || !loaded) return null
    content = loaded
    const preview = createInspector(loaded, 'preview', trigger)
    preview.id = `type-info-${nextId++}`
    trigger.setAttribute('aria-label', `Inspect type of ${loaded.name}`)
    return preview
  }

  return {
    dispose() {
      lifetime.abort()
      controller.dispose()
      inline?.remove()
      inline = null
    },
    inline: () => inline,
    async reopen(level, { focus }) {
      const opening = ++inlineOpening
      // During page replacement the old panel and its focused control may
      // already be gone. Escape must still cancel the pending restoration.
      const cancel = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return
        inlineOpening++
        if (inline?.isConnected) closeInline()
      }
      document.addEventListener('keydown', cancel, { capture: true, signal })
      try {
        const loaded = await load()
        if (!loaded || signal.aborted || opening !== inlineOpening) return null
        content = loaded
        const inspector = await openInline(loaded, focus)
        await inspector?.expandTo(level)
        return inspector?.isConnected ? inspector : null
      } finally {
        document.removeEventListener('keydown', cancel, { capture: true })
      }
    },
  }
}
