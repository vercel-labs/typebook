import { escapeHtml } from './html.ts'

/** The reader chooses one; pnpm is the default. */
export const packageManagers = ['pnpm', 'npm'] as const
export type PackageManager = (typeof packageManagers)[number]

/**
 * A repository script invocation, authored once in npm syntax, as each package
 * manager runs it: `npm run x -- args` and `npm start -- args` become
 * `pnpm x args`. pnpm passes a `--` through to the script, where an option
 * parser would read every later option as a positional argument, so the
 * separator is npm's alone. Only script invocations are offered; dependency
 * installs belong to setup.
 */
export function scriptVariants(command: string): Record<PackageManager, string> {
  const match = /^npm (?:run ([\w:-]+)|(start|test|stop|restart))( --(?=\s|$))?([\s\S]*)$/.exec(command)
  const script = match?.[1] ?? match?.[2]
  if (!match || !script || (!match[3] && match[4]!.trim()))
    throw new Error(`Package-manager commands must use npm run <script> [-- arguments] or npm start [-- arguments]: ${command}`)
  return { pnpm: `pnpm ${script}${match[4]}`, npm: command }
}

/** The pnpm/npm choice; every control on the page shows and changes the same preference. */
export function packageManagerControl(): string {
  return `<span class="package-manager-tabs" role="group" aria-label="Package manager">${packageManagers
    .map((manager) => `<button type="button" data-package-manager-choice="${manager}" aria-pressed="${manager === 'pnpm'}">${escapeHtml(manager)}</button>`)
    .join('')}</span>`
}
