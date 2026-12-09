---
category: How it works
navigationTitle: Type compiler
---
# The compiler behind a type answer

The current reader uses the native TypeScript compiler from its pinned
`typescript@7.1.0-beta` dependency. The platform package provides the executable;
consumers install it with the reader's other dependencies.

[Compiler](source:packages/typebook/src/compiler.ts) runs one language server with an API
session attached to its project state. Source documents are opened with the bytes
recorded by the source tree. Installed dependencies and compiler libraries are
read from their installed locations. Answers carry a fingerprint of the state
that produced them.

## Library, example, and guide projects

An example can use different compiler options and dependency versions from the
library it demonstrates. Inspecting a name in that example must use its own
configuration. The reader selects a compiler project based on the source file:

![Library source, an example package, and a checked guide snippet use distinct project contexts inside one native TypeScript server. The answer carries the selected project's fingerprint.](media/compiler-project-contexts.svg)

The documentation configuration names the primary `tsconfig.json`. An example in
another package starts from its nearest `tsconfig.json`, its package manifest,
and its installed dependencies. The reader creates a temporary project overlay:
copies of the example's source keep their character positions, while imports of
the documented package can resolve to its current source. This lets an example
follow library edits without rebuilding a published package for every change.

The overlay preserves the example's module and dependency-resolution context.
It is a separate compiler project within the same running server, with its own
fingerprint. A standalone checked snippet gets a document project based on the
documented package's compiler options, with that package's exports mapped to source.
Installed source reached through a declaration map stays in the documentation
project's dependency graph rather than becoming another example overlay.

The reader does not run the consumer's build. If API entry points import generated
declarations, generate them before starting or building the docs.

## Match the hosted platform

A build manifest records the compiler's version and executable digest. The hosted
query function uses that same compiler identity and verifies its packaged inputs.
Build a deployable Vercel output on Linux x64. A macOS build is useful for local
emulation and is reported as such by `vercel-output`.

The compiler is installed with the reader's pinned npm dependency. No separate
compiler acquisition or patching step is required.
