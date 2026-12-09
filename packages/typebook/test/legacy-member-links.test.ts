import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { legacyLinksSource } from './support/legacy-links-fixture.ts'
import { assertReaderProperty, fc } from './support/property.ts'
import { all, attribute, byId, declarationPage, writeProject, type Node } from './support/rendered-pages.ts'

const names = (page: Node) => all(page, (element) => element.tagName === 'a' && attribute(element, 'name') !== undefined).map((element) => attribute(element, 'name'))

test('published legacy fragments preserve raw names and supporting prefixes without complete type expansion', async () => {
  const project = await writeProject('legacy-links', ['src/index.ts'], { 'src/index.ts': legacyLinksSource })
  try {
    const compiler = await project.site.compiler()
    const diagnostics = await compiler.use(async (state) => [
      ...await state.program.getSyntacticDiagnostics(), ...await state.program.getSemanticDiagnostics(),
    ])
    assert.deepEqual(diagnostics, [], 'the authored fixture is valid TypeScript')
    const before = compiler.work.completeHovers
    const page = await declarationPage(project.site, 'index.LegacyLinks')
    const aliases = names(page.main)
    for (const alias of ['discoverskills', 'rebuildcache', 'two words', '100%done', 'cafévalue', '[legacykey]', 'parseinput', 'supporting-linkoptions-retrylimit', 'supporting-LinkOptions-maxretries']) {
      assert.ok(aliases.includes(alias), `preserve ${alias}`)
    }
    for (const ambiguous of ['modename', 'supporting-linkoptions-bar']) assert.ok(!aliases.includes(ambiguous), `do not guess ${ambiguous}`)
    for (const invented of ['static-makestore', 'makestore', 'parseinput-2', 'constructor']) assert.ok(!aliases.includes(invented), `no invented old link ${invented}`)
    for (const canonical of ['count', 'Count', 'Title', 'title', 'parseInput', 'parseInput-2', 'static-makeStore']) {
      assert.ok(byId(page.main, canonical), `keep canonical ${canonical}`)
      assert.ok(!aliases.includes(canonical), `no redundant or conflicting alias ${canonical}`)
    }
    assert.equal(new Set(aliases).size, aliases.length, 'legacy names are unambiguous across the whole page')
    const compact = await declarationPage(project.site, 'index.CompactLinks')
    assert.ok(names(compact.main).includes('camelcase'))
    assert.ok(byId(compact.main, 'camelCase'))
    const redirect = (await project.site.page('interfaces/index.linkoptions.html')).value
    assert.ok(redirect?.kind === 'redirect', 'expected supporting type redirect')
    assert.equal(redirect.hashes['retrylimit'], 'supporting-linkoptions-retryLimit')
    assert.equal(redirect.hashes['flag'], 'supporting-linkoptions-flag')
    assert.equal(redirect.hashes['Flag'], 'supporting-linkoptions-Flag')
    // Its former standalone page was unambiguous, even though the combined page is not.
    assert.equal(redirect.hashes['bar'], 'supporting-linkoptions-bAr')
    assert.equal(compiler.work.completeHovers, before, 'aliases do not request complete type displays')
  } finally { await project.close() }
})

test('generated case collisions preserve exact addresses and only unique old names', async () => {
  const project = await writeProject('legacy-cases', ['src/index.ts'], { 'src/index.ts': 'export class Cases {}' })
  try {
    await project.site.caches.homes.get('')
    const scenario = fc.uniqueArray(fc.record({ key: fc.nat({ max: 999 }), mode: fc.constantFrom('unique', 'ambiguous', 'exact'), reverse: fc.boolean() }), { selector: (item) => item.key, minLength: 1, maxLength: 6 })
    await assertReaderProperty('generated case collisions preserve exact addresses and only unique old names', fc.asyncProperty(scenario, async (items) => {
      const declarations = items.flatMap(({ key, mode, reverse }) => {
        const names = [`Entry${key}`, ...(mode === 'ambiguous' ? [`ENTRY${key}`] : mode === 'exact' ? [`entry${key}`] : [])]
        return (reverse ? names.reverse() : names).map((name) => `/** The ${name} field. */ ${name} = 0`)
      })
      writeFileSync(path.join(project.tree.root, 'src/index.ts'), `export class Cases {\n${declarations.join('\n')}\n}`)
      project.tree.refresh(['src/index.ts'])
      const page = await declarationPage(project.site, 'index.Cases')
      const aliases = names(page.main)
      for (const { key, mode } of items) {
        assert.ok(byId(page.main, `Entry${key}`))
        assert.equal(aliases.includes(`entry${key}`), mode === 'unique', `${mode} case for ${key}`)
        if (mode === 'exact') assert.ok(byId(page.main, `entry${key}`))
        if (mode === 'ambiguous') assert.ok(byId(page.main, `ENTRY${key}`))
      }
      const ids = all(page.main, (element) => attribute(element, 'id') !== undefined).map((element) => attribute(element, 'id'))
      assert.equal(new Set(ids).size, ids.length)
      assert.equal(new Set(aliases).size, aliases.length)
    }), { seed: 20261123, runs: 12, testFile: 'test/legacy-member-links.test.ts' })
  } finally { await project.close() }
})
