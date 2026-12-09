---
category: Authoring
navigationTitle: API and source links
imports: |
  import { introduce, type Message } from '../examples/messages/src/reference.ts'
  import type { Author } from '../examples/messages/src/index.ts'
---
# Link to APIs and source

When your guide mentions a type or function, let readers open it. Import the name
once and every mention in backticks becomes a link to its API page. To send
readers to an implementation instead, link to the file, or to a declaration,
region or line inside it.

The examples use the [Messages starter](../documentation/onboarding/index.md): a
`Message`, its `Author`, and `introduce`, the function that presents them. Each
example shows the Markdown you write and, under **Preview**, what your readers
get. Follow the links in the previews to see where they lead.

## Link a name to its meaning

Import the names you write about in the guide's frontmatter, as you would in a
TypeScript file. The path is relative to the Markdown file. This page begins:

```markdown
---
imports: |
  import { introduce, type Message } from '../examples/messages/src/reference.ts'
  import type { Author } from '../examples/messages/src/index.ts'
---
```

Then write a name in backticks wherever you mention it:

:::: markdown-example
A `Message` carries its text and an `Author`. Pass it to `introduce` to put the
author's name before the text.
::::

Other code in backticks, such as `pnpm docs`, stays as written.

### Where a name leads

When the file you import from is one of your API's entry points, the name links
to its API page. This site publishes Messages from `reference.ts`, an entry point
that [places `Message` and `introduce` on one page](group-related-apis.md), so
those two links arrive there. In the starter, import from your own entry point,
`../src/index.ts`.

A name imported from any other file links to its declaration in
[Files](source:.), the copy of your source inside the documentation site. This
page imports `Author` from `index.ts`, which this site doesn't publish as an
entry point, so its link opens the interface in the source. Readers can follow
either kind of link without access to your repository.

## Link to a place in the source

A `source:` link opens a file in Files. Its path starts at your project root:
the directory you pass to `typebook dev`, which holds
`documentation/typebook.json`. This site's root is the Typebook repository, so the
Messages library is `examples/messages/src/index.ts`. In the downloaded starter,
where Messages is the project, the same file is `src/index.ts`.

Add `#declaration=` and the name of a function, type, or variable. The link
follows that declaration when its line number changes:

:::: markdown-example
[Follow `introduce`](source:examples/messages/src/index.ts#declaration=introduce)
from its signature to its return value.
::::

A dot selects a declaration written inside another. For example,
[`introduce.name`](source:examples/messages/src/index.ts#declaration=introduce.name)
leads to the function's local variable. `Author.profile.handle` reaches the field
written inside `profile`'s inline type. These paths follow the structure written
in this file, so they stop at a reference to a type declared elsewhere.

A name inside a link you write yourself belongs to that link, so `introduce`
leads to the implementation here and to the API page everywhere else.

The other forms reach a region, a line, the file, or a directory's listing:

:::: markdown-example
- [The `message` region](source:examples/messages/src/index.ts#region=message)
- [Line 16](source:examples/messages/src/index.ts#L16)
- [The file](source:examples/messages/src/index.ts)
- [The Messages directory](source:examples/messages)
::::

A region is a part of the file you name with a pair of comments, as in
[Show a named region](show-code-examples.md#show-a-named-region). Prefer a declaration
or a region to a line number, which stays where it is while the code moves.

## Show a name's place among related APIs

Use an orientation map when readers need to understand how several APIs work
together. For example, one function defines instructions, another attaches them
to a product, and a third chooses where they are used. A marker beside a name
opens a map of those roles, with a question and the declaration's summary for
each one.

### Define the roles

In `documentation/typebook.json`, give the pattern a title and list its roles in
the order you want readers to see them:

```json
{
  "orientationPatterns": {
    "instructions": {
      "title": "Instructions in a harness",
      "roles": [
        { "id": "definition", "label": "Definition", "question": "What is defined?" },
        { "id": "binding", "label": "Product binding", "question": "How is it provided?" },
        { "id": "composition", "label": "Composition", "question": "Where is it used?" }
      ]
    }
  }
}
```

### Mark the declarations

Add `@orientation pattern.role` to a declaration's documentation comment. The
map uses the comment's first paragraph as its explanation:

```ts
/**
 * Define the instructions a session gives to its model.
 *
 * @orientation instructions.definition
 */
export function defineInstructions(sections: readonly string[]) {
  return { sections }
}
```

The declaration must be at the top level of a published source file and
exported by its module. A later `export { defineInstructions }`, a renamed
export, or a default export works too. The role stays with the declaration.

For an overloaded function, put the tag and summary on one overload, or keep
them identical wherever you repeat them.

### Show the map in a guide

Import the declaration and write `:orientation[name]` where you explain it:

```markdown
---
imports: |
  import { defineInstructions as instruct } from '../src/guidance.ts'
---
Call :orientation[instruct] to define the instructions for a session.
```

Here, `instruct` shows the role and summary of `defineInstructions`. The reader
follows imports and re-exports to that declaration, even when another function
has the same name as your local alias. The link opens its API page when it has
one, or its declaration line in Files.

Import paths are relative to the guide. You can also use a module your package
exports, such as `'@acme/kit/guidance'`.

### Choose between declarations

A role with one declaration needs no configuration in the guide. If two
examples each compose a session, both can declare the composition role. Choose
which one your guide explains in its `orientations` frontmatter:

```markdown
---
imports: |
  import { createSessionComposition } from '../examples/website/harness.ts'
orientations:
  instructions:
    composition: createSessionComposition
---
```

Another guide can choose the other example and share the rest of the map.

Each marker keeps the name you wrote beside it. The shared map uses the name
from your explicit choice, or otherwise the declaration's API export name.
Declarations without an API page and named default exports keep their source
name, so a named function appears as `defineInstructions` rather than `default`.

Missing imports, ambiguous roles, and conflicting tags or summaries produce
authoring errors that identify the file and name involved. Each role needs a
declaration with a summary, and each choice must declare the role you chose it
for.

## Link to another guide

Link to another Markdown page by its path relative to the page you're writing.
Add a heading's anchor to arrive at a section: the heading in lowercase, without
punctuation, with a hyphen for each space.

:::: markdown-example
Readers can also [inspect a name inside an excerpt](show-code-examples.md#select-a-declaration-by-name).
::::

To show the code itself in your guide, continue with
[Show code examples](show-code-examples.md).
