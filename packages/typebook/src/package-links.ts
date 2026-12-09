import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { InputsUnsettledError } from './answers.ts'

/**
 * A package's name in an installation that is a link, and the package it
 * leads to: `examples/host/node_modules/guidance` leading to
 * `examples/guidance`. The compiler finds a package by its name and holds its
 * files where the link leads, so their own imports resolve from there. The
 * relationship is a fact about the project, named from its root, and is the
 * same wherever the project is: two links to equal bytes in different places
 * are different relationships.
 */
export interface PackageLink {
  /** The name that is a link, from the root. */
  readonly place: string
  /** The directory it leads to, from the root: its real path, whatever links are on the way. */
  readonly target: string
  /**
   * The manifests that scope the files a program holds through the link, from
   * the root, whether or not one is there: the target's own `package.json`,
   * which says where imports of the name lead, and the one in each directory
   * between it and a held file, which says what kind of module the file is.
   * None for a link to an installed package (`leadsToInstalledPackage`).
   */
  readonly manifests: readonly string[]
}

/**
 * Whether a link leads to an installed package: one in a `node_modules`, as
 * pnpm's linked layout names each package it keeps in its store. Such a link
 * is its installation's. An install that repoints it replaces the
 * installation's marker, the files it leads to are named by their package
 * and version, and the lockfile identifies them; so it is neither an input of
 * the sources nor part of what names a project, as a link to one of the
 * project's own packages is. It is still one the compiler resolves through,
 * and whoever copies the project has to keep it.
 */
export function leadsToInstalledPackage(target: string): boolean {
  return target.split(/[\\/]/).includes('node_modules')
}

/**
 * What one directory gives to the resolution of imports in the files it
 * holds, as it was when it was looked at: the package names in its
 * `node_modules` that are links, and its own `package.json`.
 */
export interface ResolutionContext {
  readonly links: readonly ListedLink[]
  /**
   * Equal for two looks that found the same links leading to the same places
   * and the same manifest, or neither. It is local to this machine, and only
   * ever compared with another look at the same directory.
   */
  readonly key: string
}

interface ListedLink {
  /** The link, as it is named under the directory that was listed. */
  readonly named: string
  /** The link's own real place: its directory's real path, and its name. */
  readonly place: string
  /** Where it leads, through any further links; undefined for a link that leads nowhere. */
  readonly target: string | undefined
}

/**
 * Every directory a bare import in one of the files at `places` resolves
 * from: the file's own and each one above it, up to `root`. A program finds
 * an installed package by looking in the `node_modules` of each, nearest
 * first, so these are the directories whose links can lead a program to what
 * it holds. They are also every directory that holds one of the files.
 */
export function resolutionDirectoriesOf(root: string, places: Iterable<string>): ReadonlySet<string> {
  const directories = new Set<string>()
  for (const file of places)
    for (let directory = path.dirname(file); !directories.has(directory); directory = path.dirname(directory)) {
      directories.add(directory)
      if (directory === root || path.dirname(directory) === directory) break
    }
  return directories
}

/**
 * Looks at what `directory` gives to resolution: the package names in its
 * `node_modules` that are links, with where each leads (its own entries, and
 * those of its scopes), and whether its `package.json` is the file it was.
 * One listing of the directory, and of each scope; no package is entered and
 * no file is read. A directory named `node_modules` has no installation of
 * its own: resolution does not look for `node_modules/node_modules`.
 *
 * Nothing being there is an answer. Not being able to look is not: that is
 * thrown, as a source file that cannot be read is.
 */
export function resolutionContext(directory: string): ResolutionContext {
  const links: ListedLink[] = []
  const modules = path.join(directory, 'node_modules')
  const own = path.basename(directory) === 'node_modules' ? undefined : entries(modules)
  if (own) {
    // The links' own place is the real one: a project that preserves symlinks names this directory through a link.
    const real = realpathSync(modules)
    const add = (name: string) => {
      const place = path.join(real, name)
      links.push({ named: path.join(modules, name), place, target: leadsTo(place) })
    }
    for (const entry of own) {
      // `.pnpm`, `.bin` and the like are not package names.
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) add(entry.name)
      else if (entry.isDirectory() && entry.name.startsWith('@'))
        for (const scoped of entries(path.join(real, entry.name)) ?? []) if (scoped.isSymbolicLink()) add(path.join(entry.name, scoped.name))
    }
    links.sort((a, b) => (a.place < b.place ? -1 : 1))
  }
  return { links, key: JSON.stringify([own !== undefined, links.map(({ place, target }) => [place, target ?? null]), stamp(path.join(directory, 'package.json'))]) }
}

/**
 * Of the links in `contexts`, the directories a program's imports resolve
 * from, the ones that can have led it to what it holds, each with its own
 * place and where it leads, both inside `root`: a held file lies under where
 * the link leads (the compiler held the file there), or under the name itself
 * (a project that preserves symlinks holds it under the name). `holding` is
 * every directory that holds one of the program's files
 * (`resolutionDirectoriesOf`).
 *
 * The compiler reports the files a program holds, not the names it reached
 * them through, so this keeps a link that leads to a held file even when no
 * import used it. A link that leaves the root is not kept: what it leads to
 * is not the project's.
 */
export function linksHeldThrough(
  root: string,
  holding: ReadonlySet<string>,
  contexts: Iterable<ResolutionContext>,
): readonly { readonly place: string; readonly target: string }[] {
  const inside = (file: string) => file === root || file.startsWith(root + path.sep)
  const links = new Map<string, string>()
  for (const context of contexts)
    for (const { named, place, target } of context.links)
      if (target !== undefined && inside(place) && inside(target) && (holding.has(target) || holding.has(named))) links.set(place, target)
  return [...links].map(([place, target]) => ({ place, target }))
}

/** A directory's entries; undefined when there is no such directory. */
function entries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (isAbsent(error)) return undefined
    throw error
  }
}

/** Where a link leads, through any further links; undefined for one that leads nowhere, or only back to itself. */
function leadsTo(link: string): string | undefined {
  try {
    return realpathSync(link)
  } catch (error) {
    if (isAbsent(error) || code(error) === 'ELOOP') return undefined
    throw error
  }
}

/** What `lstat` says of a file, to tell whether it was replaced or written: 'none' when it is not there. */
function stamp(file: string): string {
  try {
    const { ino, size, mtimeNs, ctimeNs } = lstatSync(file, { bigint: true })
    return `${ino}:${size}:${mtimeNs}:${ctimeNs}`
  } catch (error) {
    if (isAbsent(error)) return 'none'
    throw error
  }
}

function code(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined
}

function isAbsent(error: unknown): boolean {
  return code(error) === 'ENOENT' || code(error) === 'ENOTDIR'
}

/**
 * The compiler could not read through the package links or manifests of a
 * directory coherently: they were replaced during each of several readings
 * in a row. No state was made from what it read; asking again tries again.
 */
export class PackageLinksUnsettledError extends InputsUnsettledError {
  readonly directories: readonly string[]
  constructor(directories: readonly string[]) {
    super(`The package links or manifests ${directories.length ? `in ${directories.join(', ')} ` : ''}were being replaced while the compiler read through them; ask again once the install has finished`)
    this.directories = directories
  }
}
