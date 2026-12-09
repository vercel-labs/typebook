import { getJSDocCommentsAndTags, getNameOfDeclaration, type Declaration, type JSDoc, type Node, type SourceFile } from 'typescript/ast'
import * as is from 'typescript/ast/is'
import { authoredCommentText } from './jsdoc-links.ts'
import { exportedBindings, moduleDeclarations, type DeclarationIdentity } from './module-bindings.ts'

/**
 * Symbol-backed orientation maps. Three owners each say what only they know,
 * and a map is joined from them, never kept as a second list:
 *
 * - a declaration's JSDoc says which role it plays in a pattern
 *   (`@orientation instructions.binding`), and its first paragraph explains it;
 * - the site configuration names each pattern's roles in order;
 * - a chapter opts in where it explains a name (`:orientation[name]`), and
 *   chooses a declaration only for a role that several declare.
 *
 * The join is by declaration, not by spelling. A chapter's name is followed
 * through its own import and the module's exports to the declaration that owns
 * the role (`site.ts`), so an alias changes the name a chapter shows and never
 * the declaration or its prose.
 */

/** A pattern as the site configuration names it: its title and ordered roles. */
export interface OrientationPattern {
  readonly title: string
  readonly roles: readonly { readonly id: string; readonly label: string; readonly question: string }[]
}

/**
 * What one top-level declaration says about its place in patterns, read from
 * its own JSDoc. It holds nothing of the tree it was read from, and describes
 * the declaration as written, including what a map will refuse.
 */
export interface OrientationDeclaration {
  /** The name it binds at the top level of its file (`moduleBinding`). */
  readonly name: string
  /** Whether its own module exports it, under any name. */
  readonly exported: boolean
  /** The line its name is written on, for its place in Files. */
  readonly line: number
  /** Each distinct `pattern.role` it declares. An overloaded function's comments are read together. */
  readonly roles: readonly { readonly pattern: string; readonly role: string }[]
  /** The first paragraph of each comment that declares a role, as authored Markdown: one summary when they agree. */
  readonly summaries: readonly string[]
  /** `@orientation` tags that name no `pattern.role`, as written. */
  readonly unreadable: readonly string[]
}

/** A declaration that declares a role, with the published file it is written in. */
export interface OrientationMember extends OrientationDeclaration {
  readonly file: string
}

/** The declaration's own JSDoc, when it declares a role. */
export function orientationComment(node: Node): JSDoc | undefined {
  const comment = getJSDocCommentsAndTags(node).findLast(is.isJSDoc)
  return comment?.tags?.some((tag) => tag.tagName.text === 'orientation') ? comment : undefined
}

/**
 * The top-level declarations of a file that declare roles. A declaration is
 * found by its syntax, wherever its comment ends and however its module exports
 * it. Nothing is refused here: what makes a declaration unusable in a map is
 * recorded, and reported by the map that would use it (`memberProblem`).
 */
export function orientationDeclarations(source: SourceFile): readonly OrientationDeclaration[] {
  const exported = exportedBindings(source)
  const found = new Map<string, { readonly line: number; readonly roles: Map<string, { pattern: string; role: string }>; readonly summaries: Set<string>; readonly unreadable: string[] }>()
  for (const { name, node } of moduleDeclarations(source)) {
    const comment = orientationComment(node)
    if (!comment) continue
    let declared = found.get(name)
    if (!declared) {
      const site = getNameOfDeclaration(node as Declaration) ?? node
      declared = { line: source.getLineAndCharacterOfPosition(site.getStart(source)).line + 1, roles: new Map(), summaries: new Set(), unreadable: [] }
      found.set(name, declared)
    }
    declared.summaries.add(authoredCommentText(comment.comment).trim().split(/\n\s*\n/)[0]!.trim())
    for (const tag of comment.tags ?? []) {
      if (tag.tagName.text !== 'orientation') continue
      const written = authoredCommentText(tag.comment).trim()
      const [, pattern, role] = /^([\w-]+)\.([\w-]+)$/.exec(written) ?? []
      if (pattern && role) declared.roles.set(written, { pattern, role })
      else declared.unreadable.push(written)
    }
  }
  return [...found].map(([name, { line, roles, summaries, unreadable }]) => ({
    name,
    exported: exported.has(name),
    line,
    roles: [...roles.values()],
    summaries: [...summaries],
    unreadable,
  }))
}

/** A map as one chapter shows it: each role filled by one member. */
export interface OrientationMap {
  readonly id: string
  readonly title: string
  readonly roles: readonly {
    readonly id: string
    readonly label: string
    readonly question: string
    readonly member: OrientationMember
  }[]
}

/** A chapter's choice for a role, as it wrote it and as its import resolved. */
export interface RoleChoice {
  readonly written: string
  readonly member: OrientationMember
}

const described = (member: OrientationMember): string => `${member.name} (${member.file})`
/** What is wrong with a declaration whose tag cannot be read. One readable tag beside it does not make the declaration's metadata sound. */
const unreadableTags = (member: OrientationMember): string => `${described(member)} has an @orientation tag that names no pattern.role: ${member.unreadable.join(', ')}`
const rolesIn = (member: OrientationDeclaration, pattern: string): readonly string[] => member.roles.flatMap((role) => (role.pattern === pattern ? [role.role] : []))
const sameDeclaration = (a: DeclarationIdentity, b: DeclarationIdentity): boolean => a.file === b.file && a.name === b.name

/** Why `member` cannot stand in the map of `id`, or undefined when it can. A declaration from the inventory must also be exported. */
function memberProblem(member: OrientationMember, id: string, pattern: OrientationPattern, candidate: boolean): string | undefined {
  if (member.unreadable.length) return unreadableTags(member)
  const roles = rolesIn(member, id)
  if (roles.length > 1) return `${described(member)} declares two ${id} roles, ${roles.join(' and ')}`
  if (roles[0] !== undefined && !pattern.roles.some((role) => role.id === roles[0]))
    return `${described(member)} declares ${id}.${roles[0]}, which is not a role of ${id}: ${pattern.roles.map((role) => role.id).join(', ')}`
  if (candidate && !member.exported) return `${described(member)} declares ${id}.${roles[0]} but its module does not export it`
  if (member.summaries.every((summary) => !summary)) return `${described(member)} declares an orientation role without a JSDoc summary`
  if (member.summaries.length > 1) return `${described(member)} declares its role in comments with different summaries; declare it in one`
  return undefined
}

/**
 * The map of `pattern` for a chapter: each role's one candidate among the
 * inventory's `members`, or the declaration the chapter chose for it
 * (`orientations: { pattern: { role: name } }` in its frontmatter), which must
 * declare that role; `choices` is keyed by role. Every declaration that declares a role of the pattern is
 * checked, so a map never rests on metadata that contradicts itself. Nothing is
 * chosen by order or by name: a role with no candidate, or several and no
 * choice, is an authoring error.
 */
export function resolveMap(
  id: string,
  pattern: OrientationPattern | undefined,
  members: readonly OrientationMember[],
  choices: ReadonlyMap<string, RoleChoice>,
): OrientationMap {
  if (!pattern) throw new Error(`Unknown orientation pattern: ${id}`)
  const unknown = [...choices.keys()].find((role) => !pattern.roles.some((candidate) => candidate.id === role))
  if (unknown !== undefined) throw new Error(`orientations.${id}.${unknown} names no role of ${id}: ${pattern.roles.map((role) => role.id).join(', ')}`)
  for (const [role, choice] of choices) {
    const declared = rolesIn(choice.member, id)
    if (!declared.includes(role))
      throw new Error(
        `orientations.${id}.${role} chooses ${choice.written}, which is ${described(choice.member)}; it declares ${declared.length ? declared.map((other) => `${id}.${other}`).join(' and ') : `no ${id} role`}`,
      )
  }
  const declaring = members.filter((member) => rolesIn(member, id).length > 0)
  const problem = [
    ...declaring.map((member) => memberProblem(member, id, pattern, true)),
    ...[...choices.values()].map((choice) => memberProblem(choice.member, id, pattern, false)),
  ].find((found) => found !== undefined)
  if (problem) throw new Error(problem)
  return {
    id,
    title: pattern.title,
    roles: pattern.roles.map((role) => {
      const choice = choices.get(role.id)
      if (choice) return { ...role, member: choice.member }
      const candidates = declaring.filter((member) => rolesIn(member, id).includes(role.id))
      if (candidates.length === 1) return { ...role, member: candidates[0]! }
      if (candidates.length) throw new Error(`Several declarations are ${id}.${role.id}: ${candidates.map(described).join(', ')}; choose one under orientations.${id}.${role.id}`)
      // A tag that names no pattern.role belongs to no pattern; it is the likeliest reason a role has no declaration.
      throw new Error([`No declaration is ${id}.${role.id}`, ...members.filter((member) => member.unreadable.length).map(unreadableTags)].join('; '))
    }),
  }
}

/**
 * The pattern and role a marker on `member` shows. A marker shows one place, so
 * its declaration declares exactly one role, in one pattern.
 */
export function memberPlace(member: OrientationMember): { readonly pattern: string; readonly role: string } {
  if (member.unreadable.length) throw new Error(unreadableTags(member))
  const [place, ...others] = member.roles
  if (!place) throw new Error(`${described(member)} declares no @orientation role`)
  if (others.some((other) => other.pattern !== place.pattern))
    throw new Error(`${described(member)} takes part in several patterns: ${[...new Set(member.roles.map((role) => role.pattern))].join(', ')}`)
  if (others.length) throw new Error(`${described(member)} declares two ${place.pattern} roles, ${member.roles.map((role) => role.role).join(' and ')}`)
  return place
}

/**
 * Requires that the map shows `member` in `role`: a marker says its declaration
 * plays that role in this chapter, so the chapter's one map of the pattern must
 * agree, by a unique candidate or by the chapter's choice.
 */
export function requireShown(map: OrientationMap, written: string, member: OrientationMember, role: string): void {
  const shown = map.roles.find((candidate) => candidate.id === role)
  if (!shown) throw new Error(`${described(member)} declares ${map.id}.${role}, which is not a role of ${map.id}: ${map.roles.map((candidate) => candidate.id).join(', ')}`)
  if (!sameDeclaration(shown.member, member))
    throw new Error(
      `:orientation[${written}] is ${described(member)}, but this chapter's ${map.id} map shows ${described(shown.member)} as ${map.id}.${role}; choose one under orientations.${map.id}.${role}`,
    )
}

/**
 * A chapter's `orientations` frontmatter: for each pattern, the name the
 * chapter imports for a role. Anything else is refused, so a mistyped choice is
 * never read as no choice.
 */
export function roleChoices(frontmatter: unknown): Readonly<Record<string, Readonly<Record<string, string>>>> {
  if (frontmatter === undefined || frontmatter === null) return {}
  const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!isRecord(frontmatter) || !Object.values(frontmatter).every((roles) => isRecord(roles) && Object.values(roles).every((name) => typeof name === 'string')))
    throw new Error('orientations maps each pattern to its roles, and each role to a name the chapter imports')
  return frontmatter as Readonly<Record<string, Readonly<Record<string, string>>>>
}
