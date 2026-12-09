/**
 * Runs a fast-check property with a deterministic default seed and actionable
 * shrinking/replay diagnostics.
 *
 * Every property chooses an explicit default seed so CI and local runs are
 * reproducible. Override via environment variables when exploring new seeds or
 * replaying a shrunk counterexample:
 *
 * ```sh
 * READER_PROPERTY_SEED=… READER_PROPERTY_PATH=… node --test --test-name-pattern='…' <testFile>
 * ```
 *
 * Set `READER_PROPERTY_SEED=random` to draw a fresh seed, and
 * `READER_PROPERTY_RUNS=<n>` to override how many cases each property runs.
 */
import fc from 'fast-check'

export interface PropertyOptions {
  /** Deterministic default seed for reproducible runs. */
  readonly seed: number
  /** Repo-relative path to the test file, printed in replay instructions. */
  readonly testFile: string
  /** Number of generated cases unless overridden by `READER_PROPERTY_RUNS`. */
  readonly runs?: number
}

const defaultRuns = 100

function resolveParameters(options: PropertyOptions): fc.Parameters<unknown> {
  const seedEnv = process.env['READER_PROPERTY_SEED']
  const pathEnv = process.env['READER_PROPERTY_PATH']
  const runsEnv = process.env['READER_PROPERTY_RUNS']

  const seed =
    seedEnv === undefined
      ? options.seed
      : seedEnv === 'random'
        ? undefined
        : Number(seedEnv)
  if (seed !== undefined && !Number.isFinite(seed))
    throw new Error(`Invalid READER_PROPERTY_SEED: ${seedEnv}`)

  const numRuns =
    runsEnv === undefined ? (options.runs ?? defaultRuns) : Number(runsEnv)
  if (!Number.isInteger(numRuns) || numRuns < 1)
    throw new Error(`Invalid READER_PROPERTY_RUNS: ${runsEnv}`)

  return {
    ...(seed === undefined ? {} : { seed }),
    ...(pathEnv === undefined ? {} : { path: pathEnv, endOnFailure: true }),
    numRuns,
  }
}

/**
 * Executes a fast-check property and throws with the shrunk counterexample,
 * underlying assertion message, and exact replay command on failure.
 */
export async function assertReaderProperty<Inputs>(
  testName: string,
  property: fc.IAsyncProperty<Inputs> | fc.IProperty<Inputs>,
  options: PropertyOptions,
): Promise<void> {
  const details = await fc.check(property, resolveParameters(options))
  if (!details.failed) return
  const report =
    (await fc.asyncDefaultReportMessage(details)) ?? 'The property failed'
  const failure =
    details.errorInstance instanceof Error
      ? details.errorInstance.message
      : String(details.errorInstance)
  const pathArg = details.counterexamplePath ?? ''
  throw new Error(
    `${report}\n\nShrunk counterexample failed with:\n${failure}\n\nReplay:\nREADER_PROPERTY_SEED=${details.seed} READER_PROPERTY_PATH=${JSON.stringify(pathArg)} node --test --test-name-pattern=${JSON.stringify(testName)} ${options.testFile}`,
    { cause: details.errorInstance },
  )
}

export { fc }
