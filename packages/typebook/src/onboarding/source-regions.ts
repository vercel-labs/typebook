// Copied from the original reader's onboarding/markdown/source-excerpts.ts: the
// pure region parsing and extraction. Files are read through the reader's source
// tree by the caller, so each read is a recorded dependency.
import path from 'node:path/posix'

export interface SourceRegion {
  name: string
  start: number
  end: number | null
}

const markerPatterns = [
  /^\s*\/\/\s*#(end)?region(?:\s+([\w.-]+))?\s*$/,
  /^\s*\/\*\s*#(end)?region(?:\s+([\w.-]+))?\s*\*\/\s*$/,
  /^\s*\{\/\*\s*#(end)?region(?:\s+([\w.-]+))?\s*\*\/\}\s*$/,
]

/** A visible region boundary must not disappear inside an import fold. */
export function isSourceRegionMarker(line: string): boolean {
  return markerPatterns.some((pattern) => pattern.test(line))
}

export function parseSourceRegions(source: string, filename = 'source') {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const regions = new Map<string, SourceRegion>()
  const stack: SourceRegion[] = []
  const markers = new Set<number>()
  for (const [index, line] of lines.entries()) {
    const marker = markerPatterns
      .map((pattern) => pattern.exec(line))
      .find(Boolean)
    if (!marker) continue
    markers.add(index)
    const [, end, name] = marker
    if (!end) {
      if (!name)
        throw new Error(`${filename}:${index + 1}: region requires a name`)
      if (regions.has(name))
        throw new Error(`${filename}:${index + 1}: duplicate region ${name}`)
      const region: SourceRegion = { name, start: index + 1, end: null }
      regions.set(name, region)
      stack.push(region)
    } else {
      const region = stack.pop()
      if (!region || (name && name !== region.name)) {
        throw new Error(
          `${filename}:${index + 1}: unmatched endregion${name ? ` ${name}` : ''}`,
        )
      }
      region.end = index
    }
  }
  if (stack.length)
    throw new Error(`${filename}: unclosed region ${stack.at(-1)!.name}`)
  return {
    lines,
    regions: regions as Map<string, SourceRegion & { end: number }>,
    markers,
  }
}

export function extractRegion(
  source: string,
  selected: string | undefined,
  filename = 'source',
  showMarkers = false,
) {
  const { lines, regions, markers } = parseSourceRegions(source, filename)
  const region = selected
    ? regions.get(selected)
    : { start: 0, end: lines.length }
  if (!region) throw new Error(`${filename}: missing region ${selected}`)
  const clean = (start: number, end: number) =>
    lines
      .slice(start, end)
      .filter((_, index) => showMarkers || !markers.has(start + index))
      .join('\n')
  const start = region.start - (selected && showMarkers ? 1 : 0)
  const end = region.end + (selected && showMarkers ? 1 : 0)
  const excerpt = clean(start, end)
  if (!excerpt.trim())
    throw new Error(`${filename}: empty region ${selected ?? '(whole file)'}`)
  const before = clean(0, start)
  const after = clean(end, lines.length)
  const contextual = [
    `// @filename: ${path.basename(filename)}`,
    before,
    '// ---cut---',
    excerpt,
    '// ---cut-after---',
    after,
  ].join('\n')
  return { excerpt, contextual, line: start + 1 }
}

/**
 * Where each line of an extracted region is in its file: the 0-based file line
 * of each excerpt line, so a position in the excerpt is a position in the file.
 */
export function regionFileLines(source: string, selected: string | undefined, filename = 'source', showMarkers = false): readonly number[] {
  const { lines, regions, markers } = parseSourceRegions(source, filename)
  const region = selected ? regions.get(selected) : { start: 0, end: lines.length }
  if (!region) throw new Error(`${filename}: missing region ${selected}`)
  const kept: number[] = []
  for (let line = region.start - (selected && showMarkers ? 1 : 0); line < region.end + (selected && showMarkers ? 1 : 0); line++)
    if (showMarkers || !markers.has(line)) kept.push(line)
  return kept
}
