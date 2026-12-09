# Parcels

The project the reader's browser checks read (`reader/browser-tests/`). It is a
complete reader project, small enough to read in one sitting, and each part is
there for an interaction a check follows:

- `Receipt` and `deliver` have definitions the compiler can expand through
  several levels, for the API expansion controls.
- `src/index.ts` uses `parcel.destination`, whose type expands and has a
  definition to go to, for the type inspector in Files.
- The guide shows a region of that file, for the inspector below an excerpt.
- `describeRoute` has a signature wider than a phone, for narrow layouts.
- `Rider` overrides a member of `Walker` and implements `Courier`, for the
  relationships a member's row tells and links.
- `patience` has documentation its preview shows, which is taller than a very
  short window, for a preview that must scroll within itself.
- `Depot` documents two constructor overloads, each with its own summary,
  parameters and source line, and one with an example, for the Constructors
  section. `SortingDepot` writes no constructor and inherits both;
  `ParcelShelf` inherits `Shelf<Item>`'s with `Parcel` in place of `Item`.
  `Round` is abstract with a protected constructor and `Stamp`'s is private,
  for what a page says when callers cannot write `new`.
- `trace` has two overloads, each with its own summary, parameter, return and
  example, and an implementation that says something of both. It returns
  `Receipt`, an alias the compiler does not offer to unfold at the compact
  level, so its definitions have no control to expand. `locate` is overloaded
  the same way and returns an interface, for an overload that is expanded by
  itself. `Ledger` has an overloaded method documented the same way, and
  `ReceiptLedger` inherits it with `Receipt` in place of `Entry`.
- `AuditedLedger` replaces `Ledger`'s `file` with the same call and its two
  `find` overloads with one signature, without a comment on either, for what
  a page says of a method that says nothing itself.
- `Yard` has static members, one of them with the name of an instance member,
  and `Hub` overrides and inherits them, for the class side of a page: its own
  rows, addresses and links.

New parts go at the end of `src/index.ts`: the checks name earlier code by its
offset in that file.

The checks never read this directory itself. `browser-tests/fixture-server.ts`
copies it, makes the copy a Git work tree, and serves that with the reader; a
check that edits a file edits its own copy.
