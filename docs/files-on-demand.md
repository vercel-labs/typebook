---
category: How it works
navigationTitle: Published type queries
---
# Answer type questions after publication

Open a source file and select `author` in this expression:

```ts
message.author.name
```

The page is already readable and syntax-highlighted. Selecting the name asks a
new question: what does `author` mean at this point in this program? Its spelling
alone cannot answer that. The server needs its file, position, and project.

## Send the file and position to the query handler

Each inspectable name carries its original character position. The request also
identifies the page and the version of that page the reader is looking at.
The [query handler](source:packages/typebook/src/reader-answers.ts#symbol=answerQuery) checks
that the page actually offers that occurrence before asking the compiler about it.

![The selected author token maps to its file and character position. A query against that source produces an Author inspection.](media/current-work-boundaries.svg)

Suppose `message` has a property declared as `readonly author: Author`. The
initial inspection can show `Author`; expanding it asks for the fields of that
type. In another location, control-flow narrowing or generic inference could
produce a different answer for the same spelling.

The browser keeps the surrounding source visible while presenting the answer.
When the reader asks for more detail, the current view stays visible until its
replacement is ready. The [lookahead example](optimizations.md#3-look-ahead-before-offering-type-expansion)
explains how it checks for further detail before offering **+** and **++**.

## Answer from the source that matches the page

Suppose an author changes `Author.name` from `string` to `string | null`.
An inspection begun against the old project must not quietly continue with
fields from the new one.

The reader checks two identities: the visible page, whose offsets locate the
selected token, and the compiler project answering the question. A later
expansion carries the project identity with which the inspection began. If it
has changed, the server reports that the inspection has been superseded.
The browser can then refresh rather than combine incompatible views.

For publication, the build records its inputs, compiler identity, and published
source inventory. The hosted output packages the needed project files and
installed declarations with the query function. On opening, the
[function](source:packages/typebook/src/query-function.ts) verifies those files against the
build. Local fixed-source serving likewise checks that its sources still match.
See [publication](publication.md) for the manifest and file verification rules.

## Reuse the compiler and the answers it has already produced

After inspecting `author`, the running reader can keep the compiler's project
state. A new question about `name` uses that state instead of starting the
compiler again. Repeating an earlier question can reuse its cached display
without making another compiler query.

![The first question opens project inputs and computes an answer. A running compiler avoids reopening the project; a remembered answer avoids another inspection. Both reach the same displayed type.](media/current-request-reuse.svg)

The cache checks the inputs on which each answer depends. Concurrent requests
for the same answer share one evaluation.

In the current reader, these answer caches are in memory. A hosted function
instance keeps its opened reader across requests, but another instance or a
restarted process starts fresh. Static pages remain published; the runtime
answer cache is not a persistent cross-instance store.

## Use the example's own project

A guide excerpt may come from an example package with its own `tsconfig.json`,
manifest, and dependencies. The
[compiler](source:packages/typebook/src/compiler.ts) chooses the configured project for the
file being inspected. Hosted output includes the required nested project
context too. Otherwise an imported type could become unresolved even while the
example's source page looks correct.

Source excerpts retain their original file positions. Standalone `twoslash`
examples have their own checked document context. Ordinary Markdown and JSON
previews need neither type questions nor fabricated compiler positions.

## What the build prepares

The build renders the reachable API pages, guides, and source pages. API pages
show authored declarations and establish expansion availability from compact
compiler displays. Deeper complete views are requested through the same query
service that handles source inspections.

The publication inventory determines which source files readers can browse and
inspect. Installed declarations may support type queries without having their
own Files pages.

[How Typebook makes rich documentation fast](optimizations.md) explains the work
saved within this flow.
