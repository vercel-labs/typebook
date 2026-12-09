import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { AnswerCache, InputsUnsettledError, Reads } from '../src/answers.ts'
import { fingerprintValue, type Fingerprint } from '../src/fingerprint.ts'
import { Installation } from '../src/installations.ts'
import { SourceTree } from '../src/sources.ts'

function workspace(files: Record<string, string>): SourceTree {
  const root = mkdtempSync(path.join(tmpdir(), 'typebook-'))
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text)
  return new SourceTree(root)
}

function edit(tree: SourceTree, file: string, text: string) {
  writeFileSync(path.join(tree.root, file), text)
  return tree.refresh([file])
}

function readFile(tree: SourceTree, reads: Reads, file: string): string {
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  return tree.text(file)
}

/** A workspace that is removed when its test ends. */
function temporary(t: TestContext, files: Record<string, string>): SourceTree {
  const tree = workspace(files)
  t.after(() => rmSync(tree.root, { recursive: true, force: true }))
  return tree
}

/** Replaces `file` with a link to itself: the filesystem refuses to look at it (`ELOOP`), which is not the same as its being gone. */
function makeUnreadable(tree: SourceTree, file: string): void {
  rmSync(path.join(tree.root, file), { force: true })
  symlinkSync(path.basename(file), path.join(tree.root, file))
}

function repair(tree: SourceTree, file: string, text: string): void {
  rmSync(path.join(tree.root, file))
  writeFileSync(path.join(tree.root, file), text)
}

/** Whether a failure is the filesystem's own for `file`, as looking at it threw it. */
const refusedBy = (tree: SourceTree, file: string) => (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ELOOP' && 'path' in error && error.path === path.join(tree.root, file)

/** An input that is observed each time it is read or checked, as the compiler's state is, and that an install can leave unreadable for a while. */
class InstalledInput {
  text: string
  /** What every observation throws while an install is under way. */
  unsettled: InputsUnsettledError | undefined
  revision = 0
  observations = 0

  constructor(text: string) {
    this.text = text
  }

  read(reads: Reads): string {
    reads.record('installed', this.#observe(), () => this.#observe())
    return this.text
  }

  #observe(): Fingerprint {
    this.observations++
    if (this.unsettled) {
      // The install is still writing: the sources move as they are looked at.
      this.revision++
      throw this.unsettled
    }
    return fingerprintValue(this.text)
  }
}

test('an answer is reused while the fingerprints it read are unchanged', async () => {
  const tree = workspace({ 'a.md': 'alpha', 'b.md': 'beta' })
  const upper = new AnswerCache('upper', () => tree.revision, async (file, reads) => readFile(tree, reads, file).toUpperCase())
  assert.equal((await upper.get('a.md')).value, 'ALPHA')
  await upper.get('a.md')
  assert.deepEqual(upper.work, { computed: 1, unchanged: 0, reused: 1 })

  assert.equal(edit(tree, 'b.md', 'beta, edited'), undefined, 'unread files cannot change a revision')
  await upper.get('a.md')
  assert.deepEqual(upper.work, { computed: 1, unchanged: 0, reused: 2 })

  assert.equal(edit(tree, 'a.md', 'alpha, edited')?.revision, 1)
  assert.equal((await upper.get('a.md')).value, 'ALPHA, EDITED')
  assert.deepEqual(upper.work, { computed: 2, unchanged: 0, reused: 2 })
})

test('a consumer is reused when the answer it read was recomputed to the same value', async () => {
  const tree = workspace({ 'a.md': 'Alpha' })
  const lower = new AnswerCache('lower', () => tree.revision, async (file, reads) => readFile(tree, reads, file).toLowerCase())
  const length = new AnswerCache('length', () => tree.revision, async (file, reads) => (await lower.read(file, reads)).length)
  assert.equal((await length.get('a.md')).value, 5)

  edit(tree, 'a.md', 'ALPHA')
  assert.equal((await length.get('a.md')).value, 5)
  assert.deepEqual(lower.work, { computed: 2, unchanged: 1, reused: 0 })
  assert.deepEqual(length.work, { computed: 1, unchanged: 0, reused: 1 }, 'the consumer did not run again')

  edit(tree, 'a.md', 'alphabet')
  assert.equal((await length.get('a.md')).value, 8)
  assert.deepEqual(length.work, { computed: 2, unchanged: 0, reused: 1 })
})

for (const depth of [1, 2, 4]) {
  test(`reusing an answer retains its current source requirements through ${depth} equal-value layers`, async (t) => {
    const tree = temporary(t, { 'choice.txt': 'a.txt', 'a.txt': 'same', 'b.txt': 'same', 'unused.txt': 'unused' })
    // The reader remembers unrelated work, but the consumer never used it.
    tree.read('unused.txt')
    const selected = new AnswerCache('selected', () => tree.revision, (_key, reads) => readFile(tree, reads, readFile(tree, reads, 'choice.txt')))
    const layers = [selected]
    for (let level = 0; level < depth; level++) {
      const previous = layers.at(-1)!
      layers.push(new AnswerCache(`consumer-${level}`, () => tree.revision, (key, reads) => previous.read(key, reads)))
    }
    const output = layers.at(-1)!
    const first = new Reads()
    assert.equal(await output.read('value', first), 'same')
    assert.deepEqual([...tree.consumed((await first.inputs()).inputs).files.keys()].sort(), ['a.txt', 'choice.txt'])
    const remembered = await output.get('value')

    edit(tree, 'choice.txt', 'b.txt')
    const published = new Reads()
    assert.equal(await output.read('value', published), 'same')
    assert.equal(await output.get('value'), remembered, 'the final answer itself was reused')
    const observed = await published.inputs()
    assert.deepEqual(observed.changed, [])
    const required = tree.consumed(observed.inputs).files
    assert.deepEqual([...required.keys()].sort(), ['b.txt', 'choice.txt'], 'only inputs of the current answer are required')
    assert.equal(selected.work.computed, 2, 'the selected answer was recomputed to an equal value')
    for (const layer of layers.slice(1)) assert.equal(layer.work.computed, 1, 'equal values preserved every downstream answer')

    // A downstream copy can discard the old input and still validate. Changing
    // the new one must be detected even though the output function never reran.
    rmSync(path.join(tree.root, 'a.txt'))
    const changed = () => {
      const fresh = new SourceTree(tree.root)
      return [...required].filter(([file, digest]) => fresh.read(file).fingerprint !== digest).map(([file]) => file)
    }
    assert.deepEqual(changed(), [])
    writeFileSync(path.join(tree.root, 'b.txt'), 'different')
    assert.deepEqual(changed(), ['b.txt'])
  })
}

test('collecting requirements reports a changed answer instead of attaching its inputs to older output', async () => {
  // A live input can discover a different value when asked, independently of
  // a source-tree revision notification (as native program admission can).
  let value = 'before'
  const answer = new AnswerCache('live answer', () => 0, (_key, reads) => {
    reads.add('live input', () => fingerprintValue(value))
    return value
  })
  const output = new Reads()
  assert.equal(await answer.read('value', output), 'before')
  value = 'after'
  const observed = await output.inputs()
  assert.deepEqual(observed.changed, ['live answer:value'])
  assert.equal(observed.inputs.size, 0, 'new requirements cannot justify the old output')
})

for (const order of [['old', 'current'], ['current', 'old']] as const) {
  test(`collecting requirements rejects outputs that used different values of a shared answer (${order.join(', then ')})`, async () => {
    let value = 'before'
    const answer = new AnswerCache('shared', () => 0, (_key, reads) => {
      reads.add('live input', () => fingerprintValue(value))
      return value
    })
    const render = async () => {
      const reads = new Reads()
      const text = await answer.read('value', reads)
      return { text, fingerprint: fingerprintValue(text), dependencies: reads.dependencies }
    }
    const old = await render()
    value = 'after'
    const current = await render()
    assert.notEqual(old.text, current.text, 'the two outputs contain different readings')

    const output = new Reads()
    for (const name of order) {
      const rendered = { old, current }[name]
      output.record(name, rendered.fingerprint, () => rendered.fingerprint, { dependencies: () => rendered })
    }
    assert.deepEqual((await output.inputs()).changed, ['shared:value'], 'a current consumer cannot hide a stale consumer')
  })
}

test('collecting requirements rejects two outputs made from different readings of one file', async (t) => {
  const tree = temporary(t, { 'value.txt': 'before' })
  const render = () => {
    const reads = new Reads()
    const text = tree.read('value.txt', reads).text!
    return { text, fingerprint: fingerprintValue(text), dependencies: reads.dependencies }
  }
  const old = render()
  edit(tree, 'value.txt', 'after')
  const current = render()
  assert.notEqual(old.text, current.text)
  for (const renders of [[old, current], [current, old]]) {
    const output = new Reads()
    for (const [index, rendered] of renders.entries())
      output.record(`page:${index}`, rendered.fingerprint, () => rendered.fingerprint, { dependencies: () => rendered })
    assert.deepEqual((await output.inputs()).changed, ['file:value.txt'], 'neither file fingerprint can describe both outputs')
  }
})

test('an answer computed while the sources changed is computed again', async () => {
  const tree = workspace({ 'a.md': 'one' })
  let runs = 0
  const slow = new AnswerCache('slow', () => tree.revision, async (file, reads) => {
    const text = readFile(tree, reads, file)
    if (runs++ === 0) edit(tree, file, 'two')
    return text
  })
  assert.equal((await slow.get('a.md')).value, 'two')
  assert.equal(slow.work.computed, 1, 'the first, mixed evaluation was discarded')
})

test('concurrent requests share one evaluation', async () => {
  const tree = workspace({ 'a.md': 'alpha' })
  const cache = new AnswerCache('shared', () => tree.revision, (file, reads) => readFile(tree, reads, file))
  await Promise.all([cache.get('a.md'), cache.get('a.md'), cache.get('a.md')])
  assert.equal(cache.work.computed, 1)
})

for (const depth of [1, 2, 3, 4]) {
  test(`a remembered answer whose inputs are still being written is reported after one observation, and kept (${depth} deep)`, async () => {
    const input = new InstalledInput('alpha')
    const layers = [new AnswerCache('layer-0', () => input.revision, (_key, reads) => input.read(reads))]
    while (layers.length < depth) {
      const below = layers.at(-1)!
      layers.push(new AnswerCache(`layer-${layers.length}`, () => input.revision, (key, reads) => below.read(key, reads)))
    }
    const top = layers.at(-1)!
    const work = () => layers.map((layer) => ({ ...layer.work }))
    const observed = async (request: () => Promise<unknown>) => {
      const before = input.observations
      await request()
      return input.observations - before
    }
    const reported = (unsettled: InputsUnsettledError) => () => assert.rejects(top.get('entry'), (error) => error === unsettled, 'the error the input raised is the one reported')

    assert.equal((await top.get('entry')).value, 'alpha')
    const remembered = work()

    input.unsettled = new InputsUnsettledError('an install is under way')
    assert.equal(await observed(reported(input.unsettled)), 1, 'the input was observed once')
    assert.equal(await observed(reported(input.unsettled)), 1, 'asking again observed it once more')
    assert.deepEqual(work(), remembered, 'nothing was computed, and nothing was reused')

    input.unsettled = undefined
    assert.equal(await observed(async () => assert.equal((await top.get('entry')).value, 'alpha')), 1)
    assert.deepEqual(
      work(),
      remembered.map((before) => ({ ...before, reused: before.reused + 1 })),
      'every answer remembered before the install is still held',
    )

    input.unsettled = new InputsUnsettledError('another install is under way')
    assert.equal(await observed(reported(input.unsettled)), 1)
    input.unsettled = undefined
    input.text = 'beta'
    assert.equal((await top.get('entry')).value, 'beta')
    assert.deepEqual(
      layers.map((layer) => layer.work.computed),
      layers.map(() => 2),
      'an input the install changed is computed from once',
    )
  })
}

test('an answer whose input can no longer be observed is computed again', async () => {
  let text = 'alpha'
  let gone = false
  const cache = new AnswerCache('ordinary', () => 0, (_key, reads) => {
    reads.record('input', fingerprintValue(text), () => {
      if (gone) throw new Error('the input is gone')
      return fingerprintValue(text)
    })
    return text
  })
  assert.equal((await cache.get('entry')).value, 'alpha')

  gone = true
  text = 'beta'
  assert.equal((await cache.get('entry')).value, 'beta')
  assert.deepEqual(cache.work, { computed: 2, unchanged: 0, reused: 0 })
})

test('a failure met while the sources changed is computed again', async () => {
  const tree = workspace({ 'a.md': 'one' })
  let runs = 0
  const failing = new AnswerCache('failing', () => tree.revision, async (file, reads) => {
    const text = readFile(tree, reads, file)
    if (runs++ > 0) return text
    edit(tree, file, 'two')
    throw new Error('the file changed while it was read')
  })
  assert.equal((await failing.get('a.md')).value, 'two')
  assert.deepEqual(failing.work, { computed: 1, unchanged: 0, reused: 0 })
})

test('an unchanged rewrite keeps answers valid and does not start a revision', () => {
  const tree = workspace({ 'a.md': 'alpha' })
  tree.read('a.md')
  assert.equal(edit(tree, 'a.md', 'alpha'), undefined)
  assert.equal(tree.revision, 0)
})

test('absence is an input: creating a probed file changes its fingerprint', () => {
  const tree = workspace({})
  const before = tree.read('later.md').fingerprint
  const change = edit(tree, 'later.md', 'now')
  assert.deepEqual(change?.inputs, ['later.md'])
  assert.notEqual(tree.read('later.md').fingerprint, before)
})

test('a new TypeScript file is reported even though nothing read it yet', () => {
  const tree = workspace({})
  assert.deepEqual(edit(tree, 'added.ts', 'export {}')?.inputs, ['created:added.ts'])
  assert.equal(edit(tree, 'notes.txt', 'x'), undefined)
})

test('a tree nothing watches looks again at all it was asked for, and learns of new files from its listings', () => {
  const tree = workspace({ 'a.md': 'a', 'b.md': 'b' })
  const entries = () => tree.listing('names', () => readdirSync(tree.root).sort())
  const reported: string[][] = []
  tree.onChange((change) => reported.push([...change.inputs]))
  let asked = 0
  tree.observe('marker', 'observed:marker', () => asked++ === 1)
  assert.deepEqual(entries(), ['a.md', 'b.md'])
  tree.read('a.md')
  tree.read('missing.md')
  assert.equal(tree.refreshAll(), undefined, 'nothing changed')
  assert.equal(asked, 1, 'an observed file is asked about')

  // What a watcher would have named, one by one: an edit, a file that appeared where one was looked for,
  // an observed file, and two new files, of which one can join a program.
  writeFileSync(path.join(tree.root, 'a.md'), 'edited')
  writeFileSync(path.join(tree.root, 'b.md'), 'edited, and never read')
  writeFileSync(path.join(tree.root, 'missing.md'), 'now here')
  writeFileSync(path.join(tree.root, 'added.ts'), 'export {}')
  writeFileSync(path.join(tree.root, 'added.txt'), 'x')
  const change = tree.refreshAll()
  assert.deepEqual(change?.inputs, ['a.md', 'missing.md', 'observed:marker', 'created:added.ts', 'listing:names'])
  assert.deepEqual(reported, [change?.inputs], 'as one change')
  assert.equal(tree.read('a.md').text, 'edited')
  assert.deepEqual(entries(), ['a.md', 'added.ts', 'added.txt', 'b.md', 'missing.md'])
  assert.equal(tree.refreshAll(), undefined, 'and the tree is current')

  // A notification about one file still says nothing of the files a listing gained.
  writeFileSync(path.join(tree.root, 'later.ts'), 'export {}')
  assert.deepEqual(tree.refresh(['a.md'])?.inputs, ['listing:names'])
})

test('directory listings are inputs whose membership is fingerprinted', () => {
  const tree = workspace({ 'a.md': '' })
  const entries = () => tree.listing('names', () => readdirSync(tree.root).sort())
  assert.deepEqual(entries(), ['a.md'])
  assert.deepEqual(edit(tree, 'b.md', '')?.inputs, ['listing:names'])
  assert.deepEqual(entries(), ['a.md', 'b.md'])
})

// A refresh looks at the inputs it is given in order; the input that cannot be looked at is met after the edit, or before it.
for (const order of [['edited.md', 'unreadable.md'], ['unreadable.md', 'edited.md']] as const)
  test(`a refresh that fails on one input admits no answer holding two readings of another (${order.join(', then ')})`, async (t) => {
    const tree = temporary(t, { 'edited.md': 'old', 'unreadable.md': 'readable' })
    for (const file of order) tree.read(file)
    let reached!: () => void
    const started = new Promise<void>((resolve) => (reached = resolve))
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    // However the check ends, the answer it holds open is let go.
    t.after(() => release())
    // Reads its file, waits, and reads it again: the refresh happens in between.
    const twice = new AnswerCache('twice', () => tree.revision, async (file, reads) => {
      const first = readFile(tree, reads, file)
      reached()
      await held
      return [first, tree.text(file)]
    })
    const pending = twice.get('edited.md')
    await started
    writeFileSync(path.join(tree.root, 'edited.md'), 'new')
    makeUnreadable(tree, 'unreadable.md')
    assert.throws(() => tree.refresh(order), refusedBy(tree, 'unreadable.md'), 'the refresh fails as looking at the input failed')
    release()
    const [first, second] = (await pending).value
    assert.equal(first, second, 'one answer holds one reading of the file, whichever it is')

    assert.throws(() => tree.refresh(order), refusedBy(tree, 'unreadable.md'), 'and fails again each time the input is met')
    repair(tree, 'unreadable.md', 'readable')
    tree.refreshAll()
    const opened = new SourceTree(tree.root)
    assert.deepEqual((await twice.get('edited.md')).value, [opened.text('edited.md'), opened.text('edited.md')], 'once it can be looked at, the answer is what a tree opened now reads')
  })

test('what an observer announced before a later input failed is heard, and is not announced again', (t) => {
  const tree = temporary(t, { 'unreadable.md': 'readable' })
  tree.read('unreadable.md')
  // An installation announces a marker once, whoever asks, and remembers that it has (`Installation.announce`).
  const installation = new Installation(tree.root)
  mkdirSync(path.dirname(installation.marker), { recursive: true })
  writeFileSync(installation.marker, '')
  let announced = 0
  tree.observe(installation.marker, 'installation', () => {
    const news = installation.announce()
    if (news) announced++
    return news
  })
  const heard: string[] = []
  tree.onChange((change) => heard.push(...change.inputs))

  makeUnreadable(tree, 'unreadable.md')
  assert.throws(() => tree.refresh([installation.marker, 'unreadable.md']), refusedBy(tree, 'unreadable.md'))
  assert.deepEqual({ announced, heard, revision: tree.revision }, { announced: 1, heard: ['installation'], revision: 1 }, 'the one announcement made was heard, as a change')

  repair(tree, 'unreadable.md', 'readable')
  assert.equal(tree.refreshAll(), undefined, 'nothing is left to report')
  assert.deepEqual({ announced, heard }, { announced: 1, heard: ['installation'] }, 'and it is neither made nor heard twice')
})

test('a listener that throws keeps no other listener from hearing a change, and its failure is thrown', (t) => {
  const tree = temporary(t, { 'edited.md': 'old' })
  tree.read('edited.md')
  const refusal = new Error('a listener that fails')
  const heard: number[] = []
  tree.onChange(() => {
    throw refusal
  })
  tree.onChange((change) => heard.push(change.revision))
  writeFileSync(path.join(tree.root, 'edited.md'), 'new')
  assert.throws(() => tree.refresh(['edited.md']), (error) => error === refusal)
  assert.deepEqual({ heard, revision: tree.revision, text: tree.text('edited.md') }, { heard: [1], revision: 1, text: 'new' }, 'the other listener heard the change')
})

test('a listener that another stops while a change is told still hears that change, and none after it', (t) => {
  const tree = temporary(t, { 'edited.md': 'old' })
  tree.read('edited.md')
  const heard: number[] = []
  tree.onChange(() => stop())
  const stop = tree.onChange((change) => heard.push(change.revision))
  edit(tree, 'edited.md', 'new')
  edit(tree, 'edited.md', 'newer')
  assert.deepEqual({ heard, revision: tree.revision }, { heard: [1], revision: 2 }, 'it heard the change under way when it was stopped')
})

test("a listener that throws does not take the place of an input's failure", (t) => {
  const tree = temporary(t, { 'edited.md': 'old', 'unreadable.md': 'readable' })
  tree.read('edited.md')
  tree.read('unreadable.md')
  const heard: number[] = []
  tree.onChange(() => {
    throw new Error('a listener that fails')
  })
  tree.onChange((change) => heard.push(change.revision))
  writeFileSync(path.join(tree.root, 'edited.md'), 'new')
  makeUnreadable(tree, 'unreadable.md')
  assert.throws(() => tree.refresh(['edited.md', 'unreadable.md']), refusedBy(tree, 'unreadable.md'))
  assert.deepEqual({ heard, revision: tree.revision }, { heard: [1], revision: 1 }, 'and the change seen before it was still heard')
})
