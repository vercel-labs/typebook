---
category: Authoring
navigationTitle: Start a guide
imports: |
  import { introduce, type Message } from '../examples/messages/src/reference.ts'
---
# Write a guide connected to your code

Your API reference describes each export. A guide explains how they work
together, and it can stay connected to the code it explains: a name you mention
links to its definition, an example comes straight from its file, and readers
can inspect a type without leaving the page.

Here is a passage about the [Messages starter](../documentation/onboarding/index.md),
a library with a `Message`, its author, and a function that introduces them.
The Markdown is what you write. Under **Preview** is what your readers get:

:::: markdown-example
A `Message` keeps its author as structured data, so `introduce` can read the
name without taking the text apart:

<<< examples/messages/src/index.ts#declaration=introduce highlight=name
::::

Both names lead to the API reference. The function is read from `index.ts`, so
it changes when the file does, and the highlight follows the local `name`
declaration. Hover or tap `message` in the code to inspect its type. The previews
throughout these pages are live in the same way.

## Start a page

A guide is a Markdown file that opens with a `# Heading`. Add it to
`projectDocuments` in `documentation/typedoc.json`, by its path from that file.
In the starter, a guide at `docs/introducing-messages.md` is registered this way:

```json
{
  "entryPoints": ["../src/index.ts"],
  "tsconfig": "../tsconfig.json",
  "readme": "../README.md",
  "projectDocuments": ["../docs/introducing-messages.md"]
}
```

Guides appear in the sidebar in the order you list them. A page's address comes
from its filename, so you can reword its heading later and keep its links.
[Use your own project](../documentation/onboarding/configure.md) covers the
other settings in this file.

Frontmatter at the top of the file places the page in the sidebar. `category`
names the group it appears under. The heading is the sidebar label unless you
give a shorter one in `navigationTitle`. This site's page on code examples
begins:

```markdown
---
category: Authoring
navigationTitle: Code examples
---
# Show code examples
```

Its sidebar entry reads **Code examples** under **Authoring**, and the page
keeps its full heading. A heading can then say what the reader will do while
the label stays short enough to scan.

## Choose what the page shows

Each of these pages teaches one kind of connection, with examples you can copy:

- <span id="link-a-name-to-its-meaning"></span><span id="link-to-a-place-in-the-source"></span>**[Link to APIs and source](link-to-apis-and-source.md)**
  when you mention a type or function.
  [Import a name](link-to-apis-and-source.md#link-a-name-to-its-meaning) and
  each mention leads to its API page. A
  [`source:` link](link-to-apis-and-source.md#link-to-a-place-in-the-source)
  opens a file at a declaration, a region or a line.
- <span id="keep-an-example-attached-to-its-file"></span><span id="show-a-whole-file"></span><span id="show-a-named-region"></span><span id="show-part-of-a-json-file"></span><span id="write-a-standalone-example"></span><span id="let-the-reader-browse-related-files"></span><span id="list-files-by-pattern"></span><span id="show-markdown-beside-its-result"></span>**[Show code examples](show-code-examples.md)**
  from the files they live in:
  [a declaration](show-code-examples.md#select-a-declaration-by-name),
  [a whole file](show-code-examples.md#show-a-whole-file),
  [a named region](show-code-examples.md#show-a-named-region) or
  [chosen fields of a JSON file](show-code-examples.md#show-part-of-a-json-file).
  You can also write a
  [standalone example](show-code-examples.md#write-a-standalone-example) with
  inspectable types,
  [explore structured JSON](show-code-examples.md#explore-structured-json),
  let readers
  [browse related files](show-code-examples.md#let-the-reader-browse-related-files),
  and show
  [Markdown beside its result](show-code-examples.md#show-markdown-beside-its-result).
- <span id="highlight-the-part-to-change"></span><span id="connect-an-explanation-to-the-code"></span>**[Explain particular lines](explain-particular-lines.md)**
  of an excerpt with
  [a highlight](explain-particular-lines.md#highlight-the-part-to-change) or
  [numbered callouts](explain-particular-lines.md#connect-an-explanation-to-the-code)
  that tie each sentence to the code it's about.
- <span id="show-commands-and-test-results"></span><span id="a-command-to-run-in-a-terminal"></span><span id="a-command-in-an-editor"></span><span id="show-an-edit-to-prose"></span><span id="the-result-of-a-test-run"></span><span id="show-screenshots-in-both-themes"></span>**[Write a walkthrough step](write-a-walkthrough-step.md)**
  when the reader follows along:
  [a command to run](write-a-walkthrough-step.md#show-a-command-to-run),
  [an edit to prose](write-a-walkthrough-step.md#show-an-edit-to-prose),
  [the result of a test run](write-a-walkthrough-step.md#show-the-result-of-a-test-run)
  and [screenshots in both themes](write-a-walkthrough-step.md#show-screenshots-in-both-themes).

## Arrange the pages into a site

<span id="organize-different-reader-journeys"></span>Guides sit in the sidebar
beside the API reference. Two other parts of the site have their own
arrangement:

- **Getting started** is a sequence of chapters with Previous and Continue
  links. [Give each kind of reader their own journey](organize-journeys.md)
  splits it into separate walkthroughs, such as one for people using your
  library and one for people changing it.
- **The API reference** gives each export a page by default.
  [Group related APIs on one page](group-related-apis.md) presents a type with
  the functions that use it, and orders the sidebar around them. Names in your
  guides follow the declarations to their new page.

When the site reads well locally, [publish your docs](publish-your-docs.md) so
your teammates can inspect types as you can.
[Reader configuration and commands](reference.md) lists every setting and CLI
option.
