import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guideContent } from './guide-content.ts'

test('guide sections retain paragraph boundaries and exclude code and hover prose', () => {
  const sections =
    guideContent(`<h1 id="compose">Compose</h1><p>First <code>paragraph</code>.</p>
    <h2 id="source">Supply a source<a aria-label="Permalink"><svg>anchor</svg></a></h2>
    <p>Keep the environment. Replace the source.</p>
    <figure class="code-example"><pre>code</pre><p>Hover documentation must not become guide prose.</p></figure>
    <p>Adopt the catalog before a turn.</p><figure><img src="diagram.svg"><figcaption>Catalog adoption flow.</figcaption></figure><h2 id="next">Next</h2><p>Separate section.</p>`)
  assert.deepEqual(
    sections.find((section) => section.anchor === 'source'),
    {
      level: 2,
      anchor: 'source',
      title: 'Supply a source',
      paragraphs: [
        'Keep the environment. Replace the source.',
        'Adopt the catalog before a turn.',
        'Catalog adoption flow.',
      ],
    },
  )
})

test('heading depth and table cells retain their authored structure', () => {
  const sections =
    guideContent(`<h1 id="lifecycle">Lifecycle</h1><p>Page introduction.</p>
    <h2 id="observations">Observations</h2><p>Observe work.</p><h3 id="ownership">Ownership</h3>
    <table><thead><tr><th>Observation</th><th>Owner</th></tr></thead><tbody>
    <tr><td>Accepted submission</td><td>World submission</td></tr>
    <tr><td>Historical untargeted event</td><td>Unassociated</td></tr></tbody></table>
    <h2 id="cleanup">Cleanup</h2><p>Dispose resources.</p>`)
  assert.deepEqual(
    sections.map(({ level }) => level),
    [0, 1, 2, 3, 2],
  )
  assert.deepEqual(
    sections.find(({ anchor }) => anchor === 'ownership')?.paragraphs,
    [
      'Observation: Accepted submission; Owner: World submission',
      'Observation: Historical untargeted event; Owner: Unassociated',
    ],
  )
})
