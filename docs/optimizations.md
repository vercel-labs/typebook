---
category: How it works
navigationTitle: Performance
---
# How Typebook makes rich documentation fast

Expanding a type should give you more detail without interrupting your reading.
Producing that detail involves a compiler, a formatter, and a highlighter. A few
small examples show how the reader avoids repeating their work. Start with a
single property.

## 1. Keep syntax coloring separate from type questions

Suppose an API page shows this property from an authored class:

```ts
readonly title: string
```

The word `title` should have the same color it has inside the class. Its role is
clear in the source, even though the displayed fragment leaves the class out.
The reader keeps the fragment's source range so the highlighter can use that
surrounding context and retain the colors of just these characters.

![The authored class supplies syntax context. The highlighter colors it, then copies the colors of the property into the displayed fragment.](media/rendering-origin.svg)

The [highlighter](source:packages/typebook/src/highlight.ts#symbol=CodeHighlighter) needs text,
language, and source spans for this work. It does not ask the type checker what
`title` means. It remembers token colors by text and language, so another fragment
from the same unchanged source can use the work already done.

Links are applied separately. Two occurrences of `Author` can share syntax
coloring while leading to different declarations. The highlighter can reuse
their colors and apply each occurrence’s links separately.

[Walk through the source spans](rendering-recipes.md) to see what the renderer
receives and how it keeps coloring attached to the right characters.

## 2. Publish source before computing every type

The [Messages starter](../documentation/onboarding/index.md) contains this expression:

```ts
message.author.name
```

A reader can select any of those three names. Before they do, we don't know which
type they'll want to inspect, or how far they'll expand it. Computing every
possible view would do work for names nobody opens.

We can display the expression without those answers. Its text is enough to
highlight it. To make `author` inspectable, the page records its file and character
position. On selection, the server asks the compiler about that occurrence.

![The selected author token leads to its position in the source and then to an Author inspection. The page is already readable before the query runs.](media/current-work-boundaries.svg)

A different variable named `author` may have a different type; even the same
variable can have a narrower type inside an `if` branch.
The file and position identify the occurrence the compiler must inspect.

API pages have a known set of declarations to present. They prepare the authored
definitions and use compact compiler displays to decide whether to offer
expansion. The complete expanded views are requested when a reader opens them.
The [expansion test](source:packages/typebook/test/expansion-demand.test.ts) checks that
building an API page makes no complete-view requests, then that expanding it does.

The build still visits every published page. What it avoids is computing every
possible inspection and expansion. [Follow one published request](files-on-demand.md)
for the connection between the visible page and the compiler that answers it.

## 3. Look ahead before offering type expansion

Suppose you select a name in a source file and its signature shows `Author`.
The inspector checks compact compiler displays for that occurrence. In this
example the next display reveals two fields.

```ts
{ name: string; profile: Profile }
```

**+** can show these fields. Expanding again reveals the fields inside `profile`:

```ts
{ name: string; profile: { handle: string } }
```

![Author expands to its fields, then to the fields inside profile. Compact lookahead lets the inspector offer expansion before requesting the complete displays.](media/performance-lookahead.svg)

The [inspection handler](source:packages/typebook/src/reader-answers.ts#symbol=answerQuery)
can offer **Show full type** even when TypeScript says there is nothing more
to show. It checks whether a deeper compact display adds detail. If a compact
display is cut short, the reader can offer expansion and find out when you click.

[Expanding](source:packages/typebook/src/inspection.ts#symbol=nameInspection) requests the
complete detail for the selected name. A repeated display adds no reading level.
If the next level is too large to show completely, the inspector reports the
size limit. Returning to an already opened level reuses the answer.

This example concerns source inspection. API declarations have a related path.
Page preparation compares compact displays within the reader's depth bound to
find useful detail. The compiler's availability flag can miss a change, so the
reader checks the displays themselves. Quote style, indentation and the order of a
literal union do not count as new detail. Evaluating `keyof { name: string }` to
`"name"` does.

These compact answers use the same cache that
[expansion](source:packages/typebook/src/expansion.ts#symbol=expansionViews) reads when someone
opens a definition. Only that request asks for complete views. A compact display
that omits members leaves availability uncertain until the larger budget is
tried. If the result still exceeds that budget, the reader reports a size limit.
An abbreviation for a recursive type is not, by itself, evidence of a size limit.

## 4. Reuse the source rendering when an imported type changes

Suppose `author.ts` defines `Author`, and another file reads its name:

```ts
import type { Author } from './author'

export function authorName(author: Author) {
  return author.name
}
```

Change `Author.name` from `string` to `string | null` in `author.ts`. The function
above still contains exactly the same text. Its syntax colors are still correct.
But inspecting `author.name` must now show `string | null`.

![Author.name changes to string or null. The expression author.name stays unchanged, so its source coloring is reusable while its type answer changes.](media/performance-reuse.svg)

The highlighter's cache depends on the text, language, and links or inspection
positions it renders. The type answer also depends on the compiler's project
state, which includes the imported declaration. That edit invalidates the type
answer while leaving the unchanged source highlighting reusable.

The reader's
[AnswerCache](source:packages/typebook/src/answers.ts#symbol=AnswerCache) records what each
computation consumed and fingerprints the value it returns.

There is a further saving when a dependency changes but its answer stays the
same. For example, a file edit can make the reader recompute a declaration's
navigation home without changing which page owns it. Consumers of that home can
keep their answers. They depend on the resulting value, not every edit that led
to it.

The cache records these counters in {@link answers.CacheWork | CacheWork}:

| Counter | What it records |
| --- | --- |
| [`reused`](/interfaces/answers.CacheWork.html#reused) | Every dependency still matched; the function did not run. |
| [`computed`](/interfaces/answers.CacheWork.html#computed) | The function ran and produced an answer. |
| [`unchanged`](/interfaces/answers.CacheWork.html#unchanged) | A computed answer had the same value as before; its consumers may reuse theirs. |

`unchanged` is a subset of `computed`. Concurrent requests for the same key share
one evaluation. If the source revision changes during evaluation, the reader
retries so an answer describes one source state.

## Inspect types in a published site

[Answering type questions after publication](files-on-demand.md) follows a
request from the browser to the hosted compiler, including what a running
process can reuse and what a new process must rebuild.

The [cache tests](source:packages/typebook/test/answers.test.ts) and
[expansion-demand test](source:packages/typebook/test/expansion-demand.test.ts) check which
work is avoided. Timing a deployment is a separate measurement.
