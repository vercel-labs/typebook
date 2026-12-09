---
category: How it works
navigationTitle: Publication consistency
---
# Keep published pages and type answers together

A documentation page and its type popup should describe the same source revision.
The reader builds the page and packages the inputs needed to answer the popup.
[Publish your docs](publish-your-docs.md) gives the commands; this page explains
how the build keeps those sources consistent.

![One checked build connects static pages with a query function containing the inputs needed to answer type questions. The query returns an answer for the page's source state. Compiler inputs do not automatically become browsable files.](media/publication-page-and-query.svg)

## Record the build’s inputs and outputs

`typebook-build.json` identifies the reader, compiler and host settings. It records
the source files and directory listings required by the published answers, package
links used by their compiler programs, the published inventory, and the size and
SHA-256 of each output file. Paths are relative so the built site can move with
its source project.

When a source change makes the builder try again, the reader keeps its cached
answers. The successful attempt follows those answers' dependencies, including
answers it reused, to record the inputs it needs. Files and links used only by
discarded output do not become requirements of the published site. Removing an
import during a build can therefore remove its unused private source files from
the function too.

The builder checks that inputs stayed unchanged during generation. It writes a
new site beside the destination, then replaces the previous build when complete.
A failed generation leaves the previous site available. Replacement briefly moves
the old directory aside; it is not an atomic hosting switch.

## Filter files for publication

Files uses tracked and non-ignored untracked files from Git, filtered to supported
source and media formats. A project can add files in other formats by name with
[`files.include`](reference.md#publish-additional-text-files); Files shows them
as plain text. Hidden files, environment files, installed packages, symlinks and
`dist` contents are excluded from that listing, whatever a project includes.
`.github` and `.gitignore` are explicit exceptions. Generated declarations
admitted as API sources, and authored sources reached through their declaration
maps, can have pages without appearing in the Files tree.

The inventory owns selection. Links, source pages and raw-file routes use that
selection without checking recognized formats again. Format determines how a
selected file is shown. A hosted copy without Git uses the build's recorded
selection, subject to the same path-name rules. It does not rediscover selection
from the files packaged in the query function, which has its own input inventory.

Settings edits refresh the inventory. Its consumers depend on the selected
names, so adding a pattern that matches nothing leaves their cached answers
reusable. Invalid settings become a failed listing until the author repairs
them; the reader does not continue serving the previous selection.

Compiler inputs are a larger set. Reading a file for the compiler does not
automatically publish it. Generated declarations for documented APIs can have
pages outside the inventory. A declaration map can also admit an individual
authored source inside an installed package, subject to that package's
containment checks. These routes retain their own eligibility rules.
A deliberately included ZIP download is served as bytes; the reader does not
inspect or sanitize its contents. The Messages download is built from an explicit
list of teaching files.

## Package and verify the query function

`vercel-output` assembles static files and one query function. The function holds
the build manifest, recorded inventory, project inputs, installed declarations,
handler and native compiler.

Public files belong because the site lists them, even when no code imports them.
The function also retains the dependencies of the answers used to build the site.
Inputs needed for later queries come from the programs the site offers to inspect.
Packaging reopens those programs with the same compiler and records what it reads,
including manifests that select an entry point or deny an import. It asks for no
types and does not collect unrelated packages from the installation. Private query
inputs remain absent from Files.

The reader also retains the package-root manifests it uses to identify installed
sources by version. Packaging preserves package links beside one query input
that lead to another, including configuration packages with no source file.
These links bring no additional file contents into the function.

A linked package keeps its place in the project. Copying it into the consumer's
installation could change where its own imports resolve, even if every copied
file has the same bytes. The function preserves the relative directory link and
holds the package's files where the link leads. It carries the inputs needed to
expand a type later, without computing that display during the build.
Links into an installed dependency are also preserved. They remain governed by
the installation's marker and package identity, so preserving their filesystem
layout does not change how the reader recognizes an equivalent installation.
The compiler's own libraries travel with its platform package and are identified
by the compiler version, independently of the project's package links.

Packaging checks the inputs against what the build recorded, including where
its package links led. `inputs.json` then records the function's files by digest
and its links by target. On startup the function checks both that inventory and
its agreement with the build before answering queries. Changed, missing or extra
inputs produce an unavailable query response while static pages remain readable.

Use `--fixed-sources` for deployment: there are no source edits for the browser to
follow. Access protection remains a hosting configuration. For internal docs,
protect both pages and query routes with the deployment's authentication policy.
An environment variable or build receipt does not enforce access control.

The predecessor's preparation, sealing and warming commands are preserved in
Git history. The maintained deployment path uses the manifest and query-function
assembly described here.
