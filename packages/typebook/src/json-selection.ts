/**
 * `pick=` on a JSON file: the selected fields, formatted, with a note of how many
 * fields were left out wherever they were left out. The selection is valid JSON;
 * the notes are for the reader and are kept apart from it.
 */
export interface JsonSelection {
  /** The selected fields as formatted JSON, one entry per line. */
  readonly lines: readonly string[]
  /** Fields left out, each run where it was in the file. */
  readonly omissions: readonly JsonOmission[]
}

export interface JsonOmission {
  /** The line of `lines` the run precedes. */
  readonly before: number
  /** Columns of indentation of the fields it stands for. */
  readonly indent: number
  readonly count: number
}

/**
 * A JSON value as written: an object keeps its fields in file order as entries,
 * so a field named `__proto__` or `1` is a field like any other, and a number or
 * string keeps its spelling.
 */
type Json =
  | { readonly kind: 'object'; readonly entries: readonly (readonly [string, Json])[] }
  | { readonly kind: 'array'; readonly items: readonly Json[] }
  | { readonly kind: 'scalar'; readonly text: string }

/** The fields selected within an object: a whole field, or some of the fields inside it. */
type Selected = Map<string, 'whole' | Selected>

/**
 * `selection` is comma-separated paths. A `.` separates a path's field names and
 * `\` makes the next character literal, so `exports.\.` names the `.` field of
 * `exports`. Paths descend through objects only; a selected field is shown whole.
 */
export function selectJson(text: string, selection: string, file: string): JsonSelection {
  try {
    JSON.parse(text)
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const root = read(text)
  if (root.kind !== 'object') throw new Error(`${file}: pick= selects the fields of an object`)
  const selected: Selected = new Map()
  for (const path of paths(selection, file)) select(selected, path, root, file)
  const lines: string[] = []
  const omissions: JsonOmission[] = []
  print(root, selected, 0, '', lines, omissions)
  return { lines, omissions }
}

function paths(selection: string, file: string): readonly (readonly string[])[] {
  const all: string[][] = [[]]
  let name = ''
  const endName = () => {
    if (!name) throw new Error(`${file}: pick=${selection} has an empty field name`)
    all.at(-1)!.push(name)
    name = ''
  }
  for (let index = 0; index < selection.length; index++) {
    const character = selection[index]!
    if (character === '\\' && index + 1 < selection.length) name += selection[++index]
    else if (character === '.') endName()
    else if (character === ',') {
      endName()
      all.push([])
    } else name += character
  }
  endName()
  return all
}

const shown = (path: readonly string[]) => path.map((name) => name.replace(/[\\.,]/g, '\\$&')).join('.')

function select(selected: Selected, path: readonly string[], root: Json & { kind: 'object' }, file: string): void {
  let within = selected
  let value: Json = root
  for (const [depth, name] of path.entries()) {
    const here = path.slice(0, depth)
    const place = here.length ? shown(here) : 'the file'
    if (value.kind !== 'object') throw new Error(`${file}: pick=${shown(path)}: ${place} is not an object, so it has no field ${name}`)
    const fields: readonly (readonly [string, Json])[] = value.entries
    const field = fields.findLast(([key]) => key === name)
    if (!field) {
      // A dot always separates; the field the author may have meant is named with `\.`.
      const dotted = path.slice(depth).join('.')
      const literal = depth < path.length - 1 && fields.some(([key]) => key === dotted)
      const hint = literal
        ? `write ${shown([...here, dotted])} for the field named ${JSON.stringify(dotted)}`
        : `it has ${fields.map(([key]) => key).join(', ') || 'no fields'}`
      throw new Error(`${file}: pick=${shown(path)}: ${place} has no field ${name}; ${hint}`)
    }
    const last = depth === path.length - 1
    const existing = within.get(name)
    if (existing === 'whole')
      throw new Error(`${file}: pick=${shown(path)} is ${last ? 'selected twice' : `already included by ${shown([...here, name])}`}`)
    if (last) {
      if (existing) throw new Error(`${file}: pick=${shown(path)} includes fields that are also selected inside it`)
      within.set(name, 'whole')
      return
    }
    const inner: Selected = existing ?? new Map()
    within.set(name, inner)
    within = inner
    value = field[1]
  }
}

/** Prints `value`, or the `selected` fields of it, from `first` (what precedes it on its line). */
function print(value: Json, selected: Selected | 'whole', depth: number, first: string, lines: string[], omissions: JsonOmission[]): void {
  const pad = '  '.repeat(depth)
  if (value.kind === 'scalar') return void lines.push(first + value.text)
  const [open, close] = value.kind === 'object' ? '{}' : '[]'
  const members: readonly (readonly [string | undefined, Json])[] =
    value.kind === 'object' ? value.entries : value.items.map((item) => [undefined, item] as const)
  if (!members.length) return void lines.push(first + open + close)
  lines.push(first + open)
  const kept = members.filter(([key]) => selected === 'whole' || (key !== undefined && selected.has(key)))
  let omitted = 0
  const note = () => {
    if (omitted) omissions.push({ before: lines.length, indent: (depth + 1) * 2, count: omitted })
    omitted = 0
  }
  for (const member of members) {
    if (!kept.includes(member)) {
      omitted++
      continue
    }
    note()
    const [key, inner] = member
    const label = key === undefined ? '' : `${JSON.stringify(key)}: `
    print(inner, selected === 'whole' ? 'whole' : selected.get(key!)!, depth + 1, `${pad}  ${label}`, lines, omissions)
    if (member !== kept.at(-1)) lines[lines.length - 1] += ','
  }
  note()
  lines.push(pad + close)
}

/** Reads JSON already known to be valid, keeping each object's fields in file order. */
function read(text: string): Json {
  let at = 0
  const space = () => {
    while (/\s/.test(text[at] ?? '')) at++
  }
  const string = (): string => {
    const start = at++
    while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1
    return text.slice(start, ++at)
  }
  const value = (): Json => {
    space()
    if (text[at] === '"') return { kind: 'scalar', text: string() }
    if (text[at] === '{' || text[at] === '[') {
      const object = text[at++] === '{'
      const entries: [string, Json][] = []
      const items: Json[] = []
      for (space(); text[at] !== (object ? '}' : ']'); space()) {
        if (text[at] === ',') at++
        else if (object) {
          const key = JSON.parse(string()) as string
          space()
          at++
          entries.push([key, value()])
        } else items.push(value())
      }
      at++
      return object ? { kind: 'object', entries } : { kind: 'array', items }
    }
    const start = at
    while (at < text.length && !/[\s,}\]]/.test(text[at]!)) at++
    return { kind: 'scalar', text: text.slice(start, at) }
  }
  return value()
}
