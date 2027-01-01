// Builds what the installed package runs: the command as JavaScript (Node does not
// run TypeScript from node_modules), and the browser assets it serves.
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { bundleAssets } from '../src/development-reader.ts'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
await rm(dist, { recursive: true, force: true })

// Keep package LICENSE synchronized with the repository's root Apache-2.0 LICENSE.
const repoLicense = path.resolve(root, '../../LICENSE')
if (existsSync(repoLicense)) await copyFile(repoLicense, path.join(root, 'LICENSE'))

const command = await build({
  entryPoints: [path.join(root, 'src/main.ts')],
  outfile: path.join(dist, 'cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // External runtime dependencies are installed with the package, at the versions it declares.
  // Workspace packages (@typebook/*) are bundled so external consumers need only published packages.
  packages: 'external',
  alias: {
    '@typebook/declaration-selection': path.resolve(root, '../declaration-selection/src/index.ts'),
  },
  banner: { js: '#!/usr/bin/env node' },
  absWorkingDir: root,
  metafile: true,
  logLevel: 'warning',
})
// The hosted query function: one file with every dependency but the native compiler,
// which the function holds as its package for the host's platform.
await build({
  entryPoints: [path.join(root, 'src/query-function.ts')],
  outfile: path.join(dist, 'query-function.mjs'),
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['typescript', 'typescript/*', 'esbuild'],
  // Bundled CommonJS dependencies call require; an ES module has none of its own.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  absWorkingDir: root,
  logLevel: 'warning',
})
for (const [name, asset] of await bundleAssets({ sourcemap: false })) {
  const file = path.join(dist, 'assets', name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, asset.body)
}

// The fonts, icons, and third-party browser dependencies the package redistributes, with their licenses.
const licenses = path.join(dist, 'licenses')
await mkdir(licenses, { recursive: true })
await copyFile(path.join(root, 'fonts/LICENSE.txt'), path.join(licenses, 'geist-fonts.txt'))
await copyFile(path.join(root, 'vendor/lucide/LICENSE'), path.join(licenses, 'lucide.txt'))
await copyFile(path.join(root, 'vendor/github/LICENSE'), path.join(licenses, 'github-mark.txt'))

function packageDir(name: string): string {
  // Walk up through `node_modules` so packages with subpath-only `exports` resolve under both symlinked and hoisted layouts.
  for (let dir = root; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name)
    if (existsSync(path.join(candidate, 'package.json'))) return candidate
    if (path.dirname(dir) === dir) throw new Error(`Could not locate installed package ${name}`)
  }
}
async function copyFirstLicense(dir: string, destination: string): Promise<void> {
  for (const candidate of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-APACHE']) {
    const source = path.join(dir, candidate)
    if (existsSync(source)) {
      await copyFile(source, destination)
      return
    }
  }
  throw new Error(`No license file found in ${dir}`)
}

const layout = packageDir('@design-axioms/layout')
await copyFile(path.join(layout, 'LICENSE-MIT'), path.join(licenses, 'axiomatic-layout-MIT.txt'))
await copyFile(path.join(layout, 'LICENSE-APACHE'), path.join(licenses, 'axiomatic-layout-APACHE.txt'))

await copyFirstLicense(packageDir('@design-axioms/instruments'), path.join(licenses, 'axiomatic-instruments.txt'))
await copyFirstLicense(packageDir('lit'), path.join(licenses, 'lit.txt'))
await copyFirstLicense(packageDir('minisearch'), path.join(licenses, 'minisearch.txt'))
await copyFirstLicense(packageDir('fuzzysort'), path.join(licenses, 'fuzzysort.txt'))
await copyFirstLicense(packageDir('fflate'), path.join(licenses, 'fflate.txt'))

// The symbol icons' notice keeps its relative references to their licenses and provenance.
const symbolIcons = path.join(root, 'src/shared/symbol-icon')
const symbolIconNotices = path.join(licenses, 'symbol-icons')
await mkdir(path.join(symbolIconNotices, 'licenses'), { recursive: true })
for (const file of ['NOTICE.md', 'provenance.json', 'licenses/codicons.txt', 'licenses/material-product-icons.txt'])
  await copyFile(path.join(symbolIcons, file), path.join(symbolIconNotices, file))

const imported = new Set(
  Object.values(command.metafile.inputs)
    .flatMap((input) => input.imports)
    .filter((entry) => entry.external && !entry.path.startsWith('node:'))
    .map((entry) => entry.path.split('/').slice(0, entry.path.startsWith('@') ? 2 : 1).join('/')),
)
console.log(`dist/cli.js imports: ${[...imported].sort().join(', ')}`)
