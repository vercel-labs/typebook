import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frontmatterList, frontmatterMapping, frontmatterString, splitFrontmatter } from '../src/frontmatter.ts'

test('guide front matter: flow mappings, child maps, lists and block scalars', () => {
  const authored = splitFrontmatter(
    [
      '---',
      "link: { title: 'Session lifecycle' }",
      'category: None',
      'explains: [Session.SessionDefinition, Session.defineSession]',
      'children:',
      '  Lifecycle and recovery: ./implementation.md',
      '  Package usage: ../../README.md',
      'imports: |',
      "  import { defineSession } from '../../src/session/define-session.js'",
      '---',
      '',
      '# Sessions',
    ].join('\n'),
    'src/session/README.md',
  )
  assert.deepEqual(frontmatterMapping(authored, 'link'), { title: 'Session lifecycle' })
  assert.equal(frontmatterString(authored, 'category'), 'None')
  assert.deepEqual(frontmatterList(authored, 'explains'), ['Session.SessionDefinition', 'Session.defineSession'])
  assert.deepEqual(frontmatterMapping(authored, 'children'), {
    'Lifecycle and recovery': './implementation.md',
    'Package usage': '../../README.md',
  })
  // YAML literal blocks preserve their final newline.
  assert.equal(frontmatterString(authored, 'imports'), "import { defineSession } from '../../src/session/define-session.js'\n")
  assert.equal(authored.body, '\n# Sessions')
  assert.equal(authored.bodyLine, 11)
})

test('documents without front matter are all body', () => {
  const authored = splitFrontmatter('# Title\n\ntext', 'a.md')
  assert.deepEqual(authored.frontmatter, {})
  assert.equal(authored.body, '# Title\n\ntext')
})

test('invalid YAML names the file instead of being silently ignored', () => {
  assert.throws(() => splitFrontmatter('---\nlink: { title: \n---\n', 'broken.md'), /broken\.md: invalid front matter/)
  assert.throws(() => splitFrontmatter('---\na: 1\na: 2\n---\n', 'duplicate.md'), /duplicate\.md/)
  assert.throws(() => splitFrontmatter('---\nlink: x\n', 'open.md'), /no closing/)
})
