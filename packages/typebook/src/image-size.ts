/**
 * An image's intrinsic size, read from its header: PNG, JPEG, GIF, WebP, or an
 * SVG's width/height or viewBox. Pages give images this size so the browser
 * reserves their space before they load, and the text around them does not
 * move when they arrive. Undefined for anything else.
 */
export function imageSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))
  if (bytes.length >= 24 && ascii(1, 3) === 'PNG') return sized(view.getUint32(16), view.getUint32(20))
  if (bytes.length >= 10 && ascii(0, 3) === 'GIF') return sized(view.getUint16(6, true), view.getUint16(8, true))
  if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4)
    if (chunk === 'VP8 ') return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
    if (chunk === 'VP8L') {
      const bits = view.getUint32(21, true)
      return sized((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
    }
    // The canvas width and height minus one, each 24 bits little-endian, at bytes 24 and 27.
    const uint24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16)
    if (chunk === 'VP8X') return sized(uint24(24) + 1, uint24(27) + 1)
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG: the first start-of-frame segment holds the size.
    let at = 2
    while (at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1]!
      const length = view.getUint16(at + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized(view.getUint16(at + 7), view.getUint16(at + 5))
      at += 2 + length
    }
    return undefined
  }
  const text = new TextDecoder().decode(bytes.subarray(0, 4096))
  const svg = /<svg\b[^>]*>/i.exec(text)?.[0]
  if (svg) {
    const attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, 'i').exec(svg)?.[1]
    const width = Number(attribute('width'))
    const height = Number(attribute('height'))
    if (width > 0 && height > 0) return sized(width, height)
    const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(svg)
    if (box) return sized(Number(box[1]), Number(box[2]))
  }
  return undefined
}

function sized(width: number, height: number): { readonly width: number; readonly height: number } | undefined {
  return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : undefined
}

/** ` width="…" height="…"` for an image of this size, or nothing. */
export function sizeAttributes(size: { readonly width: number; readonly height: number } | undefined): string {
  return size ? ` width="${size.width}" height="${size.height}"` : ''
}
