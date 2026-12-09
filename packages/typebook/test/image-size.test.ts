import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageSize, sizeAttributes } from '../src/image-size.ts'

const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

test("an image's intrinsic size, from its header", () => {
  assert.deepEqual(imageSize(png(1600, 900)), { width: 1600, height: 900 })
  const gif = Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1')
  assert.deepEqual(imageSize(gif), { width: 320, height: 240 })
  // JPEG: an APP0 segment, then a baseline start-of-frame.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03])
  assert.deepEqual(imageSize(jpeg), { width: 800, height: 600 })
  assert.deepEqual(imageSize(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="960" height="420">')), { width: 960, height: 420 })
  assert.deepEqual(imageSize(Buffer.from('<svg viewBox="0 0 1200 640" xmlns="http://www.w3.org/2000/svg">')), { width: 1200, height: 640 })
  assert.equal(imageSize(Buffer.from('<svg width="100%" height="100%">')), undefined, 'a relative size is no intrinsic size')
  assert.equal(imageSize(Buffer.from('not an image')), undefined)
  // An extended WebP whose header ends with its 24-bit height: exactly 30 bytes.
  const webp = Buffer.alloc(30)
  webp.write('RIFF', 0, 'ascii')
  webp.write('WEBPVP8X', 8, 'ascii')
  webp.writeUIntLE(1919, 24, 3)
  webp.writeUIntLE(1079, 27, 3)
  assert.deepEqual(imageSize(webp), { width: 1920, height: 1080 })
  assert.equal(imageSize(webp.subarray(0, 29)), undefined, 'a truncated header has no size')
  assert.equal(sizeAttributes({ width: 3, height: 2 }), ' width="3" height="2"')
  assert.equal(sizeAttributes(undefined), '')
})
