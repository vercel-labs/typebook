import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { literal } from './chapters.ts'

/** What JavaScript itself makes of the literal source between `start` and its end. */
function evaluated(text: string, name: string): string {
  const match = new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*`).exec(text)!
  const start = match.index + match[0].length
  const quote = text[start]!
  let end = start + 1
  while (text[end] !== quote) end += text[end] === '\\' ? 2 : 1
  return new Function(`return ${text.slice(start, end + 1)}`)() as string
}

test('literals read as JavaScript reads them: escapes, continuations and code points', () => {
  const source = [
    'const plain = `line one\nline \\`two\\` \\\\ $not {interpolated} \\${x}`',
    "export const quoted: string = 'a\\'b\\n\\t\\x41\\u0042\\u{1F600}\\\ncontinued'",
    'let double = "say \\"hi\\""',
  ].join('\n')
  for (const name of ['plain', 'quoted', 'double']) assert.equal(literal(source, name, 'x.ts'), evaluated(source, name), name)
})

test('a template with substitutions is not a literal', () => {
  assert.throws(() => literal('const page = `a ${b} c`', 'page', 'x.ts'), /substitutions/)
  assert.throws(() => literal('const page = compute()', 'page', 'x.ts'), /Expected literal/)
})

test('the demo-files generator inputs read exactly as JavaScript evaluates them', () => {
  const fixtures = path.resolve(import.meta.dirname, '../../test/fixtures/demo-files')
  for (const [file, name] of [
    ['page.ts', 'demoPage'],
    ['server.ts', 'demoServer'],
    ['instructions.ts', 'demoProjectInstructions'],
  ] as const) {
    const text = readFileSync(path.join(fixtures, file), 'utf8')
    assert.equal(literal(text, name, file), evaluated(text, name), `${file} ${name}`)
  }
})
