# Use your own project

Install `typebook-docs` as in the [quickstart](index.md). Your project supplies
its TypeScript sources, installed dependencies, and Markdown. Run its usual build
first if it generates declarations that the API depends on.

## Choose the API

Create `documentation/typedoc.json`:

```json
{
  "entryPoints": ["../src/index.ts"],
  "tsconfig": "../tsconfig.json",
  "readme": "../README.md",
  "projectDocuments": ["../docs/using-the-library.md"]
}
```

Paths here are relative to this file. `entryPoints` selects the modules whose
exports appear in API reference; `projectDocuments` adds guides. The filename
is retained for compatibility with existing projects. The current reader reads
these settings directly and uses the native TypeScript compiler.

Create `documentation/typebook.json`:

```json
{
  "name": "My library",
  "packageRoot": "..",
  "typedoc": "typedoc.json",
  "githubRepository": "my-team/my-library"
}
```

`packageRoot` is relative to this configuration file. It names the package whose
exports examples import. `githubRepository` is optional; it adds source links to
the checkout revision on GitHub. All Files pages remain within your docs site.

## Add a walkthrough

Create `documentation/onboarding/index.md` and `documentation/chapters.json`:

```json
{
  "pages": [{ "id": "index", "title": "Start here", "step": "01" }]
}
```

Add these settings to `documentation/typebook.json`:

```json
{
  "onboarding": "chapters.json",
  "documentationRoots": [{
    "path": "documentation/onboarding",
    "section": "getting-started",
    "label": "Getting started",
    "page": "getting-started/index.html"
  }]
}
```

`documentationRoots` paths are relative to the project root. Chapter ids name
Markdown files in that directory. To add chapters or separate walkthroughs, see
[Give each kind of reader their own journey](../../docs/organize-journeys.md). To
write the chapters themselves, see the [authoring guide](../../docs/write-a-guide.md).

## Run it

Add these scripts to `package.json`:

```json
{
  "scripts": {
    "docs": "typebook dev .",
    "docs:build": "typebook build . --out .docs-site",
    "docs:serve": "typebook serve .docs-site"
  }
}
```

Ignore `node_modules`, `.docs-site` and `.vercel`. Keep your source and guides in
Git. Run `pnpm docs` from the project root, then inspect an API name and a source
occurrence before [publishing the site](../../docs/publish-your-docs.md).
