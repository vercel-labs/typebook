import {
  bindTypeInspector,
  dismissTypePreview,
  dismissTypePreviewOnScroll,
  type InspectionBinding,
} from '../shared/type-inspector/binding.ts'
import type { TypeInspector } from '../shared/type-inspector/component.ts'
import type { InspectionContent } from '../shared/type-inspector/content.ts'
import { inspectionTemplate, type InspectionLevelAnswer } from '../shared/type-inspector/demand-view.ts'
import { endpoint, readerContext, siteUrl } from './context.ts'
import { registerOpenInspection } from './inspection-bridge.ts'
import { retainedOccurrence, sourceOccurrence, type SourceOccurrence } from './source-occurrence.ts'

let started = false

/**
 * Names in source pages and source excerpts, inspected with the shared type
 * inspector: hovering, focusing or activating a name previews what the
 * compiler says about it, and the full inspection opens below its line with
 * reading levels and its definition. A name is bound when a reader first
 * reaches it, and the compiler is asked only then.
 *
 * What was loaded belongs to the identity it was answered from: the state of
 * the project that answers for the file. Every level a reader reaches from an
 * inspection is asked for that identity. When the sources change, previews
 * loaded earlier are dropped, to be asked again if a reader returns, and an
 * open inspection is asked again: under the same identity it stays as it is,
 * levels it has not shown included; under another it is replaced at its level,
 * so no level loaded earlier can be shown afterwards.
 */
export function startInspection(): void {
  if (started) return
  started = true
  registerOpenInspection(openInspection)
  if (document.querySelector('meta[name="reader-sources"]')?.getAttribute('content') === 'fixed')
    void import('./entry-restoration.ts').then((mod) => mod.ensureFixedEntryRecorder())
  const reach = (event: Event, replay: () => Event) => {
    const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>('.inspectable[data-at]') : null
    if (!trigger || bindings.has(trigger)) return
    bind(trigger)
    // The binding listens from now on; this first event reaches it too.
    trigger.dispatchEvent(replay())
  }
  document.addEventListener('pointerover', (event) => reach(event, () => new PointerEvent('pointerenter')))
  document.addEventListener('focusin', (event) => reach(event, () => new FocusEvent('focus')))
  // A replaced page part takes its names with it; their inspections go too.
  document.addEventListener('reader-updated', () => {
    dismissTypePreview()
    for (const [trigger, binding] of bindings)
      if (!trigger.isConnected) unbind(trigger)
  })
  document.addEventListener('reader-sources-changed', sourcesChanged)
  addEventListener('scroll', dismissTypePreviewOnScroll, { capture: true, passive: true })
  addEventListener('resize', dismissTypePreview)
  const active = document.activeElement instanceof Element ? document.activeElement.closest<HTMLElement>('.inspectable[data-at]') : null
  if (active && !bindings.has(active)) bind(active)
}

/** Ensures a trigger has inspector listeners attached without opening its preview. */
export function ensureBound(trigger: HTMLElement): void {
  if (trigger.isConnected && !bindings.has(trigger)) bind(trigger)
}

/** Binds a trigger reached before this chunk finished loading and replays the initiating event. */
export function activateTrigger(trigger: HTMLElement, kind: 'pointerover' | 'focusin' | 'click'): void {
  if (!trigger.isConnected) return
  if (!bindings.has(trigger)) bind(trigger)
  const replay =
    kind === 'pointerover'
      ? new PointerEvent('pointerenter')
      : kind === 'focusin'
        ? new FocusEvent('focus')
        : new MouseEvent('click')
  trigger.dispatchEvent(replay)
}

/** An open inline inspection, by the name it inspects, as navigation and live updates keep it. */
export interface OpenInspection {
  readonly file: string
  readonly at: number
  readonly level: number
  /** Absent in history entries saved by earlier readers. */
  readonly occurrence?: SourceOccurrence | undefined
}

const bindings = new Map<HTMLElement, InspectionBinding>()
/** The identity each binding's content was answered from. */
const identities = new Map<HTMLElement, string>()
/** Refreshes run one at a time per name; a revision during one asks for one more. */
const refreshing = new Map<HTMLElement, { again: boolean }>()

/** The inline inspection open on this page, if any. */
export function openInspection(): OpenInspection | undefined {
  for (const [trigger, binding] of bindings) {
    const inline = binding.inline()
    const place = placeOf(trigger)
    if (inline?.isConnected && place) return { ...place, level: inline.readingLevel, occurrence: sourceOccurrence(trigger) }
  }
  return undefined
}

/**
 * Opens the inspection of the same name, at the same level, in the page as it
 * is now. Focus and scrolling stay with the caller, which restores the reading
 * position after the inspector takes its place.
 */
export async function reopenInspection(inspection: OpenInspection | undefined): Promise<TypeInspector | null> {
  if (!inspection) return null
  const trigger = inspection.occurrence
    ? retainedOccurrence(inspection.file, inspection.occurrence)
    : document.querySelector<HTMLElement>(
        `[data-inspection-file="${CSS.escape(inspection.file)}"] .inspectable[data-at="${inspection.at}"]`,
      )
  if (!trigger) return null
  const binding = bindings.get(trigger) ?? bind(trigger)
  try {
    return await binding.reopen(inspection.level, { focus: false })
  } catch {
    // The page changed before the answer came; the update that follows reopens it again.
    return null
  }
}

function bind(trigger: HTMLElement): InspectionBinding {
  const binding = bindTypeInspector(trigger, () => inspect(trigger), { mountInline: (inspector) => mount(trigger, inspector) })
  bindings.set(trigger, binding)
  return binding
}

function unbind(trigger: HTMLElement): void {
  bindings.get(trigger)?.dispose()
  bindings.delete(trigger)
  identities.delete(trigger)
}

function placeOf(trigger: HTMLElement): { readonly file: string; readonly at: number } | undefined {
  const file = trigger.closest<HTMLElement>('[data-inspection-file]')?.dataset.inspectionFile
  return file ? { file, at: Number(trigger.dataset.at) } : undefined
}

function sourcesChanged(): void {
  for (const [trigger, binding] of [...bindings]) {
    if (binding.inline()?.isConnected) void refresh(trigger)
    else unbind(trigger)
  }
}

/**
 * Asks again for the level the open inspector shows. Only the inspector that
 * is open when the answer arrives is changed: one closed meanwhile stays
 * closed, and one already replaced is left to its replacement.
 */
async function refresh(trigger: HTMLElement): Promise<void> {
  const running = refreshing.get(trigger)
  if (running) {
    running.again = true
    return
  }
  const state = { again: true }
  refreshing.set(trigger, state)
  try {
    while (state.again) {
      state.again = false
      await refreshOnce(trigger)
    }
  } finally {
    refreshing.delete(trigger)
  }
}

async function refreshOnce(trigger: HTMLElement): Promise<void> {
  const binding = bindings.get(trigger)
  const inline = binding?.inline()
  const place = placeOf(trigger)
  if (!binding || !inline?.isConnected || !place) return
  const level = inline.readingLevel
  const open = () => bindings.get(trigger) === binding && binding.inline() === inline && inline.isConnected
  let response: Response
  try {
    response = await fetch(inspectionUrl(place.file, place.at, level))
  } catch {
    if (open()) inline.retryLoad = () => void replace(trigger, place, level, true)
    return
  }
  if (!open()) return
  // The page itself changed; its update replaces the inspector in the new page.
  if (response.status === 409) return
  if (!response.ok) {
    // Never left looking current: the inspector says it could not be brought up to date.
    inline.retryLoad = () => void replace(trigger, place, level, true)
    return
  }
  const answer = (await response.json()) as Answer
  if (!open() || answer.identity === identities.get(trigger)) return
  await replace(trigger, place, level, inline.matches(':focus-within'))
}

/** A new inspection of the same name at the same level, from the current identity. */
async function replace(trigger: HTMLElement, place: { readonly file: string; readonly at: number }, level: number, focus: boolean): Promise<void> {
  const occurrence = sourceOccurrence(trigger)
  unbind(trigger)
  const reopened = await reopenInspection({ ...place, level, occurrence })
  if (focus) reopened?.focus({ preventScroll: true })
}

interface Answer extends InspectionLevelAnswer {
  readonly identity: string
  readonly name: string
  readonly documentation: string
  readonly definition: string | undefined
}

/** Asks the reader about one name, for the page as it is shown. */
async function inspect(trigger: HTMLElement): Promise<InspectionContent | null> {
  const place = placeOf(trigger)
  if (!place) return null
  const response = await fetch(inspectionUrl(place.file, place.at, 0))
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Inspection: HTTP ${response.status}`)
  const answer = (await response.json()) as Answer
  identities.set(trigger, answer.identity)
  const documentation = answer.documentation
    ? [inspectionTemplate({ html: answer.documentation, text: documentationText(answer.documentation) })]
    : []
  return {
    name: trigger.textContent ?? answer.name,
    subject: null,
    declaration: false,
    views: [inspectionTemplate(answer.view, answer.limit)],
    documentation,
    definition: answer.definition ? siteUrl(answer.definition).href : null,
    ...(answer.next ? { expansion: { next: new URL(answer.next, endpoint('inspection')).href, multiple: answer.multiple } } : {}),
  }
}

function inspectionUrl(file: string, at: number, level: number): string {
  const context = readerContext()
  const url = endpoint('inspection')
  url.searchParams.set('file', file)
  url.searchParams.set('at', String(at))
  url.searchParams.set('level', String(level))
  if (context) {
    url.searchParams.set('page', context.page)
    url.searchParams.set('visible', context.visible)
  }
  return url.href
}

function documentationText(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  return template.content.textContent ?? ''
}

/**
 * The full inspection goes below the name's line: in a Files page, after the
 * line; in an excerpt, after the excerpt, whose lines are not separate elements.
 */
function mount(trigger: HTMLElement, inspector: HTMLElement): void {
  const frame = trigger.closest('[data-inspection-file]')
  frame?.querySelector('harness-type-inspector[data-mode="inline"]')?.remove()
  const line = trigger.closest('.source-line') ?? trigger.closest('.code-block')
  line?.after(inspector)
}
