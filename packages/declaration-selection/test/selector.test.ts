/**
 * The selector grammar, without a compiler: these tests only read and write text.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatSelector, parseSelector, type SelectorProblem, type SelectorSegment } from '../src/index.ts'
import { assertProperty, fc } from './support/property.ts'

const ordinary = (text: string): SelectorSegment => ({ kind: 'ordinary', text })
const privateName = (text: string): SelectorSegment => ({ kind: 'private', text })

/** Names an author might plausibly need, including ones that look like syntax. */
const awkwardTexts = ['', ' ', '.', '..', 'a.b', 'a b', '[', ']', '["x"]', '"', "'", '\\', '\\u0061', '#count', '#', '42', '0x10', 'class', 'default', 'constructor', 'π', '𝒳', '😀', 'é', 'a\u200db', '\n', '\r\n', '\t', '\u2028', '\u0000', '-', 'quoted-key', '__proto__']

/** Any string at all: every UTF-16 code unit, including surrogates that pair with nothing. */
const anyText = fc.oneof(
  fc.constantFrom(...awkwardTexts),
  fc.string({ unit: 'binary', maxLength: 8 }),
  fc.array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 6 }).map((units) => String.fromCharCode(...units)),
)

const anySegment: fc.Arbitrary<SelectorSegment> = fc.oneof(
  { weight: 5, arbitrary: anyText.map(ordinary) },
  { weight: 1, arbitrary: fc.constantFrom('#count', '#a', '#π', '#𝒳', '#$_', '#class', '#a\u200db').map(privateName) },
)

const anySegments = fc.array(anySegment, { minLength: 1, maxLength: 4 })

function parsed(text: string): readonly SelectorSegment[] {
  const result = parseSelector(text)
  assert.ok(result.ok, `${JSON.stringify(text)} should parse, but: ${result.ok ? '' : `${result.problem} at ${result.offset}`}`)
  return result.segments
}

function rejected(text: string, problem: SelectorProblem, offset: number): void {
  assert.deepEqual(parseSelector(text), { ok: false, reason: 'selector-syntax', selector: text, problem, offset })
}

test('the selectors in the specification read as the names they show', () => {
  assert.deepEqual(parsed('Author.profile.handle'), [ordinary('Author'), ordinary('profile'), ordinary('handle')])
  assert.deepEqual(parsed('testing["quoted-key"]'), [ordinary('testing'), ordinary('quoted-key')])
  assert.deepEqual(parsed('testing["a.b"]'), [ordinary('testing'), ordinary('a.b')])
  assert.deepEqual(parsed('testing["42"]'), [ordinary('testing'), ordinary('42')])
  assert.deepEqual(parsed('Counter.#count'), [ordinary('Counter'), privateName('#count')])
  assert.deepEqual(parsed('["declare module"].Author'), [ordinary('declare module'), ordinary('Author')])
})

test('a private name and a quoted name with the same text stay different names', () => {
  const privateField = parsed('Counter.#count')
  const quotedProperty = parsed('Counter["#count"]')
  assert.notDeepEqual(privateField, quotedProperty)
  assert.equal(formatSelector(privateField), 'Counter.#count')
  assert.equal(formatSelector(quotedProperty), 'Counter["#count"]')
})

test('identifier names follow TypeScript: keywords, Unicode, and escapes that decode once', () => {
  assert.deepEqual(parsed('class.default.π.𝒳'), ['class', 'default', 'π', '𝒳'].map(ordinary))
  assert.deepEqual(parsed('\\u0061bc'), [ordinary('abc')])
  assert.equal(formatSelector(parsed('["abc"].\\u0061')), 'abc.a')
  // A quoted name is decoded as JSON, once: this is a backslash followed by "u0061", not "a".
  assert.deepEqual(parsed('["\\\\u0061"]'), [ordinary('\\u0061')])
})

test('a quoted name is spelled with a dot only when TypeScript reads it back as that identifier', () => {
  assert.equal(formatSelector([ordinary('a'), ordinary('b c'), ordinary('42'), ordinary(''), ordinary('#x'), ordinary('if')]), 'a["b c"]["42"][""]["#x"].if')
})

test('a selector that no text could spell is a programming error', () => {
  assert.throws(() => formatSelector([]), TypeError)
  assert.throws(() => formatSelector([privateName('count')]), TypeError)
  assert.throws(() => formatSelector([privateName('#a b')]), TypeError)
  assert.throws(() => formatSelector([privateName('#')]), TypeError)
})

/**
 * Establishes: no name is lost or changed by writing a selector down, whatever
 * characters it holds, and the written form does not drift when read and
 * written again. Does not establish that `formatSelector` chooses the shortest
 * or most readable spelling.
 */
test('property: writing any segments and reading them back gives the same segments', async (t) => {
  await assertProperty(
    t.name,
    fc.property(anySegments, (segments) => {
      const written = formatSelector(segments)
      assert.deepEqual(parsed(written), segments)
      assert.equal(formatSelector(parsed(written)), written)
    }),
    { runs: 1000 },
  )
})

/** How this test spells a segment, decided without `formatSelector`. */
const spelling = fc.constantFrom('plain', 'json', 'escaped')

function spell(segment: SelectorSegment, style: 'plain' | 'json' | 'escaped', first: boolean): string {
  if (segment.kind === 'private') return `${first ? '' : '.'}${segment.text}`
  // ASCII identifiers are the only names this test trusts itself to write bare.
  if (style === 'plain' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment.text)) return `${first ? '' : '.'}${segment.text}`
  if (style === 'escaped') return `["${[...Array(segment.text.length).keys()].map((at) => `\\u${segment.text.charCodeAt(at).toString(16).padStart(4, '0')}`).join('')}"]`
  return `[${JSON.stringify(segment.text)}]`
}

/**
 * Establishes: the reader accepts every spelling the grammar allows for a name
 * (bare, quoted, quoted with escapes) and decodes each to the same name. The
 * spellings are produced by this test, so the reader is not being checked
 * against its own writer.
 */
test('property: every spelling of a name reads as that name', async (t) => {
  await assertProperty(
    t.name,
    fc.property(fc.array(fc.tuple(anySegment, spelling), { minLength: 1, maxLength: 4 }), (spelled) => {
      const text = spelled.map(([segment, style], index) => spell(segment, style, index === 0)).join('')
      const segments = spelled.map(([segment]) => segment)
      assert.deepEqual(parsed(text), segments)
      assert.deepEqual(parsed(formatSelector(parsed(text))), segments)
    }),
    { runs: 1000 },
  )
})

/** Text made of the characters selectors are made of, in no particular order. */
const selectorLikeText = fc.string({ unit: fc.constantFrom('a', 'b', '.', '[', ']', '"', '#', '\\', ' ', '1', 'π', 'u', "'", '😀'), maxLength: 12 })

/**
 * Establishes: the reader never throws; a rejection points inside the text;
 * anything accepted has a canonical spelling that reads back the same. Does not
 * establish which texts ought to be accepted; the next test does that for
 * specific mistakes.
 */
test('property: arbitrary text is either rejected at a place in it, or has a stable canonical spelling', async (t) => {
  await assertProperty(
    t.name,
    fc.property(selectorLikeText, (text) => {
      const result = parseSelector(text)
      if (!result.ok) {
        assert.equal(result.selector, text)
        assert.ok(result.offset >= 0 && result.offset <= text.length, `offset ${result.offset} is outside ${JSON.stringify(text)}`)
        return
      }
      assert.ok(result.segments.length > 0)
      const canonical = formatSelector(result.segments)
      assert.deepEqual(parsed(canonical), result.segments)
      assert.equal(formatSelector(parsed(canonical)), canonical)
    }),
    { runs: 2000 },
  )
})

/** A mistake appended to a valid selector, with the problem and place the reader should report. */
const mistakes: readonly { readonly suffix: string; readonly problem: SelectorProblem; readonly at: number }[] = [
  { suffix: '.', problem: 'expected-name', at: 1 },
  { suffix: '..a', problem: 'expected-name', at: 1 },
  { suffix: '.1', problem: 'expected-name', at: 1 },
  { suffix: '.["a"]', problem: 'expected-name', at: 1 },
  { suffix: '.#', problem: 'expected-name', at: 1 },
  { suffix: '[', problem: 'expected-quoted-name', at: 1 },
  { suffix: "['a']", problem: 'expected-quoted-name', at: 1 },
  { suffix: '[a]', problem: 'expected-quoted-name', at: 1 },
  { suffix: '[ "a"]', problem: 'expected-quoted-name', at: 1 },
  { suffix: '["a', problem: 'unterminated-quoted-name', at: 1 },
  { suffix: '["a\\"]', problem: 'unterminated-quoted-name', at: 1 },
  { suffix: '["\\x41"]', problem: 'invalid-quoted-name', at: 1 },
  { suffix: '["a\tb"]', problem: 'invalid-quoted-name', at: 1 },
  { suffix: '["a"', problem: 'expected-closing-bracket', at: 4 },
  { suffix: '["a" ]', problem: 'expected-closing-bracket', at: 4 },
  { suffix: ' ', problem: 'unexpected-character', at: 0 },
  { suffix: '-b', problem: 'unexpected-character', at: 0 },
  { suffix: '->b', problem: 'unexpected-character', at: 0 },
  { suffix: '#b', problem: 'unexpected-character', at: 0 },
  { suffix: ':static', problem: 'unexpected-character', at: 0 },
]

/**
 * Establishes: each listed mistake is rejected wherever it follows a valid
 * selector, with the problem and offset stated here by construction.
 */
test('property: a mistake after any valid selector is rejected where the mistake is', async (t) => {
  await assertProperty(
    t.name,
    fc.property(anySegments, fc.constantFrom(...mistakes), (segments, mistake) => {
      const valid = formatSelector(segments)
      rejected(valid + mistake.suffix, mistake.problem, valid.length + mistake.at)
    }),
    { runs: 1000 },
  )
})

test('a selector must begin with a name', () => {
  rejected('', 'empty', 0)
  rejected('.a', 'expected-name', 0)
  rejected(' a', 'expected-name', 0)
  rejected('42', 'expected-name', 0)
  rejected('#', 'expected-name', 0)
  rejected('"a"', 'expected-name', 0)
})
