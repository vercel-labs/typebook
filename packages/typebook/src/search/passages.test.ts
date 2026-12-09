import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchingPassage } from './passages.ts'

test('passages choose coherent prose without cutting into sentences or adjacent sections', () => {
  assert.equal(
    matchingPassage(
      [
        'Keep the environment.',
        'Replace the filesystem Skill source with an in-memory catalog.',
        'Adoption happens before a turn.',
      ],
      ['replace', 'skill', 'source'],
    ),
    'Replace the filesystem Skill source with an in-memory catalog.',
  )
  const long =
    'This introductory sentence explains the environment and its persistence settings. '.repeat(
      5,
    )
  assert.equal(
    matchingPassage(
      [long + 'Replace the Skill source. The next sentence is unrelated.'],
      ['replace', 'skill'],
    ),
    'Replace the Skill source.',
  )
  assert.equal(
    matchingPassage(['A clear description.', 'Later detail.'], []),
    'A clear description.',
  )
})
