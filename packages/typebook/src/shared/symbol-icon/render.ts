import { artwork } from './artwork.ts'
import {
  symbolIconComposition,
  symbolIconHelp,
  symbolGlyphs,
  type SymbolIconDescription,
  type SymbolIconModifier,
} from './definition.ts'

const readonlyMark =
  '<path d="M10.5 3.5H15v3h-4.5zM11.5 3.5V2a1.25 1.25 0 0 1 2.5 0v1.5" fill="none" stroke="currentColor" stroke-width=".85" stroke-linejoin="round"/>'
const exportMark =
  '<path d="M10 3.5h5M13 1.5l2 2-2 2" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"/>'
const privateMark =
  '<path d="M2 1 1 6M4.5 1 3.5 6M.5 2.5H5.5M.5 4.5H5" fill="none" stroke="currentColor" stroke-width=".85"/>'
const staticMark =
  '<path d="M3 15h10" fill="none" stroke="currentColor" stroke-width="1.1"/>'

export type SymbolIconTreatment = 'compact' | 'detail'
export interface SymbolIconOptions {
  readonly treatment: SymbolIconTreatment
}

const treatments = { compact: { size: 16 }, detail: { size: 24 } } as const

/** Complete SVG, built only from checked-in artwork and validated semantic facts. */
export function symbolIcon(
  description: SymbolIconDescription,
  options: SymbolIconOptions,
): string {
  if (!Object.hasOwn(treatments, options.treatment))
    throw new Error(`Unknown symbol icon treatment: ${options.treatment}`)
  const composition = symbolIconComposition(description)
  const help = symbolIconHelp(description)
  const label = help.title
  const explanation = help.description
  const size = treatments[options.treatment].size
  if (options.treatment === 'compact') {
    return iconSvg(
      artwork[symbolGlyphs[description.kind]],
      label,
      explanation,
      size,
      options.treatment,
      description,
    )
  }
  const source = artwork[composition.glyph]
  let geometry = source.slice(
    source.indexOf('>') + 1,
    source.lastIndexOf('</svg>'),
  )
  // Reserve space for marks geometrically; no background-colored knockout is needed.
  if (composition.readonly || composition.exported || composition.privateName)
    geometry = `<g transform="translate(0 4) scale(.7)">${geometry}</g>`
  else if (composition.static)
    geometry = `<g transform="scale(.875)">${geometry}</g>`
  if (composition.privateName) geometry += privateMark
  if (composition.readonly) geometry += readonlyMark
  if (composition.exported) {
    if (composition.readonly)
      geometry += `<g transform="translate(-9 0)">${exportMark}</g>`
    else geometry += exportMark
  }
  if (composition.static) geometry += staticMark
  return iconSvg(
    `<svg>${geometry}</svg>`,
    label,
    explanation,
    size,
    options.treatment,
    description,
  )
}

function iconSvg(
  source: string,
  label: string,
  explanation: string,
  size: number,
  treatment: SymbolIconTreatment,
  description: SymbolIconDescription,
): string {
  const geometry = source.slice(
    source.indexOf('>') + 1,
    source.lastIndexOf('</svg>'),
  )
  return `<svg class="harness-symbol-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="${size}" height="${size}" data-treatment="${treatment}" fill="currentColor" data-symbol-help="${explanation}" data-symbol-kind="${description.kind}" data-symbol-modifiers="${[...new Set(description.modifiers)].sort().join(',')}" role="img" aria-label="${label}" aria-description="${explanation}" focusable="false"><title>${label}. ${explanation}</title>${geometry}</svg>`
}

/** Isolated composition marks reuse the exact paths in the complete icon. */
export function symbolModifierIcon(mark: SymbolIconModifier): string {
  const marks = {
    readonly: { viewBox: '8 -1 9 9', path: readonlyMark },
    export: { viewBox: '8 -1 9 9', path: exportMark },
    'private-name': { viewBox: '-1 -1 8 8', path: privateMark },
    static: { viewBox: '0 7 16 16', path: staticMark },
  }
  const { viewBox, path } = marks[mark]
  return `<svg class="harness-symbol-icon" viewBox="${viewBox}" width="16" height="16" aria-hidden="true" focusable="false">${path}</svg>`
}

/** Trusted library markup: no authored labels or HTML enter this legend. */
export function symbolIconLegend(symbol: SymbolIconDescription): string {
  const help = symbolIconHelp(symbol)
  const decorative = (svg: string) =>
    svg
      .replace(/<title>.*?<\/title>/, '')
      .replace(
        / (?:role|aria-label|aria-description|data-symbol-[a-z-]+)="[^"]*"/g,
        '',
      )
      .replace('<svg ', '<svg aria-hidden="true" ')
  const complete = decorative(symbolIcon(symbol, { treatment: 'detail' }))
  const heading = `<div class="harness-symbol-help-heading">${complete}<strong>${help.title}</strong></div>`
  if (!help.parts.length) return `${heading}<p>${help.meaning}</p>`
  const base = decorative(
    symbolIcon({ kind: symbol.kind, modifiers: [] }, { treatment: 'compact' }),
  )
  const rows = [
    { icon: base, label: help.name, description: help.meaning },
    ...help.parts.map((part) => ({
      icon: symbolModifierIcon(part.mark),
      ...part,
    })),
  ]
  return `${heading}<dl>${rows.map((row) => `<div class="harness-symbol-help-part"><dt>${row.icon}<span>${row.label}</span></dt><dd>${row.description}</dd></div>`).join('')}</dl>`
}
