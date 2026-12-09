import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { html } from '../src/html.ts'
import { navigationLabel } from '../src/render/navigation-label.ts'
import { renderOutline } from '../src/render/shell.ts'

type Node = DefaultTreeAdapterMap['node']
const text = (node: Node): string => 'value' in node ? node.value : 'childNodes' in node ? node.childNodes.map(text).join('') : ''

test('navigation labels preserve authored text and whitespace, including short and non-Latin labels', () => {
  for (const label of ['', 'Overview', 'Start here', 'Make the plugin understand the workspace', '  Keep\tthese two  words.  ', 'Lire les dernières étapes', '設定を確認する']) {
    assert.equal(text(parseFragment(navigationLabel(label).text)), label)
  }
  assert.equal(text(parseFragment(navigationLabel('Use the plugin', ' →').text)), 'Use the plugin →')
  const containerMarkup = navigationLabel('Use the plugin', '', { atom: 'container' }).text
  assert.match(containerMarkup, /^<span class="navigation-label" data-axm-atom="container">/)
  assert.equal(text(parseFragment(containerMarkup)), 'Use the plugin')
})

test('grouping a label never turns its words or suffix into HTML', () => {
  const markup = navigationLabel('Read <img src=x onerror=alert(1)>', ' <script>').text
  assert.equal(text(parseFragment(markup)), 'Read <img src=x onerror=alert(1)> <script>')
  assert.doesNotMatch(markup, /<(?:img|script)\b/)
})

test('short endings leave enough words before them and do not bind long technical phrases or separators', () => {
  for (const label of ['Make the plugin understand the workspace', 'Give the instruction workspace input']) {
    assert.match(navigationLabel(label).text, /class="navigation-ending"/)
  }
  for (const label of ['Start here', 'Prepare the documentation', 'Read the authentication configuration', 'Write a configuration specification', 'Configure the API / SDK', 'Configure the API - SDK', 'Configure the API — SDK', 'Read the 認証 設定']) {
    assert.doesNotMatch(navigationLabel(label).text, /class="navigation-ending"/, label)
  }
  assert.match(navigationLabel('API reference', ' →').text, /<span class="navigation-ending">reference →<\/span>/)
  assert.doesNotMatch(navigationLabel('Inspect TypeScriptDeclarationSelection', ' →').text, /class="navigation-ending"/)
})

test('an outline label stays one item beside its icon, while code labels remain code', () => {
  const fragment = parseFragment(renderOutline([
    { href: '#workspace', label: 'Give the instruction workspace input', level: 0, icon: html`<svg></svg>` },
    { href: '#map', label: 'Map<K, V>', code: true, level: 0 },
  ]).text)
  const elements = (node: Node): DefaultTreeAdapterMap['element'][] => [
    ...('tagName' in node ? [node] : []),
    ...('childNodes' in node ? node.childNodes.flatMap(elements) : []),
  ]
  const [prose, code] = elements(fragment).filter(node => node.tagName === 'a')
  assert.ok(prose && code)
  assert.deepEqual(prose.childNodes.filter(node => 'tagName' in node).map(node => node.nodeName), ['svg', 'span'])
  assert.equal(text(prose), 'Give the instruction workspace input')
  assert.equal(prose.attrs.find(attr => attr.name === 'href')?.value, '#workspace')
  assert.deepEqual(code.childNodes.filter(node => 'tagName' in node).map(node => node.nodeName), ['code'])
  assert.equal(text(code), 'Map<K, V>')
})
