# The reader's components

Readers carry what they learn from one page to the next. Someone who has
expanded a type on an API page should be able to predict the same controls in a
source listing. Each directory here holds one such interaction, with its
appearance and behavior together, so every page that offers it offers the same
thing.

A component owns the part of an interaction that stays the same as the content
and setting change. The page supplies the content and decides where the
component goes.

| Directory | What a reader gets | Where the reader uses it |
| --- | --- | --- |
| `expansion-controls/` | The `−`, `+`, `++` and reset controls for a type's reading levels | API definitions (`../reader/declaration.ts`) and the inline type inspector |
| `type-inspector/` | A preview of what the compiler says about a name, and the full type below its line | Names in Files, source excerpts and checked examples (`../reader/inspection.ts`) |
| `documentation-search/` | The search view, and the modal that holds it | The header's search and `search.html` (`../reader/search.ts`) |
| `related-documentation/` | A result's other destinations as native links | Search results |
| `orientation-map/` | A name's place among a pattern's roles | Names an orientation map covers (`../reader/orientation-map.ts`) |
| `symbol-icon/` | The glyph for a declaration's kind and modifiers | Written into pages by `../render/pages.ts`; its stylesheet is part of `reader.css` |
| `compat/` | Light dismissal for a modal dialog where the browser lacks `closedby` | The search modal ([its README](compat/README.md) says when to delete it) |

`expansion-limit.ts` and `types-pending.ts` hold wording that API definitions and
the inspector must say alike. `decorators.ts` has `@lightDOM`, for components
whose output belongs to the surrounding document. `css.d.ts` types a stylesheet
imported as text.

## Conventions

- **State has one owner.** The consumer owns a reading level; the visible view
  and the available controls are derived from it. `expansion-controls` takes
  one readonly description of the level, what it offers, its labels and its
  target. A new inspection is a new element with its own state.
- **Buttons declare commands and targets.** A control asks through a native
  invoker command (`--expand-type`, `--open-inspection`, …) aimed at the
  content it changes or the name it belongs to, and that owner applies it. The
  controls set `commandForElement` as a property because an ID cannot reach
  across their shadow boundary.
- **A late answer changes nothing a reader has moved on from.** A preview that
  was dismissed, a name that was left or removed, a level that was collapsed and
  a query that was replaced each ignore the answer when it arrives. The level or
  results in view stay until their replacement is ready, and a failure offers
  Retry in place.
- **Focus follows the reader.** A control keeps focus while its action becomes
  unavailable. Focus moves only when the focused control is removed, and closing
  a preview, an inspection or the search modal returns it to where it was opened.
- **Components own their appearance.** Shadow DOM keeps prose styles out. The
  page supplies `--code-ui-*` theme properties and the surrounding layout; a
  component owns its spacing and its light and dark presentation.
- **Native platform first.** Popovers, anchor positioning, dialogs and invoker
  commands carry display, placement, dismissal and focus return. `compat/` holds
  the one fallback.

Components use standard decorators (`@customElement`, `@property`,
`@state() accessor #…`), `readonly` data and native `#private` fields. Timer
handles, request revisions and the element focused before an update are
bookkeeping, kept out of reactive state.

## Checking a change

From `packages/typebook/`:

```sh
pnpm type-check
pnpm lint:components   # the Lit and custom-element rules in oxlint.config.ts
pnpm test              # includes each component's model tests
pnpm test:browser      # focus, dismissal, late answers, a phone's width, both themes
```

[`browser-tests/README.md`](../../browser-tests/README.md) lists what the browser
checks hold. Look at a real documentation page as well when a change is visible.

## Symbol icon artwork

`symbol-icon/artwork/*.svg` are the drawings, normalized to a 16-unit canvas
with inherited color. `symbol-icon/artwork.ts` is generated from them by
`pnpm icons:generate` and is what the renderer imports. `provenance.json` names
the source and revision of every drawing, `NOTICE.md` states the licenses, and
`licenses/` holds their texts; the packaged reader carries all three in
`dist/licenses/symbol-icons/`. Add a drawing together with its provenance entry:
`test/vendored-assets.test.ts` requires one for each.

## Design boundary

Expansion controls, the type inspector, search, related documentation, the
symbol icons and the dialog fallback follow a strict boundary (content and
theme properties in, invoker commands out) so components own their spacing,
light and dark presentation, and interaction state inside Shadow DOM while the
host page retains layout and data ownership.
