import { html, raw, type Markup } from '../html.ts'

/**
 * Suggest a short prose ending without forcing long technical words together.
 * CSS applies the suggestion only where the label has enough room; these guards
 * are a typographic heuristic, not a guarantee that arbitrary words will fit.
 */
export function navigationLabel(label: string, suffix = '', options?: { readonly atom?: 'container' }): Markup {
  const words = [...label.matchAll(/\S+/gu)]
  const pair = words.slice(-2)
  const ending = pair.length === 2 ? label.slice(pair[0]!.index) : ''
  const shortEnding = words.length >= 4 && ending.length <= 18 &&
    pair.every(word => /^[\p{Script=Latin}\p{N}'’\-]+$/u.test(word[0]) && /[\p{L}\p{N}]/u.test(word[0]))
  const last = words.at(-1)
  const content = shortEnding
    ? html`${label.slice(0, pair[0]!.index)}<span class="navigation-ending">${ending}${suffix}</span>`
    : suffix && last && label.slice(last.index).length + suffix.length <= 18
      ? html`${label.slice(0, last.index)}<span class="navigation-ending">${label.slice(last.index)}${suffix}</span>`
      : html`${label}${suffix}`
  // One flex/grid item, even when the text has a grouped ending inside it.
  return html`<span class="navigation-label"${raw(options?.atom ? ` data-axm-atom="${options.atom}"` : '')}>${content}</span>`
}
