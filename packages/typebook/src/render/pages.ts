import type { ApiKind, CatalogModule } from '../api-index.ts'
import {
  addressedRows,
  definitionAddress,
  methodDefinitionAddress,
  rowAnchors,
  type AttributedDocumentation,
  type CallableModel,
  type ConstructionModel,
  type DeclarationModel,
  type DocumentationContext,
  type MemberModel,
  type MemberRelationship,
  type MemberSide,
  type MethodDocumentation,
  type MethodModel,
  type PropertyModel,
} from '../declarations.ts'
import type { Fragment, LinkTarget } from '../fragments.ts'
import { foldImportLines } from '../import-fold.ts'
import type { ImportLines } from '../import-lines.ts'
import type { RenderedMarkdown } from '../guides.ts'
import type { CodeHighlighter, HighlightContext, TextLink } from '../highlight.ts'
import { html, raw, type Markup } from '../html.ts'
import { actionIcon, githubIcon, sectionIcons, siteIcon } from '../icons.ts'
import { legacyAddresses } from '../row-addresses.ts'
import type { SymbolIconDescription } from '../shared/symbol-icon/definition.ts'
import { symbolIcon } from '../shared/symbol-icon/render.ts'
import { isRecognizedSource } from '../source-files.ts'
import { sourceLabel } from '../declaration-source.ts'
import { memberAnchor, pagePaths, relativeUrl, slug } from '../urls.ts'
import type { OutlineItem } from './shell.ts'
import { navigationLabel } from './navigation-label.ts'

export interface RelatedLink {
  /** Already relative to the page. */
  readonly href: string
  readonly label: string
  readonly qualifiedName: string
}

export function renderGuide(
  url: string,
  title: string,
  related: readonly RelatedLink[],
  body: RenderedMarkdown,
): Markup {
  const relatedNav = related.length
    ? html`<nav class="related" aria-label="Related to ${title}"><span class="related-icon">${raw(siteIcon(sectionIcons.api, 14))}</span>${related.map(
        (link) =>
          html`<a class="reference" data-destination="api" href="${link.href}" aria-label="API reference: ${link.qualifiedName}"><code>${link.label}</code></a>`,
      )}</nav>`
    : ''
  // The document's opening H1 owns the visible title and its anchor. Navigation
  // may use a shorter label; it supplies the heading only when the document has none.
  const opening = body.opening
  const heading = opening ? raw(opening.html) : html`<h1>${title}</h1>`
  return html`<div class="page-title">${heading}${relatedNav}</div><div class="prose">${raw(opening ? opening.rest : body.html)}</div>`
}

export function guideOutline(body: RenderedMarkdown): OutlineItem[] {
  return body.outline.map((entry) => ({ href: `#${entry.id}`, label: entry.text, level: entry.level - 1 }))
}

/** Where links on one page lead. */
export interface FragmentContext {
  readonly page: string
  readonly href: (target: LinkTarget) => string | undefined
}

/**
 * Highlighted fragment markup, read in the authored declarations it was copied
 * from (`contexts`, from the fragment's model), with links to where their
 * targets live.
 */
export function fragmentMarkup(
  highlighter: CodeHighlighter,
  fragment: Fragment,
  context: FragmentContext,
  contexts: readonly HighlightContext[],
): string {
  const links: TextLink[] = fragment.links.flatMap((link) => {
    const href = context.href(link.target)
    return href ? [{ start: link.start, end: link.end, href }] : []
  })
  const origins = fragment.origins.flatMap((origin) => {
    const source = contexts[origin.context]
    return source ? [{ start: origin.start, end: origin.end, offset: origin.offset, context: source }] : []
  })
  return highlighter.fragment(fragment.text, 'typescript', links, origins)
}

export interface DeclarationAvailability {
  /** Whether the compiler can show more type detail than the compact definition. */
  readonly expandable: boolean
}

/** One declaration as a page presents it: its model, and the anchor of its home on that page. */
export interface DefinitionView {
  readonly model: DeclarationModel
  /** Whether the definition at `address` offers more detail: the declaration's, or one of its callable signatures (`definitions`). */
  readonly availability: (address: string) => DeclarationAvailability
  /** Undefined for the page's own declaration; otherwise its section or supporting anchor. */
  readonly anchor: string | undefined
  /**
   * Markdown documentation, rendered where it was written: in `context` for a
   * signature's or a method's, which may be another declaration's (an
   * inherited signature's author, the origin of adopted or attributed
   * documentation); in the declaration's own file otherwise.
   */
  readonly documentation: (markdown: string, context?: DocumentationContext) => string
  /** Whether Files has a page for `file`, which an inherited signature's source may be written in. */
  readonly hasSourcePage: (file: string) => boolean
}

/** A declaration presented with the supporting definitions its page shows after it. */
export interface PresentedDeclaration {
  readonly definition: DefinitionView
  readonly supporting: readonly DefinitionView[]
}

interface Rendering {
  readonly highlighter: CodeHighlighter
  readonly fragments: FragmentContext
}

/** What rendering the definitions of one page shares. */
interface PageRendering extends Rendering {
  /** The legacy addresses the page still answers to, by the id of the row each names (`pageLegacyAddresses`). */
  readonly legacy: ReadonlyMap<string, string>
}

/** A declaration's own page: summary, definition, members, then its supporting definitions. */
export function renderDeclarationPage(url: string, presented: PresentedDeclaration, module: CatalogModule, rendering: Rendering): Markup {
  const { model } = presented.definition
  const page: PageRendering = { ...rendering, legacy: pageLegacyAddresses([presented]) }
  return html`<div class="page-title"><ol class="breadcrumb" aria-label="Breadcrumb"><li><a href="${relativeUrl(url, module.url)}">${module.title}</a></li></ol><h1>${model.name}</h1></div>
${definitionContent(url, presented.definition, page)}${supportingDefinitions(url, presented, page)}`
}

/** An authored `@page`: each declaration is a section with its own definition and supporting definitions. */
export function renderGroupPage(
  url: string,
  title: string,
  sections: readonly PresentedDeclaration[],
  module: CatalogModule,
  rendering: Rendering,
): Markup {
  const page: PageRendering = { ...rendering, legacy: pageLegacyAddresses(sections) }
  return html`<div class="page-title"><ol class="breadcrumb" aria-label="Breadcrumb"><li><a href="${relativeUrl(url, module.url)}">${module.title}</a></li></ol><h1>${title}</h1></div>
${sections.map(
  (section) =>
    html`<section class="reference-section" aria-labelledby="${section.definition.anchor ?? ''}">${definitionHeading(section.definition, 'section-name')}${definitionContent(url, section.definition, page)}${supportingDefinitions(url, section, page)}</section>`,
)}`
}

function supportingDefinitions(url: string, presented: PresentedDeclaration, rendering: PageRendering): Markup | string {
  if (!presented.supporting.length) return ''
  return html`<section class="supporting-types" aria-label="Supporting types">${presented.supporting.map(
    (view) => html`<section class="supporting-type">${definitionHeading(view, 'supporting-name')}${definitionContent(url, view, rendering)}</section>`,
  )}</section>`
}

/** An embedded definition is named by its kind icon and name; its anchor is its home. */
function definitionHeading(view: DefinitionView, className: string): Markup {
  const anchor = view.anchor ?? view.model.anchor
  return html`<h2 class="${className}" id="${anchor}">${raw(symbolIcon({ kind: view.model.kind, modifiers: [] }, { treatment: 'compact' }))}<code>${view.model.name}</code>${permalink(anchor, view.model.name)}</h2>`
}

/** A hover-revealed link to this place on the page. */
function permalink(anchor: string, label: string): Markup {
  return html`<a class="permalink" href="#${anchor}" aria-label="Permalink to ${label}" title="Permalink">${raw(actionIcon('link'))}</a>`
}

/**
 * Members are listed when they say more than the definition does: some member is
 * documented, has a return type the reader can expand, relates to a type it extends, or is absent from the
 * definition (an inherited member, or any member of a class, whose definition
 * stops at its heritage). When listed, every member is, in source order, with
 * its relationships and documentation beneath it: a declaration's instance
 * members, then a class's static members, which read as TypeScript writes
 * them, `static` first.
 */
function listsMembers(view: DefinitionView): boolean {
  return view.model.members.some((member) => {
    if (!member.shownInDefinition) return true
    if (member.kind === 'property') return member.summary.length > 0 || member.relationships.length > 0
    if (member.documentation) return true
    return member.attributed.length > 0 || member.signatures.some((signature) =>
      signature.documentation || signature.relationships.length || callableParts(signature, false).length || expandableMethod(view, signature),
    )
  })
}

/**
 * A member's relationships as one line under its signature. A kind is the word
 * a reader is told, said once before the types it holds for: `overrides Parent
 * · implements ContractA, ContractB`. A type the documentation presents links
 * to its own member. The type whose documentation a method reads as its own,
 * where nothing else on the line names it, is told last: `from Worker ·
 * documentation from WorkContract`.
 */
function memberRelationships(relationships: readonly MemberRelationship[], fragments: FragmentContext): Markup | string {
  if (!relationships.length) return ''
  const kinds: { readonly kind: MemberRelationship['kind']; readonly types: MemberRelationship[] }[] = []
  for (const relationship of relationships) {
    const last = kinds.at(-1)
    if (last?.kind === relationship.kind) last.types.push(relationship)
    else kinds.push({ kind: relationship.kind, types: [relationship] })
  }
  const type = ({ type, target }: MemberRelationship) => {
    const href = target && fragments.href(target)
    return href ? html`<a href="${href}"><code>${type}</code></a>` : html`<code>${type}</code>`
  }
  return html`<p class="member-relationships">${kinds.map(
    ({ kind, types }, position) =>
      html`${position ? ' · ' : ''}<span class="member-relationship" data-relationship="${kind}">${kind === 'documentation' ? 'documentation from' : kind} ${types.map((related, index) => html`${index ? ', ' : ''}${type(related)}`)}</span>`,
  )}</p>`
}

/** What rendering one definition's content shares: its view, and how its fragments and its prose become markup. */
interface Content {
  readonly url: string
  readonly view: DefinitionView
  readonly fragments: FragmentContext
  readonly fragment: (value: Fragment) => Markup
  /** Authored Markdown rendered where it was written (`DefinitionView.documentation`). */
  readonly rendered: (markdown: string, context?: DocumentationContext) => Markup
  /** The same, as a block of prose. */
  readonly prose: (markdown: string, context?: DocumentationContext) => Markup
  /** The legacy address the page still answers to for the definition's row at `anchor`, as markup for the row (`legacyAnchor`). */
  readonly legacy: (anchor: string) => Markup | string
}

/**
 * The legacy addresses a page still answers to (`legacyAddresses`), by the
 * id of the row each names. The rows are all the page's: its definitions'
 * and their supporting definitions', each address under its definition's
 * anchor, as the page writes it. So a legacy address that rows of two
 * definitions had on this page names neither: `supporting-options-flag` was
 * a row of `options` shown here, and may have been a member of the page's
 * own declaration too.
 */
function pageLegacyAddresses(presented: readonly PresentedDeclaration[]): ReadonlyMap<string, string> {
  const views = presented.flatMap(({ definition, supporting }) => [definition, ...supporting])
  return legacyAddresses(
    views.flatMap(({ model, anchor }) =>
      addressedRows(model).map(({ address, legacy }) => ({ address: memberAnchor(anchor, address), legacy: legacy === undefined ? undefined : memberAnchor(anchor, legacy) })),
    ),
  )
}

/**
 * A row's legacy address, for a link that still says it: an empty named
 * anchor in the row.
 *
 * It is a name and not an id. A browser looks for an element with the
 * fragment as its id first, anywhere on the page, and for a named anchor
 * only when there is none. So a legacy address never takes a link from
 * anything the page addresses by that id, and adds no id to the page.
 */
function legacyAnchor(legacy: string | undefined): Markup | string {
  return legacy === undefined ? '' : html`<a class="member-anchor" name="${legacy}"></a>`
}

function definitionContent(url: string, view: DefinitionView, rendering: PageRendering): Markup {
  const { model, documentation } = view
  const { highlighter, fragments } = rendering
  const content: Content = {
    url,
    view,
    fragments,
    fragment: (value) => raw(fragmentMarkup(highlighter, value, fragments, model.contexts)),
    rendered: (markdown, context) => raw(documentation(markdown, context)),
    prose: (markdown, context) => html`<div class="prose">${raw(documentation(markdown, context))}</div>`,
    legacy: (anchor) => legacyAnchor(rendering.legacy.get(memberAnchor(view.anchor, anchor))),
  }
  const embedded = view.anchor !== undefined
  // The summary says what the declaration is for before the definition shows its shape.
  const summary = model.summary.length ? html`<div class="prose summary">${model.summary.map((part) => raw(documentation(part.documentation, part.context)))}</div>` : ''
  // Where the declaration's own documentation says to read next, as the original's See also.
  const seeAlso =
    model.seeAlso.length && !embedded
      ? html`<section class="member-section see-also"><h2 id="see">See also</h2><ul>${model.seeAlso.map((reference) => html`<li>${raw(inlineDocumentation(documentation(reference, model.seeAlsoContext)))}</li>`)}</ul></section>`
      : ''
  if (model.signatures.length) return html`${summary}${functionContent(content, model.signatures)}${seeAlso}`

  const listed = listsMembers(view)
  // A declaration from an installed package has no page in Files; it is named by its package path.
  const definition = definitionBlock(content, {
    id: model.anchor,
    address: model.qualifiedName,
    label: model.name,
    signature: model.signature,
    source: sourceReference(url, model.source, model.source.mapped || isRecognizedSource(model.source.file)),
  })
  // Without a member list, its addresses lead to the compact definition.
  // Constructors always have their own rows, even when there are no other members.
  const constructorAnchors = new Set(model.construction?.constructors.map((constructor) => constructor.anchor))
  const anchors = listed
    ? ''
    : rowAnchors(model).filter((anchor) => !constructorAnchors.has(anchor)).map((anchor) => html`<span class="member-anchor" id="${memberAnchor(view.anchor, anchor)}"></span>${content.legacy(anchor)}`)
  const sections: Markup[] = []
  const memberList = (title: string, members: readonly MemberModel[]) => {
    if (!members.length) return
    // Embedded definitions list members without repeating section headings.
    sections.push(
      html`<section class="member-section">${embedded ? '' : html`<h2>${title}</h2>`}<ul class="members">${members.map((member) => (member.kind === 'method' ? methodRows(content, member) : propertyRow(content, member)))}</ul></section>`,
    )
  }
  if (model.construction) sections.push(constructionSection(content, model.construction))
  if (listed) {
    const members = (side: MemberSide, kind: MemberModel['kind']) => model.members.filter((member) => member.side === side && member.kind === kind)
    memberList('Properties', members('instance', 'property'))
    memberList('Methods', members('instance', 'method'))
    memberList('Static properties', members('static', 'property'))
    memberList('Static methods', members('static', 'method'))
  }
  return html`${summary}<section class="declaration" data-member-kind="${model.kind}">${anchors}${definition}</section>${sections}${seeAlso}`
}

/**
 * A definition as its page publishes it: compact, with the controls its
 * element reveals when a reader can change its level, its source and Copy.
 * `address` names it to the reader's client and to the expansion it asks for.
 */
function definitionBlock(
  { view, fragment }: Content,
  definition: { readonly id: string; readonly address: string; readonly label: string; readonly signature: Fragment; readonly source: Markup },
): Markup {
  const { id, address, label } = definition
  const expandable = view.availability(address).expandable
  return html`<harness-declaration class="definition" id="${id}" role="region" aria-label="Definition of ${label}" data-declaration="${address}" data-expandable="${String(expandable)}">
<div class="definition-controls">
<div class="expansion-controls" hidden><harness-expansion-controls></harness-expansion-controls><span class="expansion-status" aria-live="polite">Compact definition</span></div>
<span class="source-control"><button type="button" class="definition-action" popovertarget="${id}-source" aria-label="Source for ${label}" title="Source for ${label}">${raw(actionIcon('code-xml'))}</button><div id="${id}-source" class="source-popover" popover="auto">${definition.source}</div></span>
<button type="button" class="definition-action copy-definition" aria-label="Copy definition of ${label}" title="Copy definition" hidden>${raw(actionIcon('copy'))}</button>
<span class="copy-status" aria-live="polite"></span>
</div>
<div class="definition-body" id="${id}-definition"><span class="definition-symbol">${raw(symbolIcon({ kind: view.model.kind, modifiers: [] }, { treatment: 'detail' }))}</span><pre class="signature highlighted" data-level="0"><code>${fragment(definition.signature)}</code></pre></div>
</harness-declaration>`
}

/**
 * A function's signatures. One signature that its introduction documents is
 * the page's definition, and its parts are the page's sections, as they have
 * been. Signatures documented apart from their introduction
 * (`documentedApart`) are each a definition of their own, in overload order,
 * with its own summary and parts beneath it: what a reader expands, copies
 * or follows to its source is the overload it documents.
 */
function functionContent(content: Content, signatures: readonly CallableModel[]): Markup {
  const { view, prose } = content
  const { model } = view
  const embedded = view.anchor !== undefined
  const definition = (signature: CallableModel, position: number) =>
    definitionBlock(content, {
      id: signature.anchor,
      address: definitionAddress(model.qualifiedName, position),
      label: signature.label,
      signature: signature.signature,
      source: signatureSource(content, signature) ?? sourceReference(content.url, model.source, model.source.mapped || isRecognizedSource(model.source.file)),
    })
  if (!documentedApart(signatures)) {
    const [signature] = signatures as [CallableModel]
    // Embedded definitions list parts without repeating section headings; an example still says what it is.
    const sections = callableParts(signature, true).map(
      ({ title, part }) =>
        html`<section class="member-section">${embedded ? (part.kind === 'example' ? partLabel(title) : '') : html`<h2>${title}</h2>`}${partContent(content, signature, part, true)}</section>`,
    )
    return html`<section class="declaration" data-member-kind="${model.kind}">${definition(signature, 0)}</section>${sections}`
  }
  return html`${signatures.map((signature, position) => {
    const parts = labelledParts(content, signature, callableParts(signature, true), true)
    return html`<section class="declaration overload" data-member-kind="${model.kind}" aria-label="${signature.label}">${definition(signature, position)}${
      signature.documentation || parts
        ? html`<div class="overload-documentation">${signature.documentation ? prose(signature.documentation, signature.context) : ''}${parts ? html`<div class="callable-parts">${parts}</div>` : ''}</div>`
        : ''
    }</section>`
  })}`
}

/**
 * Whether a callable's signatures have documentation of their own beside
 * what introduces them all: several signatures, or one whose implementation
 * says something too.
 */
function documentedApart(signatures: readonly CallableModel[]): boolean {
  return signatures.length > 1 || signatures.some((signature) => signature.documentation !== '')
}

/** One documented part of a signature. */
type CallablePart =
  | { readonly kind: 'type-parameters' }
  | { readonly kind: 'parameters' }
  | { readonly kind: 'returns' }
  | { readonly kind: 'example'; readonly markdown: string }

/**
 * The parts of a signature its documentation has, in the order a reader
 * meets them. `complete` lists every parameter and the return type, as a
 * function's page does; a row's signature already names them, so its parts
 * are only what its author said about them.
 */
function callableParts(callable: CallableModel, complete: boolean): readonly { readonly title: string; readonly part: CallablePart }[] {
  const documented = (models: readonly { readonly documentation: string }[]) => (complete ? models.length > 0 : models.some((model) => model.documentation))
  return [
    ...(documented(callable.typeParameters) ? [{ title: 'Type Parameters', part: { kind: 'type-parameters' } as const }] : []),
    ...(documented(callable.parameters) ? [{ title: 'Parameters', part: { kind: 'parameters' } as const }] : []),
    ...(callable.returns && (complete || callable.returns.documentation) ? [{ title: 'Returns', part: { kind: 'returns' } as const }] : []),
    ...callable.examples.map((markdown) => ({ title: 'Example', part: { kind: 'example', markdown } as const })),
  ]
}

function partContent({ fragment, rendered, prose }: Content, callable: CallableModel, part: CallablePart, complete: boolean): Markup {
  const context = callable.context
  const row = (kind: 'type-parameter' | 'parameter', model: { readonly fragment: Fragment; readonly documentation: string }, id?: string) =>
    html`<li${id === undefined ? '' : html` id="${id}"`}><span class="row-icon">${raw(symbolIcon({ kind, modifiers: [] }, { treatment: 'compact' }))}</span><code class="parameter-signature highlighted">${fragment(model.fragment)}</code>${model.documentation ? prose(model.documentation, context) : ''}</li>`
  if (part.kind === 'type-parameters') return html`<ul class="parameters">${callable.typeParameters.map((parameter) => row('type-parameter', parameter, parameter.anchor))}</ul>`
  if (part.kind === 'parameters') return html`<ul class="parameters">${callable.parameters.map((parameter) => row('parameter', parameter))}</ul>`
  if (part.kind === 'example') return html`<div class="prose example">${rendered(part.markdown, context)}</div>`
  const returns = callable.returns!
  return html`${complete ? html`<p><code class="parameter-signature highlighted">${fragment(returns.fragment)}</code></p>` : ''}${returns.documentation ? prose(returns.documentation, context) : ''}`
}

/** A part's name inside a row or an overload, where a section heading would outrank what it belongs to; one level down inside an ancestor's row that a row shows. */
function partLabel(title: string, nested = false): Markup {
  return nested ? html`<h4 class="member-part">${title}</h4>` : html`<h3 class="member-part">${title}</h3>`
}

function labelledParts(
  content: Content,
  callable: CallableModel,
  parts: readonly { readonly title: string; readonly part: CallablePart }[],
  complete: boolean,
  nested = false,
): Markup | string {
  if (!parts.length) return ''
  return html`${parts.map(({ title, part }) => html`${partLabel(title, nested)}${partContent(content, callable, part, complete)}`)}`
}

/** Where a signature is written, as a link to its line, when it has an authored source. */
function signatureSource({ url, view }: Content, callable: CallableModel): Markup | undefined {
  return callable.source && sourceReference(url, callable.source, view.hasSourcePage(callable.source.file))
}

/** Where something is written: a link to its line in Files, or its package path where Files has no page for it. */
function sourceReference(url: string, source: { readonly file: string; readonly line: number }, published: boolean): Markup {
  const location = html`${raw(siteIcon(sectionIcons.source, 14))}<span><code>${sourceLabel(source.file)}</code>:${source.line}</span>`
  return published
    ? html`<a href="${relativeUrl(url, `${pagePaths.sourceFile(source.file)}#L${source.line}`)}">${location}</a>`
    : html`<span class="installed-source">${location}</span>`
}

function propertyRow(content: Content, member: PropertyModel): Markup {
  const { view, fragments, fragment, prose } = content
  return html`<li id="${memberAnchor(view.anchor, member.anchor)}" class="member">${content.legacy(member.anchor)}<span class="row-icon">${raw(symbolIcon(memberIcon(member), { treatment: 'compact' }))}</span><code class="member-signature highlighted">${fragment(member.fragment)}</code>${memberRelationships(member.relationships, fragments)}${member.summary.map((part) => prose(part.documentation, part.context))}</li>`
}

/**
 * A method's rows. One signature that its introduction documents is one
 * row: its signature, then what introduces it. Signatures documented apart
 * from their introduction (`documentedApart`) are each a row with its own
 * summary; when their implementation says something of them all, a row
 * naming the method says it first.
 */
function methodRows(content: Content, member: MethodModel): readonly Markup[] {
  const icon = raw(symbolIcon(memberIcon(member), { treatment: 'compact' }))
  // What its origins say of an undocumented method belongs to the method: under its one signature, or with what introduces several.
  const attributed = member.attributed.length ? html`${member.attributed.map((origin) => attributedDocumentation(content, member.name, icon, origin))}` : undefined
  const [first] = member.signatures
  if (!documentedApart(member.signatures) && first) return [callableRow(content, first, { icon, summary: member.documentation, summaryContext: member.context, attributed })]
  const rows = member.signatures.map((signature) => callableRow(content, signature, { icon, summary: signature.documentation }))
  if (!member.documentation && !attributed) return rows
  return [introductionRow(content, member.name, icon, member, attributed), ...rows]
}

/** The row that names a method before its signatures, with what is said of them all, read where that was written. */
function introductionRow(content: Content, name: string, icon: Markup, { documentation, context }: MethodDocumentation, attributed?: Markup, origin?: MemberRelationship): Markup {
  const said = documentation ? content.prose(documentation, context) : ''
  return html`<li class="member member-introduction"><span class="row-icon">${icon}</span><code class="member-signature">${name}</code>${origin ? memberRelationships([origin], content.fragments) : ''}${said}${attributed ? html`<div class="callable-parts">${attributed}</div>` : ''}</li>`
}

/**
 * One origin's documentation of a method, where it cannot be read as said
 * of the method (`DocumentationSelection`): the origin's rows, as the
 * origin's page shows them, each naming where it is from and read where the
 * origin wrote it. A method with several origins shows each in turn, in the
 * order its declaration's clauses name them, and chooses none. They are not
 * rows of this declaration: none has an address here.
 *
 * The heading names the origin and says no more of it. Whether the method
 * is inherited from it, replaces it or promises it as a contract is what
 * the method's own relationships say.
 */
function attributedDocumentation(content: Content, name: string, icon: Markup, attributed: AttributedDocumentation): Markup {
  const [first] = attributed.signatures
  const rows =
    !documentedApart(attributed.signatures) && first
      ? [callableRow(content, first, { icon, summary: attributed.documentation, summaryContext: attributed.context, nested: true })]
      : [
          ...(attributed.documentation ? [introductionRow(content, name, icon, attributed, undefined, attributed.origin)] : []),
          ...attributed.signatures.map((signature) => callableRow(content, signature, { icon, summary: signature.documentation, nested: true })),
        ]
  const from = attributed.origin ? html`<code>${attributed.origin.type}</code>` : 'an unnamed class'
  return html`<h3 class="member-part documentation-origin">Documentation from ${from}</h3><ul class="members inherited-documentation" data-route="${attributed.route}">${rows}</ul>`
}

function expandableMethod(view: DefinitionView, callable: CallableModel): string | undefined {
  if (!callable.hoverSite) return undefined
  const address = methodDefinitionAddress(view.model.qualifiedName, callable.anchor)
  return view.availability(address).expandable ? address : undefined
}

/**
 * One signature as a row, for a method or a constructor: the signature, where
 * it comes from, its summary, then what its author said beyond the signature
 * (documented parameters, a documented return, examples) and the line it is
 * written on. An inherited signature keeps its origin's prose and examples as
 * written there, under the line that names the origin.
 */
function callableRow(
  content: Content,
  callable: CallableModel,
  row: {
    readonly icon: Markup
    readonly summary: string
    /** Where the summary was written, for one that is a method's introduction; a signature's own is read with the rest of its documentation. */
    readonly summaryContext?: DocumentationContext | undefined
    readonly kind?: 'constructor'
    /** Its origins' documentation of the method, shown under a signature that is undocumented itself (`attributedDocumentation`). */
    readonly attributed?: Markup | undefined
    /** The row is an origin's, shown inside the row of a method here: it has no address on this page. */
    readonly nested?: boolean
  },
): Markup {
  const { view, fragments, fragment, prose } = content
  const source = signatureSource(content, callable)
  const parts = labelledParts(content, callable, callableParts(callable, false), false, row.nested)
  const details = parts || row.attributed || source ? html`<div class="callable-parts">${parts}${row.attributed ?? ''}${source ? html`<p class="member-source">${source}</p>` : ''}</div>` : ''
  const classes = row.kind === 'constructor' ? { row: 'member constructor', signature: 'member-signature constructor-signature highlighted' } : { row: 'member', signature: 'member-signature highlighted' }
  const address = row.nested ? '' : html` id="${memberAnchor(view.anchor, callable.anchor)}"`
  // An origin's row has its origin's address and is no row of this page: only the page's own rows answer to a legacy address.
  const legacy = row.nested ? '' : content.legacy(callable.anchor)
  const code = html`<code class="${classes.signature}">${fragment(callable.signature)}</code>`
  const target = row.nested ? undefined : expandableMethod(view, callable)
  const signature = target
    ? html`<harness-declaration class="method-reading" role="group" aria-label="Definition of ${callable.label}" data-declaration="${target}" data-expandable="true"><div class="definition-body"><pre class="signature" data-level="0">${code}</pre></div><div class="expansion-controls" hidden><harness-expansion-controls></harness-expansion-controls><span class="expansion-status" aria-live="polite">Compact definition</span></div></harness-declaration>`
    : code
  return html`<li${address} class="${classes.row}">${legacy}<span class="row-icon">${row.icon}</span>${signature}${memberRelationships(callable.relationships, fragments)}${row.summary ? prose(row.summary, row.summaryContext ?? callable.context) : ''}${details}</li>`
}

/**
 * How the class is constructed: who may, said in words, then each constructor
 * as a row (`callableRow`).
 */
function constructionSection(content: Content, construction: ConstructionModel): Markup {
  const { view } = content
  const icon = raw(symbolIcon({ kind: 'constructor', modifiers: [] }, { treatment: 'compact' }))
  const access = constructionAccess(view.model.name, construction)
  return html`<section class="member-section constructors">${view.anchor === undefined ? html`<h2>Constructors</h2>` : ''}${
    access ? html`<p class="construction-access" data-access="${construction.access}" data-abstract="${String(construction.abstract)}">${access}</p>` : ''
  }${
    construction.constructors.length
      ? html`<ul class="members">${construction.constructors.map((constructor) => callableRow(content, constructor, { icon, summary: constructor.documentation, kind: 'constructor' }))}</ul>`
      : ''
  }</section>`
}

/**
 * Who may construct the class, when it is not simply any caller. The sentence
 * says it without the reader knowing what a modifier or an icon means; the
 * rows beneath then show the declaration a subclass calls, not a `new` call.
 */
function constructionAccess(name: string, construction: ConstructionModel): Markup | undefined {
  const { access, abstract, constructors } = construction
  const one = constructors.length === 1
  if (access === 'private') return html`<code>${name}</code> has a private constructor: it is called only from inside <code>${name}</code>.`
  if (abstract && access === 'protected')
    return html`<code>${name}</code> is abstract and ${one ? 'its constructor is' : 'its constructors are'} protected: only a subclass can call ${one ? 'it' : 'them'}, through <code>super</code>.`
  if (abstract)
    return html`<code>${name}</code> is abstract: <code>new ${name}</code> is not available. A subclass calls ${one ? 'this constructor' : 'these constructors'} through <code>super</code>.`
  if (access === 'protected')
    return html`${one ? 'This constructor is' : 'These constructors are'} protected: only <code>${name}</code> and its subclasses can call ${one ? 'it' : 'them'}.`
  return undefined
}

/** A one-paragraph reference, rendered as Markdown, without its paragraph. */
function inlineDocumentation(rendered: string): string {
  return rendered.trim().replace(/^<p>([\s\S]*)<\/p>$/, '$1')
}

function memberIcon(member: MemberModel): SymbolIconDescription {
  return { kind: member.kind, modifiers: member.kind === 'property' && member.readonly ? ['readonly'] : [] }
}

function kindIcon(kind: ApiKind): Markup {
  return raw(symbolIcon({ kind, modifiers: [] }, { treatment: 'compact' }))
}

/**
 * The page outline names each documented part with the same kind icon it has on
 * the page. Supporting definitions follow under their own label.
 */
export function declarationOutline(presented: readonly PresentedDeclaration[], group: boolean): OutlineItem[] {
  const items: OutlineItem[] = []
  for (const { definition, supporting } of presented) {
    const { model } = definition
    if (group) items.push({ href: `#${definition.anchor ?? model.anchor}`, label: model.name, level: 1, code: true, icon: kindIcon(model.kind) })
    const level = group ? 2 : 1
    if (!group) {
      const icon = (description: SymbolIconDescription) => raw(symbolIcon(description, { treatment: 'compact' }))
      // A function's overloads are each named, with their type parameters under them; one signature is the page itself.
      const overloaded = model.signatures.length > 1
      for (const signature of model.signatures) {
        if (overloaded) items.push({ href: `#${signature.anchor}`, label: signature.label, level, code: true, icon: kindIcon(model.kind) })
        items.push(
          ...signature.typeParameters.flatMap((parameter) =>
            parameter.anchor === undefined
              ? []
              : [{ href: `#${parameter.anchor}`, label: parameter.name, level: overloaded ? level + 1 : level, code: true, icon: icon({ kind: 'type-parameter', modifiers: [] }) }],
          ),
        )
      }
      const row = (callable: CallableModel, description: SymbolIconDescription) => ({
        href: `#${memberAnchor(definition.anchor, callable.anchor)}`,
        label: callable.label,
        level,
        code: true,
        icon: icon(description),
      })
      items.push(...(model.construction?.constructors ?? []).map((constructor) => row(constructor, { kind: 'constructor', modifiers: [] })))
      if (listsMembers(definition)) {
        const entries = (side: MemberSide) =>
          model.members
            .filter((member) => member.side === side)
            .flatMap((member) =>
              member.kind === 'method'
                ? member.signatures.map((signature) => row(signature, memberIcon(member)))
                : [{ href: `#${memberAnchor(definition.anchor, member.anchor)}`, label: member.name, level, code: true, icon: icon(memberIcon(member)) }],
            )
        items.push(...entries('instance'))
        // The outline names a member by its name alone, so the class's own members follow under a label.
        const statics = entries('static')
        if (statics.length) items.push({ href: undefined, label: 'Static members', level }, ...statics)
      }
    }
    if (supporting.length) {
      if (!group) items.push({ href: undefined, label: 'Supporting types', level: 1 })
      for (const view of supporting)
        items.push({ href: `#${view.anchor ?? view.model.anchor}`, label: view.model.name, level, code: true, icon: kindIcon(view.model.kind) })
    }
  }
  return items
}

/** A row in a module's index: a declaration at its home, or one of the module's guides. */
export type ModuleEntry =
  | {
      readonly kind: 'declaration'
      readonly name: string
      readonly declaration: ApiKind
      readonly href: string
      readonly summary: string
    }
  | { readonly kind: 'guide'; readonly title: string; readonly href: string }

export interface ModuleSection {
  readonly label: string
  readonly entries: readonly ModuleEntry[]
}

/**
 * A module page: its authored prose, then each authored group as rows that name
 * the entry, say what it is for, and can be linked to directly.
 */
export function renderModulePage(
  module: CatalogModule,
  prose: string,
  introduction: { readonly href: string; readonly title: string } | undefined,
  sections: readonly ModuleSection[],
): { readonly main: Markup; readonly outline: OutlineItem[] } {
  const ids = new Map<string, number>()
  const unique = (base: string) => {
    const count = ids.get(base) ?? 0
    ids.set(base, count + 1)
    return count ? `${base}-${count}` : base
  }
  const outline: OutlineItem[] = []
  // A module without prose still leads to its introduction, as this reader's module
  // pages did before they rendered prose; authored prose introduces the module itself.
  const related =
    introduction && !prose
      ? html`<nav class="related" aria-label="Introduction to ${module.title}"><span class="related-icon">${raw(siteIcon(sectionIcons.api, 14))}</span><a href="${introduction.href}">${introduction.title}</a></nav>`
      : ''
  const rendered = sections.map((section) => {
    const id = unique(slug(section.label))
    outline.push({ href: `#${id}`, label: section.label, level: 1 })
    return html`<section class="member-section api-index-section"><h2 id="${id}">${section.label}${permalink(id, section.label)}</h2><axiomatic-layout><dl class="api-index" data-axm="PairList">${section.entries.map((entry) => {
      if (entry.kind === 'guide') {
        const row = unique(slug(entry.title))
        return html`<div class="api-index-entry guide-entry" id="${row}" data-axm-pair-row><dt><a href="${entry.href}"><span class="row-icon">${raw(siteIcon(sectionIcons.api, 14))}</span><span>${entry.title}</span></a>${permalink(row, entry.title)}</dt><dd></dd></div>`
      }
      const row = unique(slug(entry.name))
      return html`<div class="api-index-entry" id="${row}" data-axm-pair-row><dt><a href="${entry.href}"><span class="row-icon">${kindIcon(entry.declaration)}</span><code>${entry.name}</code></a>${permalink(row, entry.name)}</dt><dd class="prose">${raw(entry.summary)}</dd></div>`
    })}</dl></axiomatic-layout></section>`
  })
  return {
    main: html`<div class="page-title"><h1>${module.title}</h1>${related}</div>${prose ? html`<div class="prose module-prose">${raw(prose)}</div>` : ''}${rendered}`,
    outline,
  }
}

/** The documentation page a Files page's file or directory is the source of: its action, as in the original. */
export interface FileDocument {
  readonly href: string
  readonly label: string
  readonly section: 'getting-started' | 'api'
}

/** A view of one file among a source and its tests: Source, Tests. */
export interface FileView {
  readonly href: string
  readonly label: string
  /** The file's name, which the tab's label does not show. */
  readonly title: string
  readonly current: boolean
}

/** A directory above a Files page; it leads to the directory's page when there is one. */
export interface FileCrumb {
  readonly href: string | undefined
  readonly label: string
}

export interface FilePlace {
  /** The directories above, Files first, as the original's breadcrumbs showed them. */
  readonly crumbs: readonly FileCrumb[]
  readonly document?: FileDocument | undefined
  readonly views?: readonly FileView[]
  /** The file or directory at its source revision on GitHub, when the build knows the revision. */
  readonly github?: string | undefined
}

/**
 * A Files page's heading, as the original's (files/page.ts): the path as a
 * breadcrumb ending in the page's own name, then its actions, the documentation
 * it is the source of and GitHub. The full path is the page's heading for
 * assistive technology; the breadcrumb shows it.
 */
function fileTitle(path: string, place: FilePlace): Markup {
  const name = path.slice(path.lastIndexOf('/') + 1) || 'Files'
  const document = place.document
  const actions = [
    document
      ? html`<a class="file-document" data-axm-atom="wrap" data-doc-section="${document.section}" href="${document.href}">${document.label}${raw(siteIcon(document.section === 'api' ? sectionIcons.api : sectionIcons.guide, 14))}</a>`
      : '',
    place.github ? html`<a class="file-github" data-axm-atom="wrap" data-doc-section="github" href="${place.github}">GitHub${raw(githubIcon)}</a>` : '',
  ].filter(Boolean)
  const crumbs = html`<ol class="breadcrumb" aria-label="Breadcrumb"${raw(actions.length ? ' data-axm-atom="wrap"' : '')}>${place.crumbs.map((crumb) => (crumb.href === undefined ? html`<li><span>${crumb.label}</span></li>` : html`<li><a href="${crumb.href}">${crumb.label}</a></li>`))}<li aria-current="page"><span>${name}</span></li></ol>`
  const views = place.views && place.views.length > 1
    ? html`<nav class="file-views" aria-label="File views">${place.views.map(
        (view) => html`<a href="${view.href}" title="${view.title}"${raw(view.current ? ' aria-current="page"' : '')}>${view.label}</a>`,
      )}</nav>`
    : ''
  const heading = actions.length
    ? html`<axiomatic-layout><div class="file-heading" data-axm="Switcher" data-axm-attachment="distinct" data-axm-divider="row-only">${crumbs}<nav class="file-actions" aria-label="File actions" data-axm="Switcher" data-axm-attachment="related">${actions}</nav></div></axiomatic-layout>`
    : html`<div class="file-heading">${crumbs}</div>`
  return html`<h1 class="file-title">${path || 'Files'}</h1>${heading}${views}`
}

/**
 * A source file as rows. Each row is a block, so the row is what lays out the
 * line. It ends with its line's newline, which a block's end does not show as
 * another line but which copying keeps, so copied source has its empty lines.
 * Text between rows would be shown as a second, empty line inside `pre`.
 */
interface SourceImports {
  readonly lines: ImportLines
  readonly summary: string
}

function sourceListing(file: string, lines: readonly string[], inspectable: boolean, id = '', imports?: SourceImports): Markup {
  const rows = lines.map((line, index) =>
    html`<span class="source-line" id="L${index + 1}"><a class="line-number" href="#L${index + 1}" aria-label="Line ${index + 1}">${index + 1}</a><span class="line-text">${raw(line)}</span>\n</span>`.text)
  const code = imports ? foldImportLines(rows, imports.lines, {
    key: 'source-imports', summary: `<a class="line-number" href="#L${imports.lines.start + 1}" aria-label="Line ${imports.lines.start + 1}">${imports.lines.start + 1}</a>${imports.summary}`, separator: '',
  }) : rows.join('')
  // Copy reads only original source rows; the collapsed summary is never a row.
  return html`<div class="source-listing"${raw(id ? ` id="${id}"` : '')}${raw(inspectable ? html` data-inspection-file="${file}"`.text : '')}><div class="code-actions"><button type="button" class="copy-code" data-copy-source aria-label="Copy complete source"><span>Copy</span></button></div><pre class="highlighted${imports ? ' has-import-fold' : ''}"><code>${raw(code)}</code></pre></div>`
}

export function renderSourcePage(file: string, lines: readonly string[], inspectable: boolean, place: FilePlace = { crumbs: [] }, imports?: SourceImports): Markup {
  return html`${fileTitle(sourceLabel(file), place)}
${sourceListing(file, lines, inspectable, '', imports)}`
}

/**
 * A Markdown file in Files, as the original presented it: rendered as a reader
 * would read it, with its source a toggle away. A source line's address opens the
 * source (reader/page-controls.ts).
 */
export function renderMarkdownFilePage(file: string, rendered: string, lines: readonly string[], place: FilePlace): Markup {
  return html`${fileTitle(file, place)}
<div class="markdown-views" role="group" aria-label="File view"><button type="button" data-markdown-view="rendered" aria-pressed="true" aria-controls="file-rendered">Rendered</button><button type="button" data-markdown-view="source" aria-pressed="false" aria-controls="file-source">Source</button></div>
<article class="prose file-rendered" id="file-rendered">${raw(rendered)}</article>
<div class="file-source" id="file-source" hidden>${sourceListing(file, lines, false)}</div><noscript><style>#file-source[hidden]{display:block}</style></noscript>`
}

/**
 * A valid JSON file in Files: rendered interactively via `<typebook-json>`,
 * with its syntax-highlighted source a toggle away. A source line's address
 * (`#L12`) opens the source (reader/page-controls.ts).
 */
export function renderJsonFilePage(file: string, text: string, lines: readonly string[], place: FilePlace): Markup {
  const label = file.slice(file.lastIndexOf('/') + 1)
  return html`${fileTitle(sourceLabel(file), place)}
<div class="markdown-views" role="group" aria-label="File view"><button type="button" data-markdown-view="rendered" aria-pressed="true" aria-controls="file-rendered">Rendered</button><button type="button" data-markdown-view="source" aria-pressed="false" aria-controls="file-source">Source</button></div>
<div class="file-rendered json-file-rendered" id="file-rendered" data-json-view data-json="${text.trim()}" data-json-label="${label}" data-json-identity="file:${file}"><typebook-json><pre class="json-fallback">${text}</pre></typebook-json></div>
<div class="file-source" id="file-source" hidden>${sourceListing(file, lines, false)}</div><noscript><style>#file-rendered{display:none}#file-source[hidden]{display:block}</style></noscript>`
}

export function renderPlaceholder(title: string, message: string): Markup {
  return html`<div class="page-title"><h1>${title}</h1></div><p class="placeholder">${message}</p>`
}

/** The full search page: the shared search view, which reads its query from the address. */
export function renderSearchPage(url: string): Markup {
  return html`<div class="search-page"><harness-documentation-search></harness-documentation-search><noscript>Search requires JavaScript. Browse the <a href="${relativeUrl(url, pagePaths.home)}">API reference</a>.</noscript></div>`
}

/** A Getting started page in its sequence: the authored chapter, then the way on. */
export interface ChapterPlace {
  readonly step: string | undefined
  readonly previous: { readonly href: string; readonly title: string } | undefined
  /** The next chapter, or the API reference after the last one. */
  readonly next: { readonly href: string; readonly title: string; readonly label: 'Continue' | 'Return' }
}

export function renderChapter(place: ChapterPlace, body: RenderedMarkdown): Markup {
  const eyebrow = ['Getting started', place.step].filter(Boolean).join(' / ')
  const nav = place.previous
    ? html`<axiomatic-layout><nav class="chapter-nav" aria-label="Chapter navigation" data-axm="Switcher" data-axm-allocation="equal" data-axm-attachment="distinct"><a rel="prev" href="${place.previous.href}" data-axm="Stack" data-axm-attachment="tight" data-axm-enclosure="card"><small data-axm-atom>← Previous</small>${navigationLabel(place.previous.title, '', { atom: 'container' })}</a><a rel="next" href="${place.next.href}" data-axm="Stack" data-axm-attachment="tight" data-axm-enclosure="card"><small data-axm-atom>${place.next.label} →</small>${navigationLabel(place.next.title, '', { atom: 'container' })}</a></nav></axiomatic-layout>`
    : html`<nav class="chapter-nav" aria-label="Chapter navigation"><a rel="next" href="${place.next.href}"><small>${place.next.label} →</small>${navigationLabel(place.next.title)}</a></nav>`
  return html`<p class="chapter-eyebrow">${eyebrow}</p><div class="prose chapter">${raw(body.html)}</div>${nav}`
}

/**
 * A directory in Files: where it is, and its README rendered when it has one, as
 * in the original; otherwise the entries it holds, in the tree's rows.
 */
export function renderDirectory(
  directory: string,
  content: { readonly readme: string } | { readonly entries: readonly Markup[] },
  place: FilePlace,
): Markup {
  const body = 'readme' in content
    ? html`<article class="prose file-rendered directory-readme">${raw(content.readme)}</article>`
    : html`<nav class="file-tree directory-files" aria-label="Files in this directory"><ul>${content.entries.map((row) => html`<li>${row}</li>`)}</ul></nav>`
  return html`${fileTitle(directory, place)}${body}`
}
