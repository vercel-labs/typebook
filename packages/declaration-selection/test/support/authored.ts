/**
 * A model of authored TypeScript, written out as source text.
 *
 * The property tests need to know which declarations a file contains, and
 * exactly where, without asking the code under test. This model is that
 * knowledge: a test builds a small module as data, `printModule` writes it as
 * TypeScript, and while writing it records every declaration it puts on the
 * page with the offsets it wrote them at. Nothing here reads a syntax tree.
 *
 * The printer decides three things on its own authority, from the
 * specification: which constructs introduce a name, which declaration a name
 * is inside, and which members of a literal count (`owned` below). When the
 * package and the printer disagree, one of them has the rules wrong.
 */
import type { DeclarationExtent, DeclarationIndex, DeclarationKind, DeclarationScope, SelectorSegment, UnsupportedCarrier } from '../../src/index.ts'

/** A name as it is matched (`text`, and whether it is private) and as it is spelled in source (`written`). */
export interface AuthoredName {
  readonly text: string
  readonly private?: true
  readonly written: string
}

/** The comment written before a declaration. Only some styles attach to it. */
export interface Lead {
  readonly style:
    | 'none'
    /** A documentation comment on the line above. */
    | 'doc'
    /** Two documentation comments, on the two lines above. Only the second is attached. */
    | 'docs'
    /** A documentation comment, then a blank line. */
    | 'doc-blank'
    /** A documentation comment, then a line comment. */
    | 'doc-line'
    | 'line'
    | 'block'
    /** A documentation comment that says it describes the file. */
    | 'package-doc'
    /** A documentation comment on the declaration's own line. It is attached only when it begins that line. */
    | 'doc-inline'
    | 'block-inline'
  readonly text: string
}

export const noLead: Lead = { style: 'none', text: '' }

export interface Binding {
  readonly name: AuthoredName
  /** `property: name`, when the binding renames what it reads. */
  readonly property?: AuthoredName
}

export type Param =
  | { readonly form: 'name'; readonly name: AuthoredName; readonly type?: TypeShape; readonly default?: Value }
  | { readonly form: 'pattern'; readonly bindings: readonly Binding[] }

export type TypeShape =
  | { readonly form: 'leaf'; readonly text: string }
  /** A type literal written in place. Its members are declarations of whatever the literal is the type of. */
  | { readonly form: 'inline'; readonly members: readonly TypeMember[]; readonly multiline: boolean; readonly wrap: 'none' | 'array' | 'generic' | 'union' }
  /** The same members, written as a separate interface that this type names. The path stops at the name. */
  | { readonly form: 'reference'; readonly members: readonly TypeMember[] }
  /** `(params) => result`. A returned literal declares nothing. */
  | { readonly form: 'function'; readonly params: readonly Param[]; readonly returns?: readonly AuthoredName[] }

export type TypeMember =
  | { readonly form: 'property'; readonly lead: Lead; readonly readonly: boolean; readonly optional: boolean; readonly name: AuthoredName; readonly type: TypeShape; readonly terminator: ';' | ',' | '' }
  | { readonly form: 'method'; readonly lead: Lead; readonly name: AuthoredName; readonly params: readonly Param[]; readonly returns?: readonly AuthoredName[]; readonly terminator: ';' | ',' | '' }

export type Value =
  | { readonly form: 'leaf'; readonly text: string }
  | { readonly form: 'object'; readonly members: readonly ObjectMember[]; readonly multiline: boolean; readonly wrap: 'none' | 'call' | 'as-const' | 'array' | 'parenthesized' }
  /** `(params) => { body }`. Its parameters and locals belong to whatever names the arrow. */
  | { readonly form: 'arrow'; readonly params: readonly Param[]; readonly body: readonly Statement[] }
  /** `() => ({ members })`: a value being built, which declares nothing. */
  | { readonly form: 'arrow-object'; readonly members: readonly ObjectMember[] }
  /** `class { members }`: anonymous, so its members belong to whatever names the class. */
  | { readonly form: 'class-expression'; readonly members: readonly ClassMember[] }

export type ObjectMember =
  | { readonly form: 'property'; readonly lead: Lead; readonly name: AuthoredName; readonly value: Value }
  | { readonly form: 'method'; readonly lead: Lead; readonly name: AuthoredName; readonly params: readonly Param[]; readonly body: readonly Statement[] }
  | { readonly form: 'shorthand'; readonly name: AuthoredName }
  /** `[key]: value`: a member with no name a selector could spell. */
  | { readonly form: 'computed'; readonly value: Value }

export type ClassMember =
  | { readonly form: 'property'; readonly lead: Lead; readonly static: boolean; readonly name: AuthoredName; readonly value: Value }
  | { readonly form: 'method'; readonly lead: Lead; readonly static: boolean; readonly name: AuthoredName; readonly params: readonly Param[]; readonly body: readonly Statement[] }
  | { readonly form: 'getter'; readonly lead: Lead; readonly static: boolean; readonly name: AuthoredName }
  | { readonly form: 'setter'; readonly lead: Lead; readonly static: boolean; readonly name: AuthoredName; readonly param: AuthoredName }
  | { readonly form: 'constructor'; readonly lead: Lead; readonly params: readonly Param[]; readonly body: readonly Statement[] }

export type Statement =
  | { readonly form: 'interface'; readonly lead: Lead; readonly exported: boolean; readonly name: AuthoredName; readonly members: readonly TypeMember[] }
  | { readonly form: 'type'; readonly lead: Lead; readonly exported: boolean; readonly name: AuthoredName; readonly members: readonly TypeMember[]; readonly semicolon: boolean }
  | { readonly form: 'class'; readonly lead: Lead; readonly exported: boolean; readonly name: AuthoredName; readonly members: readonly ClassMember[] }
  /** One statement that declares one or more variables. Each is shown as the whole statement. */
  | { readonly form: 'variables'; readonly lead: Lead; readonly exported: boolean; readonly keyword: 'const' | 'let'; readonly declarations: readonly { readonly name: AuthoredName; readonly value: Value }[]; readonly semicolon: boolean }
  /** `const { a, b: c } = source`. A literal source belongs to no name, so it declares nothing. */
  | { readonly form: 'destructure'; readonly lead: Lead; readonly pattern: 'object' | 'array'; readonly bindings: readonly Binding[]; readonly source?: readonly ObjectMember[]; readonly semicolon: boolean }
  | { readonly form: 'function'; readonly lead: Lead; readonly exported: boolean; readonly name: AuthoredName; readonly params: readonly Param[]; readonly body: readonly Statement[] }
  | { readonly form: 'namespace'; readonly lead: Lead; readonly exported: boolean; readonly name: AuthoredName; readonly body: readonly Statement[] }
  /** `for (const name of items) { body }`: `name` has no statement of its own. */
  | { readonly form: 'for-of'; readonly name: AuthoredName; readonly body: readonly Statement[] }
  | { readonly form: 'try-catch'; readonly name: AuthoredName; readonly body: readonly Statement[] }
  /** `run((params) => { body })`: an anonymous scope, which adds no step to a path. */
  | { readonly form: 'callback'; readonly params: readonly Param[]; readonly body: readonly Statement[] }
  /** `if (ready) { body }`: a block, which adds no step to a path either. */
  | { readonly form: 'block'; readonly body: readonly Statement[] }
  /** `return { members }` in a function, `register({ members })` elsewhere: a literal no name owns. */
  | { readonly form: 'loose-object'; readonly members: readonly ObjectMember[] }

export interface Layout {
  readonly newline: '\n' | '\r\n'
  readonly indent: string
  /** Text before the first statement. It ends with a line break and holds no documentation comment. */
  readonly prefix: string
  readonly blankLines: boolean
}

export interface AuthoredModule {
  readonly layout: Layout
  readonly statements: readonly Statement[]
}

/** A declaration the printer wrote, in the vocabulary the index uses for the same facts. */
export interface AuthoredTarget {
  readonly path: readonly SelectorSegment[]
  readonly kind: DeclarationKind
  readonly static: boolean
  readonly name: readonly [number, number]
  readonly extent: DeclarationExtent
  readonly typeReference?: string
}

export interface PrintedModule {
  readonly text: string
  /** Every declaration in `text`, ordered by where its name is written. */
  readonly targets: readonly AuthoredTarget[]
}

export function segmentOf(name: AuthoredName): SelectorSegment {
  return { kind: name.private ? 'private' : 'ordinary', text: name.text }
}

export function printModule(module: AuthoredModule): PrintedModule {
  const printer = new Printer(module.layout)
  printer.statements(module.statements, { path: [], level: 0, topLevel: true, inFunction: false })
  printer.referencedInterfaces()
  return { text: printer.text, targets: printer.targets.map(finished).sort((a, b) => a.name[0] - b.name[0] || a.path.length - b.path.length) }
}

/** Where declarations are being written: inside which names, and how deep on the page. */
interface Scope {
  readonly path: readonly AuthoredName[]
  readonly level: number
  /** Directly in the file or a namespace, where `export` and `namespace` may be written. */
  readonly topLevel: boolean
  readonly inFunction: boolean
}

interface Extent {
  excerptStart: number
  start: number
  end: number
}

interface WrittenTarget {
  readonly path: readonly AuthoredName[]
  readonly kind: DeclarationKind
  readonly static: boolean
  readonly name: readonly [number, number]
  readonly shown: Extent | UnsupportedCarrier
  readonly typeReference?: string
}

function finished(target: WrittenTarget): AuthoredTarget {
  const { shown } = target
  return {
    path: target.path.map(segmentOf),
    kind: target.kind,
    static: target.static,
    name: target.name,
    extent: typeof shown === 'string' ? { unsupported: shown } : { declaration: [shown.start, shown.end], excerpt: [shown.excerptStart, shown.end] },
    ...(target.typeReference === undefined ? {} : { typeReference: target.typeReference }),
  }
}

const inside = (scope: Scope, name: AuthoredName): Scope => ({ ...scope, path: [...scope.path, name] })
const deeper = (scope: Scope): Scope => ({ ...scope, level: scope.level + 1 })
const functionBody = (scope: Scope): Scope => ({ ...scope, level: scope.level + 1, topLevel: false, inFunction: true })

class Printer {
  text: string
  readonly targets: WrittenTarget[] = []
  readonly #layout: Layout
  readonly #referenced: { readonly name: string; readonly members: readonly TypeMember[] }[] = []
  #references = 0

  constructor(layout: Layout) {
    this.#layout = layout
    this.text = layout.prefix
  }

  #emit(text: string): void {
    this.text += text
  }

  #newline(level: number): void {
    this.#emit(this.#layout.newline + this.#layout.indent.repeat(level))
  }

  /** Writes a name and returns where it was written. */
  #name(name: AuthoredName): readonly [number, number] {
    const start = this.text.length
    this.#emit(name.written)
    return [start, this.text.length]
  }

  #record(scope: Scope, name: AuthoredName, kind: DeclarationKind, written: readonly [number, number], shown: Extent | UnsupportedCarrier, more: { readonly static?: boolean; readonly typeReference?: string } = {}): void {
    this.targets.push({ path: [...scope.path, name], kind, static: more.static ?? false, name: written, shown, ...(more.typeReference === undefined ? {} : { typeReference: more.typeReference }) })
  }

  /** Whether only indentation has been written on the current line. A comment here is one TypeScript reads as leading what follows. */
  #startsLine(): boolean {
    return /(?:^|[\n\r\u2028\u2029])[ \t]*$/.test(this.text)
  }

  /**
   * Writes the comment before a construct and begins the construct's extent.
   * The excerpt reaches back over the comment only for a documentation comment
   * that is the last comment, begins its line, is about this declaration and has
   * no blank line after it.
   */
  #open(lead: Lead, level: number): Extent {
    let attached: number | undefined
    const comment = (text: string): number => {
      const start = this.text.length
      this.#emit(text)
      return start
    }
    switch (lead.style) {
      case 'none':
        break
      case 'doc':
        attached = this.#startsLine() ? this.text.length : undefined
        comment(`/** ${lead.text} */`)
        this.#newline(level)
        break
      case 'docs':
        comment(`/** Earlier. ${lead.text} */`)
        this.#newline(level)
        attached = comment(`/** ${lead.text} */`)
        this.#newline(level)
        break
      case 'doc-blank':
        comment(`/** ${lead.text} */`)
        this.#emit(this.#layout.newline)
        this.#newline(level)
        break
      case 'doc-line':
        comment(`/** ${lead.text} */`)
        this.#newline(level)
        comment(`// ${lead.text}`)
        this.#newline(level)
        break
      case 'line':
        comment(`// ${lead.text}`)
        this.#newline(level)
        break
      case 'block':
        comment(`/* ${lead.text} */`)
        this.#newline(level)
        break
      case 'package-doc':
        comment(`/**${this.#layout.newline} * ${lead.text}${this.#layout.newline} * @packageDocumentation${this.#layout.newline} */`)
        this.#newline(level)
        break
      case 'doc-inline':
        attached = this.#startsLine() ? this.text.length : undefined
        comment(`/** ${lead.text} */ `)
        break
      case 'block-inline':
        comment(`/* ${lead.text} */ `)
        break
    }
    const start = this.text.length
    return { excerptStart: attached ?? start, start, end: start }
  }

  #close(extent: Extent): void {
    extent.end = this.text.length
  }

  /** Statements, each on its own line at the scope's depth. */
  statements(statements: readonly Statement[], scope: Scope): void {
    for (const statement of statements) {
      this.#emit(this.#layout.indent.repeat(scope.level))
      this.#statement(statement, scope)
      this.#emit(this.#layout.newline)
      if (this.#layout.blankLines) this.#emit(this.#layout.newline)
    }
  }

  /** `{ statements }`, closing at the depth of `scope`. */
  #block(body: readonly Statement[], scope: Scope): void {
    if (body.length === 0) return this.#emit('{}')
    this.#emit(`{${this.#layout.newline}`)
    this.statements(body, scope)
    this.#emit(`${this.#layout.indent.repeat(scope.level - 1)}}`)
  }

  #statement(statement: Statement, scope: Scope): void {
    const exported = 'exported' in statement && statement.exported && scope.topLevel ? 'export ' : ''
    switch (statement.form) {
      case 'interface':
      case 'type':
      case 'class':
      case 'namespace': {
        const extent = this.#open(statement.lead, scope.level)
        this.#emit(`${exported}${statement.form} `)
        const name = this.#name(statement.name)
        const within = inside(scope, statement.name)
        if (statement.form === 'interface') {
          this.#emit(' ')
          this.#typeMembers(statement.members, within, true)
        } else if (statement.form === 'type') {
          this.#emit(' = ')
          this.#typeMembers(statement.members, within, true)
          if (statement.semicolon) this.#emit(';')
        } else if (statement.form === 'class') {
          this.#emit(' ')
          this.#classMembers(statement.members, within)
        } else {
          this.#emit(' ')
          this.#block(statement.body, { ...deeper(within), topLevel: true, inFunction: false })
        }
        this.#close(extent)
        this.#record(scope, statement.name, statement.form === 'type' ? 'type-alias' : statement.form, name, extent)
        return
      }
      case 'function': {
        const extent = this.#open(statement.lead, scope.level)
        this.#emit(`${exported}function `)
        const name = this.#name(statement.name)
        const within = inside(scope, statement.name)
        this.#params(statement.params, within)
        this.#emit(' ')
        this.#block(statement.body, functionBody(within))
        this.#close(extent)
        this.#record(scope, statement.name, 'function', name, extent)
        return
      }
      case 'variables': {
        const extent = this.#open(statement.lead, scope.level)
        this.#emit(`${exported}${statement.keyword} `)
        for (const [index, declaration] of statement.declarations.entries()) {
          if (index > 0) this.#emit(', ')
          const name = this.#name(declaration.name)
          this.#emit(' = ')
          this.#value(declaration.value, inside(scope, declaration.name), true)
          this.#record(scope, declaration.name, 'variable', name, extent)
        }
        if (statement.semicolon) this.#emit(';')
        this.#close(extent)
        return
      }
      case 'destructure': {
        const extent = this.#open(statement.lead, scope.level)
        this.#emit('const ')
        this.#pattern(statement.pattern, statement.bindings, scope, 'variable', extent)
        this.#emit(' = ')
        if (statement.source) this.#objectMembers(statement.source, scope, false, false)
        else this.#emit('source')
        if (statement.semicolon) this.#emit(';')
        this.#close(extent)
        return
      }
      case 'for-of': {
        this.#emit('for (const ')
        this.#record(scope, statement.name, 'variable', this.#name(statement.name), 'for-header')
        this.#emit(' of items) ')
        this.#block(statement.body, { ...deeper(scope), topLevel: false })
        return
      }
      case 'try-catch': {
        this.#emit('try {} catch (')
        this.#record(scope, statement.name, 'variable', this.#name(statement.name), 'catch-clause')
        this.#emit(') ')
        this.#block(statement.body, { ...deeper(scope), topLevel: false })
        return
      }
      case 'callback': {
        this.#emit('run(')
        this.#params(statement.params, scope)
        this.#emit(' => ')
        this.#block(statement.body, functionBody(scope))
        this.#emit(')')
        return
      }
      case 'block':
        // A bare `{` on the line after `(…)` reads to TypeScript as an arrow function that lost its `=>`.
        this.#emit('if (ready) ')
        return this.#block(statement.body, { ...deeper(scope), topLevel: false })
      case 'loose-object': {
        this.#emit(scope.inFunction ? 'return ' : 'register(')
        this.#objectMembers(statement.members, scope, false, false)
        if (!scope.inFunction) this.#emit(')')
        return
      }
    }
  }

  /** A binding pattern. Every name in it is shown as whatever holds the pattern. */
  #pattern(pattern: 'object' | 'array', bindings: readonly Binding[], scope: Scope, kind: 'variable' | 'parameter', extent: Extent): void {
    this.#emit(pattern === 'object' ? '{ ' : '[')
    for (const [index, binding] of bindings.entries()) {
      if (index > 0) this.#emit(', ')
      if (pattern === 'object' && binding.property) this.#emit(`${binding.property.written}: `)
      this.#record(scope, binding.name, kind, this.#name(binding.name), extent)
    }
    this.#emit(pattern === 'object' ? ' }' : ']')
  }

  /** `(a, { b }, c: T = value)`. Each parameter is its own construct. */
  #params(params: readonly Param[], scope: Scope): void {
    this.#emit('(')
    for (const [index, param] of params.entries()) {
      if (index > 0) this.#emit(', ')
      const extent = this.#open(noLead, scope.level)
      if (param.form === 'pattern') {
        this.#pattern('object', param.bindings, scope, 'parameter', extent)
        this.#close(extent)
        continue
      }
      const name = this.#name(param.name)
      const within = inside(scope, param.name)
      let typeReference: string | undefined
      if (param.type) {
        this.#emit(': ')
        typeReference = this.#typeShape(param.type, within)
      }
      if (param.default) {
        this.#emit(' = ')
        this.#value(param.default, within, true)
      }
      this.#close(extent)
      this.#record(scope, param.name, 'parameter', name, extent, typeReference === undefined ? {} : { typeReference })
    }
    this.#emit(')')
  }

  /** Writes a type for the declaration at `scope.path`, and returns the type's name when it is a reference. */
  #typeShape(type: TypeShape, scope: Scope): string | undefined {
    switch (type.form) {
      case 'leaf':
        this.#emit(type.text)
        return undefined
      case 'inline': {
        if (type.wrap === 'generic') this.#emit('Readonly<')
        this.#typeMembers(type.members, scope, type.multiline)
        this.#emit({ none: '', array: '[]', generic: '>', union: ' | null' }[type.wrap])
        return undefined
      }
      case 'reference': {
        const name = `Referenced${++this.#references}`
        this.#referenced.push({ name, members: type.members })
        this.#emit(name)
        return name
      }
      case 'function':
        this.#params(type.params, scope)
        this.#emit(' => ')
        this.#returnType(type.returns)
        return undefined
    }
  }

  #returnType(returns: readonly AuthoredName[] | undefined): void {
    this.#emit(returns ? `{ ${returns.map((name) => `${name.written}: string`).join('; ')} }` : 'void')
  }

  /** `{ members }` of an interface, or of a type literal that is the type of the declaration at `scope.path`. */
  #typeMembers(members: readonly TypeMember[], scope: Scope, multiline: boolean): void {
    if (members.length === 0) return this.#emit('{}')
    this.#emit('{')
    for (const [index, member] of members.entries()) {
      if (multiline) this.#newline(scope.level + 1)
      else this.#emit(' ')
      const extent = this.#open(member.lead, scope.level + 1)
      if (member.form === 'property' && member.readonly) this.#emit('readonly ')
      const name = this.#name(member.name)
      const within = deeper(inside(scope, member.name))
      let typeReference: string | undefined
      if (member.form === 'property') {
        this.#emit(member.optional ? '?: ' : ': ')
        typeReference = this.#typeShape(member.type, within)
      } else {
        this.#params(member.params, within)
        this.#emit(': ')
        this.#returnType(member.returns)
      }
      // Members on one line need a separator; the last may go without.
      this.#emit(member.terminator || (multiline || index === members.length - 1 ? '' : ';'))
      this.#close(extent)
      this.#record(scope, member.name, member.form, name, extent, typeReference === undefined ? {} : { typeReference })
    }
    if (multiline) this.#newline(scope.level)
    else this.#emit(' ')
    this.#emit('}')
  }

  #classMembers(members: readonly ClassMember[], scope: Scope): void {
    if (members.length === 0) return this.#emit('{}')
    this.#emit('{')
    for (const member of members) {
      this.#newline(scope.level + 1)
      const extent = this.#open(member.lead, scope.level + 1)
      if (member.form === 'constructor') {
        const keyword: AuthoredName = { text: 'constructor', written: 'constructor' }
        const name = this.#name(keyword)
        const within = deeper(inside(scope, keyword))
        this.#params(member.params, within)
        this.#emit(' ')
        this.#block(member.body, functionBody(within))
        this.#close(extent)
        this.#record(scope, keyword, 'constructor', name, extent)
        continue
      }
      if (member.static) this.#emit('static ')
      if (member.form === 'getter') this.#emit('get ')
      if (member.form === 'setter') this.#emit('set ')
      const name = this.#name(member.name)
      const within = deeper(inside(scope, member.name))
      switch (member.form) {
        case 'property':
          this.#emit(' = ')
          this.#value(member.value, within, true)
          this.#emit(';')
          break
        case 'method':
          this.#params(member.params, within)
          this.#emit(' ')
          this.#block(member.body, functionBody(within))
          break
        case 'getter':
          this.#emit('() { return 1 }')
          break
        case 'setter':
          this.#params([{ form: 'name', name: member.param }], within)
          this.#emit(' {}')
          break
      }
      this.#close(extent)
      this.#record(scope, member.name, member.form, name, extent, { static: member.static })
    }
    this.#newline(scope.level)
    this.#emit('}')
  }

  /**
   * A value written for the declaration at `scope.path`. `owned` says whether a
   * literal here is that declaration's own structure; it stops being so inside
   * any function.
   */
  #value(value: Value, scope: Scope, owned: boolean): void {
    switch (value.form) {
      case 'leaf':
        return this.#emit(value.text)
      case 'object':
        this.#emit({ none: '', call: 'define(', 'as-const': '', array: '[', parenthesized: '(' }[value.wrap])
        this.#objectMembers(value.members, scope, owned, value.multiline)
        this.#emit({ none: '', call: ')', 'as-const': ' as const', array: ']', parenthesized: ')' }[value.wrap])
        return
      case 'arrow':
        this.#params(value.params, scope)
        this.#emit(' => ')
        this.#block(value.body, functionBody(scope))
        return
      case 'arrow-object':
        this.#emit('() => (')
        this.#objectMembers(value.members, scope, false, false)
        this.#emit(')')
        return
      case 'class-expression':
        this.#emit('class ')
        this.#classMembers(value.members, scope)
        return
    }
  }

  #objectMembers(members: readonly ObjectMember[], scope: Scope, owned: boolean, multiline: boolean): void {
    if (members.length === 0) return this.#emit('{}')
    this.#emit('{')
    for (const [index, member] of members.entries()) {
      if (multiline) this.#newline(scope.level + 1)
      else this.#emit(' ')
      const nested = deeper(scope)
      switch (member.form) {
        case 'property': {
          const extent = this.#open(member.lead, scope.level + 1)
          const name = this.#name(member.name)
          this.#emit(': ')
          this.#value(member.value, owned ? inside(nested, member.name) : nested, owned)
          this.#close(extent)
          if (owned) this.#record(scope, member.name, 'property', name, extent)
          break
        }
        case 'method': {
          const extent = this.#open(member.lead, scope.level + 1)
          const name = this.#name(member.name)
          const within = owned ? inside(nested, member.name) : nested
          this.#params(member.params, within)
          this.#emit(' ')
          this.#block(member.body, functionBody(within))
          this.#close(extent)
          if (owned) this.#record(scope, member.name, 'method', name, extent)
          break
        }
        case 'shorthand': {
          const extent = this.#open(noLead, scope.level + 1)
          const name = this.#name(member.name)
          this.#close(extent)
          if (owned) this.#record(scope, member.name, 'property', name, extent)
          break
        }
        case 'computed':
          this.#emit('[key]: ')
          this.#value(member.value, nested, owned)
          break
      }
      if (multiline || index < members.length - 1) this.#emit(',')
    }
    if (multiline) this.#newline(scope.level)
    else this.#emit(' ')
    this.#emit('}')
  }

  /** The interfaces that `reference` types named, written after everything else. */
  referencedInterfaces(): void {
    for (let next = this.#referenced.shift(); next; next = this.#referenced.shift()) {
      const extent = this.#open(noLead, 0)
      this.#emit('interface ')
      const name: AuthoredName = { text: next.name, written: next.name }
      const written = this.#name(name)
      this.#emit(' ')
      this.#typeMembers(next.members, { path: [name], level: 0, topLevel: true, inFunction: false }, true)
      this.#close(extent)
      this.#record({ path: [], level: 0, topLevel: true, inFunction: false }, name, 'interface', written, extent)
      this.#emit(this.#layout.newline)
    }
  }
}

/** Every declaration an index holds, in the same form as the printer's record, for a direct comparison. */
export function indexedTargets(index: DeclarationIndex): AuthoredTarget[] {
  const targets: AuthoredTarget[] = []
  const walk = (scope: DeclarationScope, path: readonly SelectorSegment[]): void => {
    for (const declaration of scope.declarations) {
      const here = [...path, declaration.name]
      targets.push({
        path: here,
        kind: declaration.kind,
        static: declaration.static ?? false,
        name: declaration.nameRange,
        extent: declaration.extent,
        ...(declaration.typeReference === undefined ? {} : { typeReference: declaration.typeReference }),
      })
      walk(declaration, here)
    }
  }
  walk(index, [])
  return targets.sort((a, b) => a.name[0] - b.name[0] || a.path.length - b.path.length)
}

/** The authored declarations that share each path. One is a selection; several are an ambiguity. */
export function targetsByPath(targets: readonly AuthoredTarget[]): { readonly path: readonly SelectorSegment[]; readonly targets: readonly AuthoredTarget[] }[] {
  const groups = new Map<string, { path: readonly SelectorSegment[]; targets: AuthoredTarget[] }>()
  for (const target of targets) {
    const key = JSON.stringify(target.path)
    const group = groups.get(key) ?? { path: target.path, targets: [] }
    group.targets.push(target)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** A position found by counting line breaks in the text, independently of any line table. */
export function positionAt(text: string, offset: number): { offset: number; line: number; character: number } {
  let line = 0
  let lineStart = 0
  for (let at = 0; at < offset; at++) {
    const unit = text[at]
    if (unit === '\r' && text[at + 1] === '\n') continue
    if (unit === '\n' || unit === '\r' || unit === '\u2028' || unit === '\u2029') {
      line++
      lineStart = at + 1
    }
  }
  return { offset, line, character: offset - lineStart }
}

export function rangeAt(text: string, [start, end]: readonly [number, number]): { start: ReturnType<typeof positionAt>; end: ReturnType<typeof positionAt> } {
  return { start: positionAt(text, start), end: positionAt(text, end) }
}
