import { revealImportTarget } from './import-folds.ts'

const callout = 'a.code-callout-reference, a.code-callout-badge'

/** Keep the explanation and code together when following a callout. */
export function startCodeCalloutNavigation(): void {
  if (!window.navigation) return
  document.documentElement.classList.add('callout-navigation')
  const showDestination = () => {
    document.querySelector('[data-callout-current]')?.removeAttribute('data-callout-current')
    let id: string
    try { id = decodeURIComponent(location.hash.slice(1)) } catch { return }
    const target = document.getElementById(id)
    if (target?.matches(callout)) target.setAttribute('data-callout-current', '')
  }
  window.navigation.addEventListener('currententrychange', showDestination)
  document.addEventListener('reader-updated', showDestination)
  showDestination()
  // Older browsers retain ordinary fragment navigation. Interception preserves
  // the browser's URL and history handling without its top-aligned jump.
  // The destination attribute above replaces :target, which interception leaves alone.
  window.navigation.addEventListener('navigate', (event) => {
    if (!event.canIntercept || event.navigationType === 'traverse') return
    if (!(event.sourceElement instanceof HTMLAnchorElement) || !event.sourceElement.matches(callout)) return
    const url = new URL(event.destination.url)
    if (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return
    let id: string
    try { id = decodeURIComponent(url.hash.slice(1)) } catch { return }
    const target = document.getElementById(id)
    if (!(target instanceof HTMLAnchorElement) || !target.matches(callout)) return

    event.intercept({
      scroll: 'manual',
      focusReset: 'manual',
      handler: async () => {
        revealImportTarget(target)
        target.focus({ preventScroll: true })
        // A backlink reveals the explanation, including its wrapped lines.
        const content = target.closest('.code-callout-explanation') ?? target
        content.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        // If the paragraph exceeds the viewport, ensure its starting badge is visible.
        if (content !== target) target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      },
    })
  })
}
