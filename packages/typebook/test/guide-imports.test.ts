import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

test('a project guide applies its imports, linking API names and supporting source declarations', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-guide-imports-'))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  execFileSync('git', ['init', '-q', root])
  write('package.json', '{"name":"fixture","type":"module"}')
  write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"NodeNext","types":[]},"include":["src"]}')
  write('documentation/typebook.json', '{}')
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md', projectDocuments: ['../docs/use.md'] }))
  write('README.md', '# Fixture')
  write('src/index.ts', 'export interface Message { text: string }\n')
  write('src/support.ts', 'export interface Advice { reason: string }\n')
  write('docs/use.md', "---\nimports: |\n  import type { Message } from '../src/index.ts'\n  import type { Advice } from '../src/support.ts'\n---\n# Use it\n\nA `Message` with `Advice`.\n")
  const site = new DocumentationSite(new SourceTree(root), await CodeHighlighter.create())
  try {
    const page = (await site.page('documents/use.html')).value
    assert.ok(page?.kind === 'page')
    assert.match(page.main, /data-destination="api"[^>]*href="..\/interfaces\/index.Message.html"/)
    assert.match(page.main, /data-destination="source"[^>]*href="..\/files\/src\/support.ts.html#L1"/)
    assert.doesNotMatch(page.main, /data-destination="unresolved"/)
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a guide follows intrinsic image size edits without changing its Markdown', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-guide-image-'))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const files = {
    'package.json': '{"name":"fixture","type":"module"}',
    'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"NodeNext","types":[]},"include":["src"]}',
    'documentation/typebook.json': '{}',
    'documentation/typedoc.json': JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md', projectDocuments: ['../docs/use.md'] }),
    'README.md': '# Fixture',
    'src/index.ts': 'export interface Message { text: string }\n',
    'docs/use.md': '# Use it\n\n![Diagram](media/diagram.svg#overview)\n\n![Unlisted](../private.svg)\n',
    'docs/media/diagram.svg': '<svg width="800" height="450" xmlns="http://www.w3.org/2000/svg"></svg>',
  }
  for (const [file, text] of Object.entries(files)) write(file, text)
  // An unlisted image stays unavailable to the sizing callback.
  write('private.svg', '<svg width="123" height="456"></svg>')
  const tree = new SourceTree(root, { recordedInventory: Object.keys(files) })
  const site = new DocumentationSite(tree, await CodeHighlighter.create())
  try {
    const before = await site.page('documents/use.html')
    assert.ok(before.value?.kind === 'page')
    assert.match(before.value.main, /src="..\/_media\/docs\/media\/diagram.svg#overview"[^>]*width="800" height="450"/)
    assert.ok(tree.inputs().files.has('docs/media/diagram.svg'), 'image sizing is a consumed source input')
    assert.equal(tree.inputs().files.has('private.svg'), false, 'sizing never reads an unlisted image')
    assert.doesNotMatch(before.value.main, /width="123" height="456"/)

    write('docs/media/diagram.svg', '<svg width="400" height="600" xmlns="http://www.w3.org/2000/svg"></svg>')
    assert.ok(tree.refresh(['docs/media/diagram.svg']), 'an image edit advances the source revision')
    const after = await site.page('documents/use.html')
    assert.ok(after.value?.kind === 'page')
    assert.notEqual(after.fingerprint, before.fingerprint)
    assert.match(after.value.main, /width="400" height="600"/)
    assert.doesNotMatch(after.value.main, /width="800" height="450"/)
  } finally {
    await site.close()
    rmSync(root, { recursive: true, force: true })
  }
})
