import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Reads } from './answers.ts'
import type { PackageSources } from './examples.ts'
import { inventoryKey, publishedInventory } from './source-files.ts'
import type { SourceTree } from './sources.ts'

/** Written beside the pages: what the site was built by and from. */
export const manifestFile = 'typebook-build.json'

/**
 * What a built site was made from. It names no absolute path and no time, so
 * the same reader, compiler and sources build the same site wherever they are.
 */
export interface BuildManifest {
  readonly format: 1
  readonly reader: { readonly name: string; readonly version: string }
  /** The native compiler's identity: its version and the digest of its executable. */
  readonly compiler: string
  /** The project's root, relative to the site. */
  readonly root: string
  /** The host settings the answers depend on; `serve` answers with the same ones. */
  readonly settings: {
    readonly settingsFile?: string | undefined
    readonly packageSources: PackageSources
    readonly revision?: string | undefined
    /** `fixed` for a site written for hosting, whose pages never ask for updates. */
    readonly sources?: 'fixed' | undefined
  }
  /** Inputs of the published answers and their compiler programs, including reused answers. */
  readonly sources: {
    readonly files: Readonly<Record<string, string>>
    /**
     * Source files consumed exclusively by the client asset bundler (`_client/*`).
     * Tracked so `serve` detects client edits without copying client-only files
     * or packages into Vercel's `query.func` closure.
     */
    readonly clientFiles?: Readonly<Record<string, string>> | undefined
    readonly listings: Readonly<Record<string, string>>
    /**
     * The package links the programs the site was answered from resolved
     * through, each with where it led from the root (`CompilerState.links`).
     * Absent from a site whose programs read through none.
     *
     * Files and links belong to this attempt's answers. Retaining the reader
     * across retries keeps useful cached work without retaining requirements
     * of the discarded output.
     */
    readonly links?: Readonly<Record<string, string>> | undefined
    /** The files the project published, which a copy of it without Git metadata publishes (`SourceTree.recordedInventory`). */
    readonly published: readonly string[]
  }
  /** Every file of the site, with its size and SHA-256. */
  readonly files: Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>
}

export async function readBuildManifest(directory: string): Promise<BuildManifest> {
  const file = path.join(directory, manifestFile)
  let manifest: BuildManifest
  try {
    manifest = JSON.parse(await readFile(file, 'utf8')) as BuildManifest
  } catch (error) {
    throw new Error(`${directory} is not a built site: ${file} could not be read`, { cause: error })
  }
  if (manifest.format !== 1) throw new Error(`${file} has format ${String(manifest.format)}; this reader reads format 1`)
  return manifest
}

/** The inputs that are no longer as the build read them. */
export function sourcesSinceBuild(
  manifest: BuildManifest,
  tree: SourceTree,
  options: { readonly includeClientFiles?: boolean | undefined } = {},
): readonly string[] {
  const changed: string[] = []
  for (const [file, fingerprint] of Object.entries(manifest.sources.files))
    if (tree.read(file).fingerprint !== fingerprint) changed.push(file)
  if (options.includeClientFiles !== false) {
    for (const [file, fingerprint] of Object.entries(manifest.sources.clientFiles ?? {})) {
      const current = fingerprint.startsWith('sha256:')
        ? rawFileSha256(path.resolve(tree.root, file))
        : tree.read(file).fingerprint
      if (current !== fingerprint && !changed.includes(file)) changed.push(file)
    }
  }
  // Where a link leads is compared, not what it leads to: equal bytes in another place are another project.
  for (const [place, target] of Object.entries(manifest.sources.links ?? {}))
    if (tree.link(place).target !== target) changed.push(`the package link ${place}`)
  for (const [key, fingerprint] of Object.entries(manifest.sources.listings)) {
    if (key !== inventoryKey) {
      changed.push(key)
      continue
    }
    publishedInventory(tree, new Reads())
    if (tree.listingFingerprint(key) !== fingerprint) changed.push('the published files')
  }
  return changed
}

function rawFileSha256(absolute: string): string {
  try {
    return `sha256:${createHash('sha256').update(readFileSync(absolute)).digest('hex')}`
  } catch {
    return 'absent'
  }
}
