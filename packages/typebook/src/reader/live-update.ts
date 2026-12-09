import { importFoldState, initializeImportFolds } from './import-folds.ts'
import { parseUpdateAnswer, revisionStreamRenewalMs, revisionStreamRetryMs, type PreparedPage, type ReaderContext, type UpdateAnswer, type UpdateRequest } from '../reader-protocol.ts'
import { adoptContext, endpoint, readerContext } from './context.ts'
import type { HarnessDeclaration } from './declaration.ts'
import { focusKey, restoreFocus } from './focus.ts'
import { openInspection, reopenInspection } from './inspection.ts'
import { entryRestoration, withEntry, type ReaderEntry } from './navigation-entry.ts'
import { readingAnchor, restoreReadingAnchor } from './reading-position.ts'

/** The reader answered, but the update could not be used; the page says so. */
interface Failed {
  readonly status: 'failed'
  readonly reason: string
}

let events: EventSource | undefined
let preparing: Promise<void> | undefined
let again = false
let offered: PreparedPage | undefined
let reconnect: ReturnType<typeof setTimeout> | undefined
let renewal: ReturnType<typeof setTimeout> | undefined
let retryDelay = revisionStreamRetryMs
let lastReady: { readonly revision: number; readonly lifetime: string } | undefined
let leaving = false
/** A later source notification or update request makes an older reply inapplicable. */
let requestSequence = 0

/**
 * Keeps the open page consistent with the sources while they are edited. When the
 * source state changes, the server prepares this page and the reader's expanded
 * definitions together; the reader replaces them in one step and keeps its place.
 * If replacing now would interrupt the reader, the update is offered instead.
 */
export function startLiveUpdates(): void {
  const context = readerContext()
  if (!context) return
  // Hosted output says its sources never change: it asks for no updates, and only
  // records and restores the reader's place.
  const fixed = document.querySelector('meta[name="reader-sources"]')?.getAttribute('content') === 'fixed'
  if (!fixed) {
    connect()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') disconnect()
      else {
        connect()
      }
    })
  }
  void restoreEntry(context)
  addEventListener('pagehide', () => {
    recordEntry()
    leave()
  })
  addEventListener('pageshow', (event) => {
    if (!event.persisted || fixed) return
    leaving = false
    connect()
  })
  document.addEventListener('reader-superseded', () => void prepare({ offerOnly: true }))
}

/**
 * Records the reader's place in this navigation entry as they leave. When the
 * back/forward cache keeps the page, nothing more is needed; when returning
 * builds a new document, `restoreEntry` uses this record.
 */
function recordEntry(): void {
  const context = readerContext()
  const main = document.querySelector<HTMLElement>('[data-reader-part="main"]')
  if (!context || !main) return
  const entry: ReaderEntry = {
    context,
    declarations: declarations().map((declaration) => declaration.state),
    anchor: readingAnchor(main),
    focus: focusKey(),
    inspection: openInspection(),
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
async function restoreEntry(context: ReaderContext): Promise<void> {
  const present = new Map(declarations().map((declaration) => [declaration.name, declaration]))
  const restoration = entryRestoration(history.state, context, new Set(present.keys()))
  if (!restoration) return
  // The browser restores scroll for a rebuilt entry when loading completes; the
  // reading block is placed after that, and after levels change the layout.
  if (document.readyState !== 'complete') await new Promise((resolve) => addEventListener('load', resolve, { once: true }))
  await Promise.all(restoration.levels.map((state) => present.get(state.name)?.expandTo(state.level)))
  // The inspection is asked again, so it shows the current sources; the reading block is placed after it opens.
  await reopenInspection(restoration.inspection)
  const main = document.querySelector<HTMLElement>('[data-reader-part="main"]')
  if (main) restoreReadingAnchor(main, restoration.anchor)
  restoreFocus(restoration.focus)
}

function connect(): void {
  if (leaving || events || document.visibilityState === 'hidden') return
  const connection = new EventSource(endpoint('events'))
  events = connection
  const recover = () => {
    if (events !== connection) return
    disconnect()
    reconnect = setTimeout(() => {
      reconnect = undefined
      connect()
    }, retryDelay)
    retryDelay = Math.min(retryDelay * 2, 5_000)
  }
  const expectRenewal = () => {
    clearTimeout(renewal)
    // Downloads and 204 responses can silently strand an EventSource, even
    // while it reports OPEN. Our server ends each stream regularly; two missed
    // renewal cycles establish that this connection needs replacing.
    renewal = setTimeout(recover, 2 * (revisionStreamRenewalMs + revisionStreamRetryMs))
  }
  expectRenewal()
  connection.addEventListener('ready', (event) => {
    if (events !== connection) return
    retryDelay = revisionStreamRetryMs
    expectRenewal()
    const state = JSON.parse((event as MessageEvent<string>).data) as { revision: number; lifetime: string }
    // The initial document may have been served before an edit. Subsequent
    // unchanged renewals do no work, but a new server can also start at zero.
    if (!lastReady || state.revision !== lastReady.revision || state.lifetime !== lastReady.lifetime) {
      sourcesChanged()
      void prepare()
    }
    lastReady = state
  })
  connection.addEventListener('revision', (event) => {
    if (events !== connection) return
    const { revision } = JSON.parse((event as MessageEvent<string>).data) as { revision: number }
    if (lastReady) lastReady = { ...lastReady, revision }
    sourcesChanged()
    void prepare()
  })
  connection.addEventListener('error', () => {
    // A refused connection retries itself. HTTP 404/502 can instead terminate
    // EventSource while a managed reader is restarting; recreate it at a bounded rate.
    if (events !== connection) return
    if (connection.readyState === EventSource.CLOSED) recover()
    else expectRenewal()
  })
}

function disconnect(): void {
  events?.close()
  events = undefined
  clearTimeout(reconnect)
  reconnect = undefined
  clearTimeout(renewal)
  renewal = undefined
}

/** An abandoned page owns neither an outstanding answer nor another queued update. */
function leave(): void {
  leaving = true
  requestSequence++
  again = false
  lastReady = undefined
  disconnect()
}

/**
 * The sources may have changed since anything else on the page last asked:
 * answers kept outside the page's parts, such as the search catalog, are
 * replaced by asking again.
 */
function sourcesChanged(): void {
  requestSequence++
  document.dispatchEvent(new CustomEvent('reader-sources-changed'))
}

async function prepare(options: { readonly offerOnly?: boolean } = {}): Promise<void> {
  if (leaving) return
  if (preparing) {
    again = true
    return preparing
  }
  preparing = (async () => {
    do {
      again = false
      const answer = await request()
      if (!answer) continue
      if (answer.status === 'failed') {
        fail(answer.reason)
        continue
      }
      if (answer.status === 'moved') {
        move(answer.to, answer.hashes)
        return
      }
      if (answer.status !== 'prepared') {
        if (answer.status === 'current') hideOffer()
        continue
      }
      if (offered || options.offerOnly || interrupts(answer)) offer(answer)
      else apply(answer)
    } while (again)
  })()
  try {
    await preparing
  } finally {
    preparing = undefined
  }
}

async function request(): Promise<UpdateAnswer | Failed | undefined> {
  if (leaving) return undefined
  const context = readerContext()
  if (!context) return undefined
  const sequence = ++requestSequence
  const stillCurrent = () => sequence === requestSequence && context === readerContext()
  for (;;) {
    const update: UpdateRequest = { ...context, declarations: expandedDeclarations() }
    let response: Response | undefined
    let text: string
    try {
      response = await fetch(endpoint('update'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(update),
      })
      text = await response.text()
    } catch {
      if (!stillCurrent()) return undefined
      // The status is already an answer, even if its diagnostic body was lost.
      if (response && !response.ok) return { status: 'failed', reason: `the reader answered ${response.status}` }
      // No answer arrived. The reader may be restarting, or the browser may
      // have cancelled work before pagehide (even for a download that keeps
      // this document). Keep the page and ask again on the next stream ready.
      lastReady = undefined
      again = false
      return undefined
    }
    if (!stillCurrent()) return undefined
    try {
      if (!response.ok) return { status: 'failed', reason: `the reader answered ${response.status} ${text.slice(0, 200)}` }
      const answer = parseUpdateAnswer(JSON.parse(text))
      // The reader may have expanded or collapsed a definition while this page
      // was being prepared. Ask for their current levels before replacing it.
      if (answer.status === 'prepared' && JSON.stringify(update.declarations) !== JSON.stringify(expandedDeclarations())) continue
      return answer
    } catch (error) {
      return stillCurrent() ? { status: 'failed', reason: error instanceof Error ? error.message : String(error) } : undefined
    }
  }
}

function expandedDeclarations(): UpdateRequest['declarations'] {
  return declarations().map((declaration) => declaration.state).filter(({ level }) => level > 0)
}

function declarations(): HarnessDeclaration[] {
  return [...document.querySelectorAll<HarnessDeclaration>('main harness-declaration')]
}

/**
 * Replacing the page now would take something away from the reader: an answer
 * they are waiting for, a menu they opened, text they selected, or a reading level
 * that no longer exists.
 */
function interrupts(prepared: PreparedPage): boolean {
  if (declarations().some((declaration) => declaration.busy)) return true
  if (document.querySelector('main :popover-open')) return true
  const selection = getSelection()
  if (selection && !selection.isCollapsed && document.querySelector('main')?.contains(selection.anchorNode)) return true
  return prepared.declarations.some((declaration) => !declaration.restored)
}

function apply(prepared: PreparedPage): void {
  const main = document.querySelector<HTMLElement>('[data-reader-part="main"]')
  if (!main) return
  const folds = importFoldState()
  const anchor = readingAnchor(main)
  const focused = focusKey()
  const inspection = openInspection()
  const replace = (part: string, markup: string) => {
    const element = document.querySelector(`[data-reader-part="${part}"]`)
    if (element && element.innerHTML !== markup) element.innerHTML = markup
  }
  // Navigation state is reapplied on reader-updated; it isn't a source change.
  main.querySelector('[data-callout-current]')?.removeAttribute('data-callout-current')
  if (main.innerHTML !== prepared.main) main.innerHTML = prepared.main
  replace('navigation', prepared.navigation)
  replace('outline', prepared.outline)
  document.title = document.title.replace(/^.*?( \| [^|]*)$/, `${prepared.title}$1`)
  for (const declaration of declarations()) {
    const state = prepared.declarations.find((candidate) => candidate.name === declaration.name)
    if (state) declaration.restore(state.level, state.view)
  }
  adoptContext({ page: prepared.page, visible: prepared.visible, inspection: prepared.inspection })
  initializeImportFolds(folds)
  restoreReadingAnchor(main, anchor)
  restoreFocus(focused)
  hideOffer()
  document.dispatchEvent(new CustomEvent('reader-updated'))
  // An open inspection returns in the new page, answered from its sources; the reading block stays put.
  if (inspection)
    void reopenInspection(inspection).then((reopened) => {
      if (!reopened) return
      restoreReadingAnchor(main, anchor)
      if (focused === 'inspector') restoreFocus(focused)
    })
}

function offer(prepared: PreparedPage): void {
  offered = prepared
  show('offer', 'The sources changed. This page shows the earlier version.', 'Update page', () => void accept())
}

async function accept(): Promise<void> {
  const answer = await request()
  if (!answer) return
  offered = undefined
  if (answer.status === 'prepared') apply(answer)
  else if (answer.status === 'moved') move(answer.to, answer.hashes)
  else if (answer.status === 'failed') fail(answer.reason)
  else hideOffer()
}

/**
 * The reader returned an error or an unusable answer. Keep the version already
 * shown, explain that failure, and offer a reload.
 */
function fail(reason: string): void {
  offered = undefined
  console.error('The page could not be updated:', reason)
  show('failed', 'This page could not be updated to the current sources.', 'Reload', () => location.reload())
}

/** The definition this page showed is now presented elsewhere; follow it there. */
function move(to: string, hashes: Readonly<Record<string, string>>): void {
  const target = new URL(to, location.href)
  const hash = decodeURIComponent(location.hash.slice(1))
  const mapped = hash ? hashes[hash] : undefined
  if (mapped) target.hash = mapped
  else if (hash && !target.hash) target.hash = hash
  location.replace(target)
}

function show(state: 'offer' | 'failed', message: string, action: string, act: () => void): void {
  const region = document.getElementById('reader-update')
  if (!region) return
  region.hidden = false
  region.dataset.state = state
  const text = document.createElement('span')
  text.textContent = message
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.readerUpdate = state
  button.textContent = action
  button.addEventListener('click', act)
  region.replaceChildren(text, button)
}

function hideOffer(): void {
  offered = undefined
  const region = document.getElementById('reader-update')
  if (region) {
    region.hidden = true
    delete region.dataset.state
  }
}
