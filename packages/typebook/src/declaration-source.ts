import { realpathSync, statSync } from 'node:fs'
import { SourceMap, type SourceMapPayload } from 'node:module'
import path from 'node:path'
import type { Reads } from './answers.ts'
import { isContainedFile, isListed, isRecognizedSource } from './source-files.ts'
import { isSourcePath } from './source-paths.ts'
import type { SourceTree } from './sources.ts'

export interface AuthoredSource {
  readonly file: string
  readonly line: number
  readonly mapped: true
}

/** Package source pages are admitted individually by a documented declaration's map. */
export function isPackageSource(file: string): boolean {
  if (!isSourcePath(file)) return false
  const segments = file.split('/')
  // The previous matcher selected the last node_modules boundary. Prefixes
  // may name another package, but may not contain dot-prefixed directories.
  let boundary = -1
  let hiddenPrefix = false
  let hiddenAtBoundary = false
  for (const [index, segment] of segments.entries()) {
    if (segment === 'node_modules') {
      boundary = index
      hiddenAtBoundary = hiddenPrefix
    }
    if (segment.startsWith('.')) hiddenPrefix = true
  }
  if (boundary < 0 || hiddenAtBoundary || segments.length - boundary < 3) return false
  const packageStart = boundary + 1
  const first = segments[packageStart]!
  const scoped = first.startsWith('@') && first.length > 1 && segments.length - packageStart > 2
  const sourceStart = packageStart + (scoped ? 2 : 1)
  // A source suffix must remain a single line, as the old matcher intended.
  // Reject a trailing line terminator too rather than accepting a partial name.
  if (/[\r\n\u2028\u2029]/.test(segments.slice(sourceStart).join('/'))) return false
  return isRecognizedSource(segments.slice(packageStart).join('/'))
}

function read(tree: SourceTree, reads: Reads, file: string): string | undefined {
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  return tree.read(file).text
}

/** Resolve an emitted declaration's exact position without changing its public type. */
export function declarationSource(tree: SourceTree, reads: Reads, file: string, position: number): AuthoredSource | undefined {
  if (!/\.d\.[cm]?ts$/.test(file)) return undefined
  const text = read(tree, reads, file)
  if (text === undefined) return undefined
  const reference = [...text.matchAll(/^\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/gm)].at(-1)?.[1]
  if (!reference || /^(?:[a-z]+:|\/|\\)/i.test(reference)) return undefined
  try {
    const declaration = path.resolve(tree.root, file)
    const mapFile = path.resolve(path.dirname(declaration), decodeURIComponent(reference))
    // Maps are local build artifacts; they do not authorize arbitrary file reads.
    const packageAt = declaration.lastIndexOf(`${path.sep}node_modules${path.sep}`)
    const packageParts = packageAt < 0 ? undefined : declaration.slice(packageAt + '/node_modules/'.length).split(path.sep)
    const packageName = packageParts && packageParts.slice(0, packageParts[0]!.startsWith('@') ? 2 : 1).join('/')
    const packageRoot = packageName && path.join(declaration.slice(0, packageAt), 'node_modules', packageName)
    const boundary = realpathSync(packageRoot || tree.root)
    const inside = (absolute: string) => {
      const relative = path.relative(boundary, realpathSync(absolute))
      return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
    }
    if (!inside(mapFile)) return undefined
    const serialized = read(tree, reads, tree.relative(mapFile))
    if (!serialized) return undefined
    const payload = JSON.parse(serialized) as SourceMapPayload
    if (payload.version !== 3 || typeof payload.mappings !== 'string' || !Array.isArray(payload.sources) ||
        !payload.sources.every((source) => typeof source === 'string') ||
        (payload.sourceRoot !== undefined && typeof payload.sourceRoot !== 'string')) return undefined
    const sourceRoot = payload.sourceRoot || ''
    if (/^[a-z]+:/i.test(sourceRoot) || payload.sources.some((source) => /^[a-z]+:/i.test(source))) return undefined
    const before = text.slice(0, position)
    const line = before.split('\n').length - 1
    const column = before.length - before.lastIndexOf('\n') - 1
    const map = new SourceMap({ ...payload, sourceRoot: '', sources: payload.sources.map((source) => path.resolve(path.dirname(mapFile), sourceRoot, source)) })
    const entry = map.findEntry(line, column)
    if (!('originalSource' in entry) || entry.generatedLine !== line || !inside(entry.originalSource)) return undefined
    const target = entry.originalSource
    let relative = tree.relative(target)
    if (packageRoot && packageName) {
      const inPackage = path.relative(packageRoot, target).split(path.sep).join('/')
      if (!isRecognizedSource(inPackage) || !/\.[cm]?tsx?$/.test(inPackage) || /\.d\.[cm]?ts$/.test(inPackage)) return undefined
      // Preserve the importing project's package identity, not pnpm's storage path.
      const firstModules = file.indexOf('node_modules/')
      const prefix = firstModules >= 0 && !file.startsWith('../') ? file.slice(0, firstModules) : ''
      relative = `${prefix}node_modules/${packageName}/${inPackage}`
      if (!isPackageSource(relative) || realpathSync(path.join(tree.root, relative)) !== realpathSync(target)) return undefined
    } else if (!isRecognizedSource(relative) || !isListed(tree, reads, relative) || !isContainedFile(tree.root, relative)) return undefined
    if (!statSync(target).isFile()) return undefined
    const original = read(tree, reads, relative)
    if (original === undefined || entry.originalLine < 0 || entry.originalLine >= original.split('\n').length) return undefined
    return { file: relative, line: entry.originalLine + 1, mapped: true }
  } catch {
    // Missing, malformed or unavailable maps retain the declaration fallback.
    return undefined
  }
}

/** Display package identity rather than an installation/store path. */
export function sourceLabel(file: string): string {
  const index = file.lastIndexOf('node_modules/')
  return index < 0 ? file : file.slice(index + 'node_modules/'.length)
}
