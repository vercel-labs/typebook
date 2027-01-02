import { installInline, type InlineRegistration } from '@design-axioms/layout/inline'

const LINE_SELECTOR = [
  ':scope > .wl-l',
  ':scope > .code-callout-line',
  ':scope > .import-fold-body > .wl-l',
  ':scope > .import-fold-body > .code-callout-line',
  ':scope > .import-fold > .import-fold-content > .wl-l',
  ':scope > .import-fold > .import-fold-content > .code-callout-line',
  ':scope > .source-line > .line-text > .wl-l',
  ':scope > .import-fold-body > .source-line > .line-text > .wl-l',
  ':scope > .import-fold > .import-fold-content > .source-line > .line-text > .wl-l',
].join(', ')

function createLineAvailableWidth(code: HTMLElement) {
  // Cache measured `.source-line` content width per container scope within a single
  // synchronous `layoutMonospace()` pass so large source files do not trigger
  // O(N) forced synchronous layouts after earlier lines toggle break states.
  let passCache: Map<HTMLElement, number | undefined> | undefined
  return (line: HTMLElement, rootInnerWidth: number, ch: number): number | undefined => {
    const parent = line.parentElement
    if (parent?.classList.contains('line-text')) {
      const row = parent.parentElement
      if (!row) return undefined
      const scope = row.closest<HTMLElement>('.import-fold-content, .import-fold-body') ?? code
      if (!passCache) {
        passCache = new Map()
        queueMicrotask(() => {
          passCache = undefined
        })
      }
      if (passCache.has(scope)) return passCache.get(scope)
      const boxW = row.clientWidth
      let width: number | undefined
      if (boxW > 0) {
        const rcs = getComputedStyle(row)
        const inner = boxW - parseFloat(rcs.paddingLeft) - parseFloat(rcs.paddingRight)
        if (inner > 0) width = inner
      }
      passCache.set(scope, width)
      return width
    }
    let availablePx = rootInnerWidth
    if (parent?.classList.contains('import-fold-body') || parent?.classList.contains('import-fold-content')) {
      const boxW = parent.clientWidth
      if (!(boxW > 0)) return undefined
      availablePx = boxW
    }
    if (line.classList.contains('code-callout-line')) {
      const lcs = getComputedStyle(line)
      availablePx = Math.max(ch, availablePx - parseFloat(lcs.paddingLeft) - parseFloat(lcs.paddingRight))
    }
    return availablePx
  }
}

/** Connects responsive Wadler-Lindig inline-Switcher breaking and re-binds on live updates. */
export function startCodeReflow(): void {
  let registrations: InlineRegistration[] = []

  const connect = (): void => {
    for (const registration of registrations) registration.dispose()
    registrations = []

    for (const pre of document.querySelectorAll<HTMLElement>('.code-block > pre.highlighted, .source-listing > pre.highlighted')) {
      if (pre.closest('.markdown-example-source')) continue
      const code = pre.querySelector<HTMLElement>('code')
      if (!code || !code.querySelector('[data-axm-inline="group"]')) continue

      const lines = Array.from(code.querySelectorAll<HTMLElement>(LINE_SELECTOR))
      if (!lines.length) continue

      const observeTargets = Array.from(code.querySelectorAll<HTMLElement>('.import-fold-content'))
      registrations.push(
        installInline(pre, {
          mode: 'monospace',
          lines,
          observeTargets,
          availableWidth: createLineAvailableWidth(code),
        }),
      )
    }
  }

  connect()
  document.addEventListener('reader-updated', connect)
}
