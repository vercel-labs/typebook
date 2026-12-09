---
category: Authoring
navigationTitle: Highlights and callouts
imports: |
  import { introduce, type Message, type Author } from '../examples/messages/src/reference.ts'
---
# Explain particular lines

An excerpt shows a whole function, and your explanation is often about one part
of it. Select the declaration you want to discuss, then highlight it or attach a
numbered explanation. Both follow the code as the file around it changes.

The examples use `introduce` from the
[Messages starter](../documentation/onboarding/index.md). Each example shows the
Markdown you write and, under **Preview**, what your readers get.

## Highlight the part to change

Add `highlight=name` to draw attention to the local variable. Within an excerpt
of `introduce`, `name` refers to `introduce.name`:

:::: markdown-example
<<< examples/messages/src/index.ts#declaration=introduce highlight=name
::::

The highlight follows the declaration as the code moves. If the name is missing,
ambiguous, or outside the excerpt, the build stops and identifies the problem.

## Connect an explanation to the code

For a numbered explanation, give the excerpt an `id` and name the declaration in
`callouts=`. Use that id and local name to refer to it in prose:

:::: markdown-example
<<< examples/messages/src/index.ts#declaration=introduce id=intro callouts=name

:callout[intro/name] Read the author's name before combining it with the message
text.
::::

The callout marks the declaration, so it doesn't need a separate `highlight=`.
The prose badge leads to the code, and the code badge returns to the explanation.
Copy takes just the code. A reference that begins a paragraph labels the whole
paragraph; one later in a sentence stays inline. The explanation can come before
or after the excerpt.

Use a different `id` for each excerpt on the page. To explain several declarations,
list their paths in `callouts=`, separated by commas. The numbers follow that order.
Callouts work in page prose and Markdown examples; figure and test-result captions
do not support them.

### Explain a declaration inside a region

A [named region](show-code-examples.md#show-a-named-region) can span several
declarations. Within a region excerpt, `highlight=` and `callouts=` name nested
regions. Use `declaration=Author` to point to a declaration instead:

:::: markdown-example
<<< examples/messages/src/index.ts#message id=library callouts=declaration=Author

:callout[library/declaration=Author] A message holds its author as structured
information, with a name and a profile.
::::

### Explain the region comments

To explain the comments themselves, add `markers` to the import and use
`region:markers` as the target. Both comments of the pair get the same number:

:::: markdown-example
<<< examples/messages/src/index.ts#message markers id=boundaries callouts=message:markers

:callout[boundaries/message:markers] Put the opening comment before the passage
and the closing comment after it.
::::

A bare region name points to the code inside it.

When the reader should change the code rather than read it,
[write the change as a walkthrough step](write-a-walkthrough-step.md).
