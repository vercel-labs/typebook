import {
  ProtocolError,
  maximumQueryPathLength,
  parseUpdateRequest,
  type PreparedDeclaration,
  type UpdateAnswer,
  type UpdateRequest,
} from './reader-protocol.ts'
import { Reads } from './answers.ts'
import { escapeHtml } from './html.ts'
import type { InspectionLookup } from './inspection-manifest.ts'
import type { QuerySite } from './query-site.ts'
import type { DocumentationSite } from './site.ts'
import type { SourceTree } from './sources.ts'

/**
 * The reader's questions to a running site: a name's inspection, a
 * definition's next levels, and a page prepared again with the reader's
 * expanded definitions. Each is answered from one source state. The dev
 * server and the hosted query function answer them with this same code.
 */
export type QueryRoute = 'inspection' | 'expansion' | 'update'

export interface QueryAnswer {
  readonly status: number
  readonly value: unknown
}

export interface QueryOptions {
  /** Precomputed build-time page visibility and offered offsets for fixed-source hosting. */
  readonly inspectionManifest?: InspectionLookup | undefined
  /** Whether served HTML documents carry portable (`build`-mode) client fingerprints. */
  readonly portable?: boolean | undefined
}

export function queryRoute(route: string): QueryRoute | undefined {
  const name = route.startsWith('_reader/') ? route.slice('_reader/'.length) : undefined
  return name === 'inspection' || name === 'expansion' || name === 'update' ? name : undefined
}

export async function answerQuery(
  site: QuerySite | DocumentationSite,
  tree: SourceTree,
  route: QueryRoute,
  url: URL,
  method: string,
  body: () => Promise<string>,
  options: QueryOptions = {},
): Promise<QueryAnswer> {
  if (route === 'update') {
    if (method !== 'POST') return { status: 405, value: { status: 'method' } }
    let update: UpdateRequest
    try {
      update = parseUpdateRequest(JSON.parse(await body()))
    } catch (error) {
      if (error instanceof ProtocolError || error instanceof SyntaxError) return { status: 400, value: { status: 'invalid', reason: error.message } }
      throw error
    }
    if ('page' in site) return { status: 200, value: await prepare(site, tree, update, options.portable) }
    const entry = options.inspectionManifest?.page(update.page)
    if (!entry) return { status: 200, value: { status: 'missing' } }
    if (entry.visible === update.visible && entry.inspection === update.inspection) return { status: 200, value: { status: 'current' } }
    return { status: 409, value: { status: 'superseded' } }
  }
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, value: { status: 'method' } }
  if (route === 'expansion') {
    const name = url.searchParams.get('declaration') ?? ''
    const level = Number(url.searchParams.get('level') ?? '1')
    const revision = tree.revision
    const inspection = await site.inspectionFreshness()
    if (url.searchParams.get('inspection') !== inspection) return { status: 409, value: { status: 'superseded' } }
    const expansion = await site.expansion(name, Math.max(1, Math.min(level, 8)))
    if (!expansion) return { status: 404, value: { status: 'missing' } }
    // Views and the fingerprint they are reported with must come from one state.
    if (tree.revision !== revision && (await site.inspectionFreshness()) !== inspection) return { status: 409, value: { status: 'superseded' } }
    return { status: 200, value: { status: 'current', inspection, views: expansion.views, limit: expansion.limit } }
  }
  // A name the reader activated, at its place in the page as shown, answered from the current sources.
  const page = url.searchParams.get('page') ?? ''
  const visible = url.searchParams.get('visible')
  const file = url.searchParams.get('file') ?? ''
  const at = Number(url.searchParams.get('at'))
  const level = Number(url.searchParams.get('level') ?? '0')
  // A further level asks for the identity its inspection began with; a changed one is another inspection.
  const asked = url.searchParams.get('identity')
  if (page.length > maximumQueryPathLength || file.length > maximumQueryPathLength) return { status: 400, value: { status: 'invalid' } }
  if (!Number.isInteger(at) || at < 0 || !Number.isInteger(level) || level < 0 || level > maximumLevel) return { status: 400, value: { status: 'invalid' } }
  // Only a file the project publishes is asked about; any other is never read.
  if (!(await site.isInspectable(file, new Reads()))) return { status: 404, value: { status: 'missing' } }
  for (;;) {
    const revision = tree.revision
    // Offsets belong to the page they were rendered in; a changed page has other offsets. On
    // fixed-source deployments, the build-time inspection manifest validates visibility and
    // offered offsets in O(1) without re-rendering the page. Live dev/serve falls back to
    // `site.publishedPage(page)`.
    if (options.inspectionManifest) {
      const entry = options.inspectionManifest.page(page)
      if (!entry || entry.visible !== visible) return { status: 409, value: { status: 'superseded' } }
      if (!options.inspectionManifest.offers(page, file, at)) return { status: 404, value: { status: 'missing' } }
    } else if ('publishedPage' in site) {
      const shown = await site.publishedPage(page)
      if (!shown || shown.fingerprint !== visible) return { status: 409, value: { status: 'superseded' } }
      // Only a name the page offers, in the file it names, is asked about.
      if (shown.value?.kind !== 'page' || !offers(shown.value.main, file, at)) return { status: 404, value: { status: 'missing' } }
    } else {
      return { status: 409, value: { status: 'superseded' } }
    }
    // The identity a reader holds an inspection by is its project's freshness: a dependency repaired in place is another inspection.
    const identity = await site.sourceFreshness(file)
    // The levels as far as the one asked, and no further: level 0 when a reader selects the
    // name, a deeper one when they expand to it. What follows it is read from compact displays.
    const inspection = await site.inspectName(file, at, level, page)
    // The level before was offered on a compact display the compiler had cut, and its complete
    // display may not bear that out: it is still cut, or says nothing new.
    const ended = level > 0 && inspection?.views.length === level && ((await site.inspectName(file, at, level - 1, page))?.next ?? false)
    // The levels, documentation and definition come from one state, or are asked again.
    if (tree.revision !== revision || (await site.sourceFreshness(file)) !== identity) continue
    if (asked !== null && asked !== identity) return { status: 409, value: { status: 'superseded', identity } }
    const view = inspection?.views[ended ? level - 1 : level]
    if (!inspection || !view || !identity) return { status: 404, value: { status: 'missing' } }
    const further = new URL(url)
    further.searchParams.set('level', String(level + 1))
    further.searchParams.set('identity', identity)
    return {
      status: 200,
      value: {
        status: 'current',
        identity,
        name: inspection.name,
        view,
        // No level came of the one asked: `view` is the level before it again, the last, with why.
        ...(ended && { ended }),
        // Relative to this endpoint, so it leads to the same reader wherever the site is mounted.
        next: inspection.next ? `inspection${further.search}` : null,
        // Why the last level is last, when a deeper one says more that the reader does not show.
        limit: inspection.limit,
        multiple: inspection.multiple,
        documentation: inspection.documentation,
        definition: inspection.definition,
      },
    }
  }
}

/** Native hover verbosity ends at 3; levels beyond what the reader can reach are not asked. */
const maximumLevel = 8

/**
 * Whether a page's markup offers the name at `at` in `file`: a
 * `data-inspection-file` element naming the file, holding a `data-at` mark at
 * that offset.
 */
export function offers(main: string, file: string, at: number): boolean {
  const attribute = `data-inspection-file="${escapeHtml(file)}"`
  for (let start = main.indexOf(attribute); start >= 0; start = main.indexOf(attribute, start + 1)) {
    // The element's own markup runs to the next element that names a file, or the end.
    const next = main.indexOf('data-inspection-file="', start + attribute.length)
    if (main.slice(start, next < 0 ? undefined : next).includes(`data-at="${at}"`)) return true
  }
  return false
}

/**
 * The page and the reader's expanded definitions, prepared from one source state.
 * If the sources move while preparing, preparation starts again.
 */
async function prepare(site: DocumentationSite, tree: SourceTree, update: UpdateRequest, portable?: boolean): Promise<UpdateAnswer> {
  for (;;) {
    const revision = tree.revision
    // An address the site does not publish is answered with its not-found page, which is not remembered.
    const page = await site.page(update.page)
    if (!page.value) return { status: 'missing' }
    if (page.value.kind === 'redirect') {
      if (tree.revision !== revision) continue
      return { status: 'moved', to: page.value.to, hashes: page.value.hashes }
    }
    const inspection = await site.inspectionFor(page.value)
    const currentClient =
      typeof site.clientFor === 'function' ? await site.clientFor(page.value, { portable }) : undefined
    if ((update.client ?? undefined) !== (currentClient ?? undefined)) {
      if (tree.revision !== revision) continue
      return { status: 'reload' }
    }
    if (page.fingerprint === update.visible && inspection === update.inspection) return { status: 'current' }
    if (
      currentClient !== undefined &&
      (page.value.layout === 'stage' || page.value.layout === 'chromeless') &&
      page.fingerprint !== update.visible
    ) {
      if (tree.revision !== revision) continue
      return { status: 'reload' }
    }
    const present = new Set(page.value.declarations)
    const declarations: PreparedDeclaration[] = await Promise.all(
      update.declarations.filter(({ level }) => level > 0).map(async ({ name, level }) => {
        // A definition can disappear or move after an edit. Preserve that
        // restoration result without expanding a name from another page.
        if (!present.has(name)) return { name, level: 0, restored: false, view: null }
        const views = (await site.expansion(name, level))?.views ?? []
        const view = views[level - 1]
        if (view) return { name, level, restored: true, view }
        return { name, level: views.length, restored: false, view: views.at(-1) ?? null }
      }),
    )
    if (tree.revision !== revision) continue
    const { title, main, navigation, outline } = page.value
    return {
      status: 'prepared',
      revision,
      page: update.page,
      visible: page.fingerprint,
      inspection,
      ...(currentClient !== undefined ? { client: currentClient } : {}),
      title,
      main,
      navigation,
      outline,
      declarations,
    }
  }
}
