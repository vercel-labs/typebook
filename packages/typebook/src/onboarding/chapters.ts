import { readFileSync } from 'node:fs'
import path from 'node:path/posix'
import { pathToFileURL } from 'node:url'
import type { Reads } from '../answers.ts'
import { fingerprint } from '../fingerprint.ts'
import { readJson, readText, type OnboardingConfiguration } from '../configuration.ts'
import { isListed } from '../source-files.ts'
import { isSourcePath } from '../source-paths.ts'
import type { SourceTree } from '../sources.ts'
import { pagePaths, relativeUrl } from '../urls.ts'
import { imageSize } from '../image-size.ts'
import type { CaptureMedia, CapturedAsset } from './capture-media.ts'
import type { FigureMedia, MissingMedia } from './figures.ts'

/**
 * A page's authored Markdown: its `<id>.md`, or what its generator writes from
 * the current sources. A generator's reads are dependencies of the page.
 */
export async function chapterMarkdown(tree: SourceTree, reads: Reads, file: string, generated: boolean): Promise<string> {
  if (!generated) return readText(tree, reads, file)
  const fingerprint = tree.read(file).fingerprint
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  const module = (await import(`${pathToFileURL(path.join(tree.root, file)).href}?source=${fingerprint}`)) as {
    default?: (context: GeneratorContext) => Promise<unknown>
  }
  if (typeof module.default !== 'function') throw new Error(`Expected a default content generator in ${file}`)
  const content = await module.default({
    repository: tree.root,
    literal: (relative, name) => literal(readText(tree, reads, relative), name, relative),
    // The original formatted generated files with oxfmt; this reader shows them as authored.
    formatted: (_filename, value) => Promise.resolve(value),
  })
  if (typeof content !== 'string') throw new Error(`Content generator did not return Markdown: ${file}`)
  return content
}

/** What the original reader's onboarding generators are given. */
interface GeneratorContext {
  readonly repository: string
  readonly literal: (relative: string, name: string) => string
  readonly formatted: (filename: string, value: string) => Promise<string>
}

/**
 * The value of a top-level string constant: a quoted string, or a template
 * without substitutions, with JavaScript's escapes. The native compiler has no
 * JavaScript parser API, so the literal is read directly; a template with
 * substitutions is not a literal and is refused.
 */
export function literal(text: string, name: string, file: string): string {
  const match = new RegExp(`(?:^|\\n)(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*`).exec(text)
  if (!match) throw new Error(`Expected literal ${name} in ${file}`)
  const start = match.index + match[0].length
  const quote = text[start]
  if (quote !== '`' && quote !== "'" && quote !== '"') throw new Error(`Expected literal ${name} in ${file}`)
  let value = ''
  for (let index = start + 1; index < text.length; index++) {
    const character = text[index]!
    if (character === quote) return value
    if (quote === '`' && character === '$' && text[index + 1] === '{')
      throw new Error(`${file}: ${name} has substitutions, not a literal`)
    if (character !== '\\') {
      value += character
      continue
    }
    index++
    const escaped = text[index]!
    const simple: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0', '\n': '' }
    if (escaped in simple) value += simple[escaped]
    else if (escaped === '\r') index += text[index + 1] === '\n' ? 1 : 0
    else if (escaped === 'x') {
      value += String.fromCharCode(parseInt(text.slice(index + 1, index + 3), 16))
      index += 2
    } else if (escaped === 'u' && text[index + 1] === '{') {
      const close = text.indexOf('}', index)
      value += String.fromCodePoint(parseInt(text.slice(index + 2, close), 16))
      index = close
    } else if (escaped === 'u') {
      value += String.fromCharCode(parseInt(text.slice(index + 1, index + 5), 16))
      index += 4
    } else value += escaped
  }
  throw new Error(`Unterminated literal ${name} in ${file}`)
}

interface MediaManifest {
  readonly version: number
  readonly assets: Readonly<Record<string, CapturedAsset>>
}

/** Where `media/<name>` is served from: captured media under `_capture/`, text media as authored files. */
export type MediaLocation =
  | { readonly kind: 'capture'; readonly asset: CapturedAsset; readonly url: string }
  | { readonly kind: 'text'; readonly file: string; readonly url: string }

/**
 * A Getting started media name: a captured asset the manifest lists, or a text
 * asset (captions, the terminal player page) authored in `media-text/`. A text
 * asset is a file the project publishes there; its name is checked, never
 * resolved, before it is read.
 */
export function mediaLocation(tree: SourceTree, reads: Reads, onboarding: OnboardingConfiguration, name: string): MediaLocation | undefined {
  const manifest = readJson<MediaManifest>(tree, reads, path.join(onboarding.root, 'media-manifest.json'))
  const asset = Object.hasOwn(manifest.assets, name) ? manifest.assets[name] : undefined
  if (asset) return { kind: 'capture', asset, url: `_capture/${name}` }
  if (!isSourcePath(name)) return undefined
  const file = path.join(onboarding.root, 'media-text', name)
  if (!isListed(tree, reads, file)) return undefined
  reads.add(`file:${file}`, () => tree.read(file).fingerprint)
  if (tree.read(file).text === undefined) return undefined
  return { kind: 'text', file, url: pagePaths.media(file) }
}

/**
 * How a chapter's figures find their media. Captured media are shown when the
 * reader was given a capture collection holding them; otherwise the figure says
 * which are missing. A page that names media through `{{media:…}}`, such as the
 * terminal player, needs those too.
 */
export function chapterMedia(
  tree: SourceTree,
  reads: Reads,
  onboarding: OnboardingConfiguration,
  captures: CaptureMedia | undefined,
  page: string,
): FigureMedia {
  const resolve: FigureMedia = (name) => {
    const location = mediaLocation(tree, reads, onboarding, name)
    if (!location) throw new Error(`Unknown media asset: ${name}`)
    if (location.kind === 'capture') {
      const { asset } = location
      reads.add(`capture:${asset.local}`, () => fingerprint(captures?.stamp(asset) ?? 'no capture collection'))
      const file = captures?.file(asset)
      if (!file) return { missing: [{ name, bytes: asset.bytes, sha256: asset.sha256 }] }
      // A verified capture's bytes are its manifest identity, which the read above records.
      return { url: relativeUrl(page, location.url), size: /\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? imageSize(readFileSync(file)) : undefined }
    }
    const needed: MissingMedia[] = []
    if (name.endsWith('.html'))
      for (const [, reference] of tree.text(location.file).matchAll(/\{\{media:([^}]+)\}\}/g)) {
        const result = resolve(reference!)
        if ('missing' in result) needed.push(...result.missing)
      }
    if (needed.length) return { missing: needed }
    return { url: relativeUrl(page, location.url) }
  }
  return Object.assign(resolve, { has: (name: string) => mediaLocation(tree, reads, onboarding, name) !== undefined })
}
