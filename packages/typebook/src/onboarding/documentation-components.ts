import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import { escapeHtml } from '../html.ts'
import { actionIcon } from '../icons.ts'
import { sequenceChanges } from '@design-axioms/instruments/prose/changes'
import { rejectCaptionCallouts } from './code-callouts.ts'

/** Authored documentation components; their content stays ordinary Markdown. */
export function documentationComponents(md: MarkdownIt): void {
  interface Boundary { readonly markers: ReadonlySet<number>; line?: number }
  const boundaries = new WeakMap<StateBlock, Boundary>()
  // A separate block parse finds the closing line without rendering anything. The
  // ordinary rules consume code and HTML, including code nested in lists, before
  // this rule can see a marker inside them. Indented code precedes this rule too.
  md.block.ruler.before('fence', 'documentation_component_end', (state, start, end, silent) => {
    const boundary = boundaries.get(state)
    if (!boundary) return false
    if (boundary.line === undefined && !boundary.markers.has(start)) return false
    if (!silent) {
      boundary.line ??= start
      // End this parse, including any enclosing list or blockquote. Its tokens
      // are discarded; the caller only needs the line where the marker occurred.
      state.line = end
    }
    return true
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] })

  md.inline.ruler.before('link', 'command_reference', (state, silent) => {
    if (!state.src.startsWith(':command[', state.pos)) return false
    const end = state.src.indexOf(']', state.pos + 9)
    if (end < 0) return false
    const label = state.src.slice(state.pos + 9, end)
    if (!label.trim() || label.includes('\n')) return false
    if (!silent) state.push('command_reference', '', 0).content = label
    state.pos = end + 1
    return true
  })
  md.renderer.rules.command_reference = (tokens, index) =>
    `<span class="application-command"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 3 5 5-5 5"/></svg>${md.utils.escapeHtml(tokens[index]!.content)}</span>`

  md.block.ruler.before('fence', 'documentation_component', (state, start, endLine, silent) => {
    const line = (at: number) => state.src.slice(state.bMarks[at]! + state.tShift[at]!, state.eMarks[at])
    const match = /^(:{3,}) (test-result|diff|markdown-example)\s*$/.exec(line(start))
    if (!match) return false
    if (silent) return true
    const [, colons, name] = match as unknown as [string, string, string]
    // A longer run can contain a shorter container. The parser, rather than a
    // fence scan, determines which apparent closing markers are literal content.
    const source = state.getLines(start + 1, endLine, state.blkIndent, false)
    const probe = new md.block.State(source, md, {}, [])
    probe.level = state.level + 1
    // Record the lines before list and quote rules adjust their source positions:
    // a quoted `> :::` belongs to the quote, not this surrounding container.
    const boundary: Boundary = { markers: new Set(source.split('\n').flatMap((line, index) => line.trim() === colons ? [index] : [])) }
    boundaries.set(probe, boundary)
    md.block.tokenize(probe, 0, probe.lineMax)
    if (boundary.line === undefined) throw new Error(`Unclosed ${name} on line ${start + 1}: close it with a line of ${colons}`)
    const end = start + 1 + boundary.line
    if (boundaries.has(state)) {
      // A nested container has already found its end. A boundary probe skips its
      // body rather than tokenizing it a second time at every nesting level.
      state.line = end + 1
      return true
    }
    const content = state.getLines(start + 1, end, state.blkIndent, false)
    if (name === 'markdown-example') {
      // The example's content is part of the page: its blocks are tokenized in place, so
      // a checked example inside it is the page's own, in order with the others.
      const open = state.push('markdown_example_open', 'figure', 1)
      open.block = true
      open.map = [start, end + 1]
      open.content = content
      const lineMax = state.lineMax
      state.lineMax = end
      state.md.block.tokenize(state, start + 1, end)
      state.lineMax = lineMax
      state.push('markdown_example_close', 'figure', -1).block = true
    } else {
      if (name === 'test-result') rejectCaptionCallouts(md, testResult(content).body, name)
      const token = state.push(`documentation_${name}`, '', 0)
      token.block = true
      token.map = [start, end + 1]
      token.content = content
    }
    state.line = end + 1
    return true
  })

  // A caption can use reference definitions written later in the page. Keep its
  // parsed children for discovery and rendering after the page's block pass.
  md.core.ruler.after('block', 'test_result_captions', (state) => {
    for (const token of state.tokens) {
      if (token.type === 'documentation_test-result') token.children = md.parse(testResult(token.content).body, state.env)
    }
  })

  md.renderer.rules['documentation_test-result'] = (tokens, index, _options, env) => {
    const result = testResult(tokens[index]!.content)
    const escape = md.utils.escapeHtml
    // Green says tests ran and none failed; a run of no tests has shown nothing.
    const status = testResultStatus(result)
    return `<figure class="test-result test-result-${status}" aria-label="Test result: ${result.passed} passed, ${result.failed} failed">` +
      `<div class="test-result-summary"><code class="shell-command">${escape(result.command)}</code>${testCountsMarkup(result)}</div>` +
      (result.body ? `<figcaption>${md.renderer.render(tokens[index]!.children!, md.options, env)}</figcaption>` : '') + '</figure>\n'
  }
  md.renderer.rules.documentation_diff = (tokens, index, _options, env) => {
    const pair = md.parse(tokens[index]!.content, env)
    if (pair.length !== 2 || pair.some((token) => token.type !== 'fence') || pair[0]!.info.trim() !== 'md before' || pair[1]!.info.trim() !== 'md after')
      throw new Error('A diff requires exactly two fences: md before, then md after')
    return proseDiff({ before: pair[0]!.content, after: pair[1]!.content })
  }
}

/** Markdown before and after an edit, each complete. */
export interface ProseEdit {
  readonly before: string
  readonly after: string
}

/**
 * The edit a `diff md` fence writes: every line of the text, unchanged lines
 * after a space, removed lines after `-` and added lines after `+`. An empty
 * line is an unchanged blank line, so an editor that trims trailing spaces
 * leaves the edit as written.
 */
export function markdownDiff(content: string): ProseEdit {
  const lines = content.replace(/\n$/, '').split('\n')
  const before: string[] = []
  const after: string[] = []
  for (const [index, line] of lines.entries()) {
    const invalid = (reason: string) => new Error(`diff md, line ${index + 1}: ${reason}`)
    // A patch's hunks are parts of a text; Before and After are shown whole.
    if (line.startsWith('@@') || (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')))
      throw invalid('write the whole text with a space, - or + before each line, not a patch with file headers or @@ hunks')
    const sign = line[0] ?? ' '
    if (sign !== ' ' && sign !== '-' && sign !== '+') throw invalid(`each line begins with a space (unchanged), - (removed) or + (added), not ${JSON.stringify(sign)}`)
    if (sign !== '+') before.push(line.slice(1))
    if (sign !== '-') after.push(line.slice(1))
  }
  const text = (side: readonly string[]) => (side.length ? `${side.join('\n')}\n` : '')
  return { before: text(before), after: text(after) }
}

/** An edit to prose: what changes when read, and the Markdown that changes, as it was, as a diff and as it becomes. */
export function proseDiff({ before, after }: ProseEdit): string {
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const modes = [['before', 'Before'], ['changes', 'Changes'], ['after', 'After']] as const
  const source = { before: 'Markdown before', changes: 'Markdown diff', after: 'Markdown after' }
  return `<figure class="prose-diff" data-prose-diff data-diff-mode="changes" data-before="${escapeHtml(JSON.stringify(before))}" data-after="${escapeHtml(JSON.stringify(after))}">` +
    '<div class="diff-controls"><span class="segmented" role="group" aria-label="Version shown">' +
    modes.map(([mode, label]) => `<button type="button" data-diff-mode="${mode}" aria-pressed="${mode === 'changes'}">${label}</button>`).join('') +
    `</span></div><axm-prose><pre>${escapeHtml(after)}</pre></axm-prose>` +
    `<details class="diff-original"><summary>${actionIcon('chevron-right')}${modes.map(([mode]) => `<span data-source-mode="${mode}">${source[mode]}</span>`).join('')}</summary>` +
    `<pre class="diff-source" data-source-mode="changes" aria-label="${source.changes}">${sequenceChanges(lines(before), lines(after), (line) => line).map(({ kind, value }) => `<span class="diff-source-line" data-change="${kind}"><span class="diff-source-sign" aria-hidden="true">${kind === 'added' ? '+' : kind === 'removed' ? '−' : ' '}</span>${escapeHtml(value)}</span>`).join('')}</pre>` +
    `<pre data-source-mode="before" aria-label="${source.before}">${escapeHtml(before)}</pre><pre data-source-mode="after" aria-label="${source.after}">${escapeHtml(after)}</pre></details></figure>\n`
}

export interface TestCounts {
  readonly passed: number
  readonly failed: number
}

function testResultStatus({ passed, failed }: TestCounts): 'passed' | 'failed' | 'empty' {
  return failed ? 'failed' : passed ? 'passed' : 'empty'
}

export function testCountsMarkup(counts: TestCounts): string {
  return `<span class="test-counts test-counts-${testResultStatus(counts)}"><span>${counts.passed} passed</span><span>${counts.failed} failed</span></span>`
}

/** Both authoring forms require explicit, nonnegative whole-number counts. */
export function parseTestCounts(values: ReadonlyMap<string, string>): TestCounts {
  const count = (key: string) => {
    const value = values.get(key) ?? ''
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`Test result ${key} must be a nonnegative integer`)
    return Number(value)
  }
  return { passed: count('passed'), failed: count('failed') }
}

/**
 * A test run's summary, as authored: a header of `command:`, `passed:` and
 * `failed:` lines, each exactly once in any order, then optionally a blank line
 * and a note in Markdown. The counts are whole numbers.
 */
function testResult(content: string): { command: string; passed: number; failed: number; body: string } {
  const [header = '', ...body] = content.trim().split(/\n\s*\n/)
  const values = new Map<string, string>()
  for (const line of header.split('\n')) {
    const match = /^(command|passed|failed):\s*(.+)$/.exec(line)
    if (!match || values.has(match[1]!)) throw new Error('Test result requires command, passed and failed once each')
    values.set(match[1]!, match[2]!.trim())
  }
  const command = values.get('command')
  if (!command) throw new Error('Test result requires a command')
  return { command, ...parseTestCounts(values), body: body.join('\n\n') }
}
