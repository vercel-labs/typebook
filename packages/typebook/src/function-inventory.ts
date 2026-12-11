import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'

/**
 * The function's own inventory: every file it packaged with its SHA-256,
 * except the inventory itself and `.vc-config.json`, which the host reads,
 * and every link with where it leads. The query function checks it when an
 * instance opens (when input verification is enabled), so a packaged file that
 * was changed or removed fails every query rather than answering differently.
 * A file or link added where the compiler reads (`project/`, `captures/`,
 * `node_modules/`) fails too; the host may add its own files beside them
 * (Vercel's Node launcher, as `___vc/`), and those are not ours to check.
 */
export const inventoryFile = 'inputs.json'

/** The function's directories whose every file is packaged: the compiler and the reader read in them. */
export const ownedDirectories = ['project', 'captures', 'node_modules'] as const

export interface FunctionInventory {
  readonly format: 2
  readonly files: Readonly<Record<string, string>>
  /**
   * The package links the function's project holds, by their path, each with
   * the text it was written with: a relative path to a directory of the
   * project. A file's digest says nothing of the name it is reached through,
   * and equal bytes somewhere else are another package, so a link is checked
   * as a link, by its text, and never by reading what it leads to.
   */
  readonly links: Readonly<Record<string, string>>
}

/** What a function holds where its inventory is checked: each file with its SHA-256, and each link with its text. */
export interface HeldFunction {
  readonly files: ReadonlyMap<string, string>
  readonly links: ReadonlyMap<string, string>
}

/**
 * Whether a function is its inventory: the paths that differ, missing,
 * changed, or added in an owned directory, and the links the inventory itself
 * should not hold. `held` is every file and link in the owned directories,
 * and the inventory's own files elsewhere.
 */
export function inventoryDifferences(inventory: FunctionInventory, held: HeldFunction): readonly string[] {
  const differences: string[] = []
  for (const [file, sha256] of Object.entries(inventory.files)) {
    const actual = held.files.get(file)
    if (actual === undefined) differences.push(`${file} (missing)`)
    else if (actual !== sha256) differences.push(`${file} (changed)`)
  }
  for (const [link, target] of Object.entries(inventory.links)) {
    const actual = held.links.get(link)
    if (!leadsWithinProject(link, target)) differences.push(`${link} (a link out of the project)`)
    else if (actual === undefined) differences.push(`${link} (link missing)`)
    else if (actual !== target) differences.push(`${link} (link changed)`)
  }
  for (const file of held.files.keys()) if (!(file in inventory.files) && isOwned(file)) differences.push(`${file} (added)`)
  for (const link of held.links.keys()) if (!(link in inventory.links) && isOwned(link)) differences.push(`${link} (link added)`)
  return differences.sort()
}

/** Whether a link of the function, with this text, is in its project and leads to a place in it. */
export function leadsWithinProject(link: string, target: string): boolean {
  const within = (file: string) => file === 'project' || file.startsWith('project/')
  // The link is named as the inventory's files are: below `project/`, with no step back out of it.
  const named = link.startsWith('project/') && path.posix.normalize(link) === link
  return named && !path.posix.isAbsolute(target) && within(path.posix.join(path.posix.dirname(link), target))
}

/**
 * What a function at `directory` holds, to check against its inventory:
 * every file in the owned directories with its SHA-256, every link there
 * with its text, and the inventory's own files elsewhere. Other files at the
 * function's root are the host's (Vercel's launcher, `___vc/`).
 */
export async function heldFunction(directory: string, inventory: FunctionInventory): Promise<HeldFunction> {
  const files = new Map<string, string>()
  const links = new Map<string, string>()
  const toHash: string[] = []
  const absent = (error: unknown) => error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  const look = async (file: string, kind: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }, pending: string[]) => {
    if (kind.isSymbolicLink()) links.set(file, await readlink(path.join(directory, file)))
    else if (kind.isDirectory()) pending.push(file)
    else if (kind.isFile()) toHash.push(file)
  }
  // Walked a directory at a time, so that a link is an entry to record and is never listed as what it leads to.
  const pending: string[] = []
  for (const owned of ownedDirectories) {
    try {
      await look(owned, await lstat(path.join(directory, owned)), pending)
    } catch (error) {
      if (!absent(error)) throw error
    }
  }
  while (pending.length) {
    const current = pending.pop()!
    for (const entry of await readdir(path.join(directory, current), { withFileTypes: true })) await look(`${current}/${entry.name}`, entry, pending)
  }
  const seen = new Set(toHash)
  const unowned: string[] = []
  for (const file of Object.keys(inventory.files))
    if (!isOwned(file) && !seen.has(file)) {
      seen.add(file)
      unowned.push(file)
    }

  const concurrency = 32
  const hashQueue = async (queue: readonly string[], allowAbsent: boolean): Promise<void> => {
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const file = queue[cursor++]!
        try {
          files.set(file, sha256(await readFile(path.join(directory, file))))
        } catch (error) {
          if (!allowAbsent || !absent(error)) throw error
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  }
  await Promise.all([hashQueue(toHash, false), hashQueue(unowned, true)])
  return { files, links }
}

/** Whether `file` is an owned directory or is in one. */
export function isOwned(file: string): boolean {
  return ownedDirectories.some((directory) => file === directory || file.startsWith(`${directory}/`))
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
