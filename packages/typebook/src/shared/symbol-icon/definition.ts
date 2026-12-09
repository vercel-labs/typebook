import { artwork } from './artwork.ts'

export type SymbolIconKind =
  | 'module'
  | 'namespace'
  | 'class'
  | 'interface'
  | 'type-alias'
  | 'enum'
  | 'enum-member'
  | 'function'
  | 'method'
  | 'constructor'
  | 'property'
  | 'field'
  | 'accessor'
  | 'getter'
  | 'setter'
  | 'variable'
  | 'constant'
  | 'parameter'
  | 'type-parameter'
  | 'call-signature'
  | 'construct-signature'
  | 'index-signature'
  | 'type-literal'

export type SymbolIconModifier =
  | 'readonly'
  | 'static'
  | 'private-name'
  | 'export'

export interface SymbolIconDescription {
  readonly kind: SymbolIconKind
  readonly modifiers: readonly SymbolIconModifier[]
}

export const symbolGlyphs = {
  module: 'module',
  namespace: 'namespace',
  class: 'class',
  interface: 'interface',
  'type-alias': 'type-alias',
  enum: 'enum',
  'enum-member': 'enum-member',
  function: 'function',
  method: 'method',
  constructor: 'constructor',
  property: 'property',
  field: 'field',
  accessor: 'accessor',
  getter: 'getter',
  setter: 'setter',
  variable: 'variable',
  constant: 'variable',
  parameter: 'parameter',
  'type-parameter': 'type-parameter',
  'call-signature': 'function',
  'construct-signature': 'constructor',
  'index-signature': 'index-signature',
  'type-literal': 'type-literal',
} as const satisfies Record<SymbolIconKind, keyof typeof artwork>

const classMembers: readonly SymbolIconKind[] = [
  'field',
  'method',
  'accessor',
  'getter',
  'setter',
]

const modifierKinds: Record<SymbolIconModifier, readonly SymbolIconKind[]> = {
  readonly: ['property', 'field', 'variable', 'constant', 'index-signature'],
  static: classMembers,
  'private-name': classMembers,
  export: [
    'module',
    'namespace',
    'class',
    'interface',
    'type-alias',
    'enum',
    'function',
    'variable',
    'constant',
  ],
}

export interface SymbolIconComposition {
  readonly glyph: keyof typeof artwork
  readonly readonly: boolean
  readonly static: boolean
  readonly privateName: boolean
  readonly exported: boolean
}

export function symbolIconComposition(
  description: SymbolIconDescription,
): SymbolIconComposition {
  if (!Object.hasOwn(symbolGlyphs, description.kind))
    throw new Error(`Unknown symbol icon kind: ${description.kind}`)
  for (const modifier of description.modifiers) {
    if (!Object.hasOwn(modifierKinds, modifier))
      throw new Error(`Unknown symbol icon modifier: ${modifier}`)
    if (!modifierKinds[modifier].includes(description.kind))
      throw new Error(`${modifier} does not apply to ${description.kind}`)
  }
  const modifiers = new Set(description.modifiers)
  let glyph: keyof typeof artwork = symbolGlyphs[description.kind]
  let privateName = modifiers.has('private-name')
  if (description.kind === 'field' && privateName) {
    glyph = 'private-field'
    privateName = false
  }
  return {
    glyph,
    readonly: description.kind === 'constant' || modifiers.has('readonly'),
    static: modifiers.has('static'),
    privateName,
    exported: modifiers.has('export'),
  }
}

const kindHelp = {
  module: [
    'Module',
    'A file or package that makes declarations available through imports.',
  ],
  namespace: ['Namespace', 'A named group of related declarations.'],
  class: ['Class', 'Defines the fields and behavior of its instances.'],
  interface: ['Interface', 'Describes the members a value must provide.'],
  'type-alias': ['Type alias', 'A name for a type.'],
  enum: ['Enum', 'A named set of related values.'],
  'enum-member': ['Enum member', 'One value in an enum.'],
  function: ['Function', 'A callable value with parameters and a result.'],
  method: [
    'Method',
    'A function declared as a member of a class or object type.',
  ],
  constructor: [
    'Constructor',
    'Initializes an instance when the class is called with new.',
  ],
  property: ['Property', 'A named member of an object type.'],
  field: ['Field', 'Stores a value on a class or instance.'],
  accessor: [
    'Accessor',
    'A property with a getter for reading and a setter for assignment.',
  ],
  getter: ['Getter', 'Runs code when the property is read.'],
  setter: ['Setter', 'Runs code when a value is assigned to the property.'],
  variable: ['Variable', 'A named binding to a value.'],
  constant: ['Constant', 'A binding with restricted assignment.'],
  parameter: ['Parameter', 'An input supplied when a function is called.'],
  'type-parameter': [
    'Type parameter',
    'A placeholder for a type supplied to a generic declaration.',
  ],
  'call-signature': [
    'Call signature',
    'Describes the arguments and result of calling a value.',
  ],
  'construct-signature': [
    'Construct signature',
    'Describes the arguments and result of using new with a value.',
  ],
  'index-signature': [
    'Index signature',
    'Describes the values available through keys of a particular type.',
  ],
  'type-literal': [
    'Type literal',
    'An object type written directly as a set of members.',
  ],
} as const satisfies Record<SymbolIconKind, readonly [string, string]>

export interface SymbolIconHelpPart {
  readonly mark: SymbolIconModifier
  readonly label: string
  readonly description: string
}

export interface SymbolIconHelp {
  readonly title: string
  readonly name: string
  readonly meaning: string
  readonly description: string
  readonly parts: readonly SymbolIconHelpPart[]
}

/** The same semantic facts supply the visual legend and accessible description. */
export function symbolIconHelp(symbol: SymbolIconDescription): SymbolIconHelp {
  const composition = symbolIconComposition(symbol)
  const [name, meaning] = kindHelp[symbol.kind]
  const parts: SymbolIconHelpPart[] = []
  if (composition.static)
    parts.push({
      mark: 'static',
      label: 'Static',
      description: 'Belongs to the class, not an instance.',
    })
  if (composition.readonly) {
    let description = 'Cannot be reassigned through this type.'
    if (symbol.kind === 'constant' || symbol.kind === 'variable')
      description = 'The binding cannot be reassigned.'
    parts.push({ mark: 'readonly', label: 'Readonly', description })
  }
  if (symbol.modifiers.includes('private-name'))
    parts.push({
      mark: 'private-name',
      label: 'Private',
      description: 'Accessible only within this class.',
    })
  if (composition.exported)
    parts.push({
      mark: 'export',
      label: 'Export',
      description: 'Exposes a declaration from elsewhere.',
    })
  const qualifiers = parts
    .filter((part) => symbol.kind !== 'constant' || part.mark !== 'readonly')
    .map((part) => part.label.toLowerCase())
  return {
    title: [name, ...qualifiers].join(' · '),
    name,
    meaning,
    description: [meaning, ...parts.map((part) => part.description)].join(' '),
    parts,
  }
}

export function symbolIconLabel(symbol: SymbolIconDescription): string {
  return symbolIconHelp(symbol).title
}
