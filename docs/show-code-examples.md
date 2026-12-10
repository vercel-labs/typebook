---
category: Authoring
navigationTitle: Code examples
imports: |
  import { introduce, type Message, type Author } from '../examples/messages/src/reference.ts'
---
# Show code examples

Show the code your guide explains straight from its file. The page then shows
the file as it is now, and readers can inspect the names in a TypeScript excerpt
as they would in an editor.

The examples use the [Messages starter](../documentation/onboarding/index.md): a
`Message`, its `Author`, and `introduce`, the function that presents them. Each
example shows the Markdown you write and, under **Preview**, what your readers
get.

## Keep an example attached to its file

Write `<<<` and the file's path on a line of their own. The path starts at your
project root: the directory you pass to `typebook dev`, which holds
`documentation/typebook.json`. This site's root is the Typebook repository, so the
Messages files are under `examples/messages/`. In the downloaded starter, where
Messages is the project, `examples/messages/src/index.ts` is `src/index.ts`.

### Show a whole file

:::: markdown-example
<<< examples/messages/package.json
::::

The language comes from the file's extension, and the header links to the file
in Files. An edit to the file updates the page.

### Select a declaration by name

Use the same file and declaration address you would use in a
[source link](link-to-apis-and-source.md#link-to-a-place-in-the-source). This
shows `introduce`, including its documentation comment:

:::: markdown-example
<<< examples/messages/src/index.ts#declaration=introduce
::::

The header opens the complete file in Files. Try inspecting `message`: its type
comes from the original file, where `Message` and `Author` are defined. You can
[highlight a declaration or attach a numbered explanation](explain-particular-lines.md)
inside the excerpt.

### Show a named region

Use a region when the passage spans several declarations or only part of a
function's body. In the Messages source, the `message` region groups `Author`
and `Message`. Its `// #region message` comment goes before `Author`, and
`// #endregion message` goes after `Message`.

Put the region name after `#` to show that passage:

:::: markdown-example
<<< examples/messages/src/index.ts#message
::::

The excerpt leaves out the marker comments. To see the boundaries in the file,
follow [the message region](source:examples/messages/src/index.ts#region=message).
Add `markers` when you want to show the comments in the excerpt, or
[explain their boundaries](explain-particular-lines.md#explain-the-region-comments)
with a callout.

### Show part of a JSON file

A configuration file usually has more fields than the ones you're discussing.
`pick=` selects fields by name. A dot reaches inside an object:

:::: markdown-example
<<< examples/messages/package.json pick=name,scripts.docs
::::

The fields keep their nesting and the order they have in the file. A row marks
each place where fields were left out, so nobody takes the excerpt for the whole
file. Copy takes the selected fields without those rows, which is valid JSON.

Separate paths with commas. To name a field that contains a dot, put a backslash
before the dot: `pick=exports.\.` selects the `"."` field of `exports`. A path
that doesn't exist stops the build and lists the fields that do.

## Write a standalone example

For a short example written in the guide itself, an ordinary `ts` fence gives you
syntax highlighting. Add `twoslash` to let readers inspect its types as well:

:::: markdown-example
```ts twoslash
const message = { text: 'Hello', author: { name: 'Ada' } }
message.author.name
```
::::

Inspect `message.author.name`. The reader computes its type from this example's
own code.

## Explore structured JSON

Plain `json` fences and whole-file JSON excerpts (`<<< path.json`) render
interactively by default, with a **Rendered / Source** toggle and **Copy** in
the header. Valid `.json` files in **Files** open the same way—switch to
**Source** any time, or link straight to a line (`#L12`) to open the source view
directly:

:::: markdown-example
```json
{
  "release": "v0.1.0-alpha.0",
  "tags": ["alpha", "public"],
  "checks": {
    "status": "passed",
    "browsers": ["chromium", "firefox", "webkit"],
    "durationMs": 4200
  },
  "integrity": "sha512-amUdbwyL0n/kuQlqa8LFpVBggfWMj2AivGgkivwFak3V+v+tYa5TaEcbt5rduqeMsqrHhTp938EA7Pt4LQRAxg==",
  "notes": "First line\nSecond line with \"quotes\" and\ta tab",
  "payload": "{\"event\":\"release.published\",\"package\":\"typebook-docs\",\"provenance\":true}"
}
```
::::

The interactive viewer adapts each value to what it holds and how much width is
available:

- **Adaptive collections:** Small objects and arrays stay inline when they fit
  on one line; deeper collections expand and collapse as native disclosure
  groups, showing a compact field preview while closed.
- **Embedded JSON strings:** A string containing valid JSON (like `payload`
  above) is badged `JSON string` and rendered as its own inspectable tree, with
  **Show original text** to flip back to the raw string.
- **Long tokens:** Unbroken values such as hashes or long URLs (like `integrity`)
  truncate cleanly in the middle with a `↗` button to reveal the full string,
  copy it, or collapse it back.
- **Escapes and control characters:** Multi-line or escaped strings (like
  `notes`) display as readable text with visible tab/control markers and a
  **Show escapes** toggle for the literal JSON encoding.

JSONC snippets with comments stay on the standard highlighted code block
automatically, and `pick=` excerpts stay highlighted so omitted-field markers
remain visible. Without JavaScript, the highlighted source is shown directly.

## Let the reader browse related files

When an explanation spans several files, list them in a `tree` fence. `source=`
names their directory, and `preview` shows the selected file in place:

:::: markdown-example
```tree source=examples/messages preview
src/index.ts
documentation/onboarding/index.md
package.json
```
::::

Readers switch files with the tabs. The arrow beside the selected filename opens
the complete file in Files. Copy stays in the header and copies the selected code.
In `src/index.ts` a name such as `Author` can be inspected, as in an imported
excerpt. The Markdown and JSON files are shown as highlighted text. A preview
of one file has no tabs: its header names the directory and the file.

TypeScript and JavaScript examples, excerpts and previews fold their leading
imports into `import { … }` or `import …`. Expand them when you need to see where
a name comes from; Copy includes them either way. Imports that a highlight or
callout explains start open. Following a callout opens its target if you have
closed it. Each preview keeps your choice when you switch tabs.

Region annotations are left out of the preview, just as they are in excerpts.
The file link opens the complete source, including those annotations. Files
folds multiline imports too; a link to a line inside the fold opens it.

### List files by pattern

Without `preview`, the fence is a list of links. An entry with `*` is a pattern:
`*` matches within one directory and `**` reaches through any number of them.

:::: markdown-example
```tree source=examples/messages
package.json
documentation/**/*.json
```
::::

Entries appear in the order you write them, and a pattern's matches are sorted
by path. A file that an earlier entry already listed isn't repeated, so you can
name the important files first and let a pattern collect the others.

A pattern chooses among the files your site already publishes in Files. It can't
add one: a file Git ignores stays out whatever the pattern says. A pattern that
matches nothing stops the build.

## Show Markdown beside its result

The examples on this page are written once, in a `markdown-example`. It shows
its content as Markdown and then renders it, which is useful when you document
your own team's conventions:

::::: markdown-example
:::: markdown-example
Run :command[Format Document] before you commit.
::::
:::::

Close the block with as many colons as you opened it with. Use a longer run
for an outer block when its example contains another container.

Next, [point at the lines you're explaining](explain-particular-lines.md) inside
an excerpt.
