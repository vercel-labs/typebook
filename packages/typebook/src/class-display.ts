import { getCombinedModifierFlags, getNameOfDeclaration, ModifierFlags, type SourceFile } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import type { ConstructionModel } from './declarations.ts'

/**
 * Project one class hover onto the API a caller or subclass can use.
 * The constructor rows carry the effective signatures, including inherited
 * type arguments that the hover omits. Other members keep the display at
 * this verbosity. Inspect access on each class member so that a field named
 * `private` inside a public options type survives.
 */
export function classDisplay(source: SourceFile, construction: ConstructionModel | undefined): string | undefined {
  const declaration = source.statements.find(is.isClassDeclaration)
  if (!declaration) return undefined
  const { text } = source
  const { members } = declaration
  if (text[members.pos - 1] !== '{') return text // The compact header has no body.

  const body: string[] = []
  const protectedCalls = construction?.access === 'protected' ? construction.constructors.map(({ parameters }) => {
    const args = parameters.map((parameter) => parameter.fragment.text).join(', ')
    return `\n    protected constructor(${args});`
  }).join('') : ''
  let sawConstructor = false
  for (const member of members) {
    const flags = getCombinedModifierFlags(member)
    if (is.isConstructorDeclaration(member)) {
      if (protectedCalls) {
        if (!sawConstructor) body.push(protectedCalls)
      } else if (flags & ModifierFlags.Private) {
        // Preserve the construction restriction without its implementation parameters.
        if (!sawConstructor) body.push('\n    private constructor();')
      } else {
        body.push(text.slice(member.pos, member.end))
      }
      sawConstructor = true
      continue
    }
    const name = getNameOfDeclaration(member)
    if (flags & ModifierFlags.Private || (name && is.isPrivateIdentifier(name))) continue
    body.push(text.slice(member.pos, member.end))
  }
  if (!sawConstructor && protectedCalls) body.unshift(protectedCalls)
  if (!body.length && members.length) {
    // Removing private state alone offers no reading level beyond the header.
    return text.slice(0, members.pos - 1).trimEnd() + text.slice(declaration.end)
  }
  return text.slice(0, members.pos) + body.join('') + text.slice(members.end)
}
