import type * as CodeCalloutModule from './code-callout-navigation.ts'
import type * as CodeReflowModule from './code-reflow.ts'
import type * as EntryRestorationModule from './entry-restoration.ts'
import type * as InspectionModule from './inspection.ts'
import type * as LiveUpdateModule from './live-update.ts'
import type * as OrientationMapModule from './orientation-map.ts'
import type * as ScrollModule from './scroll.ts'
import type * as SearchModule from './search.ts'
import type * as ShellModule from './shell.ts'
import type * as SourceExplorerModule from './source-explorer.ts'
import { startJsonViews } from './json-view.ts'
import { startPageControls } from './page-controls.ts'
import { startProseDiffs } from './prose-diff.ts'

// Always-loaded core: zero `@design-axioms/layout`, zero `lit`, and zero static
// top-level imports so `reader.js` runs in a single round-trip with minimal bytes.
startPageControls()
startProseDiffs()
startJsonViews()

function loadChunk<T>(file: string): Promise<T> {
  return import(new URL(`./${file}`, import.meta.url).href) as Promise<T>
}

let shellLoaded: Promise<void> | undefined
let declarationsLoaded: Promise<unknown> | undefined
let orientationLoaded: Promise<void> | undefined
let sourceExplorerLoaded: Promise<void> | undefined
let codeCalloutsLoaded: Promise<void> | undefined
let codeReflowLoaded: Promise<void> | undefined
let scrollLoaded: Promise<void> | undefined
let searchLoaded: Promise<typeof SearchModule> | undefined
let inspectionLoaded: Promise<typeof InspectionModule> | undefined
let inspectionReady = false

function loadShell(): void {
  shellLoaded ??= loadChunk<typeof ShellModule>('shell.js').then(
    (mod) => mod.startShell(),
    () => {
      shellLoaded = undefined
    },
  )
}

function loadDeclarations(): void {
  declarationsLoaded ??= loadChunk<unknown>('declaration.js').catch(() => {
    declarationsLoaded = undefined
  })
}

function loadOrientationMaps(): void {
  orientationLoaded ??= loadChunk<typeof OrientationMapModule>('orientation-map.js').then(
    (mod) => mod.startOrientationMaps(),
    () => {
      orientationLoaded = undefined
    },
  )
}

function loadSourceExplorers(): void {
  sourceExplorerLoaded ??= loadChunk<typeof SourceExplorerModule>('source-explorer.js').then(
    (mod) => mod.startSourceExplorers(),
    () => {
      sourceExplorerLoaded = undefined
    },
  )
}

function loadCodeCallouts(): void {
  codeCalloutsLoaded ??= loadChunk<typeof CodeCalloutModule>('code-callout-navigation.js').then(
    (mod) => mod.startCodeCalloutNavigation(),
    () => {
      codeCalloutsLoaded = undefined
    },
  )
}

function loadCodeReflow(): void {
  codeReflowLoaded ??= loadChunk<typeof CodeReflowModule>('code-reflow.js').then(
    (mod) => mod.startCodeReflow(),
    () => {
      codeReflowLoaded = undefined
    },
  )
}

function loadScrollReachability(): void {
  scrollLoaded ??= loadChunk<typeof ScrollModule>('scroll.js').then(
    (mod) => mod.startScrollReachability(),
    () => {
      scrollLoaded = undefined
    },
  )
}

function loadSearch(): Promise<typeof SearchModule | undefined> {
  if (!searchLoaded) {
    searchLoaded = loadChunk<typeof SearchModule>('search.js')
    searchLoaded.catch(() => {
      searchLoaded = undefined
    })
  }
  return searchLoaded.catch(() => undefined)
}

function loadInspection(): Promise<typeof InspectionModule | undefined> {
  if (!inspectionLoaded) {
    inspectionLoaded = loadChunk<typeof InspectionModule>('inspection.js').then((mod) => {
      mod.startInspection()
      inspectionReady = true
      return mod
    })
    inspectionLoaded.catch(() => {
      inspectionLoaded = undefined
    })
  }
  return inspectionLoaded.catch(() => undefined)
}

/** Activates DOM-gated subsystems present on the current page (and after live updates). */
function connectFeatures(): void {
  if (
    document.querySelector(
      '.page-layout[data-axm="Shell" i], axiomatic-layout, [data-axm], [data-import-toggle], #file-rendered, #journey-menu, #collapse-navigation',
    )
  )
    loadShell()
  if (document.querySelector('harness-declaration')) loadDeclarations()
  if (document.querySelector('harness-orientation-map[data-pattern]')) loadOrientationMaps()
  if (document.querySelector('[data-source-explorer], harness-source-tabs')) loadSourceExplorers()
  if (document.querySelector('a.code-callout-reference, a.code-callout-badge')) loadCodeCallouts()
  if (document.querySelector('.code-block [data-axm-inline="group"], .source-listing [data-axm-inline="group"]'))
    loadCodeReflow()
  if (document.querySelector('axiomatic-scroll, .code-block pre, .source-listing pre, pre.signature')) loadScrollReachability()
  if (document.querySelector('main harness-documentation-search'))
    void loadSearch().then((mod) => mod?.startSearch())
}

connectFeatures()
document.addEventListener('reader-updated', connectFeatures)

// Search modal trigger and `/` / `Cmd+K` shortcuts: load the Lit search dialog only on first use.
const searchTrigger = document.querySelector<HTMLAnchorElement>('[data-reader-search]')
if (searchTrigger) {
  searchTrigger.setAttribute('aria-haspopup', 'dialog')
  searchTrigger.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    void loadSearch().then((mod) => mod?.openSearchModal())
  })
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey || event.isComposing) return
      const command = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      const slash = !event.ctrlKey && !event.metaKey && event.key === '/'
      if (!command && !slash) return
      const path = event.composedPath()
      const ignored =
        path.some((target) => target instanceof Element && Boolean(target.closest('[data-reader-ignore-shortcuts]'))) ||
        Boolean(document.activeElement?.closest('[data-reader-ignore-shortcuts]'))
      if (ignored) return
      const editing = path.some(
        (target) =>
          target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable),
      )
      if (slash && editing) return
      event.preventDefault()
      void loadSearch().then((mod) => mod?.openSearchModal())
    },
    { capture: true },
  )
}

// Type inspector: load `type-inspector` + `lit` only when a reader first hovers, focuses, or clicks an inspectable token.
function startInspectionBootstrap(): void {
  let pendingAttempt = 0
  let pendingTrigger: HTMLElement | null = null
  const cancelPending = () => {
    pendingAttempt++
    pendingTrigger = null
  }
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.isComposing) cancelPending()
  }
  const onPointerdown = (event: Event) => {
    if (pendingTrigger && (!(event.target instanceof Node) || !pendingTrigger.contains(event.target))) cancelPending()
  }
  const teardown = () => {
    document.removeEventListener('pointerover', onPointerover)
    document.removeEventListener('focusin', onFocusin)
    document.removeEventListener('click', onClick)
    document.removeEventListener('keydown', onKeydown, { capture: true })
    document.removeEventListener('pointerdown', onPointerdown, { capture: true })
  }
  const reach = (event: Event, kind: 'pointerover' | 'focusin' | 'click') => {
    if (inspectionReady) {
      teardown()
      return
    }
    const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>('.inspectable[data-at]') : null
    if (!trigger) return
    const attempt = ++pendingAttempt
    pendingTrigger = trigger
    let left = false
    const onLeave = () => {
      left = true
    }
    if (kind === 'pointerover') trigger.addEventListener('pointerout', onLeave, { once: true })
    void loadInspection().then((mod) => {
      if (kind === 'pointerover') trigger.removeEventListener('pointerout', onLeave)
      if (inspectionReady) teardown()
      if (!mod || !trigger.isConnected) return
      if (attempt !== pendingAttempt) {
        mod.ensureBound(trigger)
        return
      }
      pendingTrigger = null
      if (kind === 'focusin' && document.activeElement !== trigger) return
      if (kind === 'pointerover' && left && !trigger.matches(':hover')) return
      mod.activateTrigger(trigger, kind)
    })
  }
  const onPointerover = (event: Event) => reach(event, 'pointerover')
  const onFocusin = (event: Event) => reach(event, 'focusin')
  const onClick = (event: Event) => reach(event, 'click')
  document.addEventListener('pointerover', onPointerover)
  document.addEventListener('focusin', onFocusin)
  document.addEventListener('click', onClick)
  document.addEventListener('keydown', onKeydown, { capture: true })
  document.addEventListener('pointerdown', onPointerdown, { capture: true })
}
startInspectionBootstrap()

// Live updates: skip `live-update.js` completely on hosted fixed-source builds.
const fixedSources = document.querySelector('meta[name="reader-sources"]')?.getAttribute('content') === 'fixed'
if (!fixedSources) {
  if (document.querySelector('meta[name="reader-context"]')) {
    let leaving = false
    let liveStarted = false
    let liveDelay = 250
    let liveRetry: ReturnType<typeof setTimeout> | undefined
    let probe: EventSource | undefined
    const startLive = (): void => {
      if (leaving || liveStarted) return
      void loadChunk<typeof LiveUpdateModule>('live-update.js').then(
        (mod) => {
          if (leaving || liveStarted) return
          liveStarted = true
          probe?.close()
          probe = undefined
          clearTimeout(liveRetry)
          connectFeatures()
          mod.startLiveUpdates()
        },
        () => {
          if (leaving || liveStarted) return
          // WebKit blocks dynamic module imports while a navigation is pending.
          // Attempt the event stream directly so pending-navigation detection
          // works as expected, then retry loading `live-update.js` if the page stays.
          if (!probe) {
            const events = new EventSource(new URL('./events', import.meta.url).href)
            probe = events
            events.addEventListener(
              'error',
              () => {
                events.close()
                if (probe === events) probe = undefined
              },
              { once: true },
            )
            events.addEventListener(
              'open',
              () => {
                events.close()
                if (probe === events) probe = undefined
                startLive()
              },
              { once: true },
            )
          }
          clearTimeout(liveRetry)
          liveRetry = setTimeout(startLive, liveDelay)
          liveDelay = Math.min(liveDelay * 2, 5_000)
        },
      )
    }
    addEventListener('pagehide', () => {
      leaving = true
      clearTimeout(liveRetry)
      probe?.close()
      probe = undefined
    })
    addEventListener('pageshow', (event) => {
      if (!event.persisted) return
      leaving = false
      if (!liveStarted) startLive()
    })
    startLive()
  }
} else {
  // On fixed-source deployments, restore saved navigation-entry state only if present in history.state.
  const contextContent = document.querySelector<HTMLMetaElement>('meta[name="reader-context"]')?.content
  if (
    contextContent &&
    typeof history.state === 'object' &&
    history.state !== null &&
    'reader' in (history.state as Record<string, unknown>)
  ) {
    const context = JSON.parse(contextContent) as { readonly page: string; readonly visible: string; readonly inspection: string }
    void loadChunk<typeof EntryRestorationModule>('entry-restoration.js').then(
      (mod) => mod.restoreEntry(context),
      () => {},
    )
  }
  // If deploy skew triggers a 409 superseded response, offer a clean native reload without loading `live-update.js`.
  document.addEventListener('reader-superseded', () => {
    const region = document.getElementById('reader-update')
    if (!region) return
    region.hidden = false
    region.dataset.state = 'failed'
    const text = document.createElement('span')
    text.textContent = 'This page has been updated.'
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.readerUpdate = 'failed'
    button.textContent = 'Reload'
    button.addEventListener('click', () => location.reload())
    region.replaceChildren(text, button)
  })
}
