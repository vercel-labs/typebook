---
category: Site setup
navigationTitle: Configuration
---
# Reader configuration and commands

Use `documentation/typebook.json` to choose the package to document and locate
its API settings and guides. The reader runs from your Git work tree. The
[Messages starter configuration](source:examples/messages/documentation/typebook.json)
shows a minimal setup.

Paths in this file are relative to `documentation/` unless stated otherwise.

| Setting | Purpose |
| --- | --- |
| `name` | Project name in navigation. |
| `packageRoot` | Path to the documented package. Defaults to `..`. |
| `typedoc` | Path to the API settings file. Defaults to `typedoc.json`. |
| `onboarding` | Optional chapter catalog, such as `chapters.json`. |
| `apiCategories` | Path to a JSON file defining [API navigation groups and ordering](group-related-apis.md#organize-the-sidebar). |
| `githubRepository` | `owner/repo` for optional revision links in Files. |
| `documentationRoots` | Map repository-relative directories to documentation sections. |
| `files.include` | [Publish further files as plain text](#publish-additional-text-files), by path pattern from the project root. |
| `pages` | [Custom HTML or Markdown pages](#interactive-pages-and-client-assets), such as a landing page or interactive playground. |
| `client.splitting` | Enable ESM code splitting across bundled client entrypoints during `build`. |
| `referenceAliases` | Map old page URLs to current module or declaration names. |
| `orientationPatterns` | Name the patterns whose roles declarations play, each with a `title` and ordered `roles`, for [orientation maps](link-to-apis-and-source.md#show-a-names-place-among-related-apis). |
| `branding.logo` | Light and dark asset paths, width and height. |
| `branding.favicon.svg` | Favicon asset path. |

The API settings file supplies `entryPoints`, `tsconfig`, `readme` and
`projectDocuments`. These paths are relative to **that API settings file**.
The reader uses the `typedoc.json` filename for compatibility with existing
projects. It reads that configuration directly.

A `documentationRoots` entry has a repository-relative `path`, a `section`
(`getting-started` or `api`), and a `label`. Its destination is either `page`
(a site-relative URL) or `document` (a repository-relative Markdown file).

The chapter catalog lists `journeys`, each with an `id`, a `title` and its
`chapters` in reading order. A chapter is an id, or an object with an `id` and
optional `title`, `step`, `navigation` and `generator`. It reads `<id>.md` inside
the Getting Started documentation root, and an id may include directories. The
Markdown's opening H1 supplies the page heading, and the navigation label when the
chapter has no `title`. A catalog can instead list `pages` at the top level, with
the same fields; `journeys` then name them by id under `pages`.
[Give each kind of reader their own journey](organize-journeys.md) has an example.

## Publish additional text files

Files publishes the source and media formats the reader recognizes. MDX files
open as source with Markdown highlighting, including their imports, JSX and
expressions as written. The reader does not render or evaluate MDX.

A file in any other format, such as a license kept as `LICENSE.private`, has no
page, and a link to it stays unresolved. Name such files in `files.include`:

```json
{
  "files": {
    "include": ["**/LICENSE.private"]
  }
}
```

Each entry is a path pattern. Unlike the other paths in this file, it starts at
the project root: the directory you pass to `typebook dev`, which holds
`documentation/`. `*` matches within one name and `**` matches any number of
directories, so `**/LICENSE.private` selects that file at the root and in every
directory, and `packages/*/NOTICE` selects one level of packages. A pattern is
written with `/` and has no `.` or `..` name; the reader reports an entry it
cannot follow.

- **It adds to the defaults.** Every format published without the setting is
  still published. No entry withholds a file.
- **Unknown formats are shown as plain text.** The reader does not inspect
  their contents to choose a format, so include only text files. Recognized
  source formats keep their highlighting, and media stays media.
- **Keep patterns narrow.** `**/LICENSE.private` leaves `LICENSE.private.bak`,
  `LICENSE.bak` and `settings.private` unpublished. `**/LICENSE*` would publish
  the backups Git lists, and `**/*.private` would publish `settings.private`.
- **Git still decides which files exist for the reader.** A pattern selects
  among tracked files and untracked files that are not ignored. An ignore rule
  therefore withholds an untracked file whatever the pattern says, and has no
  effect on a tracked one: a tracked file that matches is published even when a
  `.gitignore` rule names it.
- **Some names are never published.** Hidden files, `.env*`, symlinks and
  anything under `node_modules` or `dist` stay out, as [publication](publication.md#filter-files-for-publication)
  describes.

`dev` follows an edit to the setting: adding a pattern publishes its files and
resolves the links to them, and removing it withdraws both.

## Interactive pages and client assets

Add `pages` in `documentation/typebook.json` to mount custom HTML fragments or
Markdown pages at chosen routes without switching tools:

```json
{
  "pages": [
    {
      "route": "/",
      "source": "site/landing.html",
      "layout": "stage",
      "title": "Overview",
      "scripts": ["site/landing.ts"],
      "stylesheets": ["site/landing.css"]
    },
    {
      "route": "/playground/",
      "source": "site/playground.html",
      "layout": "stage",
      "title": "Playground",
      "scripts": ["site/playground.ts"],
      "stylesheets": ["site/playground.css"]
    }
  ],
  "client": {
    "splitting": true
  }
}
```

Bare paths inside `pages` (`source`, `scripts`, `stylesheets`) are relative to
the project root (paths starting with `./` or `../` resolve relative to
`documentation/`). Each entry accepts:

- `route` — site-relative URL such as `/` or `/playground/`. When a page claims
  `/`, the API reference overview moves automatically to `/api/`.
- `source` — a `.html` fragment (or full HTML document, from which `<head>`
  metadata and `<body>` are extracted) or a `.md` file.
- `layout` — `reader`, `editorial`, `lab`, `stage`, or `chromeless`. Defaults
  to `stage` for `.html` sources and `reader` for `.md` sources. `stage` keeps
  the Typebook header, navigation, search, and theme controls while giving the
  page a full-bleed viewport container below `--reader-header-height`;
  `chromeless` omits the Typebook shell entirely.
- `title`, `documentTitle`, `description`, `canonical`, `section`,
  `environmentControl`, and `inheritAssets` — optional metadata and shell
  controls (`inheritAssets` defaults to `true`, except `chromeless` which is
  always `false`).
- `scripts` and `stylesheets` — project-relative client entrypoints or external
  URLs.

Local TypeScript (`.ts`, `.tsx`, `.jsx`) scripts anywhere in configuration, and
local scripts or stylesheets attached to `pages`, are bundled lazily on demand
with `esbuild` under `_client/...` and invalidated automatically when any
imported file changes during `dev`. Sites that declare no bundled client
entries never load `esbuild`. Set `"client": { "splitting": true }` to emit
shared ESM chunks across bundled entrypoints in `build`.

Bundled client modules support three asset import queries:

- `?raw` — imports the file contents as a UTF-8 string.
- `?url` — emits the file under `_client/assets/` with a content hash and
  exports its site-relative URL.
- `?inline` — bundles a CSS file (resolving relative `@import` rules and
  inlining relative asset URLs while leaving root-relative `/...` URLs
  external) and exports the resulting CSS string, suitable for adopted
  stylesheets or Shadow DOM roots without emitting a document-level stylesheet.

### Page runtime and keyboard shortcuts

Reader pages expose `window.typebook` for interactive scripts that coordinate
with the shell:

- `window.typebook.ready` — resolves once the reader controls have initialized.
- `window.typebook.theme.current()` — returns the selected theme preference
  (`'light' | 'dark' | 'os'`).
- `window.typebook.theme.resolved()` — returns the active rendered theme
  (`'light' | 'dark'`).
- `window.typebook.theme.set(theme)` — updates and persists the selected theme.
- `window.typebook.theme.subscribe(listener)` — registers
  `(resolved, current) => void` for subsequent theme changes (including OS
  color-scheme switches while `'os'` is active) and returns an unsubscribe
  function.

Interactive regions can add `data-reader-ignore-shortcuts` on a container
element (including a Shadow DOM host) to prevent Typebook's single-key reader
shortcuts such as `/` (search) and `]` (sidebar) from firing while focus is
inside that surface.

## Guide frontmatter

A guide listed in `projectDocuments` can open with YAML frontmatter:

| Key | Purpose |
| --- | --- |
| `category` | Sidebar group the guide appears under. |
| `navigationTitle` | Short sidebar label, such as `Code examples`. The page keeps its full `# Heading`. |
| `imports` | Names that [link to their API or source](link-to-apis-and-source.md#link-a-name-to-its-meaning) when written in backticks. |
| `orientations` | For a pattern's role that several declarations declare, the imported name [this guide's map shows](link-to-apis-and-source.md#show-a-names-place-among-related-apis). |

## Commands

Run the installed `typebook` binary through your package scripts or
`pnpm exec`:

| Command | Result |
| --- | --- |
| `dev .` | Read current sources and follow edits. |
| `build . --out .docs-site` | Write reachable pages, assets, search and a build manifest. |
| `serve .docs-site` | Serve those pages and answer type queries from matching sources. |
| `build . --out .docs-site --fixed-sources` | Build pages for an immutable deployment. |
| `vercel-output .docs-site` | Assemble static files and a query function in `.vercel/output`. |

`dev` and `serve` accept `--port` (default `4318`) and `--host` (default
`127.0.0.1`). `dev`, `serve`, and `vercel-output` accept `--redirects <file>`
to merge `vercel.json`-style redirects ahead of static routes. `serve` and
`vercel-output` accept `--root` when the source project has moved.
`vercel-output` accepts `--out` for its output directory and `--static-only` to
emit static files without the serverless query function.

`--media-root` points to a captured media collection. You can also set its default
with `TYPEBOOK_MEDIA_ROOT`. `--package-source <built>=<source>` adds a mapping between a
built package directory and the sources that produced it. Repeat the option for
multiple mappings. The build saves these settings so type queries use the same
sources.

A build replaces only a directory previously built by this reader, or creates a
new directory. It rejects a source change during generation and preserves the
previous site if generation fails.

The reader expects the documented project's dependencies and generated
declarations to exist. Run your project's build first when it produces API types.
See [publishing](publish-your-docs.md) for the additional Linux and installation
requirements of a Vercel function.

## Compatible guide syntax

Existing guides can keep using source-backed fences and paired prose-diff
fences. [Show code examples](show-code-examples.md) and
[Write a walkthrough step](write-a-walkthrough-step.md) teach the shorter forms.

### Source-backed fences

An empty fence with `source=` imports a file, declaration or region. Put `highlight=` or
`pick=` after the source path when needed:

````markdown
```ts source=examples/messages/src/index.ts#declaration=introduce highlight=name
```
````

The equivalent import is:

```markdown
<<< examples/messages/src/index.ts#declaration=introduce highlight=name
```

### Paired prose-diff fences

A `diff` block can hold the complete Markdown before and after an edit:

````markdown
::: diff
```md before
Introduce the message.
```
```md after
Introduce the author, then show the message.
```
:::
````

The equivalent `diff md` fence writes the change directly:

````markdown
```diff md
-Introduce the message.
+Introduce the author, then show the message.
```
````

### Test-result containers

Existing `test-result` containers still accept a command, two counts, and an
optional Markdown note after a blank line:

````markdown
::: test-result
command: node --test
passed: 2
failed: 0

Both tests passed.
:::
````

For new examples, use a console fence and put the note below it:

````markdown
```console test-result passed=2 failed=0
$ node --test
```

Both tests passed.
````
