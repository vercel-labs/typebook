# Docs that stay connected to your code

Write a guide beside your TypeScript. Let readers inspect a name in an example,
follow it into the API reference, or open the implementation without losing their
place. When you edit the source, the local reader updates the page and its type
information together.

[**Build your first docs →**](../documentation/onboarding/index.md)

## Try a small example

The quickstart uses Messages, a tiny library with a message, its author, and a
function that introduces them. You can inspect the source here:

```ts source=examples/messages/src/index.ts#message
```

[Download the starter](media/messages-starter.zip) and follow the quickstart to
build this kind of site for it with `typebook`.

## Show source code inside a guide

A guide can show a few lines from an actual source file, highlight the part being
changed, or let the reader switch between related files. Names in prose can link
to their API documentation; names in examples can open their types in place.

[Write a guide](write-a-guide.md) starts a page and leads to each technique,
shown as Markdown beside its result:

- [Link to APIs and source](link-to-apis-and-source.md) from the names you mention.
- [Show code examples](show-code-examples.md) from a file, a region or a JSON field.
- [Explain particular lines](explain-particular-lines.md) with highlights and numbered callouts.
- [Write a walkthrough step](write-a-walkthrough-step.md) with commands, diffs, results and screenshots.

[Give each kind of reader their own journey](organize-journeys.md) splits Getting
started into separate walkthroughs, and
[Group related APIs on one page](group-related-apis.md) arranges the reference.

## See it in a larger project

The [Axiomatic Layout docs](https://layout.axioms.design) use Typebook to publish
guides, an interactive API reference, and a browsable source tree for a real
TypeScript design-system library. Messages is the smaller place to learn the
authoring tools and try them yourself.

## Put it in your project

- [Configure your codebase](../documentation/onboarding/configure.md): choose the API and guides to publish.
- [Publish your docs](publish-your-docs.md): serve the pages and type queries together.
- [Configuration and commands](reference.md): look up a setting or CLI option.
- [How it stays fast](optimizations.md): see which work a type inspection needs and which work it can reuse.
- [How the reader works](current-architecture.md): follow a page, an edit and a type question through the system.

The TypeScript reference on this site documents reader internals for contributors.
To document your own library, use the CLI and configuration in the quickstart.
