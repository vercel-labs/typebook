# Browser compatibility helpers

`dialogLightDismissFallback()` is a Lit `ref` callback for modal dialogs with
`closedby="any"`. Native support installs no listeners. Otherwise it tracks a
primary pointer starting and ending on the backdrop, then calls `requestClose()`
to preserve the dialog's cancel event and native focus restoration. Lit clears
the ref on disconnection, aborting the listeners. Escape and the Close form
remain native. The helper covers this one declaration; it does not patch browser
prototypes or implement other `closedby` values.

Delete this helper and its fallback-specific tests once Safari N−1 supports
`closedBy` on our supported macOS and iOS versions. Keep `closedby="any"` in the
component and retain the native interaction tests.

Checked October 10, 2026: MDN compatibility data lists Safari as preview, while
WebKit enabled the feature in stable builds in July. The shipping Safari version
still needs confirmation before assigning the deletion release. Installed
Playwright Chromium, Firefox, and WebKit support it; WebKit tests alone do not
establish released Safari support.

- [MDN compatibility data](https://github.com/mdn/browser-compat-data/blob/main/html/elements/dialog.json)
- [WebKit stable-build change](https://github.com/WebKit/WebKit/commit/5c29ff63c4744c21f81d0136a1a5ba199b34dcb7)
