---
category: Site setup
navigationTitle: Publishing
---
# Publish your docs

Publishing should let your teammates read the guides and inspect types just as
you can locally. The pages are static, but inspecting or expanding a type can
require a query to the compiler. On Vercel, a Node function answers those queries.

This guide builds the pages and function together, then checks the preview
before you share it.

## Install Typebook

Install `typebook-docs` from npm and commit the updated lockfile:

```sh
pnpm add -D typebook-docs@alpha
```

## Build on Linux

Build the deployment on Linux x64, the platform Vercel's Node functions use.
The query function includes a native compiler executable from the build machine.
A macOS build works locally but needs a Linux rebuild for deployment.

Use Node 24 and install dependencies with a frozen lockfile (both pnpm's default
isolated layout and hoisted installs are supported). Then run:

```sh
# Run your project's build here first if it generates API declarations.
pnpm exec typebook build . --out .docs-site --fixed-sources
pnpm exec typebook vercel-output .docs-site
```

A `vercel.json` for a project without a separate source build can use:

```json
{
  "framework": null,
  "installCommand": "pnpm install --frozen-lockfile",
  "buildCommand": "pnpm exec typebook build . --out .docs-site --fixed-sources && pnpm exec typebook vercel-output .docs-site"
}
```

`--fixed-sources` turns off watching for source edits in the published site.
Use local `dev` while writing and revising docs. If your project uses
`--package-source` or `--media-root`, pass those options to `build` too.

## What gets deployed

`vercel-output` writes the pages, search assets, media, and query function into
`.vercel/output`. The function includes the sources, dependency declarations,
and compiler it needs to answer questions about those pages.

The Files section exposes source from your Git work tree, filtered by the
reader's publication rules. A dependency used to compute types doesn't
automatically appear there. Review the
[publication rules](publication.md#filter-files-for-publication) to check which
files your readers will be able to browse.

## Review a preview

For internal docs, enable Vercel Authentication for **all deployments**, including
previews. Configure this in the Vercel project settings so both pages and query
routes are protected.

Open the preview as a teammate. Follow a guide into its source, inspect a name,
and expand its type. Check the downloadable example if the site offers one.
For an internal site, also check from a signed-out session that both a page and
a `/_reader/inspection` request require authentication. Then share the preview.

[This site's publishing guide](publishing-this-site.md) shows the same process
for Typebook itself.
