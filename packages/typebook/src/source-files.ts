/**
 * The project's inventory selects Git-visible files by their default format or
 * explicit inclusion, within the path and containment rules. Consumers use that
 * selection; format recognition then determines how a file is shown.
 *
 * The inventory is not every possible source page. `site.isPublished` also
 * admits documented generated declarations and individually mapped package
 * sources. Those compiler-derived routes retain their own eligibility rules.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import nativePath from 'node:path'
import path from 'node:path/posix'
import type { Reads } from './answers.ts'
import { additionalFileMatcher } from './configuration.ts'
import { isInventoryPath, isPublishablePath, isSourcePath } from './source-paths.ts'
import type { SourceTree } from './sources.ts'

/**
 * Recognized text formats also supply the default inventory. Explicitly
 * included files need no recognized format: they render as plain text.
 */
const sourceLanguages: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.cts': 'typescript',
  '.jsx': 'javascript',
  '.cjs': 'javascript',
  '.toml': 'text',
  '.txt': 'text',
  '.sh': 'shellscript',
  '.py': 'text',
  '.patch': 'diff',
  '.tsx': 'tsx',
  '.mts': 'typescript',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.json': 'json',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.css': 'css',
  '.html': 'html',
  '.yaml': 'yaml',
  '.yml': 'yaml',
}

const textNames = new Set(['LICENSE', '.gitignore'])

/** Images and media a page can name, sent as they are from `_media/`. */
const mediaTypes = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.mp4', '.vtt', '.cast', '.zip'])

/**
 * The language `file` is highlighted in, by its name. A file without one is
 * shown as written when the project publishes it (`files.include`).
 */
export function sourceLanguage(file: string): string | undefined {
  return sourceLanguages[path.extname(file)] ?? (textNames.has(path.basename(file)) ? 'text' : undefined)
}

export function isMediaFile(file: string): boolean {
  return mediaTypes.has(path.extname(file).toLowerCase())
}

/** Whether a project publishes `file` without naming it: a text format the reader knows, or a medium. */
function isDefaultFormat(file: string): boolean {
  return sourceLanguage(file) !== undefined || isMediaFile(file)
}

/**
 * Whether `file` is named as a source in a language the reader knows. It is the
 * name a file the compiler reads must have to be shown: a declaration's source,
 * which has a page even where the project does not list it, or a document that
 * holds checked examples.
 */
export function isRecognizedSource(file: string): boolean {
  return isPublishablePath(file) && sourceLanguage(file) !== undefined
}

/**
 * The project's tracked files and non-ignored untracked files. Ignore rules do
 * not withdraw tracked files. Undefined outside a Git work tree.
 */
function repositoryFiles(root: string): readonly string[] | undefined {
  let tracked: string
  try {
    tracked = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--recurse-submodules', '-z', '--', '.'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return undefined
  }
  let untracked = ''
  try {
    untracked = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    // Untracked listing is best-effort once tracked listing succeeded.
  }
  return [...new Set([...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean))].sort()
}

/**
 * The files of Git's inventory a reader may see: those `included` or in a
 * format published by default, each a regular file inside the root (never a
 * link), named as a file may be published. `dist/` is the build's output and
 * is not listed. Names are decided before the filesystem is asked about any
 * file, and no file is opened.
 */
function selectPublished(root: string, candidates: readonly string[], included: (file: string) => boolean): readonly string[] {
  const realRoot = realpathSync(root)
  return candidates.filter(
    (file) =>
      isInventoryPath(file) &&
      (isDefaultFormat(file) || included(file)) &&
      isContainedFile(root, file, realRoot),
  )
}

/** Whether `file`, a source path, is a regular file inside `root`, so it may be read for a reader. */
export function isContainedFile(root: string, file: string, realRoot = realpathSync(root)): boolean {
  if (!isSourcePath(file)) return false
  const absolute = nativePath.join(root, file)
  try {
    return lstatSync(absolute).isFile() && realpathSync(absolute).startsWith(realRoot + nativePath.sep)
  } catch {
    return false
  }
}

export const inventoryKey = 'published'

/**
 * The project's selected files, as one listing input. Every entry satisfies
 * `isInventoryPath`. Live selection uses Git; a hosted or relocated build uses
 * its recorded selection without rediscovering formats, settings or files.
 * Some recorded files need not be present in a hosted query function, which
 * packages only consumed inputs. A reader with neither inventory refuses to
 * open (`hasInventory`). Change notifications refresh an observed listing.
 *
 * The listing is the dependency of everything that asks what is published.
 * The settings it reads are the tree's input and not the asker's, so an edit to
 * another setting leaves every answer that depends on the listing as it was.
 * Settings that cannot be read are reported to whoever asks, until they can.
 */
export function publishedInventory(tree: SourceTree, reads: Reads): readonly string[] {
  const entries = tree.listing(
    inventoryKey,
    () => tree.recordedInventory !== undefined
      ? tree.recordedInventory.filter(isInventoryPath)
      : selectPublished(tree.root, repositoryFiles(tree.root) ?? [], additionalFileMatcher(tree)),
  )
  reads.add(`listing:${inventoryKey}`, () => tree.listingFingerprint(inventoryKey)!)
  return entries
}

/**
 * Whether the tree has an inventory to publish from: one a build recorded, or
 * Git's, naming at least one file. A directory Git does not hold, or one an
 * enclosing repository ignores, has none.
 */
export function hasInventory(tree: SourceTree): boolean {
  return tree.recordedInventory !== undefined || (repositoryFiles(tree.root)?.length ?? 0) > 0
}

const inventorySets = new WeakMap<readonly string[], ReadonlySet<string>>()

/** Whether the project publishes `file`: a file Files lists, or a medium a page may name. */
export function isListed(tree: SourceTree, reads: Reads, file: string): boolean {
  if (!isSourcePath(file)) return false
  const entries = publishedInventory(tree, reads)
  let set = inventorySets.get(entries)
  if (!set) inventorySets.set(entries, (set = new Set(entries)))
  return set.has(file)
}

/**
 * Whether Files has a page for `file` because the project lists it: published,
 * and text rather than a medium. Path eligibility comes from the inventory;
 * format recognition does not decide membership again.
 */
export function isListedText(tree: SourceTree, reads: Reads, file: string): boolean {
  return !isMediaFile(file) && isListed(tree, reads, file)
}

/** Every listed file with a page in Files. */
export function publishedFiles(tree: SourceTree, reads: Reads): readonly string[] {
  return publishedInventory(tree, reads).filter((file) => !isMediaFile(file))
}

/** A file, or a directory with the published files under it. */
export interface FileNode {
  readonly name: string
  readonly path: string
  readonly children: readonly FileNode[] | undefined
}

/** The directories that hold published files, directories first, then files, each in name order. */
export function fileTree(files: readonly string[]): readonly FileNode[] {
  interface Building {
    readonly name: string
    readonly path: string
    readonly directories: Map<string, Building>
    readonly files: string[]
  }
  const root: Building = { name: '', path: '', directories: new Map(), files: [] }
  for (const file of files) {
    const parts = file.split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      let next = node.directories.get(part)
      if (!next) {
        next = { name: part, path: node.path ? `${node.path}/${part}` : part, directories: new Map(), files: [] }
        node.directories.set(part, next)
      }
      node = next
    }
    node.files.push(parts.at(-1)!)
  }
  const nodes = (node: Building): readonly FileNode[] => [
    ...[...node.directories.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((directory) => ({ name: directory.name, path: directory.path, children: nodes(directory) })),
    ...[...node.files]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, path: node.path ? `${node.path}/${name}` : name, children: undefined })),
  ]
  return nodes(root)
}

export function findDirectory(tree: readonly FileNode[], directory: string): readonly FileNode[] | undefined {
  let level: readonly FileNode[] | undefined = tree
  for (const part of directory.split('/')) level = level?.find((node) => node.name === part && node.children)?.children
  return level
}
