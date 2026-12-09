/**
 * What a selection should be, built from the printer's record of what it wrote
 * (`authored.ts`) and from the text itself. Nothing here calls the resolver.
 */
import assert from 'node:assert/strict'
import { parseSelector, type SelectionResult, type SelectorSegment } from '../../src/index.ts'
import { rangeAt, type AuthoredTarget } from './authored.ts'

/** How a test spells a segment. `bare` is used only where the test can tell on its own that a name is an identifier. */
export type Spelling = 'bare' | 'json' | 'escaped'

export function spell(segments: readonly SelectorSegment[], style: Spelling): string {
  return segments
    .map((segment, index) => {
      const dotted = `${index === 0 ? '' : '.'}${segment.text}`
      if (segment.kind === 'private') return dotted
      if (style === 'bare' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment.text)) return dotted
      if (style === 'escaped') return `["${[...Array(segment.text.length).keys()].map((at) => `\\u${segment.text.charCodeAt(at).toString(16).padStart(4, '0')}`).join('')}"]`
      return `[${JSON.stringify(segment.text)}]`
    })
    .join('')
}

function candidate(text: string, target: AuthoredTarget): object {
  return {
    kind: target.kind,
    ...(target.static ? { static: true } : {}),
    name: rangeAt(text, target.name),
    ...('unsupported' in target.extent ? { unsupported: target.extent.unsupported } : {}),
  }
}

/** The result for a path that the authored `targets` share: one is selected, several are ambiguous. */
export function expectedResult(text: string, file: string, targets: readonly AuthoredTarget[]): object {
  const [target, ...others] = targets
  assert.ok(target, 'a path has at least one authored target')
  if (others.length > 0) return { ok: false, file, reason: 'ambiguous', candidates: targets.map((each) => candidate(text, each)) }
  if ('unsupported' in target.extent) return { ok: false, file, reason: 'unsupported', construct: target.extent.unsupported, declaration: candidate(text, target) }
  return {
    ok: true,
    file,
    kind: target.kind,
    ...(target.static ? { static: true } : {}),
    name: rangeAt(text, target.name),
    declaration: rangeAt(text, target.extent.declaration),
    excerpt: rangeAt(text, target.extent.excerpt),
  }
}

/**
 * Compares everything about a result except the spelling of its selector,
 * which is checked by reading it back: it must name `path`.
 */
export function assertResult(actual: SelectionResult, path: readonly SelectorSegment[], expected: object): void {
  const { selector, ...rest } = actual
  assert.deepEqual(rest, expected)
  const reread = parseSelector(selector)
  assert.ok(reread.ok)
  assert.deepEqual(reread.segments, path)
}
