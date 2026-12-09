// The Lit and custom-element rules (oxlint.config.ts) reach the reader's browser code, and only it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const reader = path.resolve(import.meta.dirname, '..')

function lint(file: string) {
  const result = spawnSync(path.join(reader, 'node_modules/.bin/oxlint'), [file], { cwd: reader, encoding: 'utf8' })
  assert.equal(result.error, undefined)
  return { status: result.status, diagnostics: `${result.stdout}\n${result.stderr}` }
}

const invalid = `import { LitElement, html } from 'lit'

class InvalidInspector extends LitElement {
  connectedCallback() {}

  render() {
    return html\`<input .value=\${'first'} .value=\${'second'}>\`
  }
}

customElements.define('invalid-inspector', InvalidInspector)
`

const valid = `import { LitElement, html } from 'lit'

class ValidInspector extends LitElement {
  #value = 'valid'

  connectedCallback() {
    super.connectedCallback()
  }

  render() {
    return html\`<span>\${this.#value}</span>\`
  }
}

customElements.define('valid-inspector', ValidInspector)
`

test('component rules apply to the shared components and the page elements, and not to the rest of the reader', () => {
  const directories = ['src/shared', 'src/reader', 'test/fixtures'].map((place) => mkdtempSync(path.join(reader, place, 'component-lint-')))
  try {
    const [shared, page, outside] = directories.map((directory) => {
      writeFileSync(path.join(directory, 'invalid.ts'), invalid)
      writeFileSync(path.join(directory, 'valid.ts'), valid)
      return directory
    }) as [string, string, string]
    for (const directory of [shared, page]) {
      const failure = lint(path.join(directory, 'invalid.ts'))
      assert.notEqual(failure.status, 0, failure.diagnostics)
      assert.match(failure.diagnostics, /lit\(no-duplicate-template-bindings\)/)
      assert.match(failure.diagnostics, /lit\(lifecycle-super\)/)
      // Native #private fields are the components' encapsulation, so no rule objects to them.
      const success = lint(path.join(directory, 'valid.ts'))
      assert.equal(success.status, 0, success.diagnostics)
    }
    const unscoped = lint(path.join(outside, 'invalid.ts'))
    assert.equal(unscoped.status, 0, unscoped.diagnostics)
  } finally {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true })
  }
})
