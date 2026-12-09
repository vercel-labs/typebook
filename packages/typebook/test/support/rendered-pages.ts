// What the tests of rendered reference pages share: a project written to a temporary Git work tree
// and read by a site with the native compiler, and ways to read a page as a reader does.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path/posix'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { CodeHighlighter } from '../../src/highlight.ts'
import { DocumentationSite } from '../../src/site.ts'
import { SourceTree } from '../../src/sources.ts'

export type Element = DefaultTreeAdapterMap['element']
export type Node = DefaultTreeAdapterMap['node']

export interface Project {
  readonly tree: SourceTree
  readonly site: DocumentationSite
  /** Closes the site and removes the project. */
  readonly close: () => Promise<void>
}

/**
 * A project of its own: `files` by their paths, with the configuration every
 * such project has, and `entryPoints` as its modules. Files publishes what
 * Git lists, and a relative link leads only to a published file, so the
 * project is a Git work tree.
 */
export async function writeProject(
  name: string,
  entryPoints: readonly string[],
  files: Readonly<Record<string, string>>,
  /** A check that writes many projects shares one highlighter among them. */
  highlighter?: CodeHighlighter,
): Promise<Project> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), `typebook-${name}-`)))
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], noEmit: true }, include: ['src'] }))
  write('documentation/typebook.json', JSON.stringify({ name: 'Fixture' }))
  write('documentation/typedoc.json', JSON.stringify({ tsconfig: '../tsconfig.json', entryPoints: entryPoints.map((file) => `../${file}`), readme: '../README.md' }))
  write('README.md', '# Fixture\n')
  for (const [file, text] of Object.entries(files)) write(file, text)
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  const tree = new SourceTree(root)
  const site = new DocumentationSite(tree, highlighter ?? (await CodeHighlighter.create()))
  return {
    tree,
    site,
    close: async () => {
      await site.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

export const isElement = (node: Node): node is Element => 'tagName' in node
export const attribute = (element: Element, name: string) => element.attrs.find((candidate) => candidate.name === name)?.value
export const hasClass = (element: Element, name: string) => (attribute(element, 'class') ?? '').split(/\s+/).includes(name)

export function all(node: Node, matches: (element: Element) => boolean): Element[] {
  const found = isElement(node) && matches(node) ? [node] : []
  return 'childNodes' in node ? [...found, ...node.childNodes.flatMap((child) => all(child, matches))] : found
}

/** What a reader reads of a page or a part of it: its text, each block on its own, without icons, buttons and what is hidden. */
export function text(node: Node): string {
  const read = (current: Node): string => {
    if (current.nodeName === '#text') return (current as DefaultTreeAdapterMap['textNode']).value
    if (!('childNodes' in current)) return ''
    if (isElement(current) && (current.tagName === 'svg' || current.tagName === 'button' || attribute(current, 'hidden') !== undefined)) return ''
    const inner = current.childNodes.map(read).join('')
    return isElement(current) && /^(p|div|li|ul|section|pre|h[1-6]|harness-declaration)$/.test(current.tagName) ? ` ${inner} ` : inner
  }
  return read(node).replace(/\s+/g, ' ').trim()
}

/** The line of `source` on which `written` begins, as a source link names it. */
export function line(source: string, written: string): number {
  const at = source.indexOf(written)
  assert.ok(at >= 0 && source.indexOf(written, at + 1) < 0, `${JSON.stringify(written)} is written once`)
  return source.slice(0, at).split('\n').length
}

export const byId = (node: Node, id: string) => all(node, (element) => attribute(element, 'id') === id)[0]
export const signatures = (node: Node) => all(node, (element) => hasClass(element, 'member-signature')).map(text)
export const hrefs = (node: Node) => all(node, (element) => element.tagName === 'a').map((link) => attribute(link, 'href'))

/** The page that presents a declaration, as the site renders it. */
export async function declarationPage(
  site: DocumentationSite,
  declaration: string,
): Promise<{ readonly url: string; readonly main: Node; readonly declarations: readonly string[]; readonly outline: Node }> {
  const home = (await site.caches.homes.get('')).value.homes[declaration]
  assert.ok(home, `${declaration} has a home`)
  const page = (await site.page(home.page)).value
  assert.ok(page?.kind === 'page' && page.found, `${home.page} is a page`)
  return { url: home.page, main: parseFragment(page.main), declarations: page.declarations, outline: parseFragment(page.outline) }
}
