import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const run = (args: readonly string[]): void => {
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
}
const site = process.env['TYPEBOOK_SITE_OUT'] ?? path.join(root, '.docs-site')
run(['packages/typebook/scripts/pack-messages-starter.ts'])
run(['packages/typebook/scripts/package.ts'])
run(['packages/typebook/dist/cli.js', 'build', root, '--out', site, '--fixed-sources'])
if (!process.argv.includes('--site-only')) {
  run([
    'packages/typebook/dist/cli.js',
    'vercel-output',
    site,
    '--root',
    root,
    '--out',
    process.env['TYPEBOOK_VERCEL_OUT'] ?? path.join(root, '.vercel/output'),
  ])
}
