# GitHub mark

`github.svg` is an unmodified copy of GitHub's Octicons
[`icons/mark-github-16.svg`](https://github.com/primer/octicons/blob/ea8e6bb79894cc7e85564ee9b53d86b418738d04/icons/mark-github-16.svg).
It is pinned to commit `ea8e6bb79894cc7e85564ee9b53d86b418738d04`. The upstream
[MIT license](https://github.com/primer/octicons/blob/ea8e6bb79894cc7e85564ee9b53d86b418738d04/LICENSE)
is copied alongside it as `LICENSE`.

The Files GitHub action uses this drawing. `src/icons.ts` inlines its path
unchanged, retains its 16-by-16 viewBox, and displays it at 14 pixels with
`currentColor` and the reader's accessibility attributes.
`test/vendored-assets.test.ts` checks that the displayed path matches this source.

To update it, copy the SVG and license from the same upstream commit, update
the links and digests here, and replace the inline path and viewBox in
`src/icons.ts`. Review the action in both themes before publishing.

| File | SHA-256 |
| --- | --- |
| `github.svg` | `7421820090b50ac79d7c2bf7c951a433d7098a8a9c474809207bdd45f62d9d46` |
| `LICENSE` | `da259c8bd0de62713ccdcf88910aebca810644f98c2c912bad814fc79ea778df` |
