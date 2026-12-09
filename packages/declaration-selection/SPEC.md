# Select authored code by name

Provisional. This is a Stage 0 proposal, kept beside its first implementation
so the two can be compared. The package implements the sections marked
**Implemented**, including the authored-guide integration described below.
[The implementation notes](IMPLEMENTATION-NOTES.md) record where
building it refined this text.

Authors should be able to show a function, one of its local declarations, or a
property in an example without adding region comments solely to identify it.
The same selection should work for a source link, an excerpt, a highlighted
part of an excerpt, and a numbered explanation.

This proposal starts with source the author has named. TypeScript's public
syntax tree tells us which declarations were written there and where they begin
and end. Type inspection remains a separate question, answered in the original
project's context.

## Start with the guide we're writing

These are proposed spellings for a guide:

```md
<<< examples/messages/src/index.ts#declaration=introduce

<<< examples/messages/src/index.ts#declaration=Author.profile

<<< examples/messages/src/index.ts#declaration=introduce.name

<<< examples/testing-plugin/plugin.ts#declaration=testing.prepare
```

The first shows the `introduce` function. The second shows the authored
`profile` property. The third finds the local `name` declaration inside
`introduce`. The fourth finds the `prepare` property written inside the
declaration of `testing`:

```ts
const testing = defineInstruction({
  prepare: ({ text }, input) => {
    // ...
  },
})
```

That last example explains why the prefix matters. The value returned by
`defineInstruction` can have a different shape from its argument. After
`declaration=`, every dot means authored containment, including a named
property in a call argument. It does not ask for a property of the returned
value.

Regions remain useful when the author wants to show several statements
together, or highlight a passage whose boundaries are part of the explanation.

### The agreed boundary: follow authored structure

**Implemented.** The core syntax follows the authoring format. For an inline
type, `Author.profile.handle` follows the fields written there:

```ts
interface Author {
  profile: { handle: string }
}
```

If `profile` instead has type `Profile`, the path does not follow that
reference to find `handle`, even when `Profile` is declared in the same file. A
future explicit operator could request type traversal; its spelling is
undecided, and it would have a semantic-resolution contract and dependencies
distinct from syntax-only selection.

Type traversal is never inferred from an unresolved path. The failure reports
the declaration whose type is a reference, and the name of that type, so the
author can choose another source declaration.

### Ambiguity is an author-visible result

**Implemented.** A selector must identify exactly one authored target. Nothing
is chosen by source order. A second matching local, a static and an instance
member with one name, a getter and its setter, a value and a type with one
name, and overloads are each ambiguous, whether or not the declarations are
adjacent. The failure lists every candidate with its kind and position. Line
numbers help the author locate candidates; they do not become selection syntax.

This also applies after edits. A previously unique selector can become
ambiguous, and a remembered success must not conceal that change.

No grouping is proposed for the first version. Overloads and accessor pairs are
good candidates for a later explicit group request. Adjacency alone does not
make a family.

## The selector grammar

**Implemented.**

```ebnf
Selector  = Root, { Member } ;
Root      = IdentifierName | PrivateIdentifier | "[", JsonString, "]" ;
Member    = ".", IdentifierName
          | ".", PrivateIdentifier
          | "[", JsonString, "]" ;
```

`IdentifierName` and `PrivateIdentifier` use TypeScript's lexical rules,
including Unicode names. Keywords used as property names are accepted.
`JsonString` is a double-quoted JSON string, decoded once. Nothing between
brackets is evaluated.

A name is matched, case-sensitively, by its decoded text **and by whether it is
private**. `Counter.#count` selects a private field; `Counter["#count"]` selects
an ordinary quoted property. They can coexist:

```ts
class Counter {
  #count = 1
  '#count' = 2
}
```

| Selector | Meaning |
| --- | --- |
| `Author.profile.handle` | Follow those authored names. |
| `testing["quoted-key"]` | The ordinary quoted property `'quoted-key'`. |
| `testing["a.b"]` | One property whose name contains a dot. |
| `testing["42"]` | The numeric property named `42`. |
| `Counter.#count` | The authored private field. |

Every selector has one canonical spelling: a name TypeScript reads as an
identifier follows a dot, and any other ordinary name is quoted.

There are no ordinals, kind qualifiers or queries. Adding "the second one"
would reintroduce the maintenance problem this feature is meant to solve.

## Which constructs introduce names

**Implemented.** The mapping to public syntax-tree interfaces is explicit.
Declarations are not inferred by asking TypeScript for a node's name: that
helper also answers for expressions, such as the arrow function assigned to a
property.

| Authored construct | Public interface | Selection |
| --- | --- | --- |
| Function, class, interface, type alias, enum, namespace | `FunctionDeclaration`, `ClassDeclaration`, `InterfaceDeclaration`, `TypeAliasDeclaration`, `EnumDeclaration`, `ModuleDeclaration` | The written declaration. |
| Variable or parameter | `VariableDeclaration`, `ParameterDeclaration` | Its written binding. |
| Destructured binding | `BindingElement` | The local binding name, such as `since` in `{ joined: since }`. |
| Field, method or accessor | `PropertyDeclaration`, `PropertySignatureDeclaration`, `MethodDeclaration`, `MethodSignatureDeclaration`, `GetAccessorDeclaration`, `SetAccessorDeclaration` | The written member, with its modifiers. |
| Enum member | `EnumMember` | The written member. |
| Object literal property | `PropertyAssignment`, `ShorthandPropertyAssignment`, and method and accessor nodes | The property, when its literal is owned (below). |
| Constructor | `ConstructorDeclaration` | The `constructor` keyword and declaration. |

Outside the first version, by choice: type parameters, computed property
names, call and index signatures, and import and export aliases. A selector
that names an import or export fails with where that alias is written and what
module it names; the selector does not follow it.

## Authored containment

**Implemented.** The first name is looked for among the declarations in the
file. Each later name is looked for among the declarations written inside what
the previous name reached. Anonymous blocks, call arguments, arrow functions,
and function and class expressions add no step. Consequently:

- `introduce.name` reaches a local in the function body.
- `testing.prepare` reaches the property in the object argument assigned to `testing`.
- `testing.prepare.name` reaches a local in that callback.
- `Author.profile.handle` reaches an inline type member, and stops if `profile` names another type.

Object literals and type literals need an ownership rule. A literal belongs to
a variable, parameter, property or type alias when that declaration's
initializer or type contains the literal without crossing a function boundary.
So:

- `const config = { port: 1 }` declares `config.port`.
- A returned `{ name }` does not introduce a second `testing.prepare.name`.
- An unassigned `register({ name })` does not introduce a file-level `name`.
- `const { literal } = { literal: 1 }` declares the binding only: no name owns the literal a pattern reads from.

A search may continue through several same-named containers, such as repeated
namespace blocks, and the complete path must still end at one declaration.

## Ranges and comments

**Implemented.** A selection has three half-open UTF-16 ranges:

- **Name:** the written name token. A source link lands here.
- **Declaration:** the complete authored construct, including modifiers and decorators.
- **Excerpt:** the declaration plus its attached documentation comment, when one exists.

A variable's declaration is its whole statement, so `const`, `let` and
`export` are kept. One binding of a multi-binding or destructuring statement
therefore shows its siblings, while its name range stays specific. A
destructured parameter is shown as the parameter that holds the pattern. A
binding in a `for` header or a `catch` clause has no statement of its own, and
is reported as unsupported.

The attached documentation comment is the last comment TypeScript reads as
leading the declaration, when it is a `/** */` comment with no blank line
between it and the declaration, and it does not carry a parsed
`@packageDocumentation` or `@module` tag. Backticked mentions of those names
remain prose. A line comment between the two, such as a region marker, means
nothing is attached.

The ranges are exact. A host may display the whole lines a range touches; for
an inline field that shows neighboring fields on the same line. Removing shared
indentation from a nested excerpt must keep a mapping back to original columns
and offsets. Neither is part of this package.

## Failures

**Implemented.** A missing target, an ambiguous target, an unsupported
construct, an unreadable selector and a file with a syntax error are each a
structured result that names the file and the selector. A file with a syntax
error declares nothing until it is corrected: parser recovery can place later
declarations under the wrong owner.

## The package boundary

**Implemented.** The package parses a selector, derives a per-file index from a
caller-provided syntax tree, and resolves selectors against that index. It owns
no filesystem access, compiler process, cache, publication policy or Markdown
rendering.

The index holds names, kinds, containment and offsets, as plain data. It
retains no syntax nodes, checker, program or source-file lease. Its offsets
belong to a particular file, source state and parsing configuration; the host
that parsed the text knows which.

## Reader integration experiment

**Implemented locally for authored guides.** The Messages example now exercises
source links, `<<<` excerpts, highlights, and callouts through this package.
The reader prepares requests before rendering, caches each requested file's index
and each selection, and keeps excerpt text as a separate dependency. The native
compiler owns and releases each parse lease.

The experiment retains exact source offsets through partial-line excerpts and
line-ending normalization. Declaration excerpts show their source comments as written;
they do not require or interpret region markers. Legacy region excerpts retain
their existing behavior.

The older `source=` fence spelling uses the same selection as `<<<`. Broader
integration into API documentation comments and figure captions remains proposed.
No performance advantage is claimed.

### One selection across the guide

Source links use the name range. Excerpts use the excerpt range. Highlights and
callouts use the declaration range, limited to the displayed excerpt. Each
consumes one normalized selector, in place of separate text-matching rules.

Within a declaration excerpt, bare highlight and callout paths refer to
declarations inside it:

```md
<<< examples/messages/src/index.ts#declaration=introduce highlight=name
```

Within a region excerpt, bare names keep their region meaning. Explicit
`declaration=` and `region=` forms disambiguate cross-use. A missing name never
falls back from one kind to the other. Declaration-based requests reject
`:markers`, which means region marker comments.

Existing top-level `#symbol=` links keep working as a compatibility spelling;
new documentation teaches `declaration=`.

The Markdown integration must treat the selector as one token, preserve its
quoting, and split a source address at its first fragment delimiter: a split
at every `#` would cut a private name short. URI decoding and selector decoding
are separate steps, each performed once.

### Preserve the demand-driven model

Each consumer validates the fingerprints it previously read, without
recomputing its own value. Validating a downstream answer can cause an upstream
derived answer to recompute after its inputs changed; if that answer returns
the same fingerprint, the downstream consumer keeps its own result. That
upstream work must be counted.

Two strategies fit behind the same selection contract: walk the parsed file
for each selection, or derive one small table per file on the first request and
reuse it for the file's other selections. An edit changes the source evidence;
the table is rebuilt when a consumer next needs it. Nothing indexes a changed
file eagerly, and a request for one file does not enumerate the project.

| Edit | What must be reconsidered |
| --- | --- |
| Same request, with unchanged source and parsing options | Valid consumer evidence permits reuse without another walk. |
| Edit another declaration in the file | Recompute the file's syntax-derived answer on demand. A particular selected answer may remain equal. |
| Insert lines before `introduce` | Its text can remain equal, but source offsets and line links change. |
| Rename or delete the selected declaration | Produce a current missing-selection failure. Never return the old range. |
| Change a separately declared type used by `introduce` | The authored excerpt can remain equal. Its type inspection may need a new answer. |
| Change source while computing an answer | Discard or retry the mixed result. |

The source identity and origin ranges stay attached to an excerpt. If a
renderer embeds absolute offsets, its output changes when they change. Text can
be reused through separate projections; a location change must not be hidden to
manufacture a cache hit.

### Fit into Markdown preparation

The Markdown renderer is synchronous, and parsing is not. Collect and resolve
a page's selection requests at an asynchronous preparation boundary, then pass
prepared results to rendering. Deduplicate identical requests. Apply source
visibility and publication policy before reading any file. A page without a
selection request should incur no new work.

## Qualify the first integration

The Messages and testing-plugin specimens should be checked with all four
consumers: link, excerpt, highlight and callout. Incremental evaluation should
be compared with fresh evaluation after each edit, with the expected target and
range also specified independently, so two runs of one incorrect selector
cannot establish correctness.

Cold parsing, repeated selections of one file, selections across files,
selection after edits, downstream recomputation and retained memory should be
measured separately, and a direct walk compared with the per-file table, before
the table is called a performance improvement.
