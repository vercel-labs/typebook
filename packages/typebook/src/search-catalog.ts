/**
 * The reader's current content as the original search's catalog (version 4).
 * Retrieval, the worker and the search views are the original reader's, used
 * unchanged from `src/search` and `src/shared/documentation-search`; these
 * ordinary functions only project what this reader already presents into
 * their records. Destinations are the pages this reader serves: declarations
 * at their homes, guide sections at the renderer's heading ids, files at their
 * source pages with exact lines.
 */
import type { CatalogModule } from './api-index.ts'
import type { AuthoredProse, DeclarationModel, DocumentationContext } from './declarations.ts'
import type { GuideDocument } from './guide-catalog.ts'
import { homeUrl, type Home } from './homes.ts'
import type { NavigationNode } from './navigation.ts'
import type {
  DocumentationCatalog,
  DocumentationRecord,
  PublishedFile,
  PublishedGuide,
  PublishedSymbol,
} from './search/model/catalog.ts'
import { guideContent } from './search/model/guide-content.ts'
import type { GuideMetadata } from './search/model/guide-metadata.ts'
import { memberAnchor, pagePaths } from './urls.ts'

/**
 * Authored Markdown rendered as its page renders it, with links resolved
 * where it was written: in `context`, which a method's or a constructor's
 * prose has when another declaration wrote it, or the declaration's own file.
 */
export type RenderProse = (markdown: string, context?: DocumentationContext) => Promise<string>

/** The complete prose of rendered documentation, paragraph by paragraph, without examples. */
export function prose(html: string): readonly string[] {
  return guideContent(html).flatMap((section) => section.paragraphs)
}

function firstSentence(text: string): string {
  return new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)[Symbol.iterator]().next().value?.segment.trim() ?? ''
}

export function symbolId(qualifiedName: string): string {
  return `symbol:${qualifiedName}`
}

/**
 * A presented declaration and its members, at the home where this reader shows
 * them. Members carry the anchors their rows have on that page. A class's
 * static member is named as code names it, `Class.member`, which is also how
 * this catalog names an instance member; the two are separate records, each
 * leading to its own row, and the static one says so.
 */
export async function declarationRecords(
  model: DeclarationModel,
  home: Home,
  render: RenderProse,
  /** Whether the declaration's file has a page in Files; declarations from dependencies do not. */
  publishedSource: boolean,
): Promise<readonly PublishedSymbol[]> {
  const url = homeUrl(home)
  // A function or a method is found by each overload's own summary, then by what its implementation says of them
  // all: the order its declarations are written in, so its first words are its first signature's. Each is rendered
  // where it was written, as its page renders it.
  const said = async (pieces: readonly AuthoredProse[]) =>
    (await Promise.all(pieces.filter((piece) => piece.documentation).map(async (piece) => prose(await render(piece.documentation, piece.context))))).flat()
  const paragraphs = await said([...model.signatures, ...model.summary])
  const declaration: PublishedSymbol = {
    id: symbolId(model.qualifiedName),
    kind: 'symbol',
    name: model.name,
    qualifiedName: model.qualifiedName,
    owner: model.module,
    title: model.name,
    summary: paragraphs[0] ?? '',
    text: paragraphs.join(' '),
    destination: { kind: 'api', label: model.qualifiedName, url },
    source: publishedSource ? {
      path: model.source.file,
      identity: model.qualifiedName,
      destination: {
        kind: 'definition',
        symbol: model.qualifiedName,
        label: model.source.file,
        url: `${pagePaths.sourceFile(model.source.file)}#L${model.source.line}`,
      },
    } : null,
  }
  const members = await Promise.all(model.members.map(async (member): Promise<PublishedSymbol> => {
    const memberParagraphs = await said(member.kind === 'method' ? [...member.signatures, member] : member.summary)
    const qualifiedName = `${model.qualifiedName}.${member.name}`
    const anchor = memberAnchor(home.anchor, member.anchor)
    return {
      // A record is its row's: code names a class's own member and its instances' alike, and a member may be given
      // the name another row would have, so the row's address in its declaration is what tells records apart.
      id: symbolId(`${model.qualifiedName}.${member.anchor}`),
      kind: 'symbol',
      name: member.name,
      qualifiedName,
      owner: model.qualifiedName,
      ...(member.side === 'static' ? { static: true as const } : {}),
      title: member.name,
      summary: memberParagraphs[0] ?? '',
      text: memberParagraphs.join(' '),
      destination: { kind: 'api', label: qualifiedName, url: `${home.page}#${anchor}` },
      source: null,
    }
  }))
  // A constructor the class itself writes and summarizes is found by what its author said about it and
  // its parameters. One it inherits is found at the class that wrote it; one without a summary has no
  // result of its own to show.
  const written = (model.construction?.constructors ?? []).filter((constructor) => !constructor.relationships.length && constructor.documentation)
  const constructors = await Promise.all(written.map(async (constructor): Promise<PublishedSymbol> => {
    const authored = [constructor.documentation, ...constructor.parameters.map((parameter) => parameter.documentation)].filter(Boolean)
    const constructorParagraphs = (await Promise.all(authored.map(async (markdown) => prose(await render(markdown, constructor.context))))).flat()
    const qualifiedName = `${model.qualifiedName}.${constructor.anchor}`
    return {
      id: symbolId(qualifiedName),
      kind: 'symbol',
      name: 'constructor',
      qualifiedName,
      owner: model.qualifiedName,
      title: constructor.label,
      summary: constructorParagraphs[0] ?? '',
      text: constructorParagraphs.join(' '),
      destination: { kind: 'api', label: qualifiedName, url: `${home.page}#${memberAnchor(home.anchor, constructor.anchor)}` },
      source: null,
    }
  }))
  return [declaration, ...constructors, ...members]
}

/** A module's page, as the owner its declarations are grouped under. */
export async function moduleRecord(module: CatalogModule, render: RenderProse): Promise<PublishedSymbol> {
  const paragraphs = module.prose ? prose(await render(module.prose)) : []
  return {
    id: symbolId(module.name),
    kind: 'symbol',
    name: module.name,
    qualifiedName: module.name,
    owner: null,
    title: module.title,
    summary: paragraphs[0] ?? '',
    text: paragraphs.join(' '),
    destination: { kind: 'api', label: module.title, url: module.url },
    source: null,
  }
}

export interface GuideInput {
  readonly document: GuideDocument
  /** The document's body as its page renders it. */
  readonly html: string
  readonly metadata: GuideMetadata
  /** Canonical qualified names for authored references, or undefined when unresolved. */
  readonly resolve: (reference: string) => string | undefined
  /** Modules whose overview this document is. */
  readonly introduces: readonly string[]
  readonly navigationLabels: readonly string[]
}

/**
 * A guide page and each of its sections below the title, as the original
 * catalog presents them. Section destinations use the ids the page's headings
 * have; authored `sections` relationships attach to the section they name.
 */
export function guideRecords(input: GuideInput): readonly PublishedGuide[] {
  const { document, html, metadata } = input
  const content = guideContent(html)
  const mentions = apiMentions(html)
  const explains = (references: readonly string[]) =>
    references.flatMap((reference) => {
      const name = input.resolve(reference)
      return name ? [symbolId(name)] : []
    })
  const page = { kind: 'guide' as const, label: document.title, url: document.url }
  const paragraphs = content.filter((section) => section.level <= 1).flatMap((section) => section.paragraphs)
  const sections = content
    .filter((section) => section.level > 1 && section.anchor)
    .map((section): PublishedGuide => {
      const url = `${document.url}#${encodeURIComponent(section.anchor)}`
      return {
        id: `guide:${url}`,
        kind: 'guide',
        title: section.title,
        summary: firstSentence(section.paragraphs[0] ?? ''),
        text: section.paragraphs.join(' '),
        paragraphs: section.paragraphs,
        within: page,
        explains: explains(metadata.sections.find((entry) => entry.anchor === section.anchor)?.explains ?? []),
        navigationLabels: [],
        mentions: [...new Set(mentions.get(section.anchor) ?? [])].map(symbolId),
        destination: { kind: 'guide', label: section.title, url },
      }
    })
  return [
    ...sections,
    {
      id: `guide:${document.url}`,
      kind: 'guide',
      title: document.title,
      summary: firstSentence(paragraphs[0] ?? ''),
      text: paragraphs.join(' '),
      paragraphs,
      within: null,
      explains: [...new Set([...explains(metadata.explains), ...input.introduces.map(symbolId)])],
      mentions: [...new Set([...mentions.values()].flat())].map(symbolId),
      navigationLabels: [...new Set(input.navigationLabels.filter((label) => label !== document.title))],
      destination: page,
    },
  ]
}

/**
 * Declarations the rendered prose links to, by the heading they appear under
 * (`''` before the first one). The page renderer marks API links with
 * `data-destination="api"` and names the declaration in the link's label.
 */
function apiMentions(html: string): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>()
  let section = ''
  for (const match of html.matchAll(/<h[1-6][^>]*\sid="([^"]*)"|data-destination="api"[^>]*aria-label="API reference: ([^"]+)"/g)) {
    if (match[1] !== undefined) section = match[1]
    else if (match[2]) found.set(section, [...(found.get(section) ?? []), match[2]])
  }
  return found
}

export function fileRecord(file: string): PublishedFile {
  return {
    id: `file:${file}`,
    kind: 'file',
    title: file.slice(file.lastIndexOf('/') + 1),
    path: file,
    summary: file,
    text: file,
    destination: { kind: 'file', label: file, url: pagePaths.sourceFile(file) },
  }
}

/** Labels the Documentation tree uses for each page, so a guide is found by the name a reader navigated by. */
export function navigationLabels(tree: readonly NavigationNode[]): ReadonlyMap<string, readonly string[]> {
  const labels = new Map<string, string[]>()
  const visit = (node: NavigationNode) => {
    if (node.url) labels.set(node.url, [...(labels.get(node.url) ?? []), node.label])
    node.children.forEach(visit)
  }
  tree.forEach(visit)
  return labels
}

export function searchCatalog(records: readonly (readonly DocumentationRecord[])[]): DocumentationCatalog {
  const unique = new Map<string, DocumentationRecord>()
  for (const group of records) for (const record of group) if (!unique.has(record.id)) unique.set(record.id, record)
  return { version: 4, records: [...unique.values()] }
}
