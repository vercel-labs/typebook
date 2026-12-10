# Build your first docs

Start with a tiny TypeScript library. You'll generate its docs, inspect a type,
and edit an explanation while keeping the page open.

## Get the reader and starter

Use Node 24 and pnpm. Install Typebook in the downloadable starter project:

[Download the Messages starter](../../docs/media/messages-starter.zip), unzip it,
and open the `messages` directory in your terminal:

```sh
pnpm add -D typebook-docs@alpha
git init
git add .
git commit -m "Start the Messages docs"
pnpm docs
```

Open the printed URL. The reader starts on port 4318 by default. The starter's
Git inventory determines which source files appear in Files; its ignore rules
keep dependencies and build output out of the site.

## Inspect the library

```tree source=examples/messages/src preview
index.ts
```

Open **API reference → Messages → Message**. Inspect `author`, open its full type,
and expand it to see the author fields. Follow **Author** to its declaration.

In **Files → src → index.ts**, inspect `message.author` inside `introduce`.
The answer describes that occurrence in the implementation, using the project's
own dependencies and TypeScript settings.

## Edit the guide

Open `documentation/onboarding/index.md` in the starter. Change its first
paragraph and save while the guide is open. The page updates in place.

Then change the JSDoc above `Message` in `src/index.ts`. Revisit its API page or
keep it open while saving: the explanation updates with the source. Expanded
types and inspections are refreshed while preserving your reading position.

## Build a copy

```sh
pnpm docs:build
pnpm docs:serve
```

The build writes `.docs-site`. `serve` opens that built site and answers type
questions from the same project. For deployment, [build the fixed-source site
and query function together](../../docs/publish-your-docs.md).

Next, [point the reader at your own project](configure.md), or
[write a guide with inspectable examples](../../docs/write-a-guide.md).
