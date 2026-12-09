# Lucide glyphs

The subset of [Lucide](https://lucide.dev) the reader uses for site navigation
and declaration controls, generated from the pinned `lucide-static`
devDependency.

- `source.json` is the selection: the upstream package and version, the `site`
  glyphs by the name the reader uses, and the `actions` icons by upstream's name.
- `site-icons.json` holds complete SVG strings for the section and header icons.
- `action-nodes.ts` holds the `[tag, attributes]` nodes for action controls, as
  TypeScript so the compiler checks their shape once, here.
- `LICENSE` is upstream's, copied from the installed package. The packaged
  reader carries it as `dist/licenses/lucide.txt`.

To add or remove a glyph, edit `source.json`. To change the version, change it
there and in `package.json` together. Then, from `packages/typebook/`:

```sh
pnpm icons:generate
```

Commit the result. `test/vendored-assets.test.ts` compares the committed files
with what the generator writes from the installed package, so a hand edit or a
version drift fails the reader's tests.

## Notes

This directory holds the generated SVG subset from `lucide-static` alongside
the `maximize-2` (image expand) and `link` (row permalink) glyph definitions.
