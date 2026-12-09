import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/** A captured asset as the media manifest records it: where it is in a capture collection, and its identity. */
export interface CapturedAsset {
  readonly local: string
  readonly sha256: string
  readonly bytes: number
}

/**
 * A local capture collection: the screenshots, videos and recordings the media
 * manifest names, read where they were captured, as the original reader's local
 * review mode reads them (`HARNESS_MEDIA_ROOT`). An asset is used only when its
 * bytes match the manifest; files are read, never changed.
 */
export class CaptureMedia {
  /** Where an asset's file would be, if anywhere. */
  #locate: (asset: CapturedAsset) => string | undefined
  /** Whether a file matched an expected identity, remembered by file and by that identity together. */
  readonly #verified = new Map<string, { readonly stamp: string; readonly matches: boolean }>()
  /** The accounts being kept: for each, the stamp every file was first reported with since it began. */
  readonly #accounts = new Set<Map<string, string>>()

  constructor(root: string) {
    const collection = path.resolve(root)
    this.#locate = (asset) => {
      const file = path.resolve(collection, asset.local)
      return file.startsWith(collection + path.sep) ? file : undefined
    }
  }

  /**
   * The copies a built site holds, found by their SHA-256: the build copied
   * each verified asset under its media name, wherever it was captured.
   */
  static copies(files: ReadonlyMap<string, string>): CaptureMedia {
    const media = new CaptureMedia('/')
    media.#locate = (asset) => files.get(asset.sha256)
    return media
  }

  /** The asset's file when it is present and matches the manifest. */
  file(asset: CapturedAsset): string | undefined {
    const file = this.#locate(asset)
    if (!file) return undefined
    const stamp = this.stamp(asset)
    if (stamp === 'absent') return undefined
    // A file that matched one manifest entry says nothing about another, so the
    // expected bytes and hash are part of what was verified.
    const key = `${file}\0${asset.bytes}\0${asset.sha256}`
    let known = this.#verified.get(key)
    if (known?.stamp !== stamp) {
      const bytes = readFileSync(file)
      known = { stamp, matches: bytes.length === asset.bytes && createHash('sha256').update(bytes).digest('hex') === asset.sha256 }
      this.#verified.set(key, known)
    }
    return known.matches ? file : undefined
  }

  /** Changes when the file does: what a page that shows the asset depends on. */
  stamp(asset: CapturedAsset): string {
    const file = this.#locate(asset)
    if (!file) return 'absent'
    let stamp: string
    try {
      stamp = stampOf(file)
    } catch {
      stamp = 'absent'
    }
    for (const reported of this.#accounts) if (!reported.has(file)) reported.set(file, stamp)
    return stamp
  }

  /**
   * Begins an account of what this collection reports from now on, for
   * whoever holds several pages to one view of it, as an attempt at a built
   * site does. A page that asks is told of a capture by its stamp at that
   * moment, so two pages can be told differently. The account keeps the stamp
   * each file was first reported with while it is kept, whoever asked, and
   * says which files have another now. It knows nothing of what was reported
   * before it began, and ends when it is closed.
   */
  account(): CaptureAccount {
    const reported = new Map<string, string>()
    this.#accounts.add(reported)
    return {
      changed: () => [...reported].filter(([file, stamp]) => stampOf(file) !== stamp).map(([file]) => file),
      close: () => void this.#accounts.delete(reported),
    }
  }
}

/** What a capture collection reported while the account was kept (`CaptureMedia.account`). */
export interface CaptureAccount {
  /**
   * The files that no longer have the stamp they were first reported with
   * since the account began. Throws if one can no longer be looked at, which
   * is not the same as its being gone.
   */
  changed(): readonly string[]
  close(): void
}

/** A file's size and modification time, or that it is absent. Throws when the file cannot be looked at. */
function stampOf(file: string): string {
  try {
    const stats = statSync(file)
    return `${stats.size}:${stats.mtimeMs}`
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return 'absent'
    throw error
  }
}
