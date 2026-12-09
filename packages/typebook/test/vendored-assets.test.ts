// The icons and fonts the reader redistributes are what their recorded sources produce.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { lucideFiles, symbolArtwork } from '../scripts/generate-icons.ts'
import { githubIcon } from '../src/icons.ts'
import { artwork } from '../src/shared/symbol-icon/artwork.ts'

const reader = path.resolve(import.meta.dirname, '..')
const committed = (file: string) => readFileSync(path.join(reader, file), 'utf8')
const regenerate = 'Run `pnpm icons:generate` and commit the result.'

test('the Lucide subset and its license are what the pinned package generates', () => {
  for (const [name, generated] of lucideFiles()) assert.equal(committed(`vendor/lucide/${name}`), generated, `vendor/lucide/${name} differs. ${regenerate}`)
})

test('the symbol artwork is generated from its drawings, and every drawing records its origin', () => {
  assert.equal(committed('src/shared/symbol-icon/artwork.ts'), symbolArtwork(), `src/shared/symbol-icon/artwork.ts differs. ${regenerate}`)
  const provenance = JSON.parse(committed('src/shared/symbol-icon/provenance.json')) as Record<string, unknown>
  assert.deepEqual(Object.keys(provenance).sort(), Object.keys(artwork).sort(), 'provenance.json names every drawing in artwork/, and only those')
})

test('the GitHub action shows the vendored mark', () => {
  const [, drawn] = /<path d="([^"]+)"/.exec(committed('vendor/github/github.svg')) ?? []
  assert.ok(drawn, 'vendor/github/github.svg has one path')
  assert.ok(githubIcon.includes(`<path d="${drawn}"/>`), 'src/icons.ts githubIcon draws vendor/github/github.svg')
})

test('the fonts are the files their provenance records', () => {
  const recorded = [...committed('fonts/README.md').matchAll(/^\| `([^`]+)` \| [^|]+ \| `([0-9a-f]{64})` \|$/gm)]
  assert.deepEqual(recorded.map(([, file]) => file), ['Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'LICENSE.txt'])
  for (const [, file, sha256] of recorded)
    assert.equal(createHash('sha256').update(readFileSync(path.join(reader, 'fonts', file!))).digest('hex'), sha256, `fonts/${file} is not the file fonts/README.md records`)
})
