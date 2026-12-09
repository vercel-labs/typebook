---
category: Contributing
navigationTitle: Publishing this site
---
# Publishing Typebook's own site

This site is a consumer of `packages/typebook/` in the same repository. Its
[configuration](source:documentation/typebook.json) selects the reader API and the
guides, while Messages serves as the small downloadable starter.

The Git-connected Vercel build installs the workspace with its frozen lockfile and
`node-linker=hoisted`, then runs
[tooling/self-hosted-build.ts](source:tooling/self-hosted-build.ts). That script:

1. Builds the starter ZIP from its explicit source list.
2. Packages `typebook`'s CLI and browser assets.
3. Builds this site with fixed sources.
4. Assembles `.vercel/output` with static pages and the query function.

The Documentation workflow runs the same assembly on Linux x64 and retains its
output as a CI artifact. The CI workflow separately builds and qualifies the
installable `typebook` tarball.

Review a branch preview before promoting it. Follow the quickstart, download and
run Messages, open a source excerpt's type popup, and check a narrow-screen guide.
Deployment protection can be managed in Vercel.

The Vercel install command clears any cached root `node_modules` before
installing with `node-linker=hoisted` so the query function bundles cleanly.
