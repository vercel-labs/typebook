import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CaptureMedia } from './capture-media.ts'

test('a file is accepted only for the identity it matches, even when the file itself is unchanged', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'capture-media-'))
  try {
    const bytes = Buffer.from('captured video bytes')
    writeFileSync(path.join(root, 'clip.mp4'), bytes)
    const right = { local: 'clip.mp4', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const media = new CaptureMedia(root)
    assert.equal(media.file(right), path.join(root, 'clip.mp4'))
    assert.equal(media.file({ ...right, sha256: '0'.repeat(64) }), undefined, 'another expected hash is not the file that matched')
    assert.equal(media.file({ ...right, bytes: right.bytes + 1 }), undefined, 'nor is another expected size')
    assert.equal(media.file(right), path.join(root, 'clip.mp4'), 'restoring the manifest entry accepts it again')
    assert.equal(media.file({ ...right, local: '../outside.mp4' }), undefined, 'paths stay inside the collection')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an account keeps what each capture was first reported as while it is kept, and nothing from before', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'capture-media-'))
  try {
    const bytes = Buffer.from('captured video bytes')
    const clip = { local: 'clip.mp4', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const absent = { local: 'later.png', bytes: 1, sha256: '0'.repeat(64) }
    const file = (asset: { readonly local: string }) => path.join(root, asset.local)
    /** Writes a capture so that its stamp differs from any it had: a new length, and a new time. */
    let written = 0
    const record = (asset: { readonly local: string }, text: string) => {
      writeFileSync(file(asset), text)
      utimesSync(file(asset), new Date(), new Date(1_700_000_000_000 + 1_000 * ++written))
    }
    record(clip, 'captured video bytes')
    const media = new CaptureMedia(root)

    // Reported, then replaced, before any account began: no account has anything to say of it.
    const before = media.stamp(clip)
    record(clip, 'captured again, earlier')
    const first = media.account()
    assert.deepEqual(first.changed(), [], 'an account begins with nothing')
    assert.notEqual(media.stamp(clip), before)
    assert.equal(media.stamp(absent), 'absent')
    assert.deepEqual(first.changed(), [], 'what it was told is how the files are')

    // One page was told of the clip; it is replaced; a later page is told of the new one.
    record(clip, 'captured a third time')
    record(absent, 'x')
    media.stamp(clip)
    media.file(absent)
    assert.deepEqual([...first.changed()].sort(), [file(clip), file(absent)].sort(), 'the first report is the one kept, and a capture that appeared is a change')
    assert.deepEqual([...first.changed()].sort(), [file(clip), file(absent)].sort(), 'asking does not use the evidence up')

    // A second account, begun now, has only what is reported from now.
    const second = media.account()
    media.stamp(clip)
    assert.deepEqual(second.changed(), [])
    first.close()
    record(clip, 'captured a fourth time')
    assert.deepEqual(second.changed(), [file(clip)])
    rmSync(file(clip))
    assert.deepEqual(second.changed(), [file(clip)], 'a capture that is gone has changed')
    second.close()

    // A capture that can no longer be looked at is not one that is gone.
    const unreadable = new CaptureMedia(path.join(root, 'kept'))
    mkdirSync(path.join(root, 'kept/inside'), { recursive: true })
    writeFileSync(path.join(root, 'kept/inside/shot.png'), 'x')
    const account = unreadable.account()
    unreadable.stamp({ ...absent, local: 'inside/shot.png' })
    chmodSync(path.join(root, 'kept/inside'), 0o000)
    try {
      if (process.getuid?.() !== 0) assert.throws(() => account.changed(), /EACCES/)
    } finally {
      chmodSync(path.join(root, 'kept/inside'), 0o755)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
