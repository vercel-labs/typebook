// API declaration expansion against the native compiler, on a small project with a type too
// large for the compact hover budget: building a page asks compact displays only; expanding asks
// the complete view; equal demands, together or again, ask the compiler once; an edit to what the
// declaration reads asks again.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { hasElisions } from '../src/inspection.ts'
import { DocumentationSite } from '../src/site.ts'
import { SourceTree } from '../src/sources.ts'

let root: string
let highlighter: CodeHighlighter
let tree: SourceTree
let site: DocumentationSite

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

/** An object type of `count` members, each a literal union, wide enough that 12 000 characters cannot hold it. */
function wideMembers(count: number, extra = ''): string {
  const members = Array.from({ length: count }, (_, index) => `  readonly option${index}: Choice${index % 4}`)
  const choices = Array.from({ length: 4 }, (_, index) => `type Choice${index} = ${Array.from({ length: 12 }, (_, value) => `'choice-${index}-${value}-${'x'.repeat(8)}'`).join(' | ')}`)
  return `${choices.join('\n')}\n\n/** Every option. */\nexport type Options = {\n${members.join('\n')}${extra}\n}\n`
}

before(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'typebook-expansion-'))
  highlighter = await CodeHighlighter.create()
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2024', noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/index.ts'], readme: '../README.md' }))
  write('README.md', '# Fixture\n')
  write('src/index.ts', wideMembers(60))
  tree = new SourceTree(root)
  site = new DocumentationSite(tree, highlighter)
})

after(async () => {
  await site?.close()
  rmSync(root, { recursive: true, force: true })
})

const name = 'index.Options'

test('a page offers expansion from compact displays; expanding asks the complete view, once for equal demands', async () => {
  const compiler = await site.compiler()
  const page = (await site.page('types/index.Options.html')).value
  assert.ok(page?.kind === 'page' && page.found, 'the declaration has its page')
  assert.match(page.main, /data-declaration="index\.Options" data-expandable="true"/, 'the compact display is elided, so expansion is offered')
  assert.equal(compiler.work.completeHovers, 0, 'building the page asked no complete view')

  const [first, second] = await Promise.all([site.expansion(name, 8), site.expansion(name, 8)])
  assert.deepEqual(first, second, 'two readers expanding together get one answer')
  const complete = compiler.work.completeHovers
  assert.ok(complete > 0, 'expanding asks the complete view')
  assert.ok(first && first.views.length > 0, 'the complete view is offered')
  for (const view of first.views) assert.equal(hasElisions(view.text), false, `level ${view.level} is complete`)
  assert.match(first.views[0]!.text, /readonly option59: /, 'with its last member')

  const hovers = compiler.work.hovers
  assert.deepEqual(await site.expansion(name, 8), first)
  assert.equal(compiler.work.hovers, hovers, 'asking again asks the compiler nothing')

  // The declaration's own file changes: its views are asked again, and say what it now holds.
  write('src/index.ts', wideMembers(60, '\n  readonly added: string'))
  assert.ok(tree.refresh(['src/index.ts']), 'the file is an input')
  const edited = await site.expansion(name, 8)
  assert.ok(compiler.work.completeHovers > complete, 'an edit asks the complete view again')
  assert.match(edited!.views[0]!.text, /readonly added: string/)
})
