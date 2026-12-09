// Orientation maps in a real page: a reader opens the map beside a name, reads the declaration's
// own explanation, and follows its link. The chapter reaches the declaration through two
// barrels, under a name of its own, and another declaration with a page of its own has that
// very name. The page stays open while an author changes what the farther barrel exports, a
// module the chapter never names, and then what the chapter imports: the name stays, and the
// explanation and the link follow the declaration.
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, test, type OwnProject } from './project.ts'

const explanations = {
  define: 'Define the instructions that a parcel is delivered with.',
  alternate: 'Define instructions for a parcel that is returned.',
  bind: 'Attach the instructions to a parcel.',
  decoy: 'A different function that happens to have the chapter’s name.',
} as const

const documented = (summary: string, role: string, declaration: string) => `/**\n * ${summary}\n *\n * @orientation instructions.${role}\n */\n${declaration}\n`
const read = (file: string) => readFileSync(new URL(`./fixture/${file}`, import.meta.url), 'utf8')

const guide = `---
imports: |
  import { publicDefinition as useInstructions } from '../src/barrel.ts'
  import { bind } from '../src/instructions.ts'
orientations:
  instructions:
    definition: useInstructions
---
# Write delivery instructions

Call :orientation[useInstructions] first, then :orientation[bind].
`

test.use({
  written: {
    'documentation/typebook.json': JSON.stringify({
      ...(JSON.parse(read('documentation/typebook.json')) as object),
      orientationPatterns: {
        instructions: {
          title: 'Instructions for a delivery',
          roles: [
            { id: 'definition', label: 'Definition', question: 'What is defined?' },
            { id: 'binding', label: 'Binding', question: 'How is it attached?' },
          ],
        },
      },
    }),
    'documentation/typedoc.json': JSON.stringify({
      ...(JSON.parse(read('documentation/typedoc.json')) as object),
      entryPoints: ['../src/index.ts', '../src/instructions.ts', '../src/alternate.ts'],
      projectDocuments: ['../docs/instructions.md'],
    }),
    'src/instructions.ts': [
      documented(explanations.define, 'definition', "export function define() { return 'deliver' }"),
      documented(explanations.bind, 'binding', 'export function bind() {}'),
      documented(explanations.decoy, 'definition', "export function useInstructions() { return 'decoy' }"),
    ].join('\n'),
    'src/alternate.ts': documented(explanations.alternate, 'definition', "export function define() { return 'return' }"),
    'src/barrel.ts': "export { publicDefinition } from './middle'\n",
    'src/middle.ts': "export { define as publicDefinition } from './instructions'\n",
    'docs/instructions.md': guide,
  },
})

/** Opens the guide and waits until it is listening for source changes, so an edit made next is one the page hears about. */
async function open(page: Page, project: OwnProject): Promise<void> {
  const listening = page.waitForResponse((response) => response.url() === `${project.origin}_reader/events`)
  await page.goto(`${project.origin}documents/instructions.html`)
  await listening
}

/** The first marker on the page: the name the chapter wrote, the control that opens its map, and the map. */
function definition(page: Page) {
  const marker = page.locator('harness-orientation-map').first()
  const map = marker.getByRole('dialog')
  return {
    name: marker.locator(':scope > a'),
    trigger: marker.getByRole('button', { name: 'Definition in Instructions for a delivery', exact: true }),
    map,
    role: (label: string) => map.getByRole('button', { name: label }),
    question: map.locator('.question'),
    symbol: map.locator('a.symbol'),
    summary: map.locator('.summary'),
  }
}

/** The explanation the page publishes for the definition, whether or not its map is open. */
const published = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLTemplateElement>('template[data-orientation-pattern="instructions"]')?.content.querySelector('[data-role="definition"] [data-summary]')?.textContent?.trim())

/** Opens the map from the marker, requires the definition's explanation, and follows its link to the declaration's page. */
async function readAndFollow(page: Page, project: OwnProject, explanation: string, destination: string): Promise<void> {
  const { name, trigger, map, question, symbol, summary } = definition(page)
  await expect(name).toHaveText('useInstructions')
  await trigger.click()
  await expect(map).toBeVisible()
  await expect(question).toHaveText('What is defined?')
  await expect(symbol).toHaveText('useInstructions')
  await expect(summary).toHaveText(explanation)
  await symbol.click()
  await expect(page).toHaveURL(`${project.origin}${destination}`)
  await expect(page.locator('main .summary')).toHaveText(explanation)
}

test('a map explains the declaration the chapter imported, under the chapter’s name, and its link leads there', async ({ page, project }) => {
  await open(page, project)
  await expect(page.getByRole('heading', { level: 1, name: 'Write delivery instructions' })).toBeVisible()
  const { name, trigger, map, role, question, symbol, summary } = definition(page)

  // The name is an ordinary link to the declaration, not to the function that shares its spelling.
  await expect(name).toHaveText('useInstructions')
  await expect(name).toHaveAttribute('href', '../functions/instructions.define.html')
  const decoy = await page.request.get(`${project.origin}functions/instructions.useInstructions.html`)
  expect(decoy.ok(), 'the same-spelled function has a page of its own').toBe(true)
  expect(await decoy.text()).toContain(explanations.decoy)

  // The marker opens the map at the name's own role; the other role is one selection away.
  await trigger.click()
  await expect(map).toBeVisible()
  await expect(map.getByText('Instructions for a delivery')).toBeVisible()
  await expect(role('Definition')).toHaveAttribute('aria-pressed', 'true')
  await expect(question).toHaveText('What is defined?')
  await expect(symbol).toHaveText('useInstructions')
  await expect(summary).toHaveText(explanations.define)
  await role('Binding').click()
  await expect(question).toHaveText('How is it attached?')
  await expect(symbol).toHaveText('bind')
  await expect(summary).toHaveText(explanations.bind)
  await page.keyboard.press('Escape')
  await expect(map).toBeHidden()

  await readAndFollow(page, project, explanations.define, 'functions/instructions.define.html')
})

test('the open page follows an edit to a barrel the chapter never names, and then to the chapter’s import, without changing the name', async ({ page, project }) => {
  await open(page, project)
  expect(await published(page)).toBe(explanations.define)

  // The farther barrel now exports another declaration under the same name.
  project.edit('src/middle.ts', ["'./instructions'", "'./alternate'"])
  await expect.poll(() => published(page), { timeout: 15_000 }).toBe(explanations.alternate)
  await expect(definition(page).name).toHaveAttribute('href', '../functions/alternate.define.html')
  await readAndFollow(page, project, explanations.alternate, 'functions/alternate.define.html')

  // The chapter now imports the first declaration directly, still under its own name.
  await open(page, project)
  project.edit('docs/instructions.md', ["{ publicDefinition as useInstructions } from '../src/barrel.ts'", "{ define as useInstructions } from '../src/instructions.ts'"])
  await expect.poll(() => published(page), { timeout: 15_000 }).toBe(explanations.define)
  await readAndFollow(page, project, explanations.define, 'functions/instructions.define.html')
})
