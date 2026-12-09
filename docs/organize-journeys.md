---
category: Authoring
navigationTitle: Reader journeys
---
# Give each kind of reader their own journey

Greetings is a small library with two kinds of reader. Someone using it wants to
send a greeting and choose its tone. Someone changing it wants to clone the
repository and run the tests. In one chapter list, each of them would step
through pages written for the other.

Its Getting started has two journeys instead. The current journey's name heads
the chapter list and opens the others:

::: screenshot media/journeys/select-journey.jpg
alt: The Greetings guide with its journey menu open, offering Use the library and Contribute.

Open the journey menu to choose between using the library and contributing.
:::

## Declare the journeys

The chapter catalog, `documentation/chapters.json`, lists each journey with its
chapters in reading order. This is the whole catalog for Greetings:

<<< examples/journeys/documentation/chapters.json

A chapter is a Markdown file in the Getting started directory, named by its path
without `.md`. You write it as you would any guide:
[Write a walkthrough step](write-a-walkthrough-step.md) shows the commands,
edits, results and screenshots a chapter usually needs. Chapters can live in
directories, so one journey's files stay together:

```tree source=examples/journeys/documentation/onboarding
index.md
tone.md
contribute/*.md
```

**Order** is the order you write. Journeys appear in the menu as the catalog
lists them, and chapters are numbered `01`, `02` and onward within their own
journey. Nothing is sorted by filename.

**Titles** come from each chapter's opening `# Heading`, so renaming a chapter
in its file renames it in the list. When the heading is longer than you want in
navigation, give the chapter a `title`. Greetings does this for
[`contribute/tests.md`](source:examples/journeys/documentation/onboarding/contribute/tests.md),
whose heading is "Run the tests before you open a pull request" and whose entry
in the list is "Run the tests".

A chapter written as an object can set three more things:

| Field | Effect |
| --- | --- |
| `step` | Replaces the number. A word such as `"Overview"` takes no number, and the count continues after it. A number such as `"05"` moves the count: the next chapter is `06`. |
| `navigation` | `false` keeps a page out of the numbered sequence. It still belongs to the journey and appears in the list while a reader has it open. |
| `generator` | A module that writes the chapter's Markdown. A generated chapter needs a `title`, because there is no file to read a heading from. |

Every chapter belongs to exactly one journey. The build stops when a chapter is
listed twice, when a journey is empty, or when two journeys share an `id`.

## What your readers get

Choosing a journey opens its first chapter and replaces the chapter list. The
Continue link at the end of a page stays within the journey:

::: screenshot media/journeys/use-library.jpg
alt: Use the library is selected. Its chapters are Send a greeting and Choose a tone, and Continue leads to Choose a tone.

Use the library keeps the two chapters and Continue link together.
:::

::: screenshot media/journeys/contribute.jpg
alt: Contribute is selected. Its chapters are Set up the repository and Run the tests, and Continue leads to Run the tests.

Contribute has its own chapter list and Continue link.
:::

The last chapter of a journey links back to the API reference. It never
continues into the next journey. To change that link's label, set `returnLabel`
at the top of the catalog.

A chapter's address comes from its path: `contribute/tests` is published at
`getting-started/contribute/tests.html`. Opening that address directly selects
Contribute, so a link in an issue or a pull request template puts a contributor
in the right chapter list. Moving a chapter to another journey keeps its address.
Moving its file changes it.

## Help readers find the right journey

The header's Getting started link opens the chapter whose id is `index`. Make
it the first chapter of the journey most of your readers need, and list that
journey first.

The other journeys are one click away in the menu, which a reader has to open.
Where you already know who is reading, link to the journey's first chapter. The
Greetings README sends each kind of reader to their own:

<<< examples/journeys/README.md

Chapters can link across journeys in the same way. The last page of Use the
library ends by sending people who want a new tone to Set up the repository.

## Run the example

Greetings is in this repository at [examples/journeys](source:examples/journeys).
From a checkout, with dependencies installed as described in
[Work on Typebook](development.md):

```console
$ node packages/typebook/src/main.ts dev examples/journeys
```

Open the printed address, switch journeys, and edit a chapter's heading to see
its title change in the list.

## Catalogs written before journeys could list chapters

A catalog that lists `pages` at the top level keeps working, whether it has no
journeys or has journeys that name those pages by `id` under `pages`. A `title`
is now optional there as well. One catalog can use both forms.
