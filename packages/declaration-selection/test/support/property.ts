/**
 * Runs a property so that a failure can be run again exactly.
 *
 * Each run draws a new seed, so repeated runs explore new inputs. When a
 * property fails, fast-check shrinks the input and the report ends with the
 * command that replays the shrunk counterexample:
 *
 * ```sh
 * DECLARATION_SELECTION_SEED=… DECLARATION_SELECTION_PATH=… node --test --test-name-pattern='…' test/<file>.test.ts
 * ```
 *
 * The name pattern matters: a path identifies a counterexample of one property.
 *
 * `DECLARATION_SELECTION_RUNS` changes how many inputs each property tries.
 */
import fc from 'fast-check'

const seed = process.env['DECLARATION_SELECTION_SEED']
const path = process.env['DECLARATION_SELECTION_PATH']
const runs = process.env['DECLARATION_SELECTION_RUNS']

const replay: fc.Parameters<unknown> = {
  ...(seed === undefined ? {} : { seed: Number(seed) }),
  ...(path === undefined ? {} : { path, endOnFailure: true }),
}

/** How many inputs a property tries unless the caller or the environment says otherwise. */
const defaultRuns = 100

/** `testName` is the enclosing test's name, so the replay command can select it. */
export async function assertProperty<Inputs>(testName: string, property: fc.IAsyncProperty<Inputs> | fc.IProperty<Inputs>, options: { readonly runs?: number } = {}): Promise<void> {
  const details = await fc.check(property, { ...replay, numRuns: runs === undefined ? (options.runs ?? defaultRuns) : Number(runs) })
  if (!details.failed) return
  const report = (await fc.asyncDefaultReportMessage(details)) ?? 'The property failed'
  const failure = details.errorInstance instanceof Error ? details.errorInstance.message : String(details.errorInstance)
  throw new Error(`${report}\n\nThe shrunk counterexample fails with:\n${failure}\n\nReplay: DECLARATION_SELECTION_SEED=${details.seed} DECLARATION_SELECTION_PATH="${details.counterexamplePath ?? ''}" node --test --test-name-pattern=${JSON.stringify(testName)} <this test file>`)
}

/** Runs `check` against generated source, and shows that source if the check fails. */
export async function againstSource<Result>(source: string, check: () => Result | Promise<Result>): Promise<Result> {
  try {
    return await check()
  } catch (error) {
    if (error instanceof Error) error.message += `\n\nGenerated source (${source.length} UTF-16 units):\n${JSON.stringify(source)}\n${source}`
    throw error
  }
}

export { fc }
