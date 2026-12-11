import type { ReaderContext } from '../reader-protocol.ts'
import { readerContext } from './context.ts'
import type { HarnessDeclaration } from './declaration.ts'
import { focusKey, restoreFocus } from './focus.ts'
import { currentOpenInspection, reopenOpenInspection } from './inspection-bridge.ts'
import { entryRestoration, withEntry, type ReaderEntry } from './navigation-entry.ts'
import { readingAnchor, restoreReadingAnchor } from './reading-position.ts'

let fixedRecorderInstalled = false

function declarations(): HarnessDeclaration[] {
  return [...document.querySelectorAll<HarnessDeclaration>('main harness-declaration')]
}

/**
 * Records the reader's place in this navigation entry as they leave. When the
 * back/forward cache keeps the page, nothing more is needed; when returning
 * builds a new document, `restoreEntry` uses this record.
 */
export function recordEntry(): void {
  const context = readerContext()
  const main = document.querySelector<HTMLElement>('[data-reader-part="main"]')
  if (!context || !main) return
  const entry: ReaderEntry = {
    context,
    declarations: declarations().flatMap((declaration) =>
      typeof declaration.state?.level === 'number' ? [declaration.state] : [],
    ),
    anchor: readingAnchor(main),
    focus: focusKey(),
    inspection: currentOpenInspection(),
  }
  try {
    history.replaceState(withEntry(history.state, entry), '')
  } catch (error) {
    console.warn('The reading position could not be recorded for this page', error)
  }
}

/**
 * A new document for an entry the reader is returning to: the page is current,
 * so each definition asks the current sources for the level the reader had
 * reached, through the same expansion path a press of + uses. Then the reading
 * block and focus return. Nothing rendered earlier is reused.
 */
export async function restoreEntry(context: ReaderContext): Promise<void> {
  const elements = declarations()
  const names = new Set(elements.map((declaration) => declaration.dataset.declaration ?? '').filter(Boolean))
  const restoration = entryRestoration(history.state, context, names)
  if (!restoration) return
  if (restoration.levels.length) {
    await import('./declaration.ts')
    await customElements.whenDefined('harness-declaration')
  }
  const present = new Map(declarations().map((declaration) => [declaration.name, declaration]))
  // The browser restores scroll for a rebuilt entry when loading completes; the
  // reading block is placed after that, and after levels change the layout.
  if (document.readyState !== 'complete') await new Promise((resolve) => addEventListener('load', resolve, { once: true }))
  await Promise.all(restoration.levels.map((state) => present.get(state.name)?.expandTo(state.level)))
  // The inspection is asked again, so it shows the current sources; the reading block is placed after it opens.
  await reopenOpenInspection(restoration.inspection)
  const main = document.querySelector<HTMLElement>('[data-reader-part="main"]')
  if (main) restoreReadingAnchor(main, restoration.anchor)
  restoreFocus(restoration.focus)
}

/** Installs a `pagehide` entry recorder on fixed-source pages once a reader expands a declaration or opens an inspection. */
export function ensureFixedEntryRecorder(): void {
  if (fixedRecorderInstalled) return
  fixedRecorderInstalled = true
  addEventListener('pagehide', recordEntry)
}
