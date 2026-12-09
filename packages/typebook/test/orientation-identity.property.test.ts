// One declaration, written and reached in generated ways: how its comment ends, how its module
// exports it, how many barrels rename it on the way, and how the chapter imports it. Every
// layout is the same declaration, so the chapter must show the same explanation and lead to the
// same documentation. The marker reads as the chapter wrote it. The map names the declaration by
// the name the chapter chose it under, or else as its own module publishes it, which no barrel
// or import on the way changes.
//
// The oracle is the printer: it writes each export from the name the previous module gave, so
// it knows which declaration the chain names without resolving anything. Same-spelled
// declarations with real pages stand in every module a spelling-based answer could reach.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CodeHighlighter } from '../src/highlight.ts'
import { writeProject } from './support/rendered-pages.ts'
import { followed, orientationPage } from './support/orientation-pages.ts'
import { assertReaderProperty, fc } from './support/property.ts'

const explanation = 'Define the instructions that this example uses.'
const elsewhere = 'A different declaration that only shares a spelling.'
const tag = '@orientation instructions.definition'

interface Layout {
  readonly declaration: 'function' | 'constant' | 'class'
  readonly comment: 'lines' | 'ends on the declaration’s line' | 'one line'
  readonly exported: 'directly' | 'later' | 'renamed' | 'as default'
  readonly hops: readonly ('named' | 'renamed' | 'star' | 'as default')[]
  readonly imported: 'named' | 'renamed' | 'default' | 'namespace'
  readonly decoys: boolean
  /** Distinct identifiers: the declared name, the names exports rename it to, and the chapter's own. */
  readonly names: readonly string[]
}

const layouts: fc.Arbitrary<Layout> = fc.record({
  declaration: fc.constantFrom('function', 'constant', 'class'),
  comment: fc.constantFrom('lines', 'ends on the declaration’s line', 'one line'),
  exported: fc.constantFrom('directly', 'later', 'renamed', 'as default'),
  hops: fc.array(fc.constantFrom('named', 'renamed', 'star', 'as default'), { maxLength: 3 }),
  imported: fc.constantFrom('named', 'renamed', 'default', 'namespace'),
  decoys: fc.boolean(),
  names: fc.shuffledSubarray(['define', 'useInstructions', 'publicDefinition', 'instructions', 'entry', 'create', 'build', 'compose'], { minLength: 7, maxLength: 7 }),
})

function declarationOf(kind: Layout['declaration'], name: string, modifier = ''): string {
  if (kind === 'function') return `${modifier}function ${name}() { return 'instructions' }`
  if (kind === 'constant') return `${modifier}const ${name} = () => 'instructions'`
  return `${modifier}class ${name} {}`
}

const decoy = (name: string) => `/** ${elsewhere}\n * ${tag}\n */\nexport function ${name}() { return 'elsewhere' }\n`

/** The project a layout describes, the name the chapter writes for the declaration, and the name its map shows. */
function printed(layout: Layout): { readonly files: Readonly<Record<string, string>>; readonly written: string; readonly mapped: string } {
  const [local, renamed, alias, namespace, ...hopNames] = layout.names as [string, string, string, string, ...string[]]
  const comment = layout.comment === 'one line' ? `/** ${explanation} ${tag} */\n` : `/**\n * ${explanation}\n *\n * ${tag}\n */${layout.comment === 'lines' ? '\n' : ' '}`
  const direct = layout.exported === 'directly'
  let exported = direct || layout.exported === 'later' ? local : layout.exported === 'renamed' ? renamed : 'default'
  const modules: { readonly file: string; readonly text: string; readonly exports: string }[] = [{
    file: 'src/api.ts',
    text: `${comment}${declarationOf(layout.declaration, local, direct ? 'export ' : '')}\n${direct ? '' : layout.exported === 'as default' ? `export default ${local}\n` : `export { ${exported === local ? local : `${local} as ${exported}`} }\n`}`,
    exports: exported,
  }]
  layout.hops.forEach((hop, position) => {
    const from = `./${position === 0 ? 'api' : `hop${position - 1}`}`
    const next = hop === 'renamed' ? hopNames[position]! : hop === 'as default' ? 'default' : exported
    const text = hop === 'star' && exported !== 'default' ? `export * from '${from}'\n` : `export { ${next === exported ? exported : `${exported} as ${next}`} } from '${from}'\n`
    modules.push({ file: `src/hop${position}.ts`, text, exports: next })
    exported = next
  })
  const last = modules.at(-1)!
  const form = layout.imported === 'default' && exported !== 'default' ? 'renamed' : layout.imported === 'named' && exported === 'default' ? 'renamed' : layout.imported
  const written = form === 'namespace' ? `${namespace}.${exported}` : form === 'named' ? exported : alias
  const binding = form === 'namespace' ? `* as ${namespace}` : form === 'default' ? alias : form === 'named' ? `{ ${exported} }` : `{ ${exported} as ${alias} }`
  // What a spelling-based answer would look for: the chapter's name, wherever it is not the export itself.
  const spelling = form === 'namespace' || form === 'named' ? exported : alias
  const files: Record<string, string> = {
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: { instructions: { title: 'Instructions in this example', roles: [{ id: 'definition', label: 'Definition', question: 'What is defined?' }] } } }),
    'documentation/typedoc.json': JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: ['../src/api.ts', ...(layout.decoys ? ['../src/decoy.ts'] : [])], readme: '../README.md', projectDocuments: ['../docs/use.md'] }),
    'docs/use.md': `---\nimports: |\n  import ${binding} from '../${last.file}'\n${layout.decoys ? `orientations:\n  instructions:\n    definition: ${written}\n` : ''}---\n# Use instructions\n\nUse :orientation[${written}] to define the instructions.\n`,
  }
  for (const module of modules) {
    const spelled = layout.decoys && spelling !== 'default' && spelling !== module.exports && !(module.file === 'src/api.ts' && spelling === local)
    files[module.file] = module.text + (spelled ? `\n${decoy(spelling)}` : '')
  }
  // A module the chain never reaches, which declares both spellings.
  if (layout.decoys) files['src/decoy.ts'] = [...new Set([local, spelling])].filter((name) => name !== 'default').map(decoy).join('\n')
  // The chapter chooses the declaration by name only where decoys make it one of several. Otherwise
  // it is named as the API publishes it from its own module: under the name that module exports
  // it by, or the name it declares when that module exports it only as its default.
  const mapped = layout.decoys ? written : layout.exported === 'renamed' ? renamed : local
  return { files, written, mapped }
}

test('a declaration is the same declaration however it is written, exported and imported', async () => {
  const highlighter = await CodeHighlighter.create()
  await assertReaderProperty(
    'a declaration is the same declaration however it is written, exported and imported',
    fc.asyncProperty(layouts, async (layout) => {
      const { files, written, mapped } = printed(layout)
      const fixture = await writeProject('orientation-property', ['src/api.ts'], files, highlighter)
      try {
        const page = await orientationPage(fixture.site, 'documents/use.html')
        assert.deepEqual(page.markers.map(({ label, role }) => [label, role]), [[written, 'definition']], 'the chapter keeps the name it wrote')
        assert.deepEqual(page.maps['instructions']!.map(({ label, summary }) => [label, summary]), [[mapped, explanation]], 'and its map shows the declaration’s own explanation, under a name no layout on the way decides')
        assert.equal(page.maps['instructions']![0]!.href, page.markers[0]!.href)
        const destination = await followed(fixture.site, page.url, page.markers[0]!.href)
        assert.ok(destination.text.includes(explanation), `${destination.url} documents the declaration`)
        assert.ok(!destination.text.includes(elsewhere), `${destination.url} is not a same-spelled declaration’s page`)
      } finally {
        await fixture.close()
      }
    }),
    { seed: 2026112901, runs: 30, testFile: 'test/orientation-identity.property.test.ts' },
  )
})
