# Browser checks

These checks follow a reader through the interactions the reader's components
promise: expanding a definition, inspecting a name, searching, navigating on a
phone, changing theme, and keeping a page open while its source is edited. They
run in Chromium, Firefox and WebKit against real pages.

```sh
pnpm exec playwright install chromium firefox webkit   # once
pnpm test:browser
```

Most checks read [`fixture/`](fixture/README.md), copied into a temporary Git
work tree and served by this checkout's reader as `typebook dev` serves a
project. The pages, the browser code and the answers are the reader's own, and
the native compiler answers every expansion and inspection.

The dependency-installation checks create their own temporary projects and
install local package archives with real pnpm. Each check owns its running
reader and a fresh reader for comparison, closing both before removing the
project. These checks use the same fixture producer as `pnpm test:reinstall`.

Every check also requires that its page raised no error and logged none
(`reader.ts`). A check that makes a request fail names the message a browser
logs for it.

While a navigation of a page is pending, WebKit starts no new request for that
page and logs a native EventSource diagnostic for a live stream that came due.
The reader tries the stream again, so the checks accept that diagnostic for the
page's own stream during a pending navigation and count everything else.

## Who owns a reader and its copy

`fixture-server.ts` starts a reader (`server.ts`) on a copy of the fixture for
the process that asks, and that process owns both:

- **The run** owns one reader that no check changes. `global-setup.ts` starts it
  at the configured address before the first check and stops it after the last.
  Checks that only read share it, in parallel. Set `READER_BROWSER_PORT` when
  4329 is taken.
- **A check that edits the project**, or reads one that holds more than the
  fixture, owns a reader of its own: its own copy, compiler and port, started
  for that check and stopped when it ends (`live-update.spec.ts`,
  `search-more.spec.ts`, `file-inclusion.spec.ts` and `orientation.spec.ts`).
  Its edits and files cannot reach another check or engine.

Stopping asks the reader to close over a channel of its own, waits for its
process to end, and then removes the copy. A reader that does not close cleanly
fails the check or the run that owned it, with the reader's own account; the
copy is removed either way, and so is the copy of a reader that never started
(`test/browser-fixture.test.ts`). An owner that is killed cannot remove its
copy, which stays in the system's temporary directory under
`typebook-browser-`; its reader ends when the owner's channel closes, and
its compiler with it.

Normal shutdown uses the reader's own channel. The harness starts each reader in
a separate process group and asks it to close over IPC. If startup or shutdown
exceeds its deadline, the harness kills that owned group and reports the failure.
The compiler has its own process group so a terminal or service manager's signal
leaves the reader able to close it in order. Losing the reader closes the
compiler's input and ends it too. `test/compiler-lifetime.test.ts` checks both
graceful group shutdown and parent crashes with real processes.

## What the checks hold

| Check file | The reader's promise |
| --- | --- |
| `chapter-nav.spec.ts` | Chapter navigation uses an equal-track Axiomatic Switcher (`<axiomatic-layout>`) with enclosed Stack cards and container-atom labels: Chapter 1 renders a full-width start-aligned card with no spacer, Chapters 2+ render equal side-by-side tracks with `← Previous` / `Continue →` (right-aligned in row mode only), stack start-aligned at 360px/320px without hysteresis, dispose/re-register cleanly on live edits, and remain stacked links without JavaScript. |
| `shell-and-pair-list.spec.ts` | `.page-layout` adopts True 2-rail Axiomatic `Shell` (`1` / `2` / `2-outline` / `3` modes across all sections, symmetric `CommandEvent` collapse/re-dock with `axm-shell-change` session persistence, `"On this page"` trigger hiding/disclosure across widths, 1px zero-hysteresis sweeps, and focus continuity across docking/disclosing), and `.api-index` adopts core Axiomatic `PairList` (aligned subgrid rows when space permits, 1px zero-hysteresis sweeps, atomic stacking when narrower, and safe 1-column SSR stack without JavaScript). |
| `source-explorer-shelf.spec.ts` | Source-preview tabs use the graduated `@design-axioms/layout/more` controller with `inert` parking and auto-created inert measurement boxes (`slot`, `gap`): members keep invariant natural widths across selection, More opens a full-path chooser popover with native Files links, and a single-line truncate-in-the-middle header readout appears only while the active file is parked. Open pickers defer live replacements; replacements and reconnects dispose and reinstall cleanly; without JavaScript, scrollable links and initial Open remain intact. |
| `file-actions.spec.ts` | Files heading composes breadcrumb and File actions in an outer Axiomatic Switcher using wrapping atoms (`data-axm-atom="wrap"`): actions keep a synchronized gap divider when side-by-side, wrap as a complete row below the breadcrumb at intermediate widths without hysteresis, wrap long labels cleanly on narrow phones with zero overflow, dispose/re-register cleanly on live edits, and stack cleanly without JavaScript. |
| `live-installed-dependencies.spec.ts` | An open source inspector follows a real pnpm upgrade and a repair whose installed lockfile keeps the same contents, without reloading the page. Its displayed fields agree with a new reader and compiler in both isolated and hoisted layouts. |
| `navigation-wrapping.spec.ts` | Short prose endings stay together without forcing long technical word pairs into extra lines. Phone navigation still reaches headings, narrow chapter cards wrap freely, focused links keep continuous inline text, and chapter links work without JavaScript. |
| `import-folding.spec.ts` | Examples, excerpts and previews share highlighted import summaries and aligned code. Copy retains imports and original source positions survive marker filtering. Preview tabs retain their choices, callouts reveal hidden imports, a live edit preserves the fold and focus, Files line addresses open the original line, and code stays readable without JavaScript. |
| `session-recovery.spec.ts` | A restart catches edits made while stopped, preserving the address and requested detail. The first subscription catches edits made before it connected. Interrupted updates and temporary 404/502 subscriptions recover without Reload; explicit server errors and malformed answers offer Reload. Downloads and 204 responses keep the original page live. Cancelled navigation and Back retain current sources. Unchanged stream renewals ask for no new answers, and late responses never display obsolete content or failures. |
| `pending-navigation.spec.ts` | A live stream that comes due during a pending navigation raises no problem: the page navigated to opens, and Back reads the current sources. After a download or an empty answer, the page stays and shows the next edit without Reload. |
| `page-problems.spec.ts` | Genuine access-control errors, thrown errors, and rejected promises remain problems in WebKit, including during navigation. The exception excludes other stream addresses, and a child-frame navigation alone does not qualify. It stops applying after a download or 204 response. |
| `built-reader.spec.ts` | Built live pages keep updating from their selected configuration. Fixed pages can expand types but never subscribe or request page updates, including when returning to the page. |
| `source-inspection.spec.ts` | In Files, selecting the second `trace` overload opens its own signature and docs below the line. Expanding reveals the nested return type. Selecting `Receipt` on that same line opens the type alias with its own documentation, and returning to a loaded level reuses it. |
| `expansion.spec.ts` | A definition is published compact and asks for a level only when a reader does. The controls show what the level offers and name the definition they change. Focus stays on a control through its limit, and moves to one that remains when Reset disappears. A level that is loading is announced and takes no further command. A failed or refused level leaves the definition as it was and says why. Copy takes the level shown. The source menu returns focus to its button. |
| `availability-limits.spec.ts` | Useful detail remains reachable when the compiler reports no further expansion. Expanding one overload preserves its invocation and links and leaves its sibling unchanged. Computed types offer detail; formatting changes alone do not. A wide type that fits the complete budget expands on demand, while size and depth limits describe what the reader actually reached. A short recursive type is not reported as too large. Returning to a previously reached level reuses it. |
| `inspector.spec.ts` | A name is asked about when first reached, and one preview is open at a time. Tab enters the preview, Shift+Tab returns, and Escape closes without reopening. The full type opens below its line (below the excerpt in a guide) with focus, and closing returns to the name. Answers that arrive late never open a dismissed preview, a preview for a name the reader left, or a level the reader collapsed. Failures offer Retry. Scrolling dismisses a pointer preview and keeps a focused one. Previews stay within the window when a name is partly hidden by a scrolled listing; a preview taller than a short window scrolls internally, with its actions reachable. |
| `search.spec.ts` | The header opens the modal with the query focused; the worker and catalog load once, at the first query. Arrow keys, Enter and Escape move as a reader expects, and focus returns to the header. `/` leaves text entry alone. The backdrop, Close and Escape dismiss, natively and through the fallback for browsers without `closedby`. The search page keeps its query in the address. An answer for an older query, or its failure, never replaces the current one. |
| `search-more.spec.ts` | The search page reveals results thirty at a time without losing or repeating any. A new query resets the list. The modal shows its first twelve results and links to the search page for the rest. |
| `relationships.spec.ts` | Member rows identify the members they override and the contracts they implement. Each relationship leads to the related member, and the row fits a phone viewport. A class's static members are listed apart from its instances', written with `static`. A static and an instance member of one name each have a row, an address, an outline entry and a search result that says which it is, and each leads to the member it overrides on its own side. |
| `constructors.spec.ts` | A class page says how the class is constructed. Each overload is a row with its own summary, parameters, example and source line, and the outline leads to it; the shared implementation is not a row. A class that writes no constructor shows the inherited ones as its own calls, with the base's type parameters substituted, and names their origin, which leads to that overload; the origin's prose and example stay as written. `new` is shown only where a caller can write it: an abstract class or a protected constructor is said in words with the declaration a subclass calls, and a private one in a sentence alone. Showing constructors asks for no further level; the definition and a parameter's type expand where a reader asks. The rows fit a phone, take the theme's colors, and Search leads to a documented constructor. |
| `callables.spec.ts` | A function or a method with several signatures documents each one. A function's overloads are each a definition with its own summary, parameters, return, example and source line, after what its implementation says of them all; the implementation is not a definition. Expanding one overload asks for that overload alone: it keeps its own invocation, above its own documentation, and the others stay as they were. A method's overloads are each a row with the same parts, after a row that says what introduces them; a method written once stays one row. An inherited method reads as the class that inherits it, with the base's type parameters substituted, and each overload leads to its own origin. The outline names each overload by its parameters. The sections fit a phone, and Search finds an overloaded function by any overload. |
| `inherited-documentation.spec.ts` | A method that says nothing itself is documented by the method it replaces. Where that is one signature of the same call, its summary, parameters and return read as the override's own. Where one signature replaces several, it keeps its own signature, and each parent overload is shown with its own documentation, after what the parent's implementation says of them all; each leads to its own row on the parent's page, and none is a row of the page that shows it. The rows fit a phone. |
| `legacy-member-links.spec.ts` | Older lowercase member links reach the intended row when unambiguous, including encoded names and moved supporting types. Exact current addresses take precedence. Initial navigation, same-page links, and Back/Forward use ordinary fragment navigation without requesting type displays. |
| `prose-links.spec.ts` | Ordinary Markdown links have an underline before interaction in light and dark themes, with normal and increased contrast. Keyboard focus stays visible and Enter follows the link. Navigation and source references retain their own treatment. |
| `file-inclusion.spec.ts` | A file the project includes by name (`files.include`) is read where a page links it: a directory README's link to its license opens the license's text in Files, and the Files tree lists it. A backup beside it, which the setting does not name, has no row, no page and is not sent. |
| `mdx-files.spec.ts` | An ordinary Markdown link opens an MDX file as source, preserving imports, JSX and expressions as written. Backups and ignored MDX files have no entry or route. |
| `orientation.spec.ts` | A marker beside a name opens its orientation map at that name's role, with the declaration's own explanation; another role is one selection away, and Escape closes the map. The chapter reaches the declaration through two barrels under a name of its own: the name stays, and its link and the map's lead to that declaration's page, although another function with a page of its own has the chapter's name. While the page is open, an edit to what the farther barrel exports, a module the chapter never names, and then to what the chapter imports, changes the explanation and the link and leaves the name. |
| `layout-and-themes.spec.ts` | Navigation is beside the content on a wide window and over it on a phone, where following a link closes it. At 390 pixels no page scrolls sideways, and definitions, previews, inline inspections and search fit the window. Without JavaScript, pages, Files and their links still work. The theme choice applies at once, persists, and reaches the expansion controls, inspector and search inside their shadow roots. |
| `inspection-recovery.spec.ts` | An open inspector follows its selected occurrence through an edit, keeping its reading level and documentation, or closes when that occurrence cannot be retained unambiguously. Escape cancels a replacement answer still in flight. An update is offered when the current expansion level disappears, and a declaration moving to its owner page keeps the selected member anchor. |
| `live-update.spec.ts` | A source file saved on disk replaces the open page's content in the same document, without being asked, at the level the reader had reached. The definition that arrives has working controls: they offer what its level offers, name it as their target, keep the reader's focus, and ask the current sources for the next level. A Copy still waiting when the page is replaced says nothing in the new page, whether the clipboard then succeeds or fails; Copy pressed there takes the text it shows. An edit made while text is selected, a source menu is open, or an expansion is pending is offered without interrupting that activity. Accepting it restores working controls and subsequent updates. An expansion requested against the previous sources is refused; after accepting the update, the reader can request it again. |

## Scope and architecture

Three groups of component expectations are held elsewhere or deliberately left
out of this suite:

**Held by the reader's unit tests**, because they are decisions a model makes
without a browser:

- Which controls one, two or several views offer: `src/shared/expansion-controls/expansion-state.test.ts`.
- A reading sequence's pending, failed, retried and cancelled selections: `src/shared/type-inspector/reading-sequence.test.ts`.
- The search worker's queueing, out-of-order answers, failures and disposal: `src/search/worker-client.test.ts`.
- Ranking, grouping, match marks and name refinements: `src/search/*.test.ts`, `src/shared/documentation-search/*.test.ts`.

**Handled differently by the reader.** These expectations need to be read in
terms of what the current reader presents:

| Earlier expectation | The reader |
| --- | --- |
| A definition's relationship groups (inherited and implemented members) follow the selected view | Member rows show inheritance, overrides and implementations beneath their signatures. `relationships.spec.ts` follows the links to the related members. |
| A declaration's preview is a tooltip without actions; a usage's is a dialog | Every name is inspected the same way (`src/reader/inspection.ts` passes `declaration: false`). |
| Prepared inspection slices and compressed slice assets load, cache and retry | The reader answers each inspection on demand; nothing is prepared (`src/shared/type-inspector/model.ts`). |
| A preview and the full type each select a prepared layout | The reader supplies one display per level. |
| Links published by server-side Lit rendering survive upgrade and accept new destinations | Pages are written as HTML by the reader. Lit renders related links only inside search results, which `search.spec.ts` follows. |

**Deliberately left out:**

- Pixel measurements of the earlier theme (28 pixel controls, exact colors). The
  checks compare each component's colors with the page's theme properties
  instead, which holds for either theme and any future palette.

## Adding a check

Start from what a reader does and can observe. Reach for `hold` and `failOnce`
in `reader.ts` when the order of answers matters, and add to the fixture only
what the interaction needs. A check that changes the project takes the
`project` fixture in `live-update.spec.ts`, which gives it a reader of its own;
a check on the shared reader must leave the project as it found it. Check a
real documentation page as well when the change is visible.
