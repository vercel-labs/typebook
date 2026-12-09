// The account an `Installation` keeps of its marker, with the marker's
// metadata supplied by the test. These show when a reading is settled; they
// say nothing about what a package manager writes.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { Installation, installationDirectory, installedMarker, observeMarker, type MarkerObservation, type MarkerStamp } from '../src/installations.ts'

const second = 1_000_000_000n

/** A marker whose metadata the test sets, and how often it was looked at. */
function marker(initial: string | undefined = 'a', changedAtSeconds = 1n) {
  const state: { stamp: string | undefined; changedNs: bigint; looks: number; failure: Error | undefined } = { stamp: initial, changedNs: changedAtSeconds * second, looks: 0, failure: undefined }
  const observe = (): MarkerObservation => {
    state.looks++
    if (state.failure) return { stamp: `unobservable:${state.failure.message}` as MarkerStamp, changedNs: undefined, failure: state.failure }
    return state.stamp === undefined ? { stamp: 'absent' as MarkerStamp, changedNs: undefined } : { stamp: state.stamp as MarkerStamp, changedNs: state.changedNs }
  }
  return { state, installation: new Installation('/project', observe) }
}

/** A reading began well after the marker in these tests last changed. */
const later = 5_000

test('an installed file belongs to the directory of the outermost node_modules it is under', () => {
  const root = path.join(path.sep, 'work', 'project')
  const directory = (file: string) => installationDirectory(path.join(root, ...file.split('/')), root)
  assert.equal(directory('node_modules/kit/index.d.ts'), root, 'hoisted')
  assert.equal(directory('node_modules/.pnpm/kit@1.0.0/node_modules/kit/index.d.ts'), root, "pnpm's linked layout names the same installation")
  assert.equal(directory('node_modules/outer/node_modules/inner/index.d.ts'), root, 'a nested package is in its outer installation')
  assert.equal(directory('examples/app/node_modules/kit/index.d.ts'), path.join(root, 'examples', 'app'), "an example's own installation")
  assert.equal(directory('src/index.ts'), undefined, 'a source file is not installed')
  assert.equal(installationDirectory(path.join(path.sep, 'work', 'node_modules', 'kit', 'index.d.ts'), root), path.join(path.sep, 'work'), 'an installation above the root')
  const nested = path.join(path.sep, 'tools', 'node_modules', 'docs')
  assert.equal(installationDirectory(path.join(nested, 'node_modules', 'kit', 'index.d.ts'), nested), nested, 'a root that is itself installed is looked below')
  assert.equal(installedMarker(root), path.join(root, 'node_modules', '.pnpm', 'lock.yaml'))
})

test('a first reading is settled by a marker that last changed before it began, and not by a later one', () => {
  const settled = marker('a', 1n)
  assert.equal(settled.installation.admit(later), true)
  assert.equal(settled.installation.changed(), false)

  const racing = marker('a', 9n)
  assert.equal(racing.installation.admit(later), false, 'the marker was replaced after the reading began')
  assert.equal(racing.installation.changed(), true, 'so the installation is read again when next asked')

  const none = marker(undefined)
  assert.equal(none.installation.admit(later), true, 'an installation without a marker has nothing to wait for')
  assert.equal(none.installation.changed(), false)
  none.state.stamp = 'created'
  assert.equal(none.installation.changed(), true, 'a marker appearing is a change')
})

test('a stable marker is looked at and nothing more; a changed one is announced once', () => {
  const { state, installation } = marker()
  installation.admit(later)
  const looks = state.looks
  for (let index = 0; index < 100; index++) assert.equal(installation.changed(), false)
  assert.equal(state.looks, looks + 100, 'one look each')
  assert.equal(installation.announce(), false, 'nothing to announce')

  state.stamp = 'b'
  assert.equal(installation.changed(), true)
  assert.equal(installation.announce(), true)
  assert.equal(installation.announce(), false, 'the watcher and a request noticing the same marker announce it once')
  assert.equal(installation.changed(), true, 'and it stays changed until it has been read')
})

test('a reading with the same marker at both ends settles, whatever the marker holds', () => {
  const { state, installation } = marker()
  installation.admit(later)
  // The same bytes under new metadata: an install that changed nothing, or one that repaired files.
  state.stamp = 'a-replaced'
  assert.equal(installation.announce(), true)
  installation.beginReading()
  assert.equal(installation.endReading(), true)
  assert.equal(installation.changed(), false)
  assert.equal(installation.announce(), false)
})

test('a marker replaced during a reading leaves it unsettled until a later reading has one marker at both ends', () => {
  const { state, installation } = marker()
  installation.admit(later)
  // The traced torn sample: the old inode with the new file's change time, then the new inode.
  state.stamp = 'old-inode:new-ctime'
  assert.equal(installation.announce(), true)
  installation.beginReading()
  state.stamp = 'new-inode'
  assert.equal(installation.endReading(), false)
  assert.equal(installation.changed(), true, 'unsettled, though the marker now stays as it is')
  assert.equal(installation.announce(), true, 'and announced again, so the reading is repeated')
  installation.beginReading()
  assert.equal(installation.endReading(), true)
  assert.equal(installation.changed(), false)
})

test('while the writer keeps going the installation stays unsettled, and settles once it stops', () => {
  const { state, installation } = marker()
  installation.admit(later)
  for (let round = 0; round < 3; round++) {
    state.stamp = `during-${round}`
    assert.equal(installation.announce(), true)
    installation.beginReading()
    state.stamp = `after-${round}`
    assert.equal(installation.endReading(), false, `reading ${round} overlapped the writer`)
  }
  assert.equal(installation.changed(), true)
  assert.equal(installation.announce(), true)
  installation.beginReading()
  assert.equal(installation.endReading(), true)
})

test('a state finished without reading the installation again is settled only if the marker is still the settled one', () => {
  const { state, installation } = marker()
  installation.admit(later)
  assert.equal(installation.endReading(), true, 'unchanged since the last reading')
  state.stamp = 'b'
  assert.equal(installation.endReading(), false, 'the marker changed while the state was built')
  assert.equal(installation.endReading(), false, 'and no later state settles it without a reading')
  installation.beginReading()
  assert.equal(installation.endReading(), true)
})

test('a change noticed while a reading is under way is announced once, and the installation still has to be read', () => {
  const { state, installation } = marker()
  installation.admit(later)
  state.stamp = 'b'
  assert.equal(installation.announce(), true)
  installation.beginReading()
  state.stamp = 'c'
  assert.equal(installation.announce(), true, 'the watcher reports the newer marker')
  assert.equal(installation.endReading(), false)
  assert.equal(installation.announce(), false, 'already announced')
  assert.equal(installation.changed(), true, 'and still to be read, announced or not')
  installation.beginReading()
  assert.equal(installation.endReading(), true)
})

test('a marker that cannot be looked at is never settled, however often it fails the same way', () => {
  const { state, installation } = marker()
  installation.admit(later)
  state.failure = Object.assign(new Error('EACCES'), { code: 'EACCES' })
  assert.equal(installation.changed(), true)
  assert.equal(installation.announce(), true, 'reported, so whoever asks next is told')
  assert.equal(installation.announce(), false, 'once')
  for (let round = 0; round < 3; round++) {
    installation.beginReading()
    assert.equal(installation.endReading(), false, 'the same failure at both ends settles nothing')
    assert.equal(installation.failure, state.failure)
    assert.equal(installation.changed(), true)
  }
  state.failure = undefined
  installation.beginReading()
  assert.equal(installation.endReading(), true, 'readable again, it settles')
  assert.equal(installation.failure, undefined)

  const unreadable = marker()
  unreadable.state.failure = new Error('EIO')
  assert.equal(unreadable.installation.admit(later), false, 'nor does it settle a first reading, as an absent marker does')
})

test('looking at a marker reports absence apart from failure, and never throws', () => {
  const missing = observeMarker(path.join(import.meta.dirname, 'no-such-directory', 'lock.yaml'))
  assert.deepEqual({ stamp: missing.stamp, failure: missing.failure }, { stamp: 'absent', failure: undefined })
  const beneathFile = observeMarker(path.join(import.meta.filename, 'lock.yaml'))
  assert.equal(beneathFile.stamp, 'absent', 'a path through a file names nothing')
  const directory = observeMarker(import.meta.dirname)
  assert.match(directory.failure?.message ?? '', /is not a file/)
  const file = observeMarker(import.meta.filename)
  assert.equal(file.failure, undefined)
  assert.match(file.stamp, /^\d+:\d+:\d+:\d+:\d+$/)
  assert.equal(typeof file.changedNs, 'bigint')
})
