import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pagePaths, relativeUrl, slug } from '../src/urls.ts'

test('page paths keep the original reader URLs', () => {
  assert.equal(pagePaths.guide(['Guides', 'Session lifecycle']), 'documents/Guides.Session_lifecycle.html')
  assert.equal(pagePaths.declaration('functions', 'Session', 'openComposedSession'), 'functions/Session.openComposedSession.html')
  assert.equal(pagePaths.sourceFile('src/session/runtime.ts'), 'files/src/session/runtime.ts.html')
})

test('links are relative to the page that contains them', () => {
  assert.equal(relativeUrl('documents/Guides.Session_lifecycle.html', 'functions/Session.openComposedSession.html'), '../functions/Session.openComposedSession.html')
  assert.equal(relativeUrl('functions/Session.openComposedSession.html', 'types/Session.SessionOptions.html'), '../types/Session.SessionOptions.html')
  assert.equal(relativeUrl('functions/Session.a.html', 'functions/Session.b.html#x'), 'Session.b.html#x')
  assert.equal(relativeUrl('index.html', 'files/src/session/runtime.ts.html#L93'), 'files/src/session/runtime.ts.html#L93')
  assert.equal(relativeUrl('files/src/session/runtime.ts.html', 'files/src/session/runtime.ts.html#L9'), 'runtime.ts.html#L9')
  assert.equal(relativeUrl('index.html', '#top'), '#top')
})

test('heading anchors follow TypeDoc slugs', () => {
  assert.equal(slug('Open a session for your application'), 'open-a-session-for-your-application')
  assert.equal(slug('Reopen a saved conversation'), 'reopen-a-saved-conversation')
})
