import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { parseFragment } from 'parse5'
import { all, attribute, byId, text, writeProject, type Node, type Project } from './support/rendered-pages.ts'

const explanation = 'Define the instructions that this example uses.'
const comment = `/** ${explanation}\n * @orientation instructions.definition\n */`
const body = 'function define() { return "instructions" }'
const pattern = {
  instructions: {
    title: 'Instructions in this example',
    roles: [{ id: 'definition', label: 'Definition', question: 'What is defined?' }],
  },
}

function guide(imports: string, name: string, choice = false): string {
  return `---\nimports: |\n  ${imports}\n${choice ? `orientations:\n  instructions:\n    definition: ${name}\n` : ''}---\n# Use instructions\n\nUse :orientation[${name}] to define the instructions.\n`
}

async function project(sources: Readonly<Record<string, string>>, authored: string): Promise<Project> {
  return writeProject('orientation-identity', ['src/api.ts'], {
    'documentation/typebook.json': JSON.stringify({ orientationPatterns: pattern }),
    'documentation/typedoc.json': JSON.stringify({
      tsconfig: '../tsconfig.json', entryPoints: ['../src/api.ts'], readme: '../README.md', projectDocuments: ['../docs/use.md'],
    }),
    ...sources,
    'docs/use.md': authored,
  })
}

/** Read the published guide, including the explanation a marker opens. */
async function readGuide(fixture: Project) {
  const answer = (await fixture.site.page('documents/use.html')).value
  assert.ok(answer?.kind === 'page' && answer.found, 'the authored guide is available')
  const page = parseFragment(answer.main)
  const marker = all(page, (element) => element.tagName === 'harness-orientation-map')[0]
  assert.ok(marker, 'the referenced API offers its orientation map')
  const template = all(page, (element) => attribute(element, 'data-orientation-pattern') === 'instructions')[0]
  assert.ok(template && 'content' in template, 'the guide publishes the map the marker opens')
  const contents = template.content as Node
  const summary = all(contents, (element) => attribute(element, 'data-summary') !== undefined)[0]
  assert.ok(summary, 'the map contains its declaration explanation')
  const link = all(marker, (element) => element.tagName === 'a')[0]
  assert.ok(link, 'the marker keeps an ordinary navigable symbol link')
  const href = attribute(link, 'href')
  assert.ok(href, 'the symbol link has a destination')
  const mapLink = all(contents, (element) => element.tagName === 'a')[0]
  assert.ok(mapLink, 'the opened map offers a declaration link')
  const mapHref = attribute(mapLink, 'href')
  assert.equal(mapHref, href, 'the marker and map lead to the same declaration')
  return { label: text(link), summary: text(summary), href: mapHref! }
}

// The expected meaning is fixed by the authored fixture. These variants change
// its public spelling and export shape, not a second implementation of resolution.
const exports = [
  { name: 'direct export', source: `${comment}\nexport ${body}`, binding: 'define', imported: 'define' },
  { name: 'same-line comment', source: `${comment} export ${body}`, binding: 'define', imported: 'define' },
  { name: 'later export', source: `${comment}\n${body}\nexport { define }`, binding: 'define', imported: 'define' },
  { name: 'renamed export', source: `${comment}\n${body}\nexport { define as publicDefinition }`, binding: 'useInstructions', imported: 'publicDefinition as useInstructions' },
  { name: 'identifier default export', source: `${comment}\n${body}\nexport default define`, binding: 'useInstructions', imported: 'default as useInstructions' },
] as const

test('an existing direct-export map works in a guide without an opening heading', async () => {
  const fixture = await project(
    { 'src/api.ts': `${comment}\nexport ${body}` },
    guide("import { define } from '../src/api.ts'", 'define').replace('# Use instructions\n\n', ''),
  )
  try {
    const read = await readGuide(fixture)
    assert.equal(read.label, 'define')
    assert.equal(read.summary, explanation)
  } finally {
    await fixture.close()
  }
})

for (const specimen of exports) {
  test(`an orientation keeps its explanation and destination through a ${specimen.name}`, async () => {
    const fixture = await project(
      { 'src/api.ts': specimen.source },
      guide(`import { ${specimen.imported} } from '../src/api.ts'`, specimen.binding),
    )
    try {
      const read = await readGuide(fixture)
      assert.equal(read.label, specimen.binding, 'the guide keeps the name its author used')
      assert.equal(read.summary, explanation)
      const destination = new URL(read.href, 'http://reader/documents/use.html')
      const answer = (await fixture.site.page(destination.pathname.slice(1))).value
      assert.ok(answer?.kind === 'page' && answer.found, 'the symbol destination exists')
      assert.ok(text(parseFragment(answer.main)).includes(explanation), 'the destination describes the actual declaration')
    } finally {
      await fixture.close()
    }
  })
}

for (const viaBarrel of [false, true]) test(`a chapter alias ${viaBarrel ? 'through a barrel' : 'in its own module'} ignores a valid decoy with its local spelling`, async () => {
  const fixture = await project({
    'src/api.ts': `${comment}\nexport ${body}\n
/** A different definition which happens to have the guide alias as its name.
 * @orientation instructions.definition
 */
export function useInstructions() { return "decoy" }
`,
    'src/barrel.ts': "export { define as publicDefinition } from './api'\n",
  }, guide(
    viaBarrel ? "import { publicDefinition as useInstructions } from '../src/barrel.ts'" : "import { define as useInstructions } from '../src/api.ts'",
    'useInstructions', true,
  ).replace('# Use instructions\n\n', ''))
  try {
    // The wrong destination is real. Existence alone cannot establish correctness.
    const decoy = (await fixture.site.page('functions/api.useInstructions.html')).value
    assert.ok(decoy?.kind === 'page' && decoy.found)
    const read = await readGuide(fixture)
    assert.equal(read.label, 'useInstructions')
    assert.equal(read.summary, explanation)
    const destination = new URL(read.href, 'http://reader/documents/use.html')
    const answer = (await fixture.site.page(destination.pathname.slice(1))).value
    assert.ok(answer?.kind === 'page' && answer.found)
    assert.ok(text(parseFragment(answer.main)).includes(explanation), 'following the alias reaches its declaration')
    assert.notEqual(destination.pathname, '/functions/api.useInstructions.html', 'the decoy is not the target')
  } finally {
    await fixture.close()
  }
})

test('changing only a barrel export updates the guide explanation without changing its alias', async () => {
  const changedExplanation = 'Define a different set of instructions for this example.'
  const fixture = await project({
    'src/api.ts': `${comment}\nexport ${body}`,
    'src/alternate.ts': `${comment.replace(explanation, changedExplanation)}\nexport ${body}`,
    'src/barrel.ts': "export { define as publicDefinition } from './api'\n",
  }, guide("import { publicDefinition as useInstructions } from '../src/barrel.ts'", 'useInstructions', true))
  try {
    assert.equal((await readGuide(fixture)).summary, explanation)
    writeFileSync(path.join(fixture.tree.root, 'src/barrel.ts'), "export { define as publicDefinition } from './alternate'\n")
    fixture.tree.refresh(['src/barrel.ts'])
    const changed = await readGuide(fixture)
    assert.equal(changed.label, 'useInstructions')
    assert.equal(changed.summary, changedExplanation)
    const destination = new URL(changed.href, 'http://reader/documents/use.html')
    assert.equal(destination.pathname, '/files/src/alternate.ts.html')
    const answer = (await fixture.site.page(destination.pathname.slice(1))).value
    assert.ok(answer?.kind === 'page' && answer.found)
    const declarationLine = byId(parseFragment(answer.main), destination.hash.slice(1))
    assert.ok(declarationLine, 'the map links to an existing source line')
    assert.ok(text(declarationLine).endsWith(`export ${body}`), 'the fragment names the declaration, not its comment or another line')
  } finally {
    await fixture.close()
  }
})
