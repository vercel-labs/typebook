import { defineAxiomaticScroll, registerScrollable, type ScrollableRegistration } from '@design-axioms/layout/scroll'

/** Upgrades `<axiomatic-scroll>` elements and registers code and API signature scrollports for keyboard reachability. */
export function startScrollReachability(): void {
  defineAxiomaticScroll()

  let registrations: ScrollableRegistration[] = []

  const connect = (): void => {
    for (const registration of registrations) registration.dispose()
    registrations = []

    for (const pre of document.querySelectorAll<HTMLElement>('.code-block pre, .source-listing pre, pre.signature'))
      registrations.push(registerScrollable(pre))
  }

  connect()
  document.addEventListener('reader-updated', connect)
}
