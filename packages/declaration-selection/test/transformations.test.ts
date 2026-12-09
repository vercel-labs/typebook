/**
 * What an edit to a file does, and does not do, to a selection.
 *
 * Each property prints a file, changes the model it was printed from, prints
 * it again, and compares the two selections. The expected result on each side
 * still comes from the printer's record (`support/authored.ts`), so two wrong
 * answers that happen to agree do not pass.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectDeclaration, type Selection, type SelectionResult, type SelectorSegment } from '../src/index.ts'
import { authoredModule, bindingName, classMemberName, identifier, lead, memberName, nameKey, neutralPrefix, quoted } from './support/arbitraries.ts'
import { noLead, printModule, segmentOf, targetsByPath, type AuthoredName, type AuthoredTarget, type ClassMember, type Layout, type ObjectMember, type Param, type PrintedModule, type Statement, type TypeMember, type TypeShape, type Value } from './support/authored.ts'
import { assertResult, expectedResult } from './support/expected.ts'
import { useNativeParser } from './support/native.ts'
import { againstSource, assertProperty, fc } from './support/property.ts'

const parser = useNativeParser()
const file = 'generated.ts'

function shifted(target: AuthoredTarget, by: number): AuthoredTarget {
  const move = ([start, end]: readonly [number, number]): readonly [number, number] => [start + by, end + by]
  return { ...target, name: move(target.name), extent: 'unsupported' in target.extent ? target.extent : { declaration: move(target.extent.declaration), excerpt: move(target.extent.excerpt) } }
}

/**
 * Establishes: text put before a file moves every range of every selection by
 * exactly the length of that text in UTF-16 units, changes line and column as
 * counting line breaks in the new text says, and leaves the selected text
 * identical. The prefixes hold CRLF, tabs, comments and characters outside the
 * BMP, where a byte or code-point offset would drift.
 *
 * The prefix holds no documentation comment, so this says nothing about a
 * comment that would attach to the first declaration.
 */
test('property: neutral text before a file shifts every range by its UTF-16 length and keeps the selected text', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(authoredModule, neutralPrefix, async (module, prefix) => {
      const before = printModule(module)
      const after = printModule({ ...module, layout: { ...module.layout, prefix } })
      assert.equal(after.text, prefix + before.text)
      const [beforeIndex, afterIndex] = [await parser.index(before.text, file), await parser.index(after.text, file)]
      await againstSource(after.text, () => {
        for (const { path, targets } of targetsByPath(before.targets)) {
          const original = selectDeclaration(beforeIndex, path)
          const moved = selectDeclaration(afterIndex, path)
          assertResult(original, path, expectedResult(before.text, file, targets))
          assertResult(
            moved,
            path,
            expectedResult(
              after.text,
              file,
              targets.map((target) => shifted(target, prefix.length)),
            ),
          )
          if (!original.ok || !moved.ok) continue
          for (const range of ['name', 'declaration', 'excerpt'] as const) {
            assert.equal(moved[range].start.offset, original[range].start.offset + prefix.length)
            assert.equal(sliceOf(after.text, moved, range), sliceOf(before.text, original, range))
          }
        }
      })
    }),
    { runs: 200 },
  )
})

function sliceOf(text: string, selection: Selection, range: 'name' | 'declaration' | 'excerpt'): string {
  return text.slice(selection[range].start.offset, selection[range].end.offset)
}

const plainLayout: fc.Arbitrary<Layout> = fc.record({ newline: fc.constantFrom('\n' as const, '\r\n' as const), indent: fc.constantFrom('  ', '\t'), prefix: fc.constant(''), blankLines: fc.boolean() })
const leaf = { form: 'leaf', text: '1' } as const
const hostName = (text: string): AuthoredName => ({ text, written: text })

/**
 * A place that holds sibling declarations: how to write one sibling with a
 * given name, which names siblings may have, and how to put the siblings in a
 * file. `path` is where they end up.
 */
interface Host<Item> {
  readonly label: string
  readonly names: fc.Arbitrary<AuthoredName>
  /** Another spelling of a name that is still the same name here. */
  readonly respelled: (name: AuthoredName) => fc.Arbitrary<AuthoredName>
  readonly item: (name: AuthoredName) => fc.Arbitrary<Item>
  readonly path: readonly AuthoredName[]
  readonly module: (items: readonly Item[]) => readonly Statement[]
}

const statement = (name: AuthoredName): fc.Arbitrary<Statement> =>
  fc.oneof(
    fc.record({ form: fc.constant('variables' as const), lead, exported: fc.boolean(), keyword: fc.constantFrom('const' as const, 'let' as const), declarations: fc.constant([{ name, value: leaf }]), semicolon: fc.boolean() }),
    fc.record({ form: fc.constant('function' as const), lead, exported: fc.boolean(), name: fc.constant(name), params: fc.constant([]), body: fc.constant([]) }),
    fc.record({ form: fc.constant('class' as const), lead, exported: fc.boolean(), name: fc.constant(name), members: fc.constant([]) }),
    fc.record({ form: fc.constant('interface' as const), lead, exported: fc.boolean(), name: fc.constant(name), members: fc.constant([]) }),
    fc.record({ form: fc.constant('type' as const), lead, exported: fc.boolean(), name: fc.constant(name), members: fc.constant([]), semicolon: fc.boolean() }),
  )

const typeMember = (name: AuthoredName): fc.Arbitrary<TypeMember> =>
  fc.oneof(
    fc.record({ form: fc.constant('property' as const), lead, readonly: fc.boolean(), optional: fc.boolean(), name: fc.constant(name), type: fc.constant({ form: 'leaf', text: 'string' } as const), terminator: fc.constantFrom(';' as const, ',' as const, '' as const) }),
    fc.record({ form: fc.constant('method' as const), lead, name: fc.constant(name), params: fc.constant([]), terminator: fc.constantFrom(';' as const, ',' as const, '' as const) }),
  )

const classMember = (name: AuthoredName): fc.Arbitrary<ClassMember> =>
  fc.oneof(
    fc.record({ form: fc.constant('property' as const), lead, static: fc.boolean(), name: fc.constant(name), value: fc.constant(leaf) }),
    fc.record({ form: fc.constant('method' as const), lead, static: fc.boolean(), name: fc.constant(name), params: fc.constant([]), body: fc.constant([]) }),
    fc.record({ form: fc.constant('getter' as const), lead, static: fc.boolean(), name: fc.constant(name) }),
    fc.record({ form: fc.constant('setter' as const), lead, static: fc.boolean(), name: fc.constant(name), param: fc.constant(identifier('next')) }),
  )

const objectMember = (name: AuthoredName): fc.Arbitrary<ObjectMember> =>
  fc.oneof(fc.record({ form: fc.constant('property' as const), lead, name: fc.constant(name), value: fc.constant(leaf) }), fc.record({ form: fc.constant('method' as const), lead, name: fc.constant(name), params: fc.constant([]), body: fc.constant([]) }))

const Host = hostName('Host')
const host = hostName('host')
const field = hostName('field')
const variable = (name: AuthoredName, value: Value): Statement => ({ form: 'variables', lead: noLead, exported: false, keyword: 'const', declarations: [{ name, value }], semicolon: false })

const statementHosts: readonly Host<Statement>[] = [
  { label: 'a file', names: bindingName, respelled: reescaped, item: statement, path: [], module: (items) => items },
  { label: 'a namespace', names: bindingName, respelled: reescaped, item: statement, path: [Host], module: (items) => [{ form: 'namespace', lead: noLead, exported: true, name: Host, body: items }] },
  { label: 'a function body', names: bindingName, respelled: reescaped, item: statement, path: [host], module: (items) => [{ form: 'function', lead: noLead, exported: false, name: host, params: [], body: items }] },
  {
    label: 'a callback in a call argument',
    names: bindingName,
    respelled: reescaped,
    item: statement,
    path: [host, field],
    module: (items) => [variable(host, { form: 'object', wrap: 'call', multiline: true, members: [{ form: 'property', lead: noLead, name: field, value: { form: 'arrow', params: [], body: items } }] })],
  },
]

const typeMemberHosts: readonly Host<TypeMember>[] = [
  { label: 'an interface', names: memberName, respelled: requoted, item: typeMember, path: [Host], module: (items) => [{ form: 'interface', lead: noLead, exported: false, name: Host, members: items }] },
  { label: 'a type literal', names: memberName, respelled: requoted, item: typeMember, path: [Host], module: (items) => [{ form: 'type', lead: noLead, exported: false, name: Host, members: items, semicolon: false }] },
  {
    label: 'an inline property type',
    names: memberName,
    respelled: requoted,
    item: typeMember,
    path: [Host, field],
    module: (items) => [{ form: 'interface', lead: noLead, exported: false, name: Host, members: [{ form: 'property', lead: noLead, readonly: false, optional: false, name: field, type: { form: 'inline', members: items, multiline: true, wrap: 'none' }, terminator: '' }] }],
  },
]

const classMemberHosts: readonly Host<ClassMember>[] = [
  { label: 'a class', names: classMemberName, respelled: requoted, item: classMember, path: [Host], module: (items) => [{ form: 'class', lead: noLead, exported: false, name: Host, members: items }] },
  { label: 'a class expression', names: classMemberName, respelled: requoted, item: classMember, path: [Host], module: (items) => [variable(Host, { form: 'class-expression', members: items })] },
]

const objectMemberHosts: readonly Host<ObjectMember>[] = [
  { label: 'an object literal', names: memberName, respelled: requoted, item: objectMember, path: [host], module: (items) => [variable(host, { form: 'object', wrap: 'none', multiline: true, members: items })] },
  { label: 'a call argument', names: memberName, respelled: requoted, item: objectMember, path: [host], module: (items) => [variable(host, { form: 'object', wrap: 'call', multiline: true, members: items })] },
  {
    label: 'a class property',
    names: memberName,
    respelled: requoted,
    item: objectMember,
    path: [Host, field],
    module: (items) => [{ form: 'class', lead: noLead, exported: false, name: Host, members: [{ form: 'property', lead: noLead, static: false, name: field, value: { form: 'object', wrap: 'none', multiline: true, members: items } }] }],
  },
]

/** The same member name written another way: quoted, in either quote, sometimes with every character escaped. */
function requoted(name: AuthoredName): fc.Arbitrary<AuthoredName> {
  if (name.private) return fc.constant(name)
  return fc.oneof(fc.constant(name), fc.tuple(fc.constantFrom('"' as const, "'" as const), fc.boolean()).map(([quote, escapeEverything]) => quoted(name.text, quote, escapeEverything)))
}

/** The same bound name written another way: with its first character as a Unicode escape. */
function reescaped(name: AuthoredName): fc.Arbitrary<AuthoredName> {
  const [first = ''] = name.text
  return fc.constantFrom(name, { text: name.text, written: `\\u{${(first.codePointAt(0) ?? 0).toString(16)}}${name.text.slice(first.length)}` })
}

/** A target among its siblings, and the same file with one more sibling written at `at`. */
interface Siblings {
  readonly label: string
  readonly layout: Layout
  /** The path of the sibling under test, whose name no other sibling shares. */
  readonly path: readonly SelectorSegment[]
  readonly targetIndex: number
  readonly at: number
  readonly original: readonly Statement[]
  /** With a declaration whose name nothing else has. */
  readonly withUnrelated: readonly Statement[]
  /** With another declaration that has the target's name. */
  readonly withDuplicate: readonly Statement[]
}

function siblings<Item>(hosts: readonly Host<Item>[]): fc.Arbitrary<Siblings> {
  return fc.constantFrom(...hosts).chain((host) =>
    fc.uniqueArray(host.names, { selector: nameKey, minLength: 1, maxLength: 4 }).chain((names) =>
      fc.nat({ max: names.length - 1 }).chain((targetIndex) => {
        const target = names[targetIndex] ?? identifier('unreachable')
        const inserted = (items: readonly Item[], item: Item, at: number): Item[] => [...items.slice(0, at), item, ...items.slice(at)]
        return fc
          .record({
            layout: plainLayout,
            items: fc.tuple(...names.map((name) => host.item(name))),
            duplicate: host.respelled(target).chain((name) => host.item(name)),
            unrelated: host.item(identifier('unrelated')),
            at: fc.nat({ max: names.length }),
          })
          .map(({ layout, items, duplicate, unrelated, at }) => ({
            label: host.label,
            layout,
            path: [...host.path, target].map(segmentOf),
            targetIndex,
            at,
            original: host.module(items),
            withUnrelated: host.module(inserted(items, unrelated, at)),
            withDuplicate: host.module(inserted(items, duplicate, at)),
          }))
      }),
    ),
  )
}

const anySiblings = fc.oneof(siblings(statementHosts), siblings(typeMemberHosts), siblings(classMemberHosts), siblings(objectMemberHosts))

async function selected(printed: PrintedModule, path: readonly SelectorSegment[]): Promise<SelectionResult> {
  const index = await parser.index(printed.text, file)
  const result = selectDeclaration(index, path)
  await againstSource(printed.text, () => {
    assertResult(
      result,
      path,
      expectedResult(
        printed.text,
        file,
        printed.targets.filter((target) => JSON.stringify(target.path) === JSON.stringify(path)),
      ),
    )
  })
  return result
}

/**
 * Establishes: a declaration with a new name, added anywhere among a target's
 * siblings, leaves the target selected with the same text; and added after the
 * target, leaves every range where it was.
 */
test('property: an unrelated sibling leaves the target selected', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(anySiblings, async ({ label, layout, path, targetIndex, at, original, withUnrelated }) => {
      const before = printModule({ layout, statements: original })
      const after = printModule({ layout, statements: withUnrelated })
      const selectedBefore = await selected(before, path)
      const selectedAfter = await selected(after, path)
      await againstSource(`${before.text}\n----- with ${label} given an unrelated sibling at ${at} -----\n${after.text}`, () => {
        assert.ok(selectedBefore.ok && selectedAfter.ok, 'the target is selected before and after')
        assert.equal(sliceOf(after.text, selectedAfter, 'excerpt'), sliceOf(before.text, selectedBefore, 'excerpt'))
        assert.equal(sliceOf(after.text, selectedAfter, 'name'), sliceOf(before.text, selectedBefore, 'name'))
        if (at > targetIndex) assert.deepEqual(selectedAfter, selectedBefore)
      })
    }),
    { runs: 300 },
  )
})

/**
 * Establishes: a second declaration with the target's name in the same place
 * makes the selector ambiguous, with exactly the two declarations as
 * candidates, whether the second is written directly before the target,
 * directly after it, or apart from it, and whatever kind it is: a static method
 * beside an instance method, a type beside a value, a setter beside a getter, a
 * quoted key beside a bare one. No pair is grouped.
 */
test('property: a same-named sibling makes the target ambiguous, wherever it is written', async (t) => {
  await assertProperty(
    t.name,
    fc.asyncProperty(anySiblings, async ({ layout, path, original, withDuplicate }) => {
      const unique = await selected(printModule({ layout, statements: original }), path)
      assert.ok(unique.ok, 'the target is selected while its name is unique')
      const after = printModule({ layout, statements: withDuplicate })
      const result = await selected(after, path)
      await againstSource(after.text, () => {
        assert.ok(!result.ok && result.reason === 'ambiguous', `expected ambiguity, got ${JSON.stringify(result)}`)
        assert.equal(result.candidates.length, 2)
      })
    }),
    { runs: 400 },
  )
})

/**
 * Establishes: a private name and an ordinary name with the same text are
 * never one name. Written side by side in either order, each selector selects
 * its own member.
 */
test('property: a private member and a quoted member with the same text are selected separately', async (t) => {
  const pair = fc.constantFrom('#count', '#a', '#π', '#𝒳').chain((text) => {
    const quotedName = fc.constantFrom('"' as const, "'" as const).map((quote) => quoted(text, quote, false))
    return fc.record({ text: fc.constant(text), privateMember: classMember({ text, private: true, written: text }), quotedName, privateFirst: fc.boolean(), layout: plainLayout }).chain((drawn) => classMember(drawn.quotedName).map((quotedMember) => ({ ...drawn, quotedMember })))
  })
  await assertProperty(
    t.name,
    fc.asyncProperty(pair, async ({ text, privateMember, quotedName, quotedMember, privateFirst, layout }) => {
      const printed = printModule({ layout, statements: [{ form: 'class', lead: noLead, exported: false, name: Host, members: privateFirst ? [privateMember, quotedMember] : [quotedMember, privateMember] }] })
      const viaPrivate = await selected(printed, [segmentOf(Host), { kind: 'private', text }])
      const viaQuoted = await selected(printed, [segmentOf(Host), { kind: 'ordinary', text }])
      await againstSource(printed.text, () => {
        assert.ok(viaPrivate.ok && viaQuoted.ok)
        assert.equal(sliceOf(printed.text, viaPrivate, 'name'), text)
        assert.equal(sliceOf(printed.text, viaQuoted, 'name'), quotedName.written)
        assert.equal(viaPrivate.selector, `Host.${text}`)
        assert.equal(viaQuoted.selector, `Host[${JSON.stringify(text)}]`)
      })
    }),
    { runs: 100 },
  )
})

/** A declaration whose type can be written in place or by name: an interface property, or a parameter. */
const typedHosts: readonly { readonly label: string; readonly path: readonly AuthoredName[]; readonly module: (type: TypeShape) => readonly Statement[] }[] = [
  { label: 'an interface property', path: [Host, field], module: (type) => [{ form: 'interface', lead: noLead, exported: true, name: Host, members: [{ form: 'property', lead: noLead, readonly: true, optional: false, name: field, type, terminator: '' }] }] },
  { label: 'a type alias property', path: [Host, field], module: (type) => [{ form: 'type', lead: noLead, exported: false, name: Host, members: [{ form: 'property', lead: noLead, readonly: false, optional: true, name: field, type, terminator: ';' }], semicolon: true }] },
  { label: 'a parameter', path: [host, field], module: (type) => [{ form: 'function', lead: noLead, exported: false, name: host, params: [{ form: 'name', name: field, type } satisfies Param], body: [] }] },
]

/**
 * Establishes: members of a type written in place are selectable through the
 * declaration that has that type; when the same members are moved to a named
 * interface in the same file, the path stops at the declaration, the failure
 * names the type it would have had to follow, and the members are selectable
 * only through the interface's own name.
 */
test('property: a path continues into a type written in place and stops at a type written by name', async (t) => {
  const members = fc.uniqueArray(memberName, { selector: nameKey, minLength: 1, maxLength: 3 }).chain((names) => fc.tuple(...names.map((name) => typeMember(name))))
  await assertProperty(
    t.name,
    fc.asyncProperty(fc.constantFrom(...typedHosts), members, plainLayout, fc.boolean(), fc.constantFrom('none' as const, 'array' as const, 'generic' as const, 'union' as const), async (typed, written, layout, multiline, wrap) => {
      const path = typed.path.map(segmentOf)
      const inPlace = printModule({ layout, statements: typed.module({ form: 'inline', members: written, multiline, wrap }) })
      const byName = printModule({ layout, statements: typed.module({ form: 'reference', members: written }) })
      const byNameIndex = await parser.index(byName.text, file)
      const holder = await selected(byName, path)
      for (const member of written) {
        const name = segmentOf(member.name)
        const through = await selected(inPlace, [...path, name])
        const direct = await selected(byName, [{ kind: 'ordinary', text: 'Referenced1' }, name])
        const stopped = selectDeclaration(byNameIndex, [...path, name])
        await againstSource(`${inPlace.text}\n----- with the type of ${typed.label} written by name -----\n${byName.text}`, () => {
          assert.ok(through.ok, 'a member of the type written in place is selected through its holder')
          assert.ok(direct.ok, 'the same member is selected through the named interface')
          assert.ok(holder.ok, 'the holder itself is still selected')
          assert.ok(!stopped.ok && stopped.reason === 'missing', `expected the path to stop, got ${JSON.stringify(stopped)}`)
          assert.equal(stopped.segment, path.length)
          assert.deepEqual(stopped.available, [])
          assert.deepEqual(stopped.typeReferences, [{ declaration: { kind: holder.kind, name: holder.name }, typeName: 'Referenced1' }])
        })
      }
    }),
    { runs: 150 },
  )
})
