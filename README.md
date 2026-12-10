# Typebook

Typebook turns TypeScript source and Markdown into documentation readers can
explore: API reference, guides, source files and types that unfold in place.
A walkthrough can show maintained code, highlight the part to change and let the
reader inspect it without leaving the explanation.

- [Build your first docs](documentation/onboarding/index.md) with the small Messages starter.
- [Use your own project](documentation/onboarding/configure.md).
- [Write a guide](docs/write-a-guide.md) with file previews and source highlights.
- [Give each kind of reader their own journey](docs/organize-journeys.md) through Getting started.
- [Publish your docs](docs/publish-your-docs.md).
- [Understand the reader](docs/current-architecture.md) or [work on it](docs/development.md).

## Workspace layout

- [`packages/typebook/`](packages/typebook/README.md) — published `typebook-docs` npm package (`typebook` CLI, server, and site generator).
- [`packages/declaration-selection/`](packages/declaration-selection/README.md) — AST declaration selector used by links, excerpts, highlights, and callouts.
- `packages/prose/` — bounded prose and `diff md` diff reader component (`<typebook-prose>`).
- `packages/json/` — structured interactive JSON inspector component (`<typebook-json>`).

## Run this site

With Node 24 and pnpm, from this repository:

```sh
pnpm install --frozen-lockfile
pnpm docs:preview
```

The site configuration is [`documentation/typebook.json`](documentation/typebook.json).
Licensed under the [Apache License 2.0](LICENSE).
