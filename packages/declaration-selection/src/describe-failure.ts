/**
 * Default wording for a failed selection, for a host that has none of its own.
 * The failure itself is the contract; this text may change between versions.
 */
import type { DeclarationKind, UnsupportedCarrier } from './declaration-index.ts'
import type { Candidate, SelectionFailure, SourcePosition } from './select.ts'
import type { SelectorProblem } from './selector.ts'

const problems: { readonly [Problem in SelectorProblem]: string } = {
  empty: 'it is empty',
  'expected-name': 'a name should start here',
  'expected-quoted-name': 'a "[" must be followed by a double-quoted name',
  'unterminated-quoted-name': 'the quoted name that starts here has no closing quote',
  'invalid-quoted-name': 'the quoted name that starts here is not a JSON string',
  'expected-closing-bracket': 'a quoted name must be followed by "]"',
  'unexpected-character': 'only "." or "[" can follow a name',
}

const kinds: { readonly [Kind in DeclarationKind]: string } = {
  function: 'function',
  class: 'class',
  interface: 'interface',
  'type-alias': 'type alias',
  enum: 'enum',
  'enum-member': 'enum member',
  namespace: 'namespace',
  variable: 'variable',
  parameter: 'parameter',
  property: 'property',
  method: 'method',
  getter: 'getter',
  setter: 'setter',
  constructor: 'constructor',
}

const carriers: { readonly [Carrier in UnsupportedCarrier]: string } = {
  'for-header': 'the header of a for statement',
  'catch-clause': 'a catch clause',
}

/** One or two sentences an author can act on. Lines are counted from one, as editors show them. */
export function describeSelectionFailure(failure: SelectionFailure): string {
  switch (failure.reason) {
    case 'selector-syntax':
      return `The selector ${JSON.stringify(failure.selector)} for ${failure.file} cannot be read at offset ${failure.offset}: ${problems[failure.problem]}. Write a name that is not an identifier in brackets and double quotes, as in testing["quoted-key"].`
    case 'file-syntax':
      return `${failure.file} has a syntax error${failure.errors.length ? ` near ${list(failure.errors.map(line))}` : ''}, so ${failure.selector} cannot be selected until the file parses.`
    case 'missing': {
      const sentences = [`${failure.within ?? failure.file} declares no ${failure.name} (selecting ${failure.selector} in ${failure.file}).`]
      for (const { declaration, typeName } of failure.typeReferences) sentences.push(`The ${describe(declaration)} has the named type ${typeName}; a declaration selector follows what is written inside a declaration and does not follow a type reference.`)
      if (failure.available.length) sentences.push(`Declared there: ${list(failure.available)}.`)
      if (failure.suggestions.length) sentences.push(`Did you mean ${list(failure.suggestions, 'or')}?`)
      if (failure.unselectableNames.length) sentences.push(`Names computed at run time cannot be selected (${list(failure.unselectableNames.map((range) => line(range.start)))}).`)
      return sentences.join(' ')
    }
    case 'ambiguous':
      return `${failure.selector} names ${failure.candidates.length} declarations in ${failure.file}: ${list(failure.candidates.map(describe))}. A selector must name exactly one, and this version has no way to choose among declarations that share a name.`
    case 'unsupported':
      if ('aliases' in failure) {
        const [alias] = failure.aliases
        const origin = alias?.from === undefined ? '' : ` from ${JSON.stringify(alias.from)}`
        const verb = failure.construct === 'import' ? 'imported' : 're-exported'
        return `${failure.selector} cannot be selected in ${failure.file}: ${failure.name} is ${verb}${origin}${alias ? ` at ${line(alias.name.start)}` : ''}. A declaration selector selects what this file declares and does not follow an import or export.`
      }
      return `${failure.selector} is declared in ${carriers[failure.construct]} at ${line(failure.declaration.name.start)} of ${failure.file}. A binding without a statement of its own cannot be selected in this version.`
  }
}

function describe(candidate: Candidate): string {
  const where = candidate.unsupported ? `, in ${carriers[candidate.unsupported]}` : ''
  return `${candidate.static ? 'static ' : ''}${kinds[candidate.kind]} at ${line(candidate.name.start)}${where}`
}

function line(position: SourcePosition): string {
  return `line ${position.line + 1}`
}

function list(items: readonly string[], conjunction = 'and'): string {
  if (items.length <= 2) return items.join(` ${conjunction} `)
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items.at(-1)}`
}
