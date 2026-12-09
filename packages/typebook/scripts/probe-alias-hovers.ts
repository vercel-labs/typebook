// Records compact compiler hovers at the declaration name for each reader verbosity
// (currently 0–3) plus the lookahead (4) used to detect a depth limit. Raw display
// comparisons include the whole signature, including the compiler's `function` prefix.
// `currentReader` records the views and limits reached by fully expanding the first
// definition on its API page. The site uses its normal hover budgets for those views.
//   node scripts/probe-alias-hovers.ts <root> <out.json> <Module.name>...
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { CompilerCloseError } from '../src/compiler-server.ts'
import { hoverLengths } from '../src/hover-budget.ts'
import { definitions } from '../src/declarations.ts'
import { comparable } from '../src/display-text.ts'
import { maximumVerbosity } from '../src/expansion.ts'
import { CodeHighlighter } from '../src/highlight.ts'
import { hasElisions } from '../src/inspection.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

const [rootArgument, outArgument, ...requested] = process.argv.slice(2)
if (!rootArgument || !outArgument || !requested.length) {
  console.error('Usage: node scripts/probe-alias-hovers.ts <root> <out.json> <Module.name>...')
  process.exit(2)
}
const site = new DocumentationSite(new SourceTree(path.resolve(rootArgument)), await CodeHighlighter.create())
const reportable = (_key: string, value: unknown): unknown =>
  value instanceof Error ? { name: value.name, message: value.message } : value

const verbosities = Array.from({ length: maximumVerbosity + 2 }, (_, verbosity) => verbosity)

const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  hoverBudget: 'compact',
  maximumHoverLength: hoverLengths.compact,
  verbosities,
  maximumVerbosity,
}
try {
  const catalog = (await site.caches.catalog.get('')).value
  const compiler = await site.compiler()
  const declarations: unknown[] = []
  for (const reference of requested) {
    const qualified = catalog.names[reference] ?? (catalog.declarations[reference] ? reference : undefined)
    const index = (await site.caches.index.get('')).value
    const declaration = qualified ? index.declarations[qualified] : undefined
    if (!declaration) {
      declarations.push({ reference, error: 'not in the catalog' })
      continue
    }
    const model = (await site.caches.declaration.get(declaration.qualifiedName)).value
    const authored = comparable(model.signature.text)
    const distinctDisplays = new Set<string>()
    const levels = []
    for (const verbosity of verbosities) {
      const raw = await compiler.use((state) => compiler.rawHover(state, declaration.site.file, declaration.site.position, verbosity, 'compact'))
      const display = raw ? /^(`{3,})typescript\n([\s\S]*?)\n\1/.exec(raw.contents.value)?.[2] : undefined
      const key = display === undefined ? undefined : comparable(display)
      if (key !== undefined) distinctDisplays.add(key)
      levels.push({
        verbosity,
        raw,
        display,
        hasMetadata: raw !== null && Object.hasOwn(raw, 'canIncreaseVerbosity'),
        canIncreaseVerbosity: raw?.canIncreaseVerbosity,
        displayLength: display?.length,
        rawLength: raw === null ? null : JSON.stringify(raw).length,
        elided: display === undefined ? undefined : hasElisions(display, 'compact'),
        equalsAuthored: key === undefined ? undefined : key === authored,
      })
    }
    const address = definitions(model)[0]!.address
    const { expandable } = (await site.caches.availability.get(address)).value
    // Verbosity zero can contribute the first view.
    const expansion = expandable ? await site.expansion(address, maximumVerbosity + 1) : { views: [], limit: null }
    declarations.push({
      reference,
      qualifiedName: declaration.qualifiedName,
      kind: declaration.kind,
      site: declaration.site,
      authored: model.signature.text,
      levels,
      distinctDisplays: distinctDisplays.size,
      currentReader: expansion
        ? {
            address,
            expandable,
            views: expansion.views.map((view) => ({ level: view.level, next: view.next, limit: view.limit ?? null, length: view.text.length, text: view.text })),
            limit: expansion.limit,
          }
        : { address, expandable, error: 'the site has no definition at this address' },
    })
  }
  report['declarations'] = declarations
} catch (error) {
  report['error'] = error
  process.exitCode = 1
} finally {
  try {
    report['release'] = (await site.close()) ?? 'no compiler was started'
    const release = report['release']
    if (typeof release === 'object' && release !== null && 'clean' in release && !release.clean) process.exitCode = 1
  } catch (error) {
    report['releaseError'] = error
    if (error instanceof CompilerCloseError) report['release'] = error.release
    process.exitCode = 1
  }
  report['finishedAt'] = new Date().toISOString()
  writeFileSync(outArgument, JSON.stringify(report, reportable, 2) + '\n')
  console.log(`wrote ${outArgument}`)
}
