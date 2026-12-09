import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guideMetadata } from './guide-metadata.ts'

test('normalizes parsed authored relationships to serializable publication metadata', () => {
  const frontmatter = {
    explains: ['Session.SessionComposition'],
    sections: { 'skill-source': { explains: ['Guidance.SkillSource'] } },
  }
  const metadata = guideMetadata(frontmatter, 'composition.md')
  assert.deepEqual(JSON.parse(JSON.stringify(metadata)), {
    explains: ['Session.SessionComposition'],
    sections: [{ anchor: 'skill-source', explains: ['Guidance.SkillSource'] }],
  })
  frontmatter.explains.push('Later.Edit')
  assert.deepEqual(metadata.explains, ['Session.SessionComposition'])
  assert.deepEqual(guideMetadata({}, 'plain.md'), {
    explains: [],
    sections: [],
  })
})

test('malformed relationships report the authoring location', () => {
  assert.throws(
    () => guideMetadata({ explains: 'Session' }, 'guide.md'),
    /guide.md: explains must be an array/,
  )
  assert.throws(
    () => guideMetadata({ sections: [] }, 'guide.md'),
    /guide.md: sections must map/,
  )
  assert.throws(
    () => guideMetadata({ sections: { topic: null } }, 'guide.md'),
    /invalid section topic/,
  )
  assert.throws(
    () => guideMetadata({ sections: { topic: {} } }, 'guide.md'),
    /section topic must explain/,
  )
})
