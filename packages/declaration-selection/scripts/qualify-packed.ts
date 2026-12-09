// Qualifies the package as a consumer receives it: packs it, installs the archive beside the pinned
// TypeScript in a clean directory outside this repository, and runs the README's example there.
// A dependency borrowed from the reader's checkout, or a file left out of the archive, fails here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

interface PackageManifest {
  readonly name: string
  readonly publishConfig: { readonly exports: unknown }
  readonly peerDependencies: { readonly typescript: string }
  readonly devDependencies: Readonly<Record<string, string>>
}

const root = path.resolve(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as PackageManifest
const readme = readFileSync(path.join(root, 'README.md'), 'utf8')
const example = /```ts\n([\s\S]*?)```/.exec(readme)?.[1]
const printed = /It prints:\n\n```text\n([\s\S]*?)```/.exec(readme)?.[1]
assert.ok(example && printed, 'the README has an example and what it prints')

const scratch = mkdtempSync(path.join(tmpdir(), 'declaration-selection-packed-'))
try {
  execFileSync('pnpm', ['pack', '--pack-destination', scratch], { cwd: root, stdio: 'inherit' })
  const archives = readdirSync(scratch).filter((file) => file.endsWith('.tgz'))
  assert.equal(archives.length, 1)

  const consumer = path.join(scratch, 'consumer')
  mkdirSync(consumer)
  writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }))
  // A consumer of its own, wherever the temporary directory happens to be.
  writeFileSync(path.join(consumer, 'pnpm-workspace.yaml'), 'packages: []\n')
  const archive = archives[0]!
  const install = [
    path.join(scratch, archive),
    `typescript@${manifest.peerDependencies.typescript}`,
    `@types/node@${manifest.devDependencies['@types/node']}`,
  ]
  execFileSync('pnpm', ['add', '--prefer-offline', ...install], { cwd: consumer, stdio: 'inherit' })

  const installed = path.join(consumer, 'node_modules', manifest.name)
  const installedManifest = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8')) as { exports: unknown }
  assert.deepEqual(installedManifest.exports, manifest.publishConfig.exports, 'the archive exports its built files')
  assert.ok(existsSync(path.join(installed, 'dist/index.js')) && existsSync(path.join(installed, 'dist/index.d.ts')))
  assert.ok(!existsSync(path.join(installed, 'src')) && !existsSync(path.join(installed, 'test')), 'the archive carries no source or tests')
  for (const document of ['README.md', 'SPEC.md', 'IMPLEMENTATION-NOTES.md']) assert.ok(existsSync(path.join(installed, document)), document)

  writeFileSync(path.join(consumer, 'example.ts'), example)
  writeFileSync(
    path.join(consumer, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, types: ['node'] }, files: ['example.ts'] }),
  )
  execFileSync(path.join(consumer, 'node_modules/.bin/tsc'), ['--project', 'tsconfig.json'], { cwd: consumer, stdio: 'inherit' })
  const output = execFileSync(process.execPath, ['example.ts'], { cwd: consumer, encoding: 'utf8' })
  assert.equal(output, printed, 'the README example prints what the README says')
  console.log(`Qualified ${archive}: the README example type-checks and runs against the installed archive.`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
