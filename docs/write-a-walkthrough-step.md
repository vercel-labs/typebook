---
category: Authoring
navigationTitle: Walkthrough steps
---
# Write a walkthrough step

A walkthrough step asks the reader to do something and shows what they should
see when it worked. Write the command so it can be copied, the edit so it can be
compared, and the outcome so they can check their own against it.

The examples describe steps a reader of the
[Messages starter](../documentation/onboarding/index.md) might follow. Each one
shows the Markdown you write and, under **Preview**, what your readers get.
These forms work in any guide and in the chapters of Getting started.

## Show a command to run

### A command to run in a terminal

In a `console` fence, begin each command with `$ ` and follow it with whatever
it prints:

:::: markdown-example
```console
$ pnpm docs
Reader: http://127.0.0.1:4318/ (412ms)
```
::::

The prompt marks the line as something to type, and Copy takes the command
without the prompt or the output. Begin a line with `> ` to continue a command
that ends in a backslash. For a script that readers save in a file, use a `sh`
fence, which is shown exactly as written.

### A command in an editor

`:command[…]` sets an editor or application command apart from a shell command:

:::: markdown-example
If names stop resolving after you edit `tsconfig.json`, run
:command[TypeScript: Restart TS Server].
::::

## Show an edit to prose

When you ask readers to change Markdown, write the change as a diff. Start a
fence with `diff md` and give every line of the passage: a space before a line
that stays, `-` before one that goes, and `+` before one that's new.

:::: markdown-example
```diff md
 ## Try it

-Start the reader.
+Start the reader from the `messages` directory:
+
+```sh
+pnpm docs
+```
```
::::

Readers start on **Changes** and can read the passage **Before** or **After** the
edit. Below the passage, **Markdown diff** opens the same change as source.

The added code fence needs nothing special, because its lines begin with `+`. If a
fence line is unchanged, it begins with a space and would close the diff. Open
the diff with four backticks, as you would for any fence that contains another.

For an edit to code, show the function and
[highlight the line to change](explain-particular-lines.md#highlight-the-part-to-change).

## Show the result of a test run

Add `test-result`, `passed=` and `failed=` to a `console` fence. Messages has no
tests, so this records a run of Greetings, the small library in the
[journeys example](organize-journeys.md):

:::: markdown-example
```console test-result passed=2 failed=0
$ node --test
```

Both tests in [`index.test.ts`](source:examples/journeys/src/index.test.ts),
run from `examples/journeys`.
::::

Start with one command after `$ `. You can include its output on the following
lines. Copy takes the command alone, just as it does in an ordinary console
block. Write any explanation below the fence in Markdown.

Both counts are required, each once, as nonnegative whole numbers. A missing,
repeated or invalid count stops the build. At least one passing test and no
failures makes the passed count green. A nonzero failed count is red.

The counts record the run you are showing. Typebook doesn't run the command or
infer the counts from its output.

## Show screenshots in both themes

A screenshot shows readers the screen they should have reached. Capture the same
view in light and dark mode. Name the dark capture with a `-dark` suffix before
its extension: `select-journey.jpg` and `select-journey-dark.jpg`. The reader
finds the sibling automatically and follows the reader's Light, Dark, or System
choice, including when expanded:

:::: markdown-example
::: screenshot media/journeys/select-journey.jpg
alt: The Greetings journey menu offers Use the library and Contribute.

Choose the journey for the work you want to do.
:::
::::

In an ordinary guide like this one, `media/` paths are relative to the Markdown
file. Getting started chapters use their onboarding media manifest and capture
collection instead. The [reader configuration](reference.md#commands) describes
the `--media-root` option for supplying that collection.

Use the same viewport,
scroll position, and crop for both captures. Their dimensions must match, so
switching themes preserves the layout and any annotation positions. With no
`-dark` sibling, the same image appears in both themes. If your dark capture has
a different name or location, add `dark: media/another-capture.jpg` below `alt:`
to use that image instead.

## Put the steps in order

A walkthrough's steps are chapters of Getting started, read in the order you
list them.
[Add a walkthrough](../documentation/onboarding/configure.md#add-a-walkthrough)
sets up the first chapter, and
[Give each kind of reader their own journey](organize-journeys.md) arranges
chapters into separate sequences with their own Previous and Continue links.
