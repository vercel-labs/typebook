# Declaration selection

Select a declaration in a TypeScript file by the names it was written inside:
`introduce`, `Author.profile`, `introduce.name`, `testing.prepare`. A selection
is three exact source ranges: the name, the whole construct, and the construct
with its documentation comment.

This package is provisional and private. It implements a first, bounded version
of [the specification](SPEC.md); [the implementation notes](IMPLEMENTATION-NOTES.md)
say what was built, what was left out on purpose, and what building it raised.
An experimental reader adapter uses it in the Messages authoring guide for source
links, excerpts, highlights, and callouts. The package and adapter are still
awaiting the implementation-quality review before landing.

## Use it

The caller parses the file and owns the syntax tree. This package reads the
tree once, copies out what it needs, and returns plain data.

```ts
import { describeSelectionFailure, indexDeclarations, selectDeclaration } from '@typebook/declaration-selection'
import { API } from 'typescript/async'

const text = `/** The person who wrote a message. */
export interface Author {
  readonly name: string
  readonly profile: { readonly handle: string }
}
`

// The host starts the compiler process, and closes it.
const api = new API()
try {
  // The host holds the lease on the parsed file, and releases it.
  const lease = await api.createSourceFile('/project/src/index.ts', text)
  let index
  try {
    index = indexDeclarations(lease.sourceFile, { file: 'src/index.ts' })
  } finally {
    await lease.dispose()
  }

  // The index is plain data. It outlives the tree, and answers any number of selectors.
  const selection = selectDeclaration(index, 'Author.profile')
  if (selection.ok) {
    console.log(`link: ${selection.file}#L${selection.name.start.line + 1}`)
    console.log(`excerpt: ${text.slice(selection.excerpt.start.offset, selection.excerpt.end.offset)}`)
  }

  const missing = selectDeclaration(index, 'Author.handle')
  if (!missing.ok) console.log(describeSelectionFailure(missing))
} finally {
  await api.close()
}
```

It prints:

```text
link: src/index.ts#L4
excerpt: readonly profile: { readonly handle: string }
Author declares no handle (selecting Author.handle in src/index.ts). Declared there: name and profile. Did you mean Author.profile.handle?
```

`pnpm test:packed` runs this example against the packed archive in a clean
directory, so it stays true.

## What a selection is

`selectDeclaration` returns a `Selection` or a `SelectionFailure`.

| Range | Covers | Used for |
| --- | --- | --- |
| `name` | The written name token | Where a link lands |
| `declaration` | The complete construct, from its first modifier or decorator | A highlight or callout |
| `excerpt` | `declaration`, and the documentation comment directly above it | What an excerpt shows |

Every position is a UTF-16 offset in the text that was parsed, with its
zero-based line and column. The ranges are exact; a host that shows whole lines
widens them itself.

A failure has a `reason` and details about where selection stopped:

| `reason` | Meaning |
| --- | --- |
| `selector-syntax` | The selector's text cannot be read. |
| `file-syntax` | The file has a syntax error, so nothing in it is selected. |
| `missing` | No declaration has that name there. Lists available names and, for a plain type reference, identifies the type it would have had to follow. |
| `ambiguous` | Several declarations share the path. Lists each with its kind and position. |
| `unsupported` | The name is an import or export, or a binding with no statement of its own, such as a `for` header. |

`describeSelectionFailure` gives default wording for each.

## What the host owns

The package starts no process, reads no file, and keeps nothing between calls.
The host decides:

- **Parsing.** Which TypeScript client, which file name and options, and when each lease is released.
- **Which files may be read.** A selector is not a way around publication policy.
- **Revisions.** An index does not know which state of the file it describes. A host that slices text with a selection's ranges must take both from the same state. [The reader's qualification fixture](../typebook/test/declaration-selection-host.ts) shows one way, with `AnswerCache`.
- **Caching and eviction.** An index survives `JSON.stringify`, so it can be fingerprinted and stored.

The package and the host must use the same TypeScript build: `typescript` is a
peer dependency pinned to the version this was tested with.

## Work on it

From the workspace root, with Node 24:

```sh
pnpm --filter @typebook/declaration-selection type-check
pnpm --filter @typebook/declaration-selection test
pnpm --filter @typebook/declaration-selection test:packed
pnpm --filter typebook-docs exec node --test test/declaration-selection-host.test.ts
```

Property tests exercise generated files. `test/support/authored.ts`
prints small TypeScript modules from a model and records where it wrote each
declaration; the tests compare the package's answers with that record. A
failing property prints its shrunk counterexample, the generated source, and
the command that replays it:

```sh
DECLARATION_SELECTION_SEED=… DECLARATION_SELECTION_PATH=… node --test --test-name-pattern='…' test/<file>.test.ts
```

`DECLARATION_SELECTION_RUNS=1000` tries more inputs per property.
