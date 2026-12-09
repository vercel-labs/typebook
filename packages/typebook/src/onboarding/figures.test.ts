import assert from 'node:assert/strict'
import test from 'node:test'
import MarkdownIt from 'markdown-it'
import { figures } from './figures.ts'

const md = new MarkdownIt().use(figures)

test('video captions support Markdown and preserve accessible playback controls', () => {
  const html = md.render(`::: video media/demo.mp4
poster: media/demo.jpg
captions: media/demo.vtt

Try **Help**, then read [the guide](guide.html).
:::`)
  assert.match(
    html,
    /<video controls playsinline preload="metadata" poster="media\/demo.jpg">/,
  )
  assert.match(html, /<track default kind="captions" src="media\/demo.vtt"/)
  assert.match(
    html,
    /<figcaption><p>Try <strong>Help<\/strong>, then read <a href="guide.html">the guide<\/a>/,
  )
})

test('each screenshot annotation owns its pin and matching legend number', () => {
  const html = md.render(`::: screenshot media/setup.png
alt: Choose "New demo"
id: setup

The recommended settings are selected.

1. (95%, 60.5%) Choose **New demo**.

2. (1.8%, 91.5%) Open the
   \`workspace\`.
:::`)
  assert.match(html, /alt="Choose &quot;New demo&quot;"/)
  assert.match(html, /style="left:95%;top:60.5%" aria-hidden="true">1/)
  assert.match(html, /style="left:1.8%;top:91.5%" aria-hidden="true">2/)
  assert.match(html, /<ol class="annotation-legend" role="list">/)
  assert.match(
    html,
    /<li>\s*<span class="annotation-number" aria-hidden="true">1<\/span><span>Choose <strong>New demo<\/strong>/,
  )
  assert.match(html, /<code>workspace<\/code>/)
  assert.doesNotMatch(html, /\(95%|\(1.8%/)
})

test('screenshots without annotations and terminal recordings share caption rendering', () => {
  assert.match(
    md.render(`::: screenshot media/result.png
alt: The completed website

Our **website**.
:::`),
    /<figcaption><p>Our <strong>website<\/strong>/,
  )
  assert.match(
    md.render(`::: recording media/tui/index.html
title: Continue the session in the terminal

The same session.
:::`),
    /<iframe class="terminal-recording" src="media\/tui\/index.html" title="Continue the session in the terminal"/,
  )
})

test('invalid authoring fails with a useful error instead of silently dropping media', () => {
  assert.throws(
    () => md.render('::: screenshot media/a.png\n\nCaption\n:::'),
    /Missing screenshot alt/,
  )
  assert.throws(
    () => md.render('::: screenshot media/a.png\nalt: A\n'),
    /Unclosed figure/,
  )
  assert.throws(
    () =>
      md.render(
        '::: screenshot media/a.png\nalt: A\nposter: b\n\nCaption\n:::',
      ),
    /Unknown screenshot option/,
  )
  assert.throws(
    () =>
      md.render('::: screenshot media/a.png\nalt: A\n\n1. (101%, 2%) A\n:::'),
    /percentages from 0 to 100/,
  )
  assert.throws(
    () =>
      md.render(
        '::: screenshot media/a.png\nalt: A\n\n1. Missing position\n:::',
      ),
    /starting with/,
  )
  assert.throws(
    () =>
      md.render(
        '::: screenshot https://example.com/a.png\nalt: A\n\nCaption\n:::',
      ),
    /media\/ path/,
  )
})

test('figure boundaries preserve surrounding Markdown and source line maps', () => {
  const source =
    '# Before\n\n::: screenshot media/a.png\nalt: A\n\nCaption\n:::\n\nAfter\n'
  const token = md.parse(source, {}).find((token) => token.type === 'figure')
  assert.ok(token)
  assert.deepEqual(token.map, [2, 7])
  assert.match(
    md.render(source),
    /^<h1>Before<\/h1>[\s\S]*<\/figure>\n<p>After<\/p>/,
  )
})

test('screenshot targets become numbered regions that the prose can point to, in either order', () => {
  const html = md.render(`Open the :figure[edit/row] row, then :figure[edit/inspect].

::: screenshot media/edit.png
id: edit
target: row (22.3%, 21.7%, 34.4%, 10.4%) Edit
target: inspect (22.3%, 65.3%, 11.0%, 2.5%) Inspect this operation
alt: The edit

Caption.
:::
`)
  assert.match(html, /<a class="figure-annotation inline" id="figure-ref-edit-row" href="#figure-edit-row"[^>]*><span class="figure-annotation-number" aria-hidden="true">1<\/span><span>Edit<\/span><\/a>/)
  assert.match(html, /<a class="figure-annotation region" id="figure-edit-inspect" href="#figure-ref-edit-inspect"[^>]*left:22.3%;top:65.3%;width:11%;height:2.5%/)
  assert.throws(() => md.render(':figure[edit/missing]'), /Unknown screenshot target/)
})

test('screenshot themes share alt text and annotations, and resolve both capture assets', () => {
  const requested: string[] = []
  const html = md.render(`::: screenshot media/light.jpg
alt: Journey menu
dark: media/dark.jpg
id: menu
target: choices (1%, 2%, 3%, 4%) Choose a journey

Choose a journey.
:::`, { figureMedia: (name: string) => {
    requested.push(name)
    return { url: `/captures/${name}`, size: { width: 800, height: 400 } }
  } })
  assert.deepEqual(requested, ['light.jpg', 'dark.jpg'])
  assert.match(html, /<picture data-theme-picture><source media="\(prefers-color-scheme: dark\)" srcset="\/captures\/dark.jpg"><img src="\/captures\/light.jpg" alt="Journey menu" width="800" height="400"/)
  assert.equal((html.match(/alt="Journey menu"/g) ?? []).length, 1)
  assert.match(html, /id="figure-menu-choices"/)
  assert.match(html, /data-expand-image/)
})

test('theme variants reject different dimensions and missing captures retain the unavailable notice', () => {
  const source = '::: screenshot media/light.jpg\nalt: Menu\ndark: media/dark.jpg\n\nChoose.\n:::'
  assert.throws(() => md.render(source, { figureMedia: (name: string) => ({
    url: name, size: { width: name === 'light.jpg' ? 800 : 900, height: 400 },
  }) }), /matching dimensions/)
  const html = md.render(source, { figureMedia: (name: string) => name === 'light.jpg'
    ? { url: name }
    : { missing: [{ name, reason: 'absent' }] },
  })
  assert.match(html, /Screenshot not available/)
  assert.doesNotMatch(html, /<picture/)
})

test('host collections can discover dark captures without probing unavailable assets', () => {
  const requested: string[] = []
  const source = '::: screenshot media/menu.webp\nalt: Menu\n\nChoose.\n:::'
  const figureMedia = Object.assign((name: string) => { requested.push(name); return { url: `/captures/${name}` } }, {
    has: (name: string): boolean => name === 'menu-dark.webp',
  })
  assert.match(md.render(source, { figureMedia }), /srcset="\/captures\/menu-dark.webp"/)
  assert.deepEqual(requested, ['menu.webp', 'menu-dark.webp'])
  requested.length = 0
  figureMedia.has = () => false
  assert.doesNotMatch(md.render(source, { figureMedia }), /<picture/)
  assert.deepEqual(requested, ['menu.webp'])
})
