/**
 * A host for declaration selection, built from the reader's own answer caches.
 *
 * This is a qualification fixture, not the reader's integration: nothing in
 * `src/` uses it. It exists to try the package's contract against
 * `AnswerCache` before Markdown rendering depends on it:
 *
 * ```text
 * file text ─▶ index (one per file) ─▶ selection (one per selector) ─▶ link
 *     │                                              └───────────────▶ excerpt
 *     └──────────────────────────────────────────────────────────────────┘
 * ```
 *
 * Each arrow is an answer that remembers the fingerprints it read. The host
 * owns what the package leaves to it: the compiler client, each source-file
 * lease, and the revision that keeps text and ranges from different states
 * apart. `work` counts the parses, separately from what the caches count.
 */
import path from 'node:path'
import type { API } from 'typescript/async'
import { indexDeclarations, selectDeclaration, type DeclarationIndex, type SelectionFailure, type SelectionResult } from '@typebook/declaration-selection'
import { AnswerCache, type Reads } from '../src/answers.ts'
import type { SourceTree } from '../src/sources.ts'

/** Where a link to a declaration lands: the start of its name, counted from one as editors do. */
export type LinkAnswer = { readonly ok: true; readonly file: string; readonly line: number; readonly column: number } | SelectionFailure

/**
 * The text shown for a declaration, with where it came from. The text and its
 * origin are one value, so a consumer cannot hold one without the other.
 */
export type ExcerptAnswer = { readonly ok: true; readonly file: string; readonly text: string; readonly origin: { readonly start: number; readonly end: number }; readonly firstLine: number } | SelectionFailure

/** Moments in a computation at which a test changes the source underneath it. */
export interface Interruptions {
  /** After a file has been parsed and outlined, before the index is returned. */
  readonly afterParse?: (file: string) => void
  /** After an excerpt has read its selection, before it reads the file's text. */
  readonly beforeExcerptText?: (file: string) => void
}

/** `file#selector`. The file ends at the first `#`; a private name in the selector has its own. */
export function request(file: string, selector: string): string {
  return `${file}#${selector}`
}

function requested(key: string): { readonly file: string; readonly selector: string } {
  const at = key.indexOf('#')
  return { file: key.slice(0, at), selector: key.slice(at + 1) }
}

export class SelectionHost {
  readonly work = { parses: new Map<string, number>(), leases: { created: 0, released: 0 } }
  readonly indexes: AnswerCache<DeclarationIndex>
  readonly selections: AnswerCache<SelectionResult>
  readonly links: AnswerCache<LinkAnswer>
  readonly excerpts: AnswerCache<ExcerptAnswer>

  constructor(tree: SourceTree, api: API, interruptions: Interruptions = {}) {
    const revision = (): number => tree.revision
    const text = (file: string, reads: Reads): string => {
      reads.add(`file:${file}`, () => tree.read(file).fingerprint)
      return tree.text(file)
    }

    this.indexes = new AnswerCache('declaration-index', revision, async (file, reads) => {
      const source = text(file, reads)
      this.work.parses.set(file, this.parses(file) + 1)
      const lease = await api.createSourceFile(path.join(tree.root, file), source)
      this.work.leases.created++
      try {
        const index = indexDeclarations(lease.sourceFile, { file })
        interruptions.afterParse?.(file)
        return index
      } finally {
        await lease.dispose()
        this.work.leases.released++
      }
    })

    this.selections = new AnswerCache('declaration-selection', revision, async (key, reads) => {
      const { file, selector } = requested(key)
      return selectDeclaration(await this.indexes.read(file, reads), selector)
    })

    this.links = new AnswerCache('declaration-link', revision, async (key, reads) => {
      const selection = await this.selections.read(key, reads)
      if (!selection.ok) return selection
      return { ok: true, file: selection.file, line: selection.name.start.line + 1, column: selection.name.start.character + 1 }
    })

    this.excerpts = new AnswerCache('declaration-excerpt', revision, async (key, reads) => {
      const selection = await this.selections.read(key, reads)
      if (!selection.ok) return selection
      interruptions.beforeExcerptText?.(selection.file)
      const { start, end } = selection.excerpt
      // The cache discards this answer if the revision moved while it was computed, so these offsets are for this text.
      return { ok: true, file: selection.file, text: text(selection.file, reads).slice(start.offset, end.offset), origin: { start: start.offset, end: end.offset }, firstLine: start.line + 1 }
    })
  }

  parses(file: string): number {
    return this.work.parses.get(file) ?? 0
  }

  async link(file: string, selector: string): Promise<LinkAnswer> {
    return (await this.links.get(request(file, selector))).value
  }

  async excerpt(file: string, selector: string): Promise<ExcerptAnswer> {
    return (await this.excerpts.get(request(file, selector))).value
  }
}
