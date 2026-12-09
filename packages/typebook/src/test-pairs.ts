import path from 'node:path/posix'

/**
 * Tests that belong to one implementation, as the original reader's
 * `files/test-pairs.ts` (`createTestPairs`) paired them: `x.test.ts` or
 * `x.spec.mjs` beside exactly one `x.ts`, `x.mjs` or other script of the same
 * stem, in the same directory. Files presents such a test as a view of its
 * source: one row in the tree and Source/Tests tabs on both pages. A test whose
 * stem names no implementation, or more than one, stands on its own, as do
 * declaration files and anything in a `__tests__` directory without a sibling
 * implementation.
 */
export interface TestPairs {
  /** The implementation a paired test belongs to; any other file is its own source. */
  sourceFor(file: string): string
  /** Whether a file is a test shown as a view of its source, rather than in its own row. */
  isPairedTest(file: string): boolean
  /** Source then Tests, for a paired source or test; empty for any other file. */
  viewsFor(file: string): readonly FileView[]
}

export interface FileView {
  readonly file: string
  /** `Source`, `Tests`, or with several tests `Tests (.spec.ts)`. */
  readonly label: string
}

const scripts = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

function stem(file: string): string | undefined {
  const extension = path.extname(file)
  if (!scripts.has(extension)) return undefined
  const name = path.basename(file, extension)
  return name.endsWith('.d') ? undefined : name
}

export function testPairs(files: readonly string[]): TestPairs {
  const implementations = new Map<string, string[]>()
  const tests = new Map<string, { readonly file: string; readonly suffix: string }[]>()
  for (const file of files) {
    const name = stem(file)
    if (name === undefined) continue
    const test = /^(.*)\.(test|spec)$/.exec(name)
    const key = path.join(path.dirname(file), test ? test[1]! : name)
    if (test) tests.set(key, [...(tests.get(key) ?? []), { file, suffix: `.${test[2]}${path.extname(file)}` }])
    else implementations.set(key, [...(implementations.get(key) ?? []), file])
  }
  const sources = new Map<string, string>()
  const views = new Map<string, readonly FileView[]>()
  for (const [key, own] of tests) {
    const candidates = implementations.get(key) ?? []
    if (candidates.length !== 1) continue
    const source = candidates[0]!
    const list: FileView[] = [
      { file: source, label: 'Source' },
      ...own.map((test) => ({ file: test.file, label: own.length === 1 ? 'Tests' : `Tests (${test.suffix})` })),
    ]
    views.set(source, list)
    for (const test of own) {
      sources.set(test.file, source)
      views.set(test.file, list)
    }
  }
  return {
    sourceFor: (file) => sources.get(file) ?? file,
    isPairedTest: (file) => sources.has(file),
    viewsFor: (file) => views.get(file) ?? [],
  }
}
