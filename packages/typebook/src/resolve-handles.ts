import type { Node, SourceFile } from 'typescript/ast'
import type { NodeHandle, Project } from 'typescript/async'

type PathKey = NodeHandle['path']

/**
 * Per-project in-flight promise coalescing for `Program.getSourceFileByPath`.
 *
 * `typescript@7.1.0-beta`'s `NodeHandle.resolve()` calls
 * `project.program.getSourceFileByPath(handle.path)` without coalescing
 * concurrent in-flight requests for the same path. When `Promise.all` resolves
 * hundreds of inherited members (such as `HTMLElement` properties in
 * `lib.dom.d.ts`, or a large base class / third-party `.d.ts`), that triggers N
 * simultaneous binary AST transfers of the same source file over stdio IPC,
 * spiking `tsgo` RSS by gigabytes.
 *
 * Pre-loading each unique `handle.path` once per `Project` snapshot guarantees
 * at most one IPC transfer per source file across all concurrent resolutions.
 */
const inFlightByProject = new WeakMap<Project, Map<PathKey, Promise<SourceFile | undefined>>>()

function loadSourceFile(project: Project, filePath: PathKey): Promise<SourceFile | undefined> {
  let cache = inFlightByProject.get(project)
  if (!cache) {
    cache = new Map()
    inFlightByProject.set(project, cache)
  }
  let pending = cache.get(filePath)
  if (!pending) {
    const active = cache
    pending = project.program.getSourceFileByPath(filePath).finally(() => {
      if (active.get(filePath) === pending) active.delete(filePath)
    })
    cache.set(filePath, pending)
  }
  return pending
}

/**
 * Whether `filePath` is a TypeScript default library (e.g., `lib.dom.d.ts`),
 * checked via `Program.getSourceFileMetadataByPath` (already cached and
 * coalesced per `Program`) without ever fetching the file's AST over IPC.
 */
export async function isDefaultLibraryPath(project: Project, filePath: PathKey): Promise<boolean> {
  const metadata = await project.program.getSourceFileMetadataByPath(filePath)
  return metadata?.isDefaultLibrary ?? false
}

/** Resolves a `NodeHandle` while coalescing concurrent `getSourceFileByPath` IPC fetches for the same file. */
export async function resolveHandle<T extends Node>(project: Project, handle: NodeHandle<T> | undefined): Promise<T | undefined> {
  if (!handle) return undefined
  await loadSourceFile(project, handle.path)
  return handle.resolve(project)
}

/** Resolves multiple `NodeHandle`s, coalescing unique source file fetches once per `Project` snapshot. */
export async function resolveHandles<T extends Node>(
  project: Project,
  handles: readonly (NodeHandle<T> | undefined)[],
): Promise<readonly (T | undefined)[]> {
  if (!handles.length) return []
  const uniquePaths = new Set<PathKey>()
  for (const handle of handles) if (handle) uniquePaths.add(handle.path)
  await Promise.all([...uniquePaths].map((filePath) => loadSourceFile(project, filePath)))
  return Promise.all(handles.map((handle) => (handle ? handle.resolve(project) : undefined)))
}
