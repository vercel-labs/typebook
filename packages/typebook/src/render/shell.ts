import { defaultNavSections, matchSection, type NavSection } from '../configuration.ts'
import type { PageLayout } from '../frontmatter.ts'
import { html, raw, type Content, type Markup } from '../html.ts'
import { actionIcon, sectionIcons, siteIcon, treeIcon } from '../icons.ts'
import type { NavigationNode } from '../navigation.ts'
import type { FileNode } from '../source-files.ts'
import type { OrientationMap, OrientationMember } from '../orientation.ts'
import { packageManagerControl } from '../package-manager.ts'
import { pagePaths, relativeUrl } from '../urls.ts'
import { navigationLabel } from './navigation-label.ts'

export type Section = string

export interface Branding {
  readonly name: string
  readonly logo: { readonly light: string; readonly dark: string; readonly width: number; readonly height: number } | undefined
  readonly favicon: string | undefined
}

/** The parts of a page that a live update replaces together. */
export interface PageParts {
  readonly title: string
  /** Optional complete `<title>` override (replaces the default `${title} | ${branding.name}`). */
  readonly documentTitle?: string | undefined
  /** Optional `<meta name="description">` value. */
  readonly description?: string | undefined
  /** Optional `<link rel="canonical">` URL. */
  readonly canonical?: string | undefined
  readonly main: Markup
  readonly navigation: Markup
  readonly outline: Markup
}

export interface ShellInput {
  readonly url: string
  readonly section: Section
  /** Configured top-level header sections; defaults to Getting started, API reference, and Files. */
  readonly sections?: readonly NavSection[] | undefined
  /** Page layout mode; defaults to `'reader'`. */
  readonly layout?: PageLayout | undefined
  /** Subpath-safe site routes (or external URLs) for page ES module scripts. */
  readonly scripts?: readonly string[] | undefined
  /** Subpath-safe site routes (or external URLs) for page stylesheets. */
  readonly stylesheets?: readonly string[] | undefined
  /** Optional site route (or external URL) for a lazy-loaded `#theme-menu` environment control module. */
  readonly environmentControl?: string | undefined
  /** Site-relative passthrough prefixes (ending in `/`) and chromeless page routes that do not opt into view transitions. */
  readonly isolatedRoutes?: readonly string[] | undefined
  readonly branding: Branding
  readonly parts: PageParts
  /** Serialized reader context: which source state this page and its inspections belong to. */
  readonly context: string
  /** The page is published output whose sources never change, as hosted: it never asks for updates. */
  readonly fixedSources?: boolean
}

export function renderShell(input: ShellInput): string {
  const { url, branding, parts } = input
  const layout: PageLayout = input.layout ?? 'reader'
  const link = (target: string) => relativeUrl(url, target)
  const asset = (name: string) => link(`_reader/${name}`)
  const extraStylesheets = [...new Set(input.stylesheets ?? [])]
  const extraScripts = [...new Set(input.scripts ?? [])]
  const declaredStylesheets = extraStylesheets.map((target) => html`\n<link rel="stylesheet" href="${link(target)}">`)
  const declaredScripts = extraScripts.map((target) => html`\n<script type="module" src="${link(target)}"></script>`)
  const favicon = branding.favicon ? html`<link rel="icon" href="${link(pagePaths.media(branding.favicon))}" type="image/svg+xml">` : ''

  const documentTitle = parts.documentTitle ?? `${parts.title} | ${branding.name}`
  const metaDescription = parts.description ? html`\n<meta name="description" content="${parts.description}">` : ''
  const canonicalLink = parts.canonical ? html`\n<link rel="canonical" href="${parts.canonical}">` : ''

  if (layout === 'chromeless') {
    return `<!doctype html>
${html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${metaDescription}${canonicalLink}
<title>${documentTitle}</title>
${favicon}${declaredStylesheets}${declaredScripts}
</head>
<body>
<main id="content" tabindex="-1" data-reader-part="main">${parts.main}</main>
</body>
</html>`}`
  }

  const navSections = input.sections ?? defaultNavSections
  const activeSection = navSections.some((item) => item.id === input.section)
    ? input.section
    : (matchSection(navSections, url) ?? input.section)
  const logo = branding.logo
  const brand = logo
    ? html`<span class="brand-logo" aria-hidden="true"><img class="brand-logo-light" src="${link(pagePaths.media(logo.light))}" style="width:${logo.width}px;height:${logo.height}px" alt=""><img class="brand-logo-dark" src="${link(pagePaths.media(logo.dark))}" style="width:${logo.width}px;height:${logo.height}px" alt=""></span>`
    : html`<span>${branding.name}</span>`
  const renderSectionLink = (item: NavSection) => {
    const active = item.id === activeSection
    const icon = item.icon ? raw(siteIcon(sectionIcons[item.icon], 14)) : ''
    return html`<a class="section-link" data-doc-section="${item.id}" href="${link(item.href)}"${raw(active ? ' aria-current="page" data-current' : '')}>${item.label}${icon}</a>`
  }
  const hasOutline = parts.outline.text.includes('<li')
  const hasTree = parts.navigation.text.includes('class="documentation-tree"')
  const hasNavigation = parts.navigation.text.includes('<a ')
  const collapseNavigation = html`<div class="site-menu-header"><span>Documentation</span><button type="button" id="collapse-navigation" aria-label="Collapse other navigation branches" title="Collapse other navigation branches" disabled${raw(hasTree ? '' : ' hidden')}>${raw(actionIcon('minimize-2'))}</button></div>`
  const theme = themeControl(url, input.environmentControl)

  const isolatedMeta =
    input.isolatedRoutes && input.isolatedRoutes.length > 0
      ? html`\n<meta name="reader-isolated" content="${JSON.stringify(input.isolatedRoutes)}">`
      : ''
  const head = html`<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${metaDescription}${canonicalLink}
<title>${documentTitle}</title>
${favicon}
<meta name="reader-context" content="${input.context}">${raw(input.fixedSources ? '\n<meta name="reader-sources" content="fixed">' : '')}${isolatedMeta}
<script>${raw(themeBootstrap)}</script>
<style>@view-transition{navigation:auto}</style>
<link rel="preload" href="${asset('fonts/Geist-Variable.woff2')}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${asset('fonts/GeistMono-Variable.woff2')}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('reader.css')}">${declaredStylesheets}
<script type="module" src="${asset('reader.js')}"></script>${declaredScripts}
</head>`

  if (layout === 'editorial') {
    const navTrigger = hasNavigation
      ? html`<button class="header-control navigation-trigger" type="button" popovertarget="site-menu" aria-label="Navigation" title="Navigation">${raw(siteIcon('panel-left', 18))}</button>`
      : ''
    const navPopover = hasNavigation
      ? html`\n<div class="site-menu" id="site-menu" popover="auto"><div data-reader-part="navigation">${parts.navigation}</div></div>`
      : ''
    const footer = html`\n<footer class="site-footer"><div class="site-footer-inner"><a class="site-footer-brand" href="${link(pagePaths.home)}">${branding.name}</a><nav class="site-footer-links" aria-label="Site links">${navSections.map((item) => html`<a href="${link(item.href)}"${raw(item.id === activeSection ? ' aria-current="page" data-current' : '')}>${item.label}</a>`)}</nav></div></footer>`
    return `<!doctype html>
${html`<html lang="en" class="surface-page">
${head}
<body>
<a class="skip-link" href="#content">Skip to content</a>
<header class="site-header">
<div class="header-leading">${navTrigger}<a class="brand" href="${link(pagePaths.home)}" aria-label="${branding.name}">${brand}</a></div>
<nav class="site-sections" aria-label="Documentation sections">${navSections.map(renderSectionLink)}</nav>
<div class="header-actions"><a class="header-control" href="${link(pagePaths.search)}" data-reader-search aria-label="Search documentation" title="Search documentation">${raw(siteIcon('search', 18))}</a>${theme}</div>
</header>
<div class="page-layout" data-layout="editorial" data-section="${activeSection}">${navPopover}
<main class="content editorial-content" id="content" tabindex="-1" data-reader-part="main">${parts.main}</main>
</div>${footer}
<div class="reader-update" id="reader-update" role="status" aria-live="polite" hidden></div>
</body>
</html>`}`
  }

  if (layout === 'stage') {
    return `<!doctype html>
${html`<html lang="en" class="surface-page">
${head}
<body>
<a class="skip-link" href="#content">Skip to content</a>
<header class="site-header">
<div class="header-leading"><a class="brand" href="${link(pagePaths.home)}" aria-label="${branding.name}">${brand}</a></div>
<nav class="site-sections" aria-label="Documentation sections">${navSections.map(renderSectionLink)}</nav>
<div class="header-actions"><a class="header-control" href="${link(pagePaths.search)}" data-reader-search aria-label="Search documentation" title="Search documentation">${raw(siteIcon('search', 18))}</a>${theme}</div>
</header>
<div class="page-layout" data-layout="stage" data-section="${activeSection}">
<main class="stage-content" id="content" tabindex="-1" data-reader-part="main">${parts.main}</main>
</div>
<div class="reader-update" id="reader-update" role="status" aria-live="polite" hidden></div>
</body>
</html>`}`
  }

  if (layout === 'lab') {
    return `<!doctype html>
${html`<html lang="en" class="surface-page">
${head}
<body>
<a class="skip-link" href="#content">Skip to content</a>
<header class="site-header lab-header">
<div class="header-leading"><a class="brand lab-return" href="${link(pagePaths.home)}" aria-label="Return to ${branding.name}"><span class="lab-return-arrow" aria-hidden="true">←</span>${brand}</a><span class="lab-title">${parts.title}</span></div>
<div class="header-actions"><a class="header-control" href="${link(pagePaths.search)}" data-reader-search aria-label="Search documentation" title="Search documentation">${raw(siteIcon('search', 18))}</a>${theme}</div>
</header>
<div class="page-layout" data-layout="lab" data-section="${activeSection}">
<main class="content lab-stage" id="content" tabindex="-1" data-reader-part="main">${parts.main}</main>
</div>
<div class="reader-update" id="reader-update" role="status" aria-live="polite" hidden></div>
</body>
</html>`}`
  }

  return `<!doctype html>
${html`<html lang="en" class="surface-page">
${head}
<body>
<a class="skip-link" href="#content">Skip to content</a>
<header class="site-header">
<div class="header-leading"><button class="header-control navigation-trigger" type="button" command="toggle-popover" commandfor="site-menu" popovertarget="site-menu" aria-label="Navigation" title="Navigation">${raw(siteIcon('panel-left', 18))}</button><a class="brand" href="${link(pagePaths.home)}" aria-label="${branding.name}">${brand}</a></div>
<nav class="site-sections" aria-label="Documentation sections">${navSections.map(renderSectionLink)}</nav>
<div class="header-actions"><button class="header-control outline-trigger" type="button" command="toggle-popover" commandfor="page-menu" popovertarget="page-menu" aria-label="On this page" title="On this page"${raw(hasOutline ? '' : ' hidden')}>${raw(siteIcon('table-of-contents', 18))}</button><a class="header-control" href="${link(pagePaths.search)}" data-reader-search aria-label="Search documentation" title="Search documentation">${raw(siteIcon('search', 18))}</a>${theme}</div>
</header>
<div class="page-layout" data-layout="reader" data-section="${activeSection}" data-axm="Shell">
<div class="site-menu" id="site-menu" popover="auto" data-axm-shell-region="primary">${collapseNavigation}<div data-reader-part="navigation">${parts.navigation}</div><script>${raw(scrollBootstrap)}</script></div>
<main class="content" id="content" tabindex="-1" data-reader-part="main" data-axm-shell-region="main">${parts.main}</main>
<div class="page-menu" id="page-menu" popover="auto" data-axm-shell-region="secondary"${raw(hasOutline ? '' : ' hidden')}><p class="outline-heading">On this page</p><div data-reader-part="outline">${parts.outline}</div></div>
</div>
<div class="reader-update" id="reader-update" role="status" aria-live="polite" hidden></div>
</body>
</html>`}`
}

function themeControl(url: string, environmentControl?: string): Markup {
  const choice = (value: string, label: string, icon: 'sun' | 'moon' | 'monitor') =>
    html`<label class="theme-choice"><input type="radio" name="reader-theme" value="${value}"${raw(value === 'os' ? ' checked' : '')}>${raw(siteIcon(icon, 16))}<span>${label}</span></label>`
  const controlAttr = environmentControl !== undefined ? html` data-environment-control="${relativeUrl(url, environmentControl)}"` : ''
  const slot = environmentControl !== undefined ? raw('<div class="environment-slot" data-environment-slot hidden></div>') : ''
  return html`<button class="header-control theme-trigger" type="button" popovertarget="theme-menu" aria-label="Theme: System" title="Theme: System">${raw(siteIcon('monitor', 18))}</button><div id="theme-menu" class="theme-menu" popover="auto"${controlAttr}><fieldset class="theme-choices"><legend class="visually-hidden">Theme</legend>${choice('light', 'Light', 'sun')}${choice('dark', 'Dark', 'moon')}${choice('os', 'System', 'monitor')}</fieldset>${slot}</div>`
}

// Applied before first paint so the theme and the collapsed rail state never flash.
const themeBootstrap =
  "try{const d=document.documentElement,t=localStorage.getItem('reader-theme');if(t==='light'||t==='dark')d.dataset.theme=t;if(sessionStorage.getItem('reader-navigation-collapsed')==='true')d.dataset.navigationCollapsed='';if(localStorage.getItem('reader-package-manager')==='npm')d.dataset.packageManager='npm'}catch{}"

// Restores the sidebar scroll offset before first paint when staying within the same section.
const scrollBootstrap =
  "try{const s=JSON.parse(sessionStorage.getItem('reader-navigation-scroll')||'');const n=document.getElementById('site-menu'),l=document.querySelector('.page-layout');if(s&&n&&l&&s.section===l.dataset.section&&typeof s.top==='number')n.scrollTop=s.top}catch{}"

/** The Documentation tree, with the current page's path open and marked. */
export function renderNavigation(tree: readonly NavigationNode[], url: string, open: ReadonlySet<string>): Markup {
  const link = (target: string) => relativeUrl(url, target)
  const node = (entry: NavigationNode): Content => {
    const current = entry.url === url
    const label = entry.code ? html`<code>${identifierBreaks(entry.label)}</code>` : html`<span>${entry.label}</span>`
    const anchor = entry.url
      ? html`<a href="${link(entry.url)}"${raw(current ? ' aria-current="page"' : '')}>${label}</a>`
      : label
    if (!entry.children.length) return html`<li>${anchor}</li>`
    if (!entry.url) {
      return html`<li><details${raw(open.has(entry.key) ? ' open' : '')}><summary data-key="${entry.key}">${raw(actionIcon('chevron-right'))}${label}</summary><ul>${entry.children.map(node)}</ul></details></li>`
    }
    return html`<li class="tree-branch">${anchor}<details${raw(open.has(entry.key) ? ' open' : '')}><summary data-key="${entry.key}" aria-label="Toggle ${entry.label}">${raw(actionIcon('chevron-right'))}</summary><ul>${entry.children.map(node)}</ul></details></li>`
  }
  return html`<nav class="documentation-tree" aria-label="Documentation"><ul>${tree.map(node)}</ul></nav>`
}

/**
 * A declaration name with a line-break opportunity at each of its word
 * boundaries: before an uppercase letter that follows a lowercase letter or
 * digit, and after `.` or `_`. A long name in a narrow column breaks between
 * words, `assertSdkCompaction` / `Disabled`; CSS can still break a single word
 * that cannot fit. `<wbr>` adds nothing to its text.
 */
export function identifierBreaks(name: string): Markup {
  return html`${name.split(/(?<=[\p{Ll}\p{Nd}])(?=\p{Lu})|(?<=[._])(?=.)/u).map((part, index) => (index ? [raw('<wbr>'), part] : part))}`
}

/** How Files marks a row: its own page, or the source whose test page is open, which keeps the source's row. */
export interface FileRowPlace {
  /** The file or directory the page presents; a paired test is presented by its source's row. */
  readonly current: string
  /** The page itself, when it is a view of `current` other than its own page, such as its tests. */
  readonly url: string
  /** Sources with a paired test, which their row says. */
  readonly tested: (file: string) => boolean
  /** Where a documentation root's name leads instead of its directory page. */
  readonly destination: (directory: string) => RootDestination | undefined
}

/** The documentation a directory is the source of. */
export interface RootDestination {
  readonly page: string
  readonly section: Section
  readonly label: string
}

/**
 * One Files row's label: the name, leading to its page. The row of the file the
 * page presents is current; a source's row says when it has tests.
 */
function fileLabel(node: FileNode, page: string, from: string, place: FileRowPlace): Markup {
  const current = node.path === place.current ? (page === place.url ? ' aria-current="page"' : ' aria-current="true"') : ''
  const hint = !node.children && place.tested(node.path)
    ? raw('<span class="tree-test-hint" role="img" aria-label="Tests available" title="Tests available"></span>')
    : ''
  return html`<a href="${relativeUrl(from, page)}"${raw(current)}><code>${node.name}</code>${hint}</a>`
}

/** A documentation root's name: it opens the documentation its files are the source of. */
function rootLabel(node: FileNode, root: RootDestination, from: string, current: string): Markup {
  return html`<a class="file-tree-doc-link" href="${relativeUrl(from, root.page)}" title="Open ${root.label}" aria-label="${node.name}: open ${root.label}"${raw(node.path === current ? ' aria-current="true"' : '')}><code>${node.name}</code><span class="tree-doc-hint" aria-hidden="true"></span></a>`
}

/** A row without a disclosure: a file, or a directory listed by its parent. */
export function fileRow(node: FileNode, from: string, place: FileRowPlace): Markup {
  const page = node.children ? pagePaths.directory(node.path) : pagePaths.sourceFile(node.path)
  return html`<div class="file-tree-file">${raw(treeIcon({ name: node.name, directory: Boolean(node.children) }))}${fileLabel(node, page, from, place)}</div>`
}

/**
 * Files in the Documentation panel, as the original's Files tree: every published
 * file, directories first, each row a glyph and its name; a directory's row adds a
 * chevron before its folder. A directory is a native disclosure whose name leads to
 * its page; the current file or directory's path is open and its row marked.
 */
export function renderFileTree(tree: readonly FileNode[], url: string, place: Omit<FileRowPlace, 'url'>): Markup {
  const rows: FileRowPlace = { ...place, url }
  const open = place.current.split('/')
  const level = (nodes: readonly FileNode[], depth: number): Markup =>
    html`<ul>${nodes.map((node) => {
      if (!node.children) return html`<li>${fileRow(node, url, rows)}</li>`
      const expanded = open.slice(0, depth + 1).join('/') === node.path
      const root = place.destination(node.path)
      const label = root
        ? rootLabel(node, root, url, place.current)
        : fileLabel(node, pagePaths.directory(node.path), url, rows)
      const icon = root
        ? raw(`<span class="tree-icon" data-glyph="${root.section === 'api' ? 'api' : 'guide'}" aria-hidden="true"></span>`)
        : raw(treeIcon({ name: node.name, directory: true }))
      const titleAttr = root ? ' title="Expand to browse source files"' : ''
      return html`<li class="file-tree-branch">${label}<details${raw(expanded ? ' open' : '')}><summary${raw(titleAttr)} aria-label="Toggle ${node.name}"><span class="file-tree-chevron" aria-hidden="true"></span>${icon}</summary>${level(node.children, depth + 1)}</details></li>`
    })}</ul>`
  return html`<nav class="file-tree" aria-label="Files"><a class="file-tree-root" href="${relativeUrl(url, pagePaths.files)}"${raw(url === pagePaths.files ? ' aria-current="page"' : '')}>All files</a>${level(tree, 0)}</nav>`
}

export interface OutlineItem {
  /** Undefined for a label that groups the items after it, such as Supporting types. */
  readonly href: string | undefined
  readonly label: string
  readonly level: number
  readonly icon?: Markup
  readonly code?: boolean
}

export function renderOutline(items: readonly OutlineItem[]): Markup {
  if (!items.length) return html`<nav class="page-outline" aria-label="This page"></nav>`
  return html`<nav class="page-outline" aria-label="This page"><ul>${items.map((item) =>
    item.href === undefined
      ? html`<li class="outline-label" data-level="${item.level}"><span>${item.label}</span></li>`
      : html`<li data-level="${item.level}"><a href="${item.href}">${item.icon ?? ''}${item.code ? html`<code>${item.label}</code>` : navigationLabel(item.label)}</a></li>`,
  )}</ul></nav>`
}

/** A journey as its chapter list shows it. */
export interface ChapterListJourney {
  readonly id: string
  readonly title: string
  readonly chapters: readonly { readonly url: string; readonly title: string; readonly page: { readonly step: string | undefined; readonly navigation: boolean } }[]
}

/**
 * Getting started's own navigation: the current journey's chapters in order, each
 * with its step, and at the end the reader's package-manager choice for every
 * command, as in the original. When the project has several journeys, the current
 * one heads the list and opens the others; each leads to its first page.
 */
export function renderChapters(journeys: readonly ChapterListJourney[], current: ChapterListJourney | undefined, url: string): Markup {
  const chapters = (current?.chapters ?? [])
    .filter((chapter) => chapter.page.navigation || chapter.url === url)
    .map(
      (chapter) =>
        html`<li><a href="${relativeUrl(url, chapter.url)}"${raw(chapter.url === url ? ' aria-current="page"' : '')}>${chapter.page.step ? html`<span class="step">${chapter.page.step}</span>` : ''}${navigationLabel(chapter.title)}</a></li>`,
    )
  const settings = html`<div class="reader-settings">${raw(packageManagerControl())}</div>`
  if (!current || journeys.length < 2) return html`<nav class="chapter-list" aria-label="Getting started"><ol>${chapters}</ol></nav>${settings}`
  const choice = (journey: ChapterListJourney) =>
    html`<li><a href="${relativeUrl(url, journey.chapters[0]!.url)}" data-journey="${journey.id}"${raw(journey === current ? ' aria-current="true"' : '')}>${navigationLabel(journey.title)}</a></li>`
  return html`<div class="journey-picker"><button class="journey-trigger" type="button" popovertarget="journey-menu" aria-label="Journey: ${current.title}">${navigationLabel(current.title)}${raw(actionIcon('chevron-right'))}</button><ul id="journey-menu" class="journey-menu" popover="auto" aria-label="Journeys">${journeys.map(choice)}</ul></div><nav class="chapter-list" aria-label="${current.title}" data-journey="${current.id}"><ol>${chapters}</ol></nav>${settings}`
}

/**
 * A page's published orientation map, as the original published it: a template the
 * page's markers read, one section per role with its question, the member's link and
 * its summary (reader/orientation-map.ts). Without JavaScript it shows nothing, and
 * each marker's ordinary link remains.
 */
export function renderOrientationMap(
  map: OrientationMap,
  present: (member: OrientationMember) => { readonly link: string; readonly summary: string },
): string {
  return html`<template data-orientation-pattern="${map.id}" data-title="${map.title}">${map.roles.map((role) => {
    const { link, summary } = present(role.member)
    return html`<section data-role="${role.id}" data-label="${role.label}" data-question="${role.question}">${raw(link)}<div data-summary>${raw(summary)}</div></section>`
  })}</template>`.text
}
