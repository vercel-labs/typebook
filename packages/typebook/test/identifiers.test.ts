import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identifierRanges } from '../src/identifiers.ts'

const names = (text: string) => identifierRanges(text).map(([start, end]) => text.slice(start, end))

test('names outside comments, strings, templates and regular expressions, at their offsets', () => {
  const text = [
    "import { a as b } from './x' // c d",
    'const total = count / 2 + /e f/g.test(name) ? `g ${value + other} h` : "i j"',
    '/* k */ export function run<T>(options: T): Promise<void> { return options.default }',
  ].join('\n')
  assert.deepEqual(names(text), ['a', 'b', 'total', 'count', 'test', 'name', 'value', 'other', 'run', 'T', 'options', 'T', 'Promise', 'options', 'default'])
  for (const [start, end] of identifierRanges(text)) assert.match(text.slice(start, end), /^[\w$]+$/)
})

test('nested templates and braces inside substitutions', () => {
  assert.deepEqual(names('`a ${f({ x: `b ${y}` })} c` + z'), ['f', 'x', 'y', 'z'])
})

test('source text that contains the highlighter\'s own mark characters stays text', async () => {
  const { CodeHighlighter } = await import('../src/highlight.ts')
  const highlighter = await CodeHighlighter.create()
  const code = "if ('ALiS\u0001' !== e) throw new Error(name)"
  const lines = highlighter.lines(code, 'javascript', identifierRanges(code).map(([start, end]) => ({ start, end, at: start })))
  assert.match(lines[0]!, /ALiS&#1;/)
  assert.equal((lines[0]!.match(/class="inspectable"/g) ?? []).length, 3, 'e, Error and name')
})

test('the scanner reads escaped and private names, numbers and escaped template text whole', () => {
  const text = 'const \\u0061b = 1_000n + 0x1F; class C { #return = `x\\` ${\\u0061b} `; get() { return this.#return?.default } }'
  assert.deepEqual(names(text), ['\\u0061b', 'C', 'return', '\\u0061b', 'get', 'return', 'default'])
})
