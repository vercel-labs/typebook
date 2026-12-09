/**
 * Generators for the authored model (`authored.ts`).
 *
 * Names come from small pools, so the same name often appears twice in one
 * place: ambiguity is generated as readily as uniqueness. Structures are kept
 * small (a few members, a few levels) so that a failure shrinks to something a
 * person can read.
 */
import fc from 'fast-check'
import type { AuthoredModule, AuthoredName, Binding, ClassMember, Layout, Lead, ObjectMember, Param, Statement, TypeMember, TypeShape, Value } from './authored.ts'

export const identifier = (text: string): AuthoredName => ({ text, written: text })

/** Names that may be bound: variables, functions, parameters, shorthand properties. */
const bindingTexts = ['a', 'b', 'name', 'handle', 'total', 'profile', 'π', '𝒳', '$_']

/** A bound name, sometimes spelled with an escape that decodes to the same name. */
export const bindingName: fc.Arbitrary<AuthoredName> = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom(...bindingTexts).map(identifier) },
  { weight: 1, arbitrary: fc.constantFrom<AuthoredName>({ text: 'a', written: '\\u0061' }, { text: 'b', written: '\\u{62}' }) },
)

/** Reserved words are ordinary member names. */
const keywordTexts = ['class', 'default', 'if', 'delete']

/** Names only a quoted key can spell, and a few an identifier could also spell. */
const quotedTexts = ['quoted-key', 'a.b', 'with space', '', '😀', '#count', "it's", 'say "hi"', 'back\\slash', '[x]', 'tab\there', 'new\nline', '\u2028', 'é𝒳', 'a', 'name', '42']

/** A string literal used as a member name. */
export function quoted(text: string, quote: '"' | "'", escapeEverything: boolean): AuthoredName {
  let written = ''
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    // A line terminator would end the literal; other controls are escaped so the source stays printable.
    const mustEscape = code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029
    if (character === quote || character === '\\') written += `\\${character}`
    else if (mustEscape || escapeEverything) written += `\\u{${code.toString(16)}}`
    else written += character
  }
  return { text, written: `${quote}${written}${quote}` }
}

const quotedName: fc.Arbitrary<AuthoredName> = fc
  .tuple(fc.oneof(fc.constantFrom(...quotedTexts), fc.string({ unit: 'grapheme', maxLength: 4 })), fc.constantFrom('"' as const, "'" as const), fc.boolean())
  .map(([text, quote, escapeEverything]) => quoted(text, quote, escapeEverything))

/** A numeric name is the property key the number denotes, however the number is spelled. */
const numericName = fc.constantFrom<AuthoredName>({ text: '0', written: '0' }, { text: '7', written: '7' }, { text: '42', written: '42' }, { text: '16', written: '0x10' }, { text: '1000', written: '1e3' })

/** A member of an interface, type literal or object literal. */
export const memberName: fc.Arbitrary<AuthoredName> = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...bindingTexts, ...keywordTexts).map(identifier) },
  { weight: 4, arbitrary: quotedName },
  { weight: 1, arbitrary: numericName },
)

export const privateName = fc.constantFrom('#count', '#a', '#name').map((text): AuthoredName => ({ text, private: true, written: text }))

/** A class member, which may also be private. */
export const classMemberName: fc.Arbitrary<AuthoredName> = fc.oneof({ weight: 4, arbitrary: memberName }, { weight: 1, arbitrary: privateName })

/** The identity a selector matches a name by. */
export const nameKey = (name: AuthoredName): string => JSON.stringify([name.private ?? false, name.text])

/** Text for a one-line comment: no comment delimiters, tags or line breaks, and some characters outside ASCII and the BMP. */
const commentText = fc.string({ unit: fc.constantFrom('a', 'b', ' ', '.', ',', '-', 'é', '😀', '𝒳', '\t'), maxLength: 8 })

const leadStyles: readonly { readonly weight: number; readonly style: Lead['style'] }[] = [
  { weight: 6, style: 'none' },
  { weight: 4, style: 'doc' },
  { weight: 1, style: 'docs' },
  { weight: 1, style: 'doc-blank' },
  { weight: 1, style: 'doc-line' },
  { weight: 1, style: 'line' },
  { weight: 1, style: 'block' },
  { weight: 1, style: 'package-doc' },
  { weight: 2, style: 'doc-inline' },
  { weight: 1, style: 'block-inline' },
]

export const lead: fc.Arbitrary<Lead> = fc.record({ style: fc.oneof(...leadStyles.map(({ weight, style }) => ({ weight, arbitrary: fc.constant(style) }))), text: commentText })

const few = { maxLength: 3 } as const

const binding: fc.Arbitrary<Binding> = fc.record({ name: bindingName, property: memberName }, { requiredKeys: ['name'] })

const terminator = fc.constantFrom(';' as const, ',' as const, '' as const)
const returns = fc.array(bindingName, { maxLength: 2 })

/**
 * Arbitraries for each part of the model, at most `depth` containers deep.
 * At depth zero every value and type is a leaf.
 */
class Shapes {
  readonly #depth: number
  readonly #built = new Map<string, fc.Arbitrary<unknown>>()

  constructor(depth: number) {
    this.#depth = depth
  }

  get #inner(): Shapes {
    return shapes(this.#depth - 1)
  }

  /** Each arbitrary is built once per depth; the parts refer to one another many times. */
  #once<T>(key: string, build: () => fc.Arbitrary<T>): fc.Arbitrary<T> {
    let built = this.#built.get(key) as fc.Arbitrary<T> | undefined
    if (!built) this.#built.set(key, (built = build()))
    return built
  }

  /** Parameters of a function with a body (`defaults`), or of a signature. */
  params(defaults: boolean): fc.Arbitrary<Param[]> {
    return this.#once(`params:${defaults}`, () => this.#params(defaults))
  }

  typeShape(): fc.Arbitrary<TypeShape> {
    return this.#once('typeShape', () => this.#typeShape())
  }

  typeMembers(): fc.Arbitrary<TypeMember[]> {
    return this.#once('typeMembers', () => this.#typeMembers())
  }

  value(): fc.Arbitrary<Value> {
    return this.#once('value', () => this.#value())
  }

  objectMembers(): fc.Arbitrary<ObjectMember[]> {
    return this.#once('objectMembers', () => this.#objectMembers())
  }

  classMembers(): fc.Arbitrary<ClassMember[]> {
    return this.#once('classMembers', () => this.#classMembers())
  }

  /** Statements of a file or namespace (`topLevel`), or of a function body or block. */
  statements(topLevel: boolean): fc.Arbitrary<Statement[]> {
    return this.#once(`statements:${topLevel}`, () => this.#statements(topLevel))
  }

  #params(defaults: boolean): fc.Arbitrary<Param[]> {
    const written = { form: fc.constant('name' as const), name: bindingName, type: this.typeShape() }
    const named: fc.Arbitrary<Param> = defaults ? fc.record({ ...written, default: this.value() }, { requiredKeys: ['form', 'name'] }) : fc.record(written, { requiredKeys: ['form', 'name'] })
    const pattern = fc.record({ form: fc.constant('pattern' as const), bindings: fc.array(binding, { minLength: 1, maxLength: 2 }) })
    return fc.array(fc.oneof({ weight: 3, arbitrary: named }, { weight: 1, arbitrary: pattern }), { maxLength: 2 })
  }

  #typeShape(): fc.Arbitrary<TypeShape> {
    const leaf = fc.record({ form: fc.constant('leaf' as const), text: fc.constantFrom('string', 'number', 'boolean') })
    if (this.#depth === 0) return leaf
    return fc.oneof(
      { weight: 3, arbitrary: leaf },
      { weight: 3, arbitrary: fc.record({ form: fc.constant('inline' as const), members: this.#inner.typeMembers(), multiline: fc.boolean(), wrap: fc.constantFrom('none' as const, 'none' as const, 'array' as const, 'generic' as const, 'union' as const) }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('reference' as const), members: this.#inner.typeMembers() }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('function' as const), params: this.#inner.params(false), returns }, { requiredKeys: ['form', 'params'] }) },
    )
  }

  #typeMembers(): fc.Arbitrary<TypeMember[]> {
    const property = fc.record({ form: fc.constant('property' as const), lead, readonly: fc.boolean(), optional: fc.boolean(), name: memberName, type: this.typeShape(), terminator })
    const method = fc.record({ form: fc.constant('method' as const), lead, name: memberName, params: this.params(false), returns, terminator }, { requiredKeys: ['form', 'lead', 'name', 'params', 'terminator'] })
    return fc.array(fc.oneof({ weight: 4, arbitrary: property }, { weight: 1, arbitrary: method }), few)
  }

  #value(): fc.Arbitrary<Value> {
    const leaf = fc.record({ form: fc.constant('leaf' as const), text: fc.constantFrom('1', "'text'", 'compute()', 'null') })
    if (this.#depth === 0) return leaf
    return fc.oneof(
      { weight: 3, arbitrary: leaf },
      { weight: 4, arbitrary: fc.record({ form: fc.constant('object' as const), members: this.#inner.objectMembers(), multiline: fc.boolean(), wrap: fc.constantFrom('none' as const, 'none' as const, 'call' as const, 'as-const' as const, 'array' as const, 'parenthesized' as const) }) },
      { weight: 2, arbitrary: fc.record({ form: fc.constant('arrow' as const), params: this.#inner.params(true), body: this.#inner.statements(false) }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('arrow-object' as const), members: this.#inner.objectMembers() }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('class-expression' as const), members: this.#inner.classMembers() }) },
    )
  }

  #objectMembers(): fc.Arbitrary<ObjectMember[]> {
    const property = fc.record({ form: fc.constant('property' as const), lead, name: memberName, value: this.value() })
    const shorthand = fc.record({ form: fc.constant('shorthand' as const), name: bindingName })
    if (this.#depth === 0) return fc.array(fc.oneof({ weight: 4, arbitrary: property }, { weight: 1, arbitrary: shorthand }), few)
    const method = fc.record({ form: fc.constant('method' as const), lead, name: memberName, params: this.params(true), body: this.#inner.statements(false) })
    const computed = fc.record({ form: fc.constant('computed' as const), value: this.value() })
    return fc.array(fc.oneof({ weight: 5, arbitrary: property }, { weight: 2, arbitrary: method }, { weight: 1, arbitrary: shorthand }, { weight: 1, arbitrary: computed }), few)
  }

  #classMembers(): fc.Arbitrary<ClassMember[]> {
    const property = fc.record({ form: fc.constant('property' as const), lead, static: fc.boolean(), name: classMemberName, value: this.value() })
    const getter = fc.record({ form: fc.constant('getter' as const), lead, static: fc.boolean(), name: classMemberName })
    const setter = fc.record({ form: fc.constant('setter' as const), lead, static: fc.boolean(), name: classMemberName, param: bindingName })
    if (this.#depth === 0) return fc.array(fc.oneof({ weight: 3, arbitrary: property }, getter, setter), few)
    const method = fc.record({ form: fc.constant('method' as const), lead, static: fc.boolean(), name: classMemberName, params: this.params(true), body: this.#inner.statements(false) })
    const construct = fc.record({ form: fc.constant('constructor' as const), lead, params: this.params(true), body: this.#inner.statements(false) })
    return fc.array(fc.oneof({ weight: 4, arbitrary: property }, { weight: 3, arbitrary: method }, { weight: 1, arbitrary: getter }, { weight: 1, arbitrary: setter }, { weight: 1, arbitrary: construct }), few)
  }

  #statements(topLevel: boolean): fc.Arbitrary<Statement[]> {
    const exported = topLevel ? fc.boolean() : fc.constant(false)
    const semicolon = fc.boolean()
    const variables = fc.record({
      form: fc.constant('variables' as const),
      lead,
      exported,
      keyword: fc.constantFrom('const' as const, 'let' as const),
      declarations: fc.array(fc.record({ name: bindingName, value: this.value() }), { minLength: 1, maxLength: 2 }),
      semicolon,
    })
    const destructure = fc.record(
      { form: fc.constant('destructure' as const), lead, pattern: fc.constantFrom('object' as const, 'array' as const), bindings: fc.array(binding, { minLength: 1, maxLength: 2 }), source: this.objectMembers(), semicolon },
      { requiredKeys: ['form', 'lead', 'pattern', 'bindings', 'semicolon'] },
    )
    const looseObject = fc.record({ form: fc.constant('loose-object' as const), members: this.objectMembers() })
    if (this.#depth === 0) return fc.array(fc.oneof({ weight: 4, arbitrary: variables }, destructure, looseObject), few)
    const inner = this.#inner
    const body = inner.statements(false)
    const forms: fc.WeightedArbitrary<Statement>[] = [
      { weight: 4, arbitrary: variables },
      { weight: 1, arbitrary: destructure },
      { weight: 1, arbitrary: looseObject },
      { weight: 3, arbitrary: fc.record({ form: fc.constant('interface' as const), lead, exported, name: bindingName, members: inner.typeMembers() }) },
      { weight: 2, arbitrary: fc.record({ form: fc.constant('type' as const), lead, exported, name: bindingName, members: inner.typeMembers(), semicolon }) },
      { weight: 3, arbitrary: fc.record({ form: fc.constant('class' as const), lead, exported, name: bindingName, members: inner.classMembers() }) },
      { weight: 3, arbitrary: fc.record({ form: fc.constant('function' as const), lead, exported, name: bindingName, params: this.params(true), body }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('for-of' as const), name: bindingName, body }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('try-catch' as const), name: bindingName, body }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('callback' as const), params: this.params(true), body }) },
      { weight: 1, arbitrary: fc.record({ form: fc.constant('block' as const), body }) },
    ]
    if (topLevel) forms.push({ weight: 2, arbitrary: fc.record({ form: fc.constant('namespace' as const), lead, exported, name: bindingName, body: inner.statements(true) }) })
    return fc.array(fc.oneof(...forms), few)
  }
}

const shapesByDepth = new Map<number, Shapes>()

export function shapes(depth: number): Shapes {
  let existing = shapesByDepth.get(depth)
  if (!existing) shapesByDepth.set(depth, (existing = new Shapes(depth)))
  return existing
}

export const layout: fc.Arbitrary<Layout> = fc.record({
  newline: fc.constantFrom('\n' as const, '\r\n' as const),
  indent: fc.constantFrom('  ', '\t', '    '),
  prefix: fc.constant(''),
  blankLines: fc.boolean(),
})

/** A whole file: a few statements, nested at most three containers deep. */
export const authoredModule: fc.Arbitrary<AuthoredModule> = fc.record({ layout, statements: shapes(3).statements(true).filter((statements) => statements.length > 0) })

/**
 * Text that can be put before a file without changing what the file declares:
 * blank space, ordinary comments and empty statements, ending with a line
 * break. It never holds a documentation comment, so it cannot attach to the
 * first declaration.
 */
export const neutralPrefix: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      fc.constantFrom('\n', '\r\n', '\t', '  ', ';\n', 'void 0;\r\n', '"😀";\n'),
      commentText.map((text) => `// ${text}\n`),
      commentText.map((text) => `/* ${text} */\r\n`),
      commentText.map((text) => `/*\n * ${text}\n */\n`),
    ),
    { minLength: 1, maxLength: 5 },
  )
  .map((pieces) => `${pieces.join('')}\n`)
