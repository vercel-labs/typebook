import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { buildSite, readBuildManifest } from './build.ts'
import { startDevelopmentReader } from './development-reader.ts'
import { readVercelRedirects, writeVercelOutput } from './vercel-output.ts'

const usage = `Usage:
  typebook dev <project-root> [--port 4318] [--host 127.0.0.1] [options]
      Reads the current sources, and follows their edits.
  typebook build <project-root> --out <directory> [options]
      Writes every page, asset, search catalog and media file as a static site.
  typebook serve <built-directory> [--root <project-root>] [--port 4318] [--host 127.0.0.1] [options]
      Serves a built site, answering inspection and expansion from the project's sources.
  typebook vercel-output <built-directory> [--root <project-root>] [--out .vercel/output] [--noindex] [--redirects <file>] [--static-only]
      Writes a Vercel prebuilt output: the site as static files, and a function that answers
      inspection and expansion from the same project with the native compiler.

Options:
  --config <file>                       Documentation settings relative to the project root.
                                        Defaults to documentation/typebook.json; serve uses the build's selection.
  --media-root <directory>              Getting started's captured media (or TYPEBOOK_MEDIA_ROOT).
  --package-source <built>=<source>     A built package directory and the sources compiled into it.
  --fixed-sources                       (build) Pages for hosting: their sources never change, so they never
                                        ask for updates. vercel-output requires it.
  --noindex                             (vercel-output) Send X-Robots-Tag: noindex, nofollow on every route.
  --redirects <file>                    (dev, serve, vercel-output) Merge vercel.json-style redirects before static routes.
  --static-only                         (vercel-output) Emit static files and config.json without the query function.`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: 'string' },
    port: { type: 'string', default: '4318' },
    host: { type: 'string', default: '127.0.0.1' },
    out: { type: 'string' },
    root: { type: 'string' },
    // The captured Getting started media.
    'media-root': { type: 'string' },
    // A built package directory and the sources compiled into it, as `dist/reference-host=examples/reference-app`.
    'package-source': { type: 'string', multiple: true },
    'fixed-sources': { type: 'boolean' },
    noindex: { type: 'boolean' },
    redirects: { type: 'string' },
    'static-only': { type: 'boolean' },
    help: { type: 'boolean' },
  },
})

const [command, target] = positionals
if (values.help || !target || !['dev', 'build', 'serve', 'vercel-output'].includes(command ?? '') || (command === 'build' && !values.out)) {
  console.error(usage)
  process.exit(values.help ? 0 : 2)
}

const mediaRoot = values['media-root'] ?? process.env['TYPEBOOK_MEDIA_ROOT']
const host = {
  settingsFile: values.config,
  mediaRoot: mediaRoot && path.resolve(mediaRoot),
  packageSources: Object.fromEntries(
    (values['package-source'] ?? []).map((entry) => {
      const [built, source] = entry.split('=')
      if (!built || !source) {
        console.error(`--package-source expects <built>=<source>, as dist/reference-host=examples/reference-app; got ${entry}`)
        process.exit(2)
      }
      return [built, source]
    }),
  ),
}
/**
 * The revision the project's sources are at, for Files' GitHub links: named by the
 * host (`TYPEBOOK_SOURCE_REVISION`, or Vercel's `VERCEL_GIT_COMMIT_SHA`), or the
 * checkout's own commit. A copy that is no checkout has none, and Files shows no
 * GitHub link rather than one to another revision.
 */
function sourceRevision(root: string): string | undefined {
  const named = process.env['TYPEBOOK_SOURCE_REVISION'] ?? process.env['VERCEL_GIT_COMMIT_SHA']
  if (named) return named
  try {
    const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (path.resolve(top) !== path.resolve(root)) return undefined
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return undefined
  }
}

const started = performance.now()

try {
  if (command === 'vercel-output') {
    if (values.config !== undefined) throw new Error('vercel-output uses the build\'s configuration; pass --config when building')
    const out = path.resolve(values.out ?? '.vercel/output')
    const redirects = values.redirects ? await readVercelRedirects(path.resolve(values.redirects)) : undefined
    const staticOnly = values['static-only'] ?? false
    const noindex = values.noindex ?? false
    const report = await writeVercelOutput({ site: target, root: values.root, out, noindex, redirects, staticOnly })
    const megabytes = (bytes: number) => (bytes / 1048576).toFixed(1)
    console.log(`Wrote ${out} in ${((performance.now() - started) / 1000).toFixed(1)}s`)
    console.log(`  static: ${report.staticFiles} files, ${megabytes(report.staticBytes)} MB`)
    if (staticOnly) {
      console.log(`  mode: static-only (no query function)`)
      console.log(`  output sha256 ${report.outputDigest}`)
    } else {
      console.log(`  function: ${report.functionFiles} files, ${megabytes(report.functionBytes)} MB, for ${report.projects} projects and ${report.compilerFiles} compiler files`)
      const parts = { compiler: 'native compiler and its libraries', dependencies: 'installed declarations and package manifests', project: 'project sources and inputs', handler: 'bundled handler', site: 'build manifest and captured media', settings: 'inventory and host settings' } as const
      for (const [part, label] of Object.entries(parts)) {
        const { files, bytes } = report.functionParts[part as keyof typeof parts]
        console.log(`    ${label}: ${files} files, ${megabytes(bytes)} MB`)
      }
      if (report.functionLinks) console.log(`    package links the compiler resolves through: ${report.functionLinks}`)
      console.log(`  function sha256 ${report.functionDigest}, output sha256 ${report.outputDigest}`)
      console.log(`  compiler: the ${report.platform} build the site was built with`)
      if (!report.deployable) console.log(`  Vercel functions run Linux: this output is for local emulation. Build on linux x64 for a deployable output.`)
    }
  } else if (command === 'build') {
    const report = await buildSite({
      root: path.resolve(target),
      out: values.out!,
      ...host,
      revision: sourceRevision(path.resolve(target)),
      fixedSources: values['fixed-sources'] ?? false,
    })
    const seconds = ((performance.now() - started) / 1000).toFixed(1)
    console.log(`Built ${report.pages} pages, ${Object.keys(report.manifest.files).length} files (${(report.bytes / 1e6).toFixed(1)} MB) into ${path.resolve(values.out!)} in ${seconds}s`)
    if (report.attempts > 1) console.log(`Inputs changed during the build. Published after ${report.attempts} attempts.`)
    if (report.missing.length) {
      console.log(`${report.missing.length} links lead to addresses the reader does not have:`)
      for (const { from, to } of report.missing.slice(0, 20)) console.log(`  ${to}${from ? ` (linked from ${from})` : ''}`)
    }
  } else {
    const built = command === 'serve' ? path.resolve(target) : undefined
    const manifest = built && (await readBuildManifest(built))
    const root = manifest ? path.resolve(built!, values.root ?? manifest.root) : path.resolve(target)
    // A built site is answered with the settings it was built with.
    if (manifest && values['package-source'] && JSON.stringify(host.packageSources) !== JSON.stringify(manifest.settings.packageSources))
      throw new Error(`${built} was built with --package-source ${JSON.stringify(manifest.settings.packageSources)}; serve answers with the same settings`)
    const packageSources = manifest ? manifest.settings.packageSources : host.packageSources
    const revision = manifest ? manifest.settings.revision : sourceRevision(root)
    const fixedSources = manifest ? manifest.settings.sources === 'fixed' : false
    const redirects = values.redirects ? await readVercelRedirects(path.resolve(values.redirects)) : undefined
    const reader = await startDevelopmentReader({ root, built, port: Number(values.port), host: values.host, ...host, packageSources, revision, fixedSources, redirects })
    const address = reader.server.address()
    const port = typeof address === 'object' && address ? address.port : values.port
    console.log(`Reader: http://${values.host}:${port}/ (${Math.round(performance.now() - started)}ms)`)
    // A service manager may signal the group and its wrapper may forward the
    // same signal. Every request joins the reader's one shutdown.
    for (const signal of ['SIGINT', 'SIGTERM'] as const)
      process.on(signal, () => {
        reader.close().then(
          () => process.exit(0),
          (error: unknown) => {
            console.error('Closing the reader failed', error)
            process.exit(1)
          },
        )
      })
  }
} catch (error) {
  // What failed, then why: a build names the page it was writing.
  console.error(error instanceof Error && !error.cause ? (error.stack ?? error.message) : error instanceof Error ? error.message : error)
  if (error instanceof Error && error.cause) console.error(error.cause)
  process.exit(1)
}
