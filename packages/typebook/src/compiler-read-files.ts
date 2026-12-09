import { statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { API, type Project } from 'typescript/async'
import { createFileSystemLayer, serverFS } from 'typescript/fs'

/**
 * Files needed to recreate these programs in a hosted reader. Called only by
 * packaging: the live compiler's dependency and invalidation model is unchanged.
 *
 * Loaded sources alone do not describe resolution. A manifest can redirect an
 * import outside its package, or deny it without contributing a source file.
 * Reopen the selected programs with the same compiler and record its reads,
 * rather than interpreting imports, exports or configuration mappings here.
 * Program creation resolves names; it asks for no type or display.
 */
export async function compilerReadFiles(root: string, selected: readonly Project[], ownsContent: (file: string) => boolean): Promise<ReadonlySet<string>> {
  const projects = [...new Map(selected.map((project) => [project.id, project])).values()]
  const files = new Set<string>()
  const reads = new Set<string>()
  const contents = new Map<string, string>()
  const members = new Map<Project, readonly string[]>()
  for (const project of projects) {
    const names = [...await project.program.getSourceFileNames()].sort()
    members.set(project, names)
    for (const file of names) {
      files.add(file)
      // Preserve accepted open-document text, including generated examples.
      // Installed sources follow their installation's existing ownership.
      if (ownsContent(file) && !contents.has(file)) {
        const source = await project.program.getSourceFile(file)
        if (source) contents.set(file, source.text)
      }
    }
    for (const file of await project.program.getConfigFileNames()) {
      files.add(file)
      const source = await project.program.getConfigSourceFile(file)
      if (source) contents.set(file, source.text)
    }
  }

  const api = new API({ cwd: root, fs: {
    directoryExists: serverFS.useOS,
    fileExists: serverFS.useOS,
    getAccessibleEntries: serverFS.useOS,
    realpath: serverFS.useOS,
    stat: serverFS.useOS,
    writeFile: serverFS.error,
    removeFile: serverFS.error,
    readFile(file) {
      // Observe the request and preserve native decoding (including UTF-16).
      // Failed lookups also pass here; only present files can be packaged.
      reads.add(file)
      return serverFS.useOS
    },
  } })
  try {
    await using snapshot = await api.createSnapshot({
      // Opening every transitive source could discover unrelated projects.
      // Configured projects already have a name; only inferred projects need
      // their original root files to open them.
      openProjects: projects.flatMap((project) => project.configFileName ? [project.configFileName] : []),
      openFiles: projects.flatMap((project) => project.configFileName ? [] : project.parsedCommandLine.fileNames),
      fileSystem: createFileSystemLayer([...contents]),
    })
    for (const project of projects) {
      const reopened = project.configFileName
        ? snapshot.getConfiguredProject(project.configFileName)
        : await snapshot.getDefaultProjectForFile(project.parsedCommandLine.fileNames[0]!)
      const name = project.configFileName ?? 'the inferred project'
      let difference: string | undefined
      if (!reopened) difference = 'the project could not be reopened'
      else if (!isDeepStrictEqual([...await reopened.program.getSourceFileNames()].sort(), members.get(project))) difference = 'source files differ'
      else if (!isDeepStrictEqual(reopened.program.getCompilerOptions(), project.program.getCompilerOptions())) difference = 'compiler options differ'
      if (difference) throw new Error(`Cannot reproduce the compiler inputs for ${name}: ${difference}. Rebuild after source changes; if this persists, the packaging compiler and reader disagree.`)
    }
    for (const file of reads) if (isFile(file)) files.add(file)
    return files
  } finally {
    await api.close()
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return false
    throw error
  }
}
