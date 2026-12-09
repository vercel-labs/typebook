import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { all, byId, declarationPage, hasClass, isElement, text, writeProject, type Project } from './support/rendered-pages.ts'

const source = `
export class Base<Value> {
  /**
   * Accept a value under the base contract.
   * @param value - The value described by the base contract.
   */
  read(value: Value): void { void value }
}
export class InferredBase<Value> {
  /** @returns The value from the authored generic contract. */
  read(value: Value) { return value }
}
export class StringView extends InferredBase<string> implements InferredBase<any> {}
export class NumberView extends InferredBase<number> implements InferredBase<any> {}
export class Inherited extends Base<string> {}
export class SameContract extends Base<string> implements Base<string> {}
export class NarrowContract extends Base<string | number> implements Base<string> {}
`
let project: Project
before(async () => {
  project = await writeProject('documentation-routes', ['src/index.ts'], { 'src/index.ts': source })
  const compiler = await project.site.compiler()
  const diagnostics = await compiler.use(async (state) => {
    const results = await Promise.all([state.program.getSyntacticDiagnostics(), state.program.getBindDiagnostics(), state.program.getSemanticDiagnostics()])
    return results.flat().map(({ code, text }) => ({ code, text }))
  })
  assert.deepEqual(diagnostics, [], 'all inheritance and implements specimens must be valid TypeScript')
})
after(() => project?.close())

for (const name of ['Inherited', 'SameContract']) {
  test(`${name}: matching generic inheritance retains the one explanation without attribution`, async () => {
    const page = await declarationPage(project.site, `index.${name}`)
    const row = byId(page.main, 'read')!
    assert.ok(row, 'public read row exists')
    assert.match(text(row), /read\(value: string\): void/)
    assert.equal(all(row, (el) => hasClass(el, 'inherited-documentation')).length, 0)
    assert.match(text(row), /Accept a value under the base contract/)
    assert.match(text(row), /The value described by the base contract/)
  })
}

test('a narrower implements route remains distinct even when it shares the inherited method declaration', async () => {
  const page = await declarationPage(project.site, 'index.NarrowContract')
  const row = byId(page.main, 'read')!
  assert.ok(row, 'public read row exists')
  const signature = row.childNodes.find((node) => isElement(node) && hasClass(node, 'member-signature'))!
  assert.match(text(signature), /read\(value: string \| number\): void/)
  const origins = all(row, (el) => hasClass(el, 'inherited-documentation'))
  assert.equal(origins.length, 1, 'one author remains one explanation, attributed after comparing both contracts')
  assert.match(text(origins[0]!), /Accept a value under the base contract/)
  const primary = row.childNodes.filter((node) => isElement(node) && hasClass(node, 'prose'))
  assert.equal(primary.map(text).join(''), '', 'the narrower contract is not silently adopted as the public call description')
  assert.equal((await project.site.compiler()).work.completeHovers, 0)
})


test('an attributed inferred return belongs to the authored origin, independent of the presenting instantiation', async () => {
  for (const name of ['StringView', 'NumberView']) {
    const model = (await project.site.caches.declaration.get(`index.${name}`)).value
    const method = model.members.find((member) => member.kind === 'method' && member.name === 'read')
    assert.ok(method?.kind === 'method')
    assert.equal(method.attributed.length, 1)
    assert.equal(method.attributed[0]!.signatures[0]!.returns?.fragment.text, 'Value')
  }
})
