import { readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { zipSync } from 'fflate'

// An explicit teaching example, independent of local installs and build outputs.
const files = [
  '.gitignore', 'README.md', 'package.json', 'tsconfig.json', 'src/index.ts', 'src/reference.ts', 'documentation/categories.json',
  'documentation/typebook.json', 'documentation/typedoc.json',
  'documentation/chapters.json', 'documentation/onboarding/index.md',
]
const root = path.resolve(import.meta.dirname, '../../..')
const entries: Record<string, [Uint8Array, { mtime: Date }]> = {}
for (const file of files) {
  entries[`messages/${file}`] = [
    await readFile(path.join(root, 'examples/messages', file)),
    { mtime: new Date(2000, 0, 1) },
  ]
}
const output = path.join(root, 'docs/media/messages-starter.zip')
await mkdir(path.dirname(output), { recursive: true })
await writeFile(output, zipSync(entries, { level: 9 }))
console.log(`Packed ${files.length} starter files into ${output}`)
