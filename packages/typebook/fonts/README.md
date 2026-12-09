# Geist fonts

`Geist-Variable.woff2` and `GeistMono-Variable.woff2` are the unmodified
variable fonts of `geist@1.7.1`, published by
[Vercel](https://github.com/vercel/geist-font) under the SIL Open Font License
in `LICENSE.txt`. The reader serves them from the same origin as its pages, and
the packaged reader carries the license as `dist/licenses/geist-fonts.txt`.

| File | In `geist@1.7.1` | SHA-256 |
| --- | --- | --- |
| `Geist-Variable.woff2` | `dist/fonts/geist-sans/` | `affce75284deca6a9b57e425ee2cf3550e512982310473ec7ad6ce5083ea0a47` |
| `GeistMono-Variable.woff2` | `dist/fonts/geist-mono/` | `f2da1b1b4ebdc63fdf5ca847e8ed1b7c66eced0142e624d558af86cc26f53d5f` |
| `LICENSE.txt` | `LICENSE.txt` | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` |

`style.css` is the reader's own. It declares both faces with
`font-display: optional`, for the reason it states.

To change the version, replace both files and the license from the new package,
then update the version and digests here.
