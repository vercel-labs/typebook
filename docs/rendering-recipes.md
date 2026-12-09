---
category: How it works
navigationTitle: Syntax highlighting
---
# Keep the compiler out of coloring

An API page may show just one property from a class:

```ts
readonly title: string
```

To us, `title` is clearly a property. A syntax highlighter has more context when
it sees the class that contains it. The reader preserves that context even when
the surrounding class is absent from the page.

## Record the property’s source range

Imagine the author wrote this class:

```ts
class Preview {
  readonly title: string
}
```

The displayed property occupies 22 characters, beginning at offset 18. The
reader can remember that relationship alongside the fragment:

```json
{
  "text": "readonly title: string",
  "origins": [
    { "start": 0, "end": 22, "context": 0, "offset": 18 }
  ]
}
```

This is an excerpt of the fragment data: `context: 0` selects the first authored
declaration in the model's context list, here the class above. `offset` is the
position within that declaration; `start` and `end` select the matching range in
the displayed text. Keeping the offset relative to the declaration means moving
the class down its file does not change this record. Each context supplies its
text and language. The fragment also has a separate list of link ranges.

![The authored class provides context for coloring the property. The same span is retained in the fragment shown to the reader.](media/rendering-origin.svg)

[CodeHighlighter.fragment](source:packages/typebook/src/highlight.ts#symbol=CodeHighlighter)
first colors the displayed text. For each origin, it checks that the source
still contains exactly the characters the fragment claims to copy, then applies
the colors those characters have in their source context. Compiler-generated
text and joining punctuation keep the colors assigned to their displayed text.

After an edit, the same offset can refer to different characters. Comparing the
text prevents the renderer from applying colors from an unrelated source range.

## Update ranges when replacing displayed text

A displayed signature can combine authored text with a computed return type.
The reader's [Fragment](source:packages/typebook/src/fragments.ts#symbol=Fragment) keeps three
things together: text, link ranges, and source-origin ranges. Operations that
join fragments or replace a range adjust the ranges along with the text.

For example, expanding a function's return type preserves the author's parameter
list. Its names still link to their declarations, and its copied characters
still use their original syntax context. The replacement return type can be
colored as compiler output without pretending it came from the authored file.

[Fragment rendering](source:packages/typebook/src/render/pages.ts#symbol=fragmentMarkup)
resolves link destinations and supplies the source contexts to the highlighter.
Shiki does the tokenization. No semantic compiler query is needed merely to
color those characters.

## Cache colors separately from links

The highlighter remembers token colors by text and language. It remembers
rendered lines separately, including their links or inspection positions. Two
identical-looking names can therefore reuse tokenization even when clicking
them should lead to different places.

These caches belong to the running highlighter. A new process creates a new
one. During a process's lifetime, rendering another unchanged fragment can
reuse the colors of its surrounding source instead of tokenizing it again.

## Preserve source positions in guide excerpts

A [source excerpt](show-code-examples.md#keep-an-example-attached-to-its-file) selects
lines from a maintained file. The rendered names retain their original source
positions, so inspecting `author` in the excerpt asks the same question as
inspecting it in Files. Named regions and highlights let the author choose what
to show without maintaining a second copy of the implementation.

## How the earlier recipe fits

The previous engine represented similar work with serializable highlighting
recipes. It could put an isolated member inside a temporary class, then record
the contextual string and the span to retain. That made syntax context available
to a separate renderer without passing compiler objects across the boundary.

The current reader uses the source-origin ranges above for authored fragments.
Inspector displays also need syntax context: `Author.profile: { … }` is not a
standalone TypeScript statement. For a property, method, accessor or parameter,
the reader colors its member text inside a temporary class and retains those
colors in the unchanged display. The compiler's category and inspected name
identify the member; when its position is uncertain, the display keeps its
standalone highlighting.

Both paths retain enough context to present an answer without asking the
compiler to rediscover its meaning:
[displayMarkup](source:packages/typebook/src/inspection.ts#symbol=displayMarkup)
colors inspector displays directly.

Continue with [the performance examples](optimizations.md), or follow
[one type question through the published site](files-on-demand.md).
