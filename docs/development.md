---
category: Contributing
---
# Work on Typebook

With Node 24 and pnpm installed, run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm docs:preview
```

Open the printed URL. Editing a guide or source file updates the reader in place.
The site's configuration is `documentation/typebook.json`; its API settings point
at `packages/typebook/`, including the Messages example used by the authoring
guide.

## Keep a preview available with locald

If you already use [locald](https://github.com/wycats/locald), this checkout's
`locald.toml` runs the same reader in the background:

```sh
locald up
locald status
locald logs
```

Open the HTTPS address locald prints. You can close the terminal and keep reading.
Each Git worktree gets its own address and process. Starting the service checks
that its port accepts connections. Pages and types are computed when you read
them, just as with `pnpm docs:preview`.

Run `locald stop` from the checkout to stop its services. An open page reconnects
when you run `locald up` again, including when you edited a file while the reader
was stopped. It keeps your address and expanded types. If an edit removes detail
you were reading, the page offers the update for you to accept.

`locald up` keeps the project available for four hours. For a longer reading
session, use `locald pin`; `locald unpin` removes that indefinite hold. These
commands apply to the project, including any other services it declares.

locald is optional and installed separately. Its normal setup configures local
HTTPS, a trusted certificate authority and a privileged helper. Follow locald's
setup instructions and check `locald doctor` before using it. Its published
installer currently targets Linux; macOS requires building locald from source.
The foreground `pnpm docs:preview` command needs none of that setup.

### Preview another documentation configuration

Pass `--config` to select a settings file relative to the project root:

```sh
pnpm docs:preview --config documentation/internal.json
```

Without it, the reader uses `documentation/typebook.json`. File paths written in
the settings stay relative to that settings file, except `files.include` and
`documentationRoots`, which name paths from the project root. `packageRoot`
defaults to the project root wherever the settings file lives.

For two managed previews, give each a service in your `locald.toml`:

```toml
[project]
name = "my-library"

[services.docs]
command = 'exec pnpm exec typebook dev . --port "$PORT"'

[services.internal]
command = 'exec pnpm exec typebook dev . --config documentation/internal.json --port "$PORT"'
```

locald gives each service its own address and port. A build also accepts
`--config`. The built site records that choice, and `serve` and `vercel-output`
use it so their answers match the pages that were built.

## Check a change

```sh
pnpm -r type-check
pnpm lint:components
pnpm test
pnpm --filter typebook-docs pack --pack-destination .artifacts/typebook
pnpm docs:build
```

The reader tests use small projects to exercise source admission, nested compiler
contexts, caching, guide rendering and hosted output. A packed-package check
matters too: Node runs the emitted JavaScript in an installed package, and that
package must carry its browser assets and notices.

To check a running reader across dependency installations, run:

```sh
pnpm --filter typebook-docs test:reinstall
```

This check uses real pnpm installs of local fixture packages in temporary
projects. It compares a reader kept open through an upgrade or repair with a
fresh reader, in both pnpm's isolated and hoisted layouts. It also checks that
installations the reader has not used stay outside its invalidation work and
that type detail is computed only when requested. CI runs it with the pinned
pnpm version.

When a change touches what a reader does in the page (the type inspector,
expansion controls, search, navigation or themes), run the browser checks too:

```sh
pnpm --filter typebook-docs exec playwright install chromium firefox webkit
pnpm test:browser
```

They serve a small project with the reader and follow its interactions in three
browser engines: focus, dismissal, answers that arrive late, an edit reaching an
open page, a phone's width and both themes. [Their README](source:packages/typebook/browser-tests/README.md) lists what
they hold. `lint:components` applies the Lit and custom-element rules to the
same browser code; [the components' README](source:packages/typebook/src/shared/README.md)
records the conventions behind them.

With locald installed, its optional integration check starts a private test
daemon and disposable Git worktrees:

```sh
pnpm --filter typebook-docs test:locald
```

It checks background lifetime, worktree isolation, lazy compiler startup, clean
shutdown and an open page recovering after an offline edit. The private daemon
uses its own test certificate. This test does not change machine-wide routing
or trust, and does not establish that the normal HTTPS setup works on a machine.

The icons and fonts the reader redistributes are committed with their licenses.
The Lucide subset and the symbol artwork are generated: after changing a
selection, a drawing or the pinned `lucide-static` version, run
`pnpm --filter typebook-docs icons:generate` and commit the result. The tests
fail while the committed files differ from what the generator writes.

`packages/` holds the workspace packages: `typebook`, `declaration-selection`,
`prose`, and `json`. Run checks for `declaration-selection` from the root:

```sh
pnpm --filter @typebook/declaration-selection type-check
pnpm --filter @typebook/declaration-selection test
pnpm --filter @typebook/declaration-selection test:packed
```

The declaration-selection package finds a declaration by the names it was
written inside. The reader uses it for declaration links, excerpts, highlights,
and callouts in authored guides. The host tests exercise the package behind the
reader's answer caches, and the integration tests follow a guide through source
edits and type inspection. Property tests generate declarations and edits; a
failure prints the command that replays it.

Follow [Build your first docs](../documentation/onboarding/index.md) with the
packed archive in a clean Messages directory. Check an API expansion, a source
inspection and a live edit. This catches dependencies accidentally borrowed from
the reader's own checkout.

The [self-hosted build](source:tooling/self-hosted-build.ts) rebuilds the Messages
ZIP from an explicit file list and packages Typebook before building this site.
Set `TYPEBOOK_SITE_OUT` to place generated output outside the checkout.
`pnpm docs:vercel` also assembles Vercel output; `TYPEBOOK_VERCEL_OUT` chooses its
destination. A deployable function must be built on Linux x64.

## Find the implementation

- [Architecture](current-architecture.md) follows a reader question through the system.
- [Authoring](write-a-guide.md) leads to the pages demonstrating each supported prose component.
- [Answer caching](optimizations.md) explains reuse after edits.
- [Publication](publication.md) explains the source and deployment boundaries.

The root `package.json` exposes shortcuts across all workspace packages.
