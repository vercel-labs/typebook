// Copied from the original reader's onboarding/markdown/figures.ts. The authored
// syntax, options and screenshot annotations are unchanged; asset URLs come from
// the host's `figureMedia`. Added for the current specimen: a screenshot's named
// `target:` regions, and `:figure[id/name]` references to them from the prose,
// which the published original renders as linked, numbered regions.
import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { actionIcon } from '../icons.ts'
import { sizeAttributes } from '../image-size.ts'
import { rejectCaptionCallouts, targetColors } from './code-callouts.ts'

type FigureKind = 'video' | 'screenshot' | 'recording'

const optionsByKind = {
  video: ['poster', 'captions'],
  screenshot: ['alt', 'id', 'target', 'dark'],
  recording: ['title'],
}

function parseFigure(kind: FigureKind, src: string, content: string) {
  const lines = content.split('\n')
  const options: Record<string, string> = {}
  const targets: FigureTarget[] = []
  while (lines.length && lines[0]!.trim()) {
    const match = /^([a-z]+):\s*(.+)$/.exec(lines.shift()!)
    if (!match || !optionsByKind[kind].includes(match[1]!)) {
      throw new Error(
        `Unknown ${kind} option; separate the caption with a blank line`,
      )
    }
    const key = match[1]!
    const value = match[2]!
    if (key === 'target') {
      targets.push(parseTarget(value, targets.length + 1))
      continue
    }
    if (Object.hasOwn(options, key))
      throw new Error(`Duplicate figure option: ${key}`)
    options[key] = value
  }
  if (targets.length && !options.id) throw new Error(`Screenshot targets need a figure id: ${src}`)
  for (const key of optionsByKind[kind].filter((key) => key !== 'id' && key !== 'target' && key !== 'dark')) {
    if (!options[key]) throw new Error(`Missing ${kind} ${key}: ${src}`)
  }
  const body = lines.join('\n').trim()
  if (!body) throw new Error(`Missing figure caption: ${src}`)
  return { kind, src, options, body, targets }
}

interface FigureTarget {
  readonly name: string
  readonly number: number
  readonly box: readonly [number, number, number, number]
  readonly label: string
}

/** `name (x%, y%, width%, height%) Label`: a region of the screenshot the prose can point to. */
function parseTarget(value: string, number: number): FigureTarget {
  const match = /^([\w-]+)\s+\(([\d.]+)%,\s*([\d.]+)%,\s*([\d.]+)%,\s*([\d.]+)%\)\s+(.+)$/.exec(value)
  if (!match) throw new Error(`Screenshot targets are name (x%, y%, width%, height%) Label: ${value}`)
  const box = [match[2], match[3], match[4], match[5]].map(Number) as [number, number, number, number]
  if (!box.every((part) => part >= 0 && part <= 100)) throw new Error(`Screenshot target outside the image: ${value}`)
  return { name: match[1]!, number, box, label: match[6]! }
}

/** Targets declared by the document's screenshots, by `id/name`; the block rules record them as they parse. */
function figureTargets(env: Record<string, unknown>): Map<string, FigureTarget> {
  return ((env as { figureTargets?: Map<string, FigureTarget> }).figureTargets ??= new Map())
}

function screenshotCaption(
  md: MarkdownIt,
  tokens: Token[],
  env: Record<string, unknown>,
) {
  const pins: string[] = []
  let annotationList = false
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token.type === 'ordered_list_open' && token.level === 0) {
      annotationList = true
      token.attrSet('class', 'annotation-legend')
      token.attrSet('role', 'list')
    }
    if (token.type === 'ordered_list_close' && token.level === 0)
      annotationList = false
    if (!annotationList || token.type !== 'inline') continue
    const match = /^\(([\d.]+)%,\s*([\d.]+)%\)\s+([\s\S]+)$/.exec(token.content)
    if (!match || token.level !== 3) {
      throw new Error(
        'Screenshot annotations must be single-paragraph items starting with (x%, y%)',
      )
    }
    const x = match[1]!
    const y = match[2]!
    const text = match[3]!
    if (
      ![x, y].every(
        (value) =>
          Number.isFinite(Number(value)) &&
          Number(value) >= 0 &&
          Number(value) <= 100,
      )
    ) {
      throw new Error(
        'Screenshot annotation positions must be percentages from 0 to 100',
      )
    }
    const number = pins.length + 1
    pins.push(
      `<span class="annotation-number setup-pin" style="left:${Number(x)}%;top:${Number(y)}%" aria-hidden="true">${number}</span>`,
    )
    tokens[index - 1]!.hidden = true
    tokens[index + 1]!.hidden = true
    token.type = 'html_inline'
    token.content = `<span class="annotation-number" aria-hidden="true">${number}</span><span>${md.renderInline(text, env)}</span>`
    token.children = null
  }
  return {
    pins: pins.join(''),
    caption: md.renderer.render(tokens, md.options, env),
  }
}

export function figures(md: MarkdownIt) {
  // `:figure[id/name]` points to a screenshot target, before or after the figure.
  md.inline.ruler.before('link', 'figure_reference', (state, silent) => {
    if (!state.src.startsWith(':figure[', state.pos)) return false
    const end = state.src.indexOf(']', state.pos)
    if (end < 0) return false
    const key = state.src.slice(state.pos + ':figure['.length, end)
    if (!/^[\w-]+\/[\w-]+$/.test(key)) return false
    if (!silent) state.push('figure_reference', '', 0).meta = { key }
    state.pos = end + 1
    return true
  })
  md.renderer.rules.figure_reference = (tokens, index, _options, env) => {
    const key = String(tokens[index]!.meta.key)
    const target = figureTargets(env as Record<string, unknown>).get(key)
    if (!target) throw new Error(`Unknown screenshot target: ${key}`)
    const id = key.replace('/', '-')
    const color = targetColors[(target.number - 1) % targetColors.length]
    return `<a class="figure-annotation inline" id="figure-ref-${id}" href="#figure-${id}" style="--annotation-color:${color}" aria-label="Annotation ${target.number}: ${md.utils.escapeHtml(target.label)} — show in screenshot"><span class="figure-annotation-number" aria-hidden="true">${target.number}</span><span>${md.utils.escapeHtml(target.label)}</span></a>`
  }

  md.block.ruler.before(
    'fence',
    'figure',
    (state, startLine, endLine, silent) => {
      const line = state.src.slice(
        state.bMarks[startLine]! + state.tShift[startLine]!,
        state.eMarks[startLine],
      )
      const match = /^::: (video|screenshot|recording) (\S+)\s*$/.exec(line)
      if (!match) return false
      if (silent) return true
      let end = startLine + 1
      while (
        end < endLine &&
        state.src
          .slice(state.bMarks[end]! + state.tShift[end]!, state.eMarks[end])
          .trim() !== ':::'
      )
        end++
      if (end === endLine)
        throw new Error(`Unclosed figure on line ${startLine + 1}`)
      const token = state.push('figure', 'figure', 0)
      token.block = true
      token.map = [startLine, end + 1]
      const figure = parseFigure(
        match[1] as FigureKind,
        match[2]!,
        state.getLines(startLine + 1, end, state.blkIndent, false),
      )
      rejectCaptionCallouts(md, figure.body, figure.kind)
      token.meta = figure
      for (const target of figure.targets) figureTargets(state.env as Record<string, unknown>).set(`${figure.options.id}/${target.name}`, target)
      state.line = end + 1
      return true
    },
  )

  // The page's block pass collects reference definitions, including those after
  // the figure. Parse captions then, so discovery and rendering share resolved links.
  md.core.ruler.after('block', 'figure_captions', (state) => {
    for (const token of state.tokens) {
      if (token.type === 'figure') token.children = md.parse(token.meta.body, state.env)
    }
  })

  md.renderer.rules.figure = (tokens, index, _options, env) => {
    const { kind, src, options } = tokens[index]!.meta as ReturnType<
      typeof parseFigure
    >
    const escape = md.utils.escapeHtml
    const media = (env as { figureMedia?: FigureMedia }).figureMedia
    const missing: MissingMedia[] = []
    // Intrinsic sizes of the images resolved so far, so their space is reserved before they load.
    const sizes = new Map<string, { readonly width: number; readonly height: number }>()
    const asset = (value: string) => {
      if (
        !/^media\/[^\s"'<>]+$/.test(value) ||
        value.split('/').some((part) => part === '..' || part === '.')
      ) {
        throw new Error(`Figure assets must use a media/ path: ${value}`)
      }
      if (!media) return escape(value)
      const resolved = media(value.slice('media/'.length))
      if ('missing' in resolved) {
        missing.push(...resolved.missing)
        return ''
      }
      if (resolved.size) sizes.set(value, resolved.size)
      return escape(resolved.url)
    }
    // A figure whose capture is not available here says so, with the authored
    // caption and any text that is available, rather than a broken player.
    const unavailable = (available: string) =>
      `<div class="media-unavailable" role="note"><p><strong>${kind === 'screenshot' ? 'Screenshot' : kind === 'video' ? 'Video' : 'Recording'} not available.</strong> This reader was started without the captured media (${missing
        .map((item) => `<code>${escape(item.name)}</code>`)
        .join(', ')}).</p>${available}</div>`
    if (kind === 'screenshot') {
      const { pins, caption } = screenshotCaption(md, tokens[index]!.children!, env)
      let id = ''
      if (options.id) id = ` id="${escape(options.id)}"`
      const image = asset(src)
      const sibling = src.replace(/(\.[^/.]+)$/, '-dark$1')
      const darkSource = options.dark ?? (sibling !== src && media?.has?.(sibling.slice('media/'.length)) ? sibling : undefined)
      const dark = darkSource ? asset(darkSource) : undefined
      const lightSize = sizes.get(src)
      const darkSize = darkSource ? sizes.get(darkSource) : undefined
      if (lightSize && darkSize && (lightSize.width !== darkSize.width || lightSize.height !== darkSize.height))
        throw new Error(`Screenshot theme variants must have matching dimensions: ${src}, ${darkSource}`)
      const img = `<img src="${image}" alt="${escape(options.alt!)}"${sizeAttributes(lightSize)} loading="lazy">`
      const themed = dark ? `<picture data-theme-picture><source media="(prefers-color-scheme: dark)" srcset="${dark.replace(/[\s,]/g, (character) => encodeURIComponent(character))}">${img}</picture>` : img
      const regions = (tokens[index]!.meta as ReturnType<typeof parseFigure>).targets
        .map((target) => {
          const key = `${options.id}-${target.name}`
          const [x, y, width, height] = target.box
          const color = targetColors[(target.number - 1) % targetColors.length]
          return `<a class="figure-annotation region" id="figure-${escape(key)}" href="#figure-ref-${escape(key)}" aria-label="Annotation ${target.number}: ${escape(target.label)} — return to instruction" style="--annotation-color:${color};left:${x}%;top:${y}%;width:${width}%;height:${height}%"><span class="figure-annotation-number" aria-hidden="true">${target.number}</span></a>`
        })
        .join('')
      const capture = missing.length
        ? unavailable('')
        : `<div class="expandable-image"><button type="button" class="expand-image" data-expand-image aria-label="Expand image">${actionIcon('maximize-2')}<span>Expand</span></button><div class="setup-capture">${themed}${pins}${regions}</div></div>`
      return `<figure${id} class="setup-figure">${capture}<figcaption>${caption}</figcaption></figure>\n`
    }
    const caption = md.renderer.render(tokens[index]!.children!, md.options, env)
    if (kind === 'recording') {
      const page = asset(src)
      return `<figure class="demo">${missing.length ? unavailable('') : `<iframe class="terminal-recording" src="${page}" title="${escape(options.title!)}" width="960" height="640" loading="lazy" allowfullscreen></iframe>`}<figcaption>${caption}</figcaption></figure>\n`
    }
    const video = asset(src)
    const poster = asset(options.poster!)
    const captionsMissing = missing.length
    const captions = asset(options.captions!)
    if (missing.length) {
      const transcript =
        missing.length > captionsMissing
          ? ''
          : `<p><a href="${captions}">Captions (WebVTT)</a></p>`
      return `<figure class="demo">${unavailable(transcript)}<figcaption>${caption}</figcaption></figure>\n`
    }
    return `<figure class="demo"><video controls playsinline preload="metadata" poster="${poster}"${sizeAttributes(sizes.get(options.poster!))}><source src="${video}" type="video/mp4"><track default kind="captions" src="${captions}" srclang="en" label="English captions"></video><figcaption>${caption}</figcaption></figure>\n`
  }
}

export interface MissingMedia {
  readonly name: string
  readonly bytes: number
  readonly sha256: string
}

/**
 * Where a figure's `media/<name>` is served from, or the captured assets it
 * needs that are not available. Supplied by the host as `env.figureMedia`;
 * without it, paths are left as authored.
 */
export type FigureMedia = ((
  name: string,
) => { readonly url: string; readonly size?: { readonly width: number; readonly height: number } | undefined } | { readonly missing: readonly MissingMedia[] }) & {
  /** Whether a name belongs to the published collection, recording its presence or absence as a dependency. */
  readonly has?: (name: string) => boolean
}
