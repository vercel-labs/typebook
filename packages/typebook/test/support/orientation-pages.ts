// What a reader finds of orientation maps in a rendered page: each marker beside its name, and
// the map the page publishes for the markers to open.
import assert from 'node:assert/strict'
import { parseFragment } from 'parse5'
import type { DocumentationSite } from '../../src/site.ts'
import { all, attribute, text, type Node } from './rendered-pages.ts'

export interface Marker {
  /** The name as the document shows it. */
  readonly label: string
  readonly href: string
  readonly pattern: string
  readonly role: string
}

export interface MapRole {
  readonly role: string
  /** The name the map shows for the declaration that fills the role. */
  readonly label: string
  readonly href: string
  readonly summary: string
  /** The links written in the explanation, in order. */
  readonly links: readonly { readonly label: string; readonly href: string }[]
}

export interface OrientationPage {
  readonly url: string
  readonly markers: readonly Marker[]
  /** Each published map's roles, by pattern, in the pattern's order. */
  readonly maps: Readonly<Record<string, readonly MapRole[]>>
}

const linkOf = (node: Node) => {
  const link = all(node, (element) => element.tagName === 'a')[0]
  assert.ok(link, 'a declaration in a map is an ordinary link')
  return { label: text(link), href: attribute(link, 'href') ?? '' }
}

/** The page at `url` as published, with its markers and maps. Rejects when the page cannot be rendered. */
export async function orientationPage(site: DocumentationSite, url: string): Promise<OrientationPage> {
  const answer = (await site.page(url)).value
  assert.ok(answer?.kind === 'page' && answer.found, `${url} is published`)
  const page = parseFragment(answer.main)
  const markers = all(page, (element) => element.tagName === 'harness-orientation-map').map((marker) => ({
    ...linkOf(marker),
    pattern: attribute(marker, 'data-pattern') ?? '',
    role: attribute(marker, 'current-role') ?? '',
  }))
  const maps = Object.fromEntries(
    all(page, (element) => attribute(element, 'data-orientation-pattern') !== undefined).map((template) => {
      assert.ok('content' in template, 'a map is published as a template')
      const roles = all(template.content as Node, (element) => attribute(element, 'data-role') !== undefined).map((section) => {
        const summary = all(section, (element) => attribute(element, 'data-summary') !== undefined)[0]
        assert.ok(summary, 'each role carries its declaration’s explanation')
        const links = all(summary, (element) => element.tagName === 'a').map((link) => ({ label: text(link), href: attribute(link, 'href') ?? '' }))
        return { role: attribute(section, 'data-role')!, ...linkOf(section), summary: text(summary), links }
      })
      return [attribute(template, 'data-orientation-pattern')!, roles]
    }),
  )
  return { url, markers, maps }
}

/** The text of the page a link on `from` leads to, and the fragment it names there. */
export async function followed(site: DocumentationSite, from: string, href: string): Promise<{ readonly url: string; readonly fragment: string; readonly text: string; readonly main: Node }> {
  const destination = new URL(href, `http://reader/${from}`)
  const url = decodeURIComponent(destination.pathname.slice(1))
  const answer = (await site.page(url)).value
  assert.ok(answer?.kind === 'page' && answer.found, `${href} leads to a published page`)
  const main = parseFragment(answer.main)
  return { url, fragment: destination.hash.slice(1), text: text(main), main }
}
