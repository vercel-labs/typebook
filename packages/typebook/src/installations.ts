import { statSync } from 'node:fs'
import path from 'node:path'
import { InputsUnsettledError } from './answers.ts'

/**
 * What `stat` says of an installation's marker: its device, inode, size and
 * nanosecond modification and change times, or that it is absent. Two stamps
 * are only ever compared for equality. It is local to this machine and is not
 * part of any fingerprint.
 */
export type MarkerStamp = string & { readonly __markerStamp: unique symbol }

/** One look at a marker. */
export interface MarkerObservation {
  /** For a marker that could not be looked at, a name for why: it tells one such look from another, and is never settled on. */
  readonly stamp: MarkerStamp
  /**
   * When the marker last changed (`ctime`), in nanoseconds since the epoch;
   * undefined when there is none to look at. Compared with the clock once, to
   * tell whether a marker was already there when a first reading began
   * (`Installation.admit`).
   */
  readonly changedNs: bigint | undefined
  /**
   * Why the marker could not be looked at: a permission or I/O error, or
   * something other than a file where it should be. Not knowing is not the
   * same as there being none: an installation in this state is never settled.
   */
  readonly failure?: Error
}

/**
 * The file pnpm replaces when it has linked an installation:
 * `node_modules/.pnpm/lock.yaml`, in the isolated and the hoisted layout alike.
 * It is replaced by every install, including one that changes nothing and one
 * that repairs files under an unchanged lockfile, so its bytes cannot tell
 * those apart and are never read. An installation without one (another package
 * manager's) is observed as absent and never seen to change.
 */
export function installedMarker(directory: string): string {
  return path.join(directory, 'node_modules', '.pnpm', 'lock.yaml')
}

/** Looks at a marker. Never throws: the source tree's watcher asks too, and has no one to tell. */
export function observeMarker(marker: string): MarkerObservation {
  try {
    const stats = statSync(marker, { bigint: true })
    if (!stats.isFile()) return { stamp: 'unobservable:not a file' as MarkerStamp, changedNs: undefined, failure: new Error(`${marker} is not a file`) }
    const { dev, ino, size, mtimeNs, ctimeNs } = stats
    return { stamp: `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}` as MarkerStamp, changedNs: ctimeNs }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown'
    if (code === 'ENOENT' || code === 'ENOTDIR') return { stamp: 'absent' as MarkerStamp, changedNs: undefined }
    return { stamp: `unobservable:${code}` as MarkerStamp, changedNs: undefined, failure: error instanceof Error ? error : new Error(String(error)) }
  }
}

/**
 * The installation an installed file belongs to: the directory that holds the
 * outermost `node_modules` the file is under, looked for below `root` when the
 * file is inside it. pnpm's linked layout
 * (`node_modules/.pnpm/x@1.0.0/node_modules/x/index.d.ts`), a hoisted one
 * (`node_modules/x/index.d.ts`) and a package nested in another's
 * `node_modules` all lead to the same directory. Undefined for a file that is
 * not installed.
 */
export function installationDirectory(file: string, root: string): string | undefined {
  const inside = file.startsWith(root + path.sep)
  const index = file.indexOf(`${path.sep}node_modules${path.sep}`, inside ? root.length : 0)
  return index < 0 ? undefined : file.slice(0, index) || path.sep
}

/** The directories from `directory` up to `root`, nearest first: where a file in `directory` finds its package manifest and installed packages. */
export function resolutionDirectories(root: string, directory: string): readonly string[] {
  const directories = [directory]
  for (let place = directory; place !== root && path.dirname(place) !== place; ) {
    place = path.dirname(place)
    directories.push(place)
  }
  return directories
}

/**
 * An installation the compiler has read from, and what this process knows of
 * how current that reading is.
 *
 * A reading is settled when no change of the marker was seen across it: the
 * marker was the same before the reading began and after it ended. pnpm
 * replaces the marker once it has linked the tree, so a reading that
 * overlapped linking is followed by a different marker. When the marker
 * changed during a reading, or could not be looked at, the installation stays
 * unsettled and is read again, until a reading has the same marker at both
 * ends.
 *
 * That is all a settled reading means. The marker says when the tree should be
 * read again; an unchanged one does not show that every file under it was
 * complete, or that the install has finished: root lifecycle scripts run
 * after the marker is replaced.
 */
export class Installation {
  readonly directory: string
  readonly marker: string
  /**
   * The projects, by configuration, whose programs have held a file from this
   * installation. A project stays one after its program stops holding any (a
   * dependency that went missing), so the install that brings it back is seen.
   */
  readonly consumers = new Set<string>()
  /**
   * The installed files the compiler's server has been seen to hold from this
   * installation, in any program it built, kept or not: the server remembers
   * their bytes until it is told otherwise.
   */
  readonly files = new Set<string>()
  readonly #observe: (marker: string) => MarkerObservation
  /** The marker as it was at both ends of the last settled reading; undefined while unsettled. */
  #settled: MarkerStamp | undefined
  /** The last marker a change was announced for. */
  #announced: MarkerStamp | undefined
  /** The marker as the reading under way began. */
  #reading: MarkerStamp | undefined
  #failure: Error | undefined

  constructor(directory: string, observe: (marker: string) => MarkerObservation = observeMarker) {
    this.directory = directory
    this.marker = installedMarker(directory)
    this.#observe = observe
  }

  /** Why the marker could not be looked at when `changed` last looked or a reading last ended, if it could not. */
  get failure(): Error | undefined {
    return this.#failure
  }

  /**
   * Whether the installation has to be read again: its marker is other than
   * the one the last reading settled on, or cannot be looked at. One `stat`.
   */
  changed(): boolean {
    const { stamp, failure } = this.#observe(this.marker)
    this.#failure = failure
    return failure !== undefined || stamp !== this.#settled
  }

  /**
   * Whether the marker's state is news: other than the settled one, and other
   * than the last one announced. A marker is announced once, whoever notices
   * it first, and so is a marker that cannot be looked at.
   */
  announce(): boolean {
    const { stamp, failure } = this.#observe(this.marker)
    if ((failure === undefined && stamp === this.#settled) || stamp === this.#announced) return false
    this.#announced = stamp
    return true
  }

  /** The compiler is about to read the installation again. */
  beginReading(): void {
    this.#reading = this.#observe(this.marker).stamp
  }

  /**
   * The compiler has built programs. True, and settled, when the marker did
   * not change while they read from this installation: it is what it was when
   * the reading began, or with no reading under way, what the last reading
   * settled on (the programs may still have read files they had not held
   * before).
   */
  endReading(): boolean {
    const after = this.#observe(this.marker)
    const before = this.#reading ?? this.#settled
    this.#reading = undefined
    return this.#settle(after, after.stamp === before)
  }

  /**
   * The first reading, which had begun at `beganMs` on this machine's clock,
   * before this installation was known to be read from, so the marker was not
   * looked at beforehand. True, and settled, when there is no marker, or when
   * the marker's change time is earlier than `beganMs`: it is then the marker
   * the reading began under. A marker replaced at or after that moment may
   * have been replaced during the reading, and leaves it unsettled.
   */
  admit(beganMs: number): boolean {
    const first = this.#observe(this.marker)
    return this.#settle(first, first.changedNs === undefined || first.changedNs < BigInt(beganMs) * 1_000_000n)
  }

  #settle(observation: MarkerObservation, coherent: boolean): boolean {
    this.#failure = observation.failure
    this.#settled = coherent && !observation.failure ? observation.stamp : undefined
    return this.#settled !== undefined
  }
}

/**
 * The compiler could not read a consumed installation coherently: its marker
 * was replaced during each of several readings in a row, or cannot be looked
 * at. No state was made from what it read. The installation is still to be
 * read, so asking again tries again.
 */
export class InstallationUnsettledError extends InputsUnsettledError {
  readonly installations: readonly string[]
  constructor(unsettled: readonly Installation[]) {
    const unobservable = unsettled.find((installation) => installation.failure)
    super(
      unobservable
        ? `The installation in ${unobservable.directory} cannot be followed: ${unobservable.failure!.message}`
        : `The installation in ${unsettled.map((installation) => installation.directory).join(', ')} was being replaced while the compiler read it; ask again once the install has finished`,
      unobservable ? { cause: unobservable.failure } : undefined,
    )
    this.installations = unsettled.map((installation) => installation.directory)
  }
}
