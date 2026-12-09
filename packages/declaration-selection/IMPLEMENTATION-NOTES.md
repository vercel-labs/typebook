# Implementation notes

What the first implementation of [the specification](SPEC.md) built, what it
left out on purpose, and what building it raised. Written against
`typescript@7.1.0-beta`.

## Rules as implemented

Where the specification left a choice open, the implementation made the
conservative one and the tests pin it.

**Names**

- A name is its decoded text and whether it is private. `Counter.#count` and
  `Counter["#count"]` are different selectors and select different members.
- A numeric name is the property key the number denotes: `0x10: 'hex'` is
  selected by `["16"]`.
- An identifier in a selector is scanned by TypeScript's own scanner, so a
  Unicode escape is accepted and decoded: `\u0061bc` is `abc`. A quoted name is
  JSON and nothing else. Whitespace is allowed inside quoted names, but not
  between selector components.

**What introduces a name**

- Enum members are included. The specification's table omitted them;
  `Color.Red` is plainly authored containment.
- A function expression's or class expression's own name adds no step.
  `const Model = class Named { field = 1 }` declares `Model.field`, and no
  `Named`.
- A signature adds no step, and its parameters are bindings of whatever
  encloses it. The key of an index signature is not a binding.
- Each name of `namespace A.B.C` is a step.

**Literal ownership**

- A type alias owns the literal that is its type, like a variable, parameter
  or property does.
- Ownership passes through everything that is not a function: calls, arrays,
  `as`, parentheses, unions, generic arguments, and members with computed names.
- Function types, method signatures and class static blocks are function
  boundaries, like functions with bodies. `type Handler = (options: { strict: boolean }) => { ok: boolean }`
  declares `Handler.options.strict` and no `Handler.ok`.
- A pattern does not own the literal it reads from.

**Ranges**

- A destructured binding is shown as the statement or parameter that holds
  its pattern. One name of a dotted namespace is shown as the whole statement.
- The attached comment is found with TypeScript's leading-comment rule, so a
  comment that follows the previous token on that token's line belongs to that
  token. `f(/** about p */ p)` and `{ /** about a */ a: 1 }` attach nothing.
  A documentation comment at the start of a line does attach, even when the
  declaration follows on the same line.
- File documentation is identified by parsed `@module` and
  `@packageDocumentation` tags. A backticked mention of either tag remains prose
  and does not exclude a declaration's comment.
- Lines are counted as TypeScript counts them, which includes a lone carriage
  return and U+2028 and U+2029 as line breaks. A host with another line policy
  can count from the offsets.

**Failures**

- The type-reference boundary is reported only for a plain reference
  (`profile: Profile`). `profile: Readonly<{ handle: string }>` is not a
  boundary: the literal in the type argument is the property's own structure.
  Generic applications such as `Box<External>` also omit that advice in this
  version. They still do not follow `External`; the omission keeps the diagnostic
  from implying that every generic application blocks authored nesting.
- A name that is both declared in the file and exported by name is selected;
  aliases are consulted only when no declaration matches.
- Types that TypeScript re-reads from documentation comments in JavaScript
  files are skipped. `/** @param {{ a: string }} options */` declares no
  `options.a`.

## Deliberately unsupported

| Not supported | What happens |
| --- | --- |
| Following a type reference | `missing`, naming the type the path stopped at |
| Following an import or export | `unsupported`, naming the alias and its module |
| Choosing among same-named declarations: ordinals, kinds, overload or accessor groups | `ambiguous`, listing each |
| A binding in a `for` header or `catch` clause | `unsupported` |
| Computed names and BigInt literal names | `missing`, noting that such members exist there |
| Type parameters; call, construct and index signatures themselves | Not declarations |
| An anonymous default export | Not a declaration; `export default define({ … })` has no selectable members |
| Part of a declaration, such as a signature without its body | No syntax |
| Whole-line display, shared-indentation removal | Left to the host |
| Markdown syntax, link and excerpt rendering | Not built |

JSX and declaration-file behavior has not been qualified by these tests.

## Questions the implementation raised

Each of these came from a concrete case in the tests.

1. **A type and a default both count.** In
   `function configure(options: { strict: boolean } = { strict: true })`,
   `configure.options.strict` is ambiguous: the type and the default each
   declare `strict`. The same happens with the arms of a union
   (`{ kind: 'page' } | { kind: 'file' }`) and with `value as { … }`. The rule
   is consistent, and an author may find it surprising. Preferring the type is
   one possible narrowing; it would be a grouping rule, and the first version
   has none.

2. **Merged declarations are always ambiguous.** `Shapes` declared as two
   namespaces, or as a namespace and an interface, cannot be selected, although
   paths through it can. Overloads and accessor pairs are the same. Real guides
   will show whether an explicit group request is needed early.

3. **Locals of anonymous scopes rise to the nearest name.** A `const subject`
   inside `describe('…', () => { … })` is selected as `subject`, at file level.
   This makes test files usable, and makes duplicate locals in separate
   callbacks ambiguous with no way to narrow.

4. **Signature parameters.** `Dictionary.argument` selects the parameter of a
   call signature written in `interface Dictionary`. It follows from the rules;
   whether an author would look for it there is untested.

5. **Inline documentation comments.** TypeScript itself treats
   `f(/** about p */ p)` as documenting `p`. This package does not attach it,
   because the same rule would attach a comment trailing the previous member's
   line. A narrower rule for parameters is possible.

6. **Default exports and expression-local names.**
   `export default defineInstruction({ … })` has no named root for its literal
   properties. Named locals inside its callbacks can still surface at file
   level. A reserved `default` root name could provide a path to those properties.
   Similarly, `const Model = class Named { field = 1 }` currently offers
   `Model.field`, without a step for `Named`. Whether expression-local names
   deserve their own paths remains an authored-nesting question for real guides.

7. **Pairing text with ranges.** An index carries a file name and no identity
   for the text it was derived from. The qualification fixture relies on
   `AnswerCache` discarding an answer computed across two revisions, and
   returns an excerpt's text and origin as one value. A length or digest in the
   index could help a host check that pairing, but a digest would also make every
   text change alter the index fingerprint. The line table does not carry that
   identity: two different source texts can have the same line starts and
   declaration ranges.

8. **Reuse follows the value each consumer reads.** Many edits move declaration
   offsets or line starts and change the index. In the fixture, adding a
   declaration below the selected function changes the index, while the selected
   ranges remain equal and the link stays reusable. Replacing `return name`
   with the equally long `return 'Hi'` leaves the entire index equal. The
   selection and link are reused; the excerpt updates because it also depends
   on source text. The index and the projections can each support reuse at their
   own boundary. A direct walk per selection was not built or compared.

9. **A selector that is not canonical.** `selectDeclaration` accepts any
   spelling and reports the canonical one. A host that keys a cache by the
   author's text will hold `["a"]` and `a` as two entries with equal answers.

## What the tests establish

The properties run over files printed from a model (`test/support/authored.ts`)
that records where it wrote each declaration. They establish that the index
holds exactly the declarations a file was written with, at the offsets they
were written; that every authored path selects or lists them; that neutral
text before a file shifts every range by its UTF-16 length; that a same-named
sibling is ambiguous wherever it is written; and that a path stops at a type
written by name. The model and the package were written from the same reading
of the specification, so a rule both misread would pass. The specimens in
`test/specimens.test.ts` state the expected source text literally for that
reason.

The model does not print decorators, enums, overloads, imports, dotted
namespaces or syntax errors; those are covered by specimens only.

One thing the generator found that is not about this package: TypeScript
reads a bare block on the line after a parenthesized expression,
`const f = () => ({})` then `{ … }`, as an arrow function missing its `=>`. The
model writes `if (ready) { … }` for a block.
