import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { offers, queryRoute } from '../src/reader-answers.ts'
import { outputRoutes } from '../src/vercel-output.ts'

test('the output routes send exactly the three questions to the query function', () => {
  const destination = (pathname: string) => {
    for (const route of outputRoutes) {
      const match = new RegExp(route.src).exec(pathname)
      if (match && 'dest' in route) return route.dest.replace('$1', match[1]!)
    }
    return undefined
  }
  assert.equal(destination('/_reader/inspection'), '/_reader/query?route=inspection')
  assert.equal(destination('/_reader/expansion'), '/_reader/query?route=expansion')
  assert.equal(destination('/_reader/update'), '/_reader/query?route=update')
  for (const pathname of ['/_reader/events', '/_reader/work', '/_reader/inspection/x', '/docs/_reader/inspection', '/_reader/search-catalog', '/index.html'])
    assert.equal(destination(pathname), undefined, pathname)
  assert.equal(queryRoute('_reader/query'), undefined, 'the function names its route by query')
})

test('a name is asked about only where the page offers it', () => {
  const main =
    '<div class="source-listing" data-inspection-file="src/a.ts"><span data-at="12">a</span></div>' +
    '<figure class="checked-example" data-inspection-file="docs/g.md#example-0"><span data-at="3">b</span></figure>'
  assert.equal(offers(main, 'src/a.ts', 12), true)
  assert.equal(offers(main, 'docs/g.md#example-0', 3), true)
  assert.equal(offers(main, 'src/a.ts', 3), false, 'an offset of another file')
  assert.equal(offers(main, 'docs/g.md#example-0', 12), false)
  assert.equal(offers(main, '../typebook-build.json#example-0', 3), false)
  assert.equal(offers(main, 'src/b.ts', 12), false)
})

test('an installed file is named by package, version and path, in any layout or directory', async () => {
  const { installedMemberName } = await import('../src/compiler.ts')
  const versions: Record<string, string> = {
    '/a/consumer/node_modules/.pnpm/zod@4.3.6/node_modules/zod': '4.3.6',
    '/b/func/project/node_modules/zod': '4.3.6',
    '/b/func/project/node_modules/x/node_modules/zod': '3.25.0',
    '/a/consumer/node_modules/@types/node': '24.10.4',
    '/b/func/node_modules/@typescript/typescript-linux-x64': '7.1.0-beta',
  }
  const name = (file: string) => installedMemberName(file, (directory) => versions[directory])
  assert.equal(name('/a/consumer/node_modules/.pnpm/zod@4.3.6/node_modules/zod/index.d.ts'), 'zod@4.3.6/index.d.ts')
  assert.equal(name('/b/func/project/node_modules/zod/index.d.ts'), 'zod@4.3.6/index.d.ts', 'the same file, hoisted elsewhere')
  assert.equal(name('/b/func/project/node_modules/x/node_modules/zod/index.d.ts'), 'zod@3.25.0/index.d.ts', 'another version is another member')
  assert.equal(name('/a/consumer/node_modules/@types/node/fs.d.ts'), '@types/node@24.10.4/fs.d.ts')
  assert.equal(name('/b/func/node_modules/@typescript/typescript-linux-x64/lib/lib.dom.d.ts'), '@typescript/typescript-linux-x64@7.1.0-beta/lib/lib.dom.d.ts')
  assert.equal(name('/a/consumer/src/index.ts'), undefined)
})

test("a function's files are compared with its inventory: changed, missing and added files are named", async () => {
  const { inventoryDifferences } = await import('../src/vercel-output.ts')
  const inventory = { format: 2 as const, files: { 'handler.mjs': 'a', 'project/node_modules/zod/index.d.ts': 'b', 'project/src/a.ts': 'c' }, links: {} }
  const files = (entries: readonly (readonly [string, string])[]) => ({ files: new Map(entries), links: new Map<string, string>() })
  assert.deepEqual(inventoryDifferences(inventory, files(Object.entries(inventory.files))), [])
  assert.deepEqual(
    inventoryDifferences(inventory, files([['handler.mjs', 'a'], ['project/node_modules/zod/index.d.ts', 'B'], ['project/node_modules/zod/extra.d.ts', 'd']])),
    ['project/node_modules/zod/extra.d.ts (added)', 'project/node_modules/zod/index.d.ts (changed)', 'project/src/a.ts (missing)'],
  )
  // The host's own files beside ours are not checked; files added where the compiler reads are.
  const held = files([...Object.entries(inventory.files), ['___vc/launcher.js', 'x'], ['captures/extra.mp4', 'y'], ['node_modules/@typescript/x/lib/extra.d.ts', 'z']])
  assert.deepEqual(inventoryDifferences(inventory, held), ['captures/extra.mp4 (added)', 'node_modules/@typescript/x/lib/extra.d.ts (added)'])
})

test("a function's links are compared as links: one that leads elsewhere, became files, or was added is named", async () => {
  const { inventoryDifferences } = await import('../src/vercel-output.ts')
  const link = 'project/reader/node_modules/@fixture/detail'
  const inventory = { format: 2 as const, files: { 'project/packages/detail/types.ts': 'a', 'project/packages/twin/types.ts': 'a' }, links: { [link]: '../../../packages/detail' } }
  const files = Object.entries(inventory.files)
  const held = (entries: readonly (readonly [string, string])[], links: readonly (readonly [string, string])[]) => ({ files: new Map(entries), links: new Map(links) })
  assert.deepEqual(inventoryDifferences(inventory, held(files, Object.entries(inventory.links))), [])
  // The twin's file has the same digest. Where the link leads is what differs.
  assert.deepEqual(inventoryDifferences(inventory, held(files, [[link, '../../../packages/twin']])), [`${link} (link changed)`])
  assert.deepEqual(inventoryDifferences(inventory, held([...files, [`${link}/types.ts`, 'a']], [])), [`${link} (link missing)`, `${link}/types.ts (added)`])
  assert.deepEqual(inventoryDifferences(inventory, held([['project/packages/twin/types.ts', 'a']], [[link, '../../../packages/detail'], ['project/packages/detail', '../twin']])), [
    'project/packages/detail (link added)',
    'project/packages/detail/types.ts (missing)',
  ])
  // An inventory is not trusted to name a link that leaves the project, whatever the function holds there.
  for (const target of ['../../../../handler.mjs', '/etc', '../../../../../elsewhere'])
    assert.deepEqual(inventoryDifferences({ ...inventory, links: { [link]: target } }, held(files, [[link, target]])), [`${link} (a link out of the project)`])
})

/** A function directory with two owned directories and the host's own files beside them, and its inventory. */
async function writtenFunction() {
  const { heldFunction, inventoryDifferences } = await import('../src/vercel-output.ts')
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'typebook-function-')))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), text)
  }
  write('handler.mjs', 'export default () => {}\n')
  write('project/packages/detail/types.ts', 'export interface Detail {}\n')
  write('project/reader/index.ts', "import '@fixture/detail'\n")
  write('node_modules/typescript/package.json', '{}\n')
  write('___vc/launcher.js', '// the host\'s\n')
  mkdirSync(path.join(directory, 'project/reader/node_modules/@fixture'), { recursive: true })
  symlinkSync('../../../packages/detail', path.join(directory, 'project/reader/node_modules/@fixture/detail'), 'dir')
  const packaged = await heldFunction(directory, { format: 2, files: { 'handler.mjs': '' }, links: {} })
  const inventory = { format: 2 as const, files: Object.fromEntries(packaged.files), links: Object.fromEntries(packaged.links) }
  const differences = async () => inventoryDifferences(inventory, await heldFunction(directory, inventory))
  return { directory, inventory, differences, close: () => rmSync(directory, { recursive: true, force: true }) }
}

test('a function is enumerated without following a link: a linked package is held once, and the host\'s files are not ours', async () => {
  const { inventory, differences, close } = await writtenFunction()
  try {
    assert.deepEqual(Object.keys(inventory.files).sort(), ['handler.mjs', 'node_modules/typescript/package.json', 'project/packages/detail/types.ts', 'project/reader/index.ts'])
    assert.deepEqual(inventory.links, { 'project/reader/node_modules/@fixture/detail': '../../../packages/detail' })
    assert.deepEqual(await differences(), [])
  } finally {
    close()
  }
})

test('an owned directory that is itself a link to the same files elsewhere is not the directory that was packaged', async () => {
  const { directory, differences, close } = await writtenFunction()
  try {
    // Every file is still reachable by its path, with the bytes it was packaged with.
    for (const owned of ['project', 'node_modules']) {
      renameSync(path.join(directory, owned), path.join(directory, `${owned}-elsewhere`))
      symlinkSync(`${owned}-elsewhere`, path.join(directory, owned), 'dir')
    }
    assert.deepEqual(await differences(), [
      'node_modules (link added)',
      'node_modules/typescript/package.json (missing)',
      'project (link added)',
      'project/packages/detail/types.ts (missing)',
      'project/reader/index.ts (missing)',
      'project/reader/node_modules/@fixture/detail (link missing)',
    ])
  } finally {
    close()
  }
})

test('an owned directory that cannot be looked at fails the check; it is not taken to hold nothing', { skip: process.getuid?.() === 0 && 'the superuser can look anywhere' }, async () => {
  const { directory, differences, close } = await writtenFunction()
  const unreadable = path.join(directory, 'project/packages')
  chmodSync(unreadable, 0o000)
  try {
    await assert.rejects(differences(), { code: 'EACCES' })
  } finally {
    chmodSync(unreadable, 0o755)
    close()
  }
})

test('a link is named in an inventory as its files are: below project/, with no step out of it', async () => {
  const { leadsWithinProject } = await import('../src/vercel-output.ts')
  assert.equal(leadsWithinProject('project/reader/node_modules/detail', '../../packages/detail'), true)
  assert.equal(leadsWithinProject('project/reader/node_modules/workspace', '../..'), true, 'a link to the project itself')
  for (const [link, target] of [
    ['project/../node_modules/detail', '../project/packages/detail'],
    ['project', 'elsewhere'],
    ['node_modules/detail', '../project/packages/detail'],
    ['project/reader/node_modules/detail', '../../../elsewhere'],
    ['project/reader/node_modules/detail', '/project/packages/detail'],
  ] as const)
    assert.equal(leadsWithinProject(link, target), false, `${link} -> ${target}`)
})
