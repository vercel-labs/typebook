import path from 'node:path'

/**
 * Where a package's published modules come from in its own sources: built
 * output directory (relative to the package) to the source directory it is
 * compiled from. The package's tsconfig supplies `outDir` → `rootDir`; a
 * project whose build compiles other directories into the output names them
 * here, as a custom build script compiling `examples/reference-app` into
 * `dist/reference-host`.
 */
export type PackageSources = Readonly<Record<string, string>>

/** The tsconfig fields an example's project is read with. */
export interface AuthoredConfig {
  readonly extends?: string | readonly string[]
  readonly compilerOptions?: Readonly<Record<string, unknown>>
  readonly files?: readonly string[]
  readonly include?: readonly string[]
  readonly exclude?: readonly string[]
  readonly references?: readonly { readonly path: string }[]
}

export interface ExampleProjectInput {
  /** The example's own tsconfig, as authored. */
  readonly exampleConfig: AuthoredConfig
  /** The directory its relative paths are written from. */
  readonly configDirectory: string
  /**
   * The directory whose files the overlay holds copies of, at the same places
   * relative to the overlay's tsconfig; relative paths inside it keep naming
   * the copies. Paths elsewhere name the authored files.
   */
  readonly copiedDirectory?: string
  /** The package the example imports by name: its root, package.json and tsconfig. */
  readonly packageRoot: string
  readonly packageJson: { readonly name?: string; readonly exports?: Readonly<Record<string, unknown>> }
  readonly packageConfig: { readonly compilerOptions?: Readonly<Record<string, unknown>> }
  readonly packageSources: PackageSources
  /**
   * Directories bare imports resolve from, nearest first, as they would at the
   * example's place, when the overlay's own place does not reach them; none
   * where it does, and ordinary resolution, through each package's `exports`,
   * finds them.
   */
  readonly modules: readonly string[]
}

/**
 * Each module the package exports, by the specifier its consumers import, with
 * the source file it is built from: the package's own name for `.`, and
 * `name/sub` for `./sub`. An export whose built file comes from no known source
 * directory is left out.
 */
export function packageModuleSources(
  input: Pick<ExampleProjectInput, 'packageRoot' | 'packageJson' | 'packageConfig' | 'packageSources'>,
): Readonly<Record<string, string>> {
  const options = input.packageConfig.compilerOptions ?? {}
  const outDir = typeof options['outDir'] === 'string' ? options['outDir'] : undefined
  const rootDir = typeof options['rootDir'] === 'string' ? options['rootDir'] : undefined
  const sources: [string, string][] = Object.entries(input.packageSources)
  if (outDir && rootDir) sources.push([outDir, rootDir])
  // The longest output directory that contains a file decides where it comes from.
  sources.sort((a, b) => normalized(b[0]).length - normalized(a[0]).length)
  const source = (built: string): string | undefined => {
    const relative = normalized(built)
    for (const [output, from] of sources) {
      const prefix = `${normalized(output)}/`
      if (!relative.startsWith(prefix)) continue
      const stem = relative.slice(prefix.length).replace(/\.d\.ts$|\.js$/, '')
      return path.join(input.packageRoot, from, `${stem}.ts`)
    }
    return undefined
  }
  const modules: Record<string, string> = {}
  const name = input.packageJson.name
  for (const [key, target] of Object.entries(input.packageJson.exports ?? {})) {
    const built = exportTarget(target)
    const file = built && source(built)
    if (name && file) modules[key === '.' ? name : `${name}${key.slice(1)}`] = file
  }
  return modules
}

/**
 * The tsconfig under which an example reads as its authors wrote it against
 * the package's sources, written in another directory: the example's own
 * tsconfig, its paths still naming what they named, with each export of the
 * package mapped from its built file to the source it is built from, and the
 * package's own path aliases, so the package's sources resolve their imports
 * as in their own project. Bare imports and type packages resolve from the
 * directories they would at the example's own place, unless the example
 * names its own; `paths` cannot follow a package's `exports`, so they are
 * named only for directories the overlay's place does not reach.
 *
 * `paths` is the one authored option the mapping changes: authored aliases
 * are kept beside the package's (and win over them), but a `paths` inherited through `extends` is
 * replaced, as any tsconfig's own `paths` replaces it. An `extends` naming a
 * package (not a path) is not resolved from the example's place.
 */
export function exampleProject(input: ExampleProjectInput): AuthoredConfig & { compilerOptions: Record<string, unknown> } {
  const options = input.packageConfig.compilerOptions ?? {}
  const paths: Record<string, string[]> = {}
  for (const [specifier, file] of Object.entries(packageModuleSources(input))) paths[specifier] = [file]
  const own = options['paths']
  if (own && typeof own === 'object')
    for (const [alias, targets] of Object.entries(own as Record<string, readonly string[]>))
      paths[alias] = targets.map((target) => path.join(input.packageRoot, target))

  // A relative path keeps its meaning: the same copy, or else the authored file.
  const rebase = (relative: string): string => {
    const absolute = path.resolve(input.configDirectory, relative)
    const copied = input.copiedDirectory
    return copied && !path.relative(copied, absolute).startsWith('..') ? relative : absolute
  }
  const authored = input.exampleConfig
  const authoredOptions: Record<string, unknown> = { ...authored.compilerOptions }
  for (const key of ['rootDir', 'baseUrl', 'outDir', 'declarationDir', 'tsBuildInfoFile'])
    if (typeof authoredOptions[key] === 'string') authoredOptions[key] = rebase(authoredOptions[key])
  for (const key of ['rootDirs', 'typeRoots'])
    if (Array.isArray(authoredOptions[key])) authoredOptions[key] = (authoredOptions[key] as string[]).map(rebase)
  const authoredPaths = authoredOptions['paths']
  if (authoredPaths && typeof authoredPaths === 'object')
    for (const [alias, targets] of Object.entries(authoredPaths as Record<string, readonly string[]>))
      // Without a baseUrl, targets are relative to the tsconfig.
      paths[alias] = authoredOptions['baseUrl'] === undefined ? targets.map(rebase) : [...targets]
  if (input.modules.length) paths['*'] ??= input.modules.flatMap((directory) => [path.join(directory, '*'), path.join(directory, '@types', '*')])
  const relativeExtends = (name: string) => (name.startsWith('.') || path.isAbsolute(name) ? rebase(name) : name)

  return {
    ...(authored.extends !== undefined && {
      extends: typeof authored.extends === 'string' ? relativeExtends(authored.extends) : authored.extends.map(relativeExtends),
    }),
    compilerOptions: {
      ...authoredOptions,
      paths,
      ...((authoredOptions['typeRoots'] !== undefined || input.modules.length) && {
        typeRoots: authoredOptions['typeRoots'] ?? input.modules.map((directory) => path.join(directory, '@types')),
      }),
      noEmit: true,
    },
    ...(authored.files && { files: authored.files.map(rebase) }),
    include: (authored.include ?? (authored.files ? [] : ['**/*'])).map(rebase),
    ...(authored.exclude && { exclude: authored.exclude.map(rebase) }),
    ...(authored.references && { references: authored.references.map((reference) => ({ ...reference, path: rebase(reference.path) })) }),
  }
}

function exportTarget(target: unknown): string | undefined {
  if (typeof target === 'string') return target
  if (target && typeof target === 'object') {
    const conditions = target as Record<string, unknown>
    for (const condition of ['types', 'import', 'default']) {
      const chosen = exportTarget(conditions[condition])
      if (chosen) return chosen
    }
  }
  return undefined
}

function normalized(relative: string): string {
  return path.posix.normalize(relative.replaceAll('\\', '/')).replace(/^\.\//, '').replace(/\/$/, '')
}
