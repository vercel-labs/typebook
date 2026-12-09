---
category: How it works
navigationTitle: Architecture
---
# How the reader answers a question

A reader follows a guide, opens a source excerpt, and asks what a name means.
Those interactions should describe the same program. Editing that program should
update the answer while preserving the reader's place. Publishing it should keep
the pages and their type answers attached to the same sources.

The implementation in `packages/typebook/` organizes this around ordinary functions that
answer a particular request. The development server, static builder and hosted
query function use the same documentation site.

## Read source files and project configuration

[SourceTree](source:packages/typebook/src/sources.ts#symbol=SourceTree) holds the source bytes
and their fingerprints. [Configuration](source:packages/typebook/src/configuration.ts)
identifies the API entry points, guides and chapter order. A Git inventory
identifies files eligible for publication; the compiler can read additional
inputs without publishing them.

The [compiler](source:packages/typebook/src/compiler.ts) opens the project's TypeScript
configuration. An excerpt in a separate example package uses that package's
nearest configuration and installed declarations. An imported name must resolve
as it does in the example itself, even when its dependencies differ from the
library's. A standalone checked snippet gets its own document context.

A program's identity also includes links to the project's own packages and
the manifests that scope their files. The reader observes resolution directories
before and after the compiler reads. Discovering a new directory causes a native
reread before accepting that program, including when the directory is empty.
Only the relevant relationships become inputs of that project's cached answers.
This checks resolution context without asking for additional type displays.
Links into installed dependencies stay under the installation's existing
identity and invalidation rules, so equivalent hoisted and isolated installs
keep the same project identity. Packaging preserves those links too.
The compiler's own libraries belong to its identity, even when its installation
is inside the documented project.

## Cache pages and type inspections

[DocumentationSite](source:packages/typebook/src/site.ts#symbol=DocumentationSite) provides
pages, declarations, search and inspections. It composes smaller answers: a page
may consume a declaration, its available expansion levels, navigation and prose.
Opening a type's next level requests that display when it is needed.

Each [AnswerCache](source:packages/typebook/src/answers.ts#symbol=AnswerCache) records the
inputs and other answers its function actually consumed. On the next request,
it compares their fingerprints. If they still match, it returns the remembered
answer. If a dependency recomputes to the same value, its consumers can still
reuse theirs.

For example, editing a guide's paragraph changes that guide's rendered content.
It need not change a type display or a navigation list that still contains the
same titles. The dependency records make that distinction explicit. A revision
change during evaluation causes a retry so an answer does not combine two source
states.

## Follow a reinstalled dependency

A reader can stay open while a dependency is upgraded or repaired. The compiler
tracks only installations its programs have read from. For pnpm, each
[Installation](source:packages/typebook/src/installations.ts#symbol=Installation) observes
`node_modules/.pnpm/lock.yaml` through its file metadata. A no-op install and a
repair can replace this marker with identical bytes, so reading its contents
would not tell them apart.

When the metadata changes, the next request refreshes the consuming projects.
The compiler rereads installed files and resolves imports again. Both matter:
a hoisted install replaces files at the same paths, while an isolated install
can move a package's link and leave the old files behind. Watcher notifications
let open pages request an update, but do no compiler work themselves.

The project's [fingerprint](source:packages/typebook/src/compiler.ts#symbol=CompilerState)
identifies its sources and package versions across readers. A separate
[freshness value](source:packages/typebook/src/fingerprint.ts#symbol=Freshness) invalidates
cached answers and open inspections after a reinstall, including a repair under
the same package version. Unrelated projects keep their cached answers.

Freshness is local to one running reader. It equals the fingerprint until that
reader rereads an installation for a project it has already answered from. A
page the reader serves carries the freshness, so the same reader can tell the
page to refresh. A page written into a built site carries the fingerprint: a
reader opened later answers for it, and can only compute that.

The compiler checks the marker around each reading and retries if it changes.
If the marker keeps changing or cannot be read, the request fails without
publishing that state and can be tried again. This detects changes during a
reading, not installation completion: package scripts can still run after pnpm
replaces the marker.

A [build](#build-pages-and-package-the-query-function) checks these
installations once more before it publishes, without refreshing the compiler.

## Preserve source positions in rendered code

[Source excerpts](source:packages/typebook/src/examples.ts) select ranges in actual files.
Syntax coloring produces the visible code; inspection retains the original file
and positions. A highlighted region changes emphasis, not the identity of the
code. File-preview tabs use that same representation.

Excerpts and previews share a header for file identity and actions. A tabbed
preview keeps Copy in its header and the source link beside the selected tab.
The panel keeps its code, import-fold choice and source inspection together.

A highlight and a numbered callout decorate the same line box. The highlight's
edge can span a callback while a callout identifies one line within it, without
nesting backgrounds or changing the code's width. Badges and import-fold controls
are excluded from Copy; folded imports remain part of the copied code.

[Import detection](source:packages/typebook/src/import-lines.ts) reads static declarations
without asking the compiler. [The fold renderer](source:packages/typebook/src/import-fold.ts)
groups lines after highlighting and annotation, so examples, previews and Files
share the layout without changing source positions. The browser reveals folded
destinations before navigation and retains fold choices during a live update.
Without JavaScript the original lines remain visible.

A declaration generated into a build directory may have an authored source map.
[Declaration source mapping](source:packages/typebook/src/declaration-source.ts) follows that
relationship so a reader can reach the implementation. The publication boundary
still decides which source pages may be opened.

## Update the browser after an edit

The [development reader](source:packages/typebook/src/development-reader.ts) observes source
changes and notifies the browser. The browser requests updated content with its
current expanded definitions and preserves its reading position. The
[query handler](source:packages/typebook/src/reader-answers.ts) answers inspections,
expansions and page updates for both local and hosted readers.

## Build pages and package the query function

The [builder](source:packages/typebook/src/build.ts) keeps one reader for the whole build.
It writes the site's reachable pages, their assets and media, and a manifest
into a staging directory. Then it looks once more at everything they were made
from: the files, listings and package links it read, the installations its compiler
used and the media it copied. If nothing was seen to change, the site replaces the
previous one.

If an edit or an install was seen, the builder discards that site and writes it
again from the same reader. Answers the change did not reach are reused, as
they are after an edit in the development reader. The builder finds the
reachable pages again each time, so the published site holds no page or file
the project no longer has. After three attempts it stops and leaves the
previous site in place.

Each attempt records the answers it uses. To construct the manifest, it follows
their current dependencies through the cache to source inputs. An answer can
recompute from a different file and return the same value, leaving its consumers
reused. Following the current dependencies records that new file without
recomputing those consumers. If an answer's value changed, the attempt discards
the output written from its earlier value.

Each compiler program describes its source requirements alongside its identity.
The build includes the programs its answers used, with the inputs needed for
later type queries. It does not expand those types to discover their inputs.

Only an observed change is tried again; an operation that fails still fails the
build. The check reports what the builder saw. It does not see a change made
after its last look, and a replaced installation marker does not show that an
install has finished.

For hosting, `--fixed-sources` disables edit notifications.
The [Vercel output](source:packages/typebook/src/vercel-output.ts) packages static pages and
one query function with the sources, declarations and native compiler needed to
answer them. Linked packages keep their source locations and relative directory
links, so their imports resolve in the same context after deployment. The build
records the inputs of the successful attempt, excluding files and relationships
used only by discarded output. The function verifies its packaged files and
links before computing the requested answers.

See [publication](publication.md) for the file access rules, or
[run the Messages example](development.md) to try local updates and type inspection.
