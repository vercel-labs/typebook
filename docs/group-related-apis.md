---
category: Authoring
navigationTitle: API grouping
imports: |
  import { introduce, type Message, type Author } from '../examples/messages/src/reference.ts'
---
# Group related APIs on one page

By default, Typebook gives each exported API a page and places supporting types
beside the API that uses them. In the [Messages starter](../documentation/onboarding/index.md),
that means a page for `introduce`
with `Message` and `Author` below it. This works well for someone looking up the
function and the types they need to call it.

You might want to introduce the message itself first, then show what readers can
do with it. Let's arrange a page called **Introducing messages** with `Message`
and `introduce` as its two main sections. `Author` will stay beside `Message` as
a supporting type.

The starter includes an optional entry point for this arrangement. It re-exports the existing implementation:

```tree source=examples/messages/src preview
reference.ts
```

## Choose the declarations that belong together

Place `@page` immediately above a named export statement. Its text becomes the
page title. List the exported names in the order you want their sections to
appear:

```ts source=examples/messages/src/reference.ts#introducing-messages
```

[Open the resulting reference page](/modules/reference.Introducing_messages.html).
It has sections for `Message` and `introduce`, with links to their source.
The sidebar now leads to **Introducing messages**, replacing the default
`introduce` entry. You can add more named export statements with the same `@page` title
to extend the page.

To use this arrangement in your downloaded starter, change `entryPoints` in
`documentation/typedoc.json` to `["../src/reference.ts"]`, then run `pnpm docs`.
The implementation stays in `src/index.ts`; the new entry point selects and
arranges the exports you want to document.

## Keep supporting types near their use

`Message.author` has type `Author`. On the example page, `Author` appears below
`Message` as a supporting definition, so readers can inspect the author's fields
without leaving the page. The entry point exports `Author` too, but leaves it
out of the explicit `@page` group.

The reader uses references between exported declarations to place supporting
interfaces and type aliases. A type used by one nearby API can appear beside
it. A type shared across APIs may need its own page. Explicitly including a type
in a `@page` group gives it a full section on that page.

Use symbol links in your guides, as described in
[Link to APIs and source](link-to-apis-and-source.md#link-a-name-to-its-meaning).
Links to `Message`, `introduce`, and `Author` follow their locations in the
grouped page. Generated individual declaration URLs redirect there too.

## Organize the sidebar

The entry point's opening comment sets its visible module title and category:

```ts
/**
 * @packageDocumentation
 * @title Messages example
 * @category Authoring
 */
```

This places **Messages example** under **Authoring**, with **Introducing
messages** inside it. This site keeps the example beside the guides that use
it. In your own library, name the category for the part of your API the module
covers.

A Markdown guide's `category` frontmatter places the guide under a category in
that same navigation tree, so one category can hold modules and guides. Its
`navigationTitle` gives the guide a label shorter than its heading. This page is titled "Group related APIs on one page" and
listed as **API grouping**:

```markdown
---
category: Authoring
navigationTitle: API grouping
---
# Group related APIs on one page
```

For a larger API, a categories file adds headings inside modules and arranges
the entries of a category. The starter includes this example:

```json source=examples/messages/documentation/categories.json
```

In `documentation/typebook.json`, add `"apiCategories": "categories.json"` to
use it. The [live example](/modules/reference.Introducing_messages.html) has
this configuration enabled.

The configuration key `reference` comes from the entry-point filename
`reference.ts`. **Messages example** is its display title. Under `modules`,
this example adds a **Writing messages** heading around the grouped page.

`orders` arranges the entries of a category. Name a module by its configuration
key and a guide by its path from the project root, such as
`docs/write-a-guide.md`. `*` stands for every entry you don't name, in the order
it would otherwise have: modules, then guides as `projectDocuments` lists them.
Here `["*", "reference"]` puts the example after the Authoring guides without
naming each guide. A list without `*` puts the entries it names first.

To order the categories themselves, list them in `categoryOrder`. This site's
categories file has:

<<< documentation/categories.json pick=categoryOrder

Categories you leave out follow the ones you list.

Keep supporting types in the same category as the APIs that use them. Here,
`Author` is listed alongside `Message` and `introduce`: the reader looks for
supporting relationships within each group. Leaving `Author` outside this group
would give it a separate page and sidebar entry.
