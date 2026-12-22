/**
 * Always-loaded core page controls: theme switching, lazy environment controls,
 * Copy buttons, image lightbox, pnpm/npm package manager choice, speculation
 * rules, and ViewTransition handoff for isolated routes.
 *
 * Kept free of `@design-axioms/layout`, `lit`, and static shared imports so
 * `reader.js` stays a single lightweight round-trip on editorial pages.
 */
export function startPageControls(): void {
  installSpeculationRules()
  startTheme()
  startEnvironmentSlot()
  showPackageManager()
  document.addEventListener('reader-updated', showPackageManager)
  // A page restored from the back/forward cache, or another tab, may hold an older choice.
  addEventListener('pageshow', (event) => {
    if (event.persisted) followStoredPackageManager()
  })
  // Navigating from a Typebook page to a passthrough or chromeless page that does
  // not opt into cross-document view transitions skips the outgoing transition so
  // Chromium does not raise an unhandled InvalidStateError on the destination page.
  addEventListener('pageswap', (event) => {
    const swap = event as Event & {
      readonly viewTransition?: ViewTransition | null
      readonly activation?: { readonly entry?: { readonly url?: string | null } } | null
    }
    const transition = swap.viewTransition
    const destination = swap.activation?.entry?.url
    if (!transition || !destination) return
    const raw = document.querySelector<HTMLMetaElement>('meta[name="reader-isolated"]')?.content
    if (!raw) return
    let isolated: readonly string[]
    try {
      isolated = JSON.parse(raw) as readonly string[]
    } catch {
      return
    }
    const target = new URL(destination).pathname
    const rootPath = new URL('../', import.meta.url).pathname
    if (!target.startsWith(rootPath)) return
    const route = target.slice(rootPath.length)
    const matchesIsolated = isolated.some((entry) => {
      if (entry.endsWith('/')) return route.startsWith(entry) || route === entry.slice(0, -1)
      if (route === entry) return true
      if (entry.endsWith('/index.html')) {
        const dir = entry.slice(0, -'index.html'.length)
        return route === dir || route === dir.slice(0, -1)
      }
      return false
    })
    if (matchesIsolated) transition.skipTransition()
  })
  addEventListener('storage', (event) => {
    if (event.key === 'reader-package-manager') followStoredPackageManager()
  })
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const copy = target?.closest<HTMLButtonElement>('[data-copy-code], [data-copy-source]')
    if (copy) return void copyCode(copy)
    const expand = target?.closest<HTMLButtonElement>('[data-expand-image]')
    if (expand) return expandImage(expand)
    const manager = target?.closest<HTMLButtonElement>('[data-package-manager-choice]')
    if (manager) return choosePackageManager(manager.dataset.packageManagerChoice === 'npm' ? 'npm' : 'pnpm')
  })
}

/** Commands are shown for one package manager at a time, the reader's choice, on every page. */
function choosePackageManager(manager: 'pnpm' | 'npm'): void {
  document.documentElement.dataset.packageManager = manager
  try {
    localStorage.setItem('reader-package-manager', manager)
  } catch {
    // The choice still applies to this page.
  }
  showPackageManager()
}

function followStoredPackageManager(): void {
  try {
    if (localStorage.getItem('reader-package-manager') === 'npm') document.documentElement.dataset.packageManager = 'npm'
    else delete document.documentElement.dataset.packageManager
  } catch {
    // Without storage, the page keeps the choice it has.
  }
  showPackageManager()
}

/** Every pnpm/npm control states the current choice, which the page's styles already show. */
function showPackageManager(): void {
  const manager = document.documentElement.dataset.packageManager === 'npm' ? 'npm' : 'pnpm'
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-package-manager-choice]'))
    button.ariaPressed = String(button.dataset.packageManagerChoice === manager)
}

function installSpeculationRules(): void {
  if (location.protocol !== 'https:') return
  if (typeof HTMLScriptElement.supports !== 'function' || !HTMLScriptElement.supports('speculationrules')) return
  if (document.querySelector('script[type="speculationrules"]')) return
  const script = document.createElement('script')
  script.type = 'speculationrules'
  script.textContent = JSON.stringify({
    prefetch: [{ where: { and: [{ href_matches: '/**/*.html' }, { not: { selector_matches: '[download]' } }] }, eagerness: 'conservative' }],
  })
  document.head.append(script)
}

type Theme = 'light' | 'dark' | 'os'
type ResolvedTheme = 'light' | 'dark'
type ThemeListener = (resolved: ResolvedTheme, current: Theme) => void

export interface TypebookThemeApi {
  current(): Theme
  resolved(): ResolvedTheme
  set(theme: Theme): void
  subscribe(listener: ThemeListener): () => void
}

export interface TypebookApi {
  readonly theme: TypebookThemeApi
  readonly ready: Promise<void>
}

declare global {
  interface Window {
    typebook?: TypebookApi
  }
}

function applyImageTheme(theme: Theme): void {
  // Explicit reader choices override the operating system; System uses native media matching.
  const media = theme === 'os' ? '(prefers-color-scheme: dark)' : theme === 'dark' ? 'all' : 'not all'
  for (const source of document.querySelectorAll<HTMLSourceElement>('picture[data-theme-picture] > source'))
    source.media = media
}

const labels: Record<Theme, string> = { light: 'Light', dark: 'Dark', os: 'System' }

function startTheme(): void {
  let currentTheme: Theme = 'os'
  let pointerSelection = false
  const listeners = new Set<ThemeListener>()
  const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined
  const resolveTheme = (theme: Theme): ResolvedTheme =>
    theme === 'os' ? (darkQuery?.matches ? 'dark' : 'light') : theme
  let lastResolved: ResolvedTheme = resolveTheme(currentTheme)
  let lastCurrent: Theme = currentTheme

  const notify = () => {
    const nextResolved = resolveTheme(currentTheme)
    if (nextResolved === lastResolved && currentTheme === lastCurrent) return
    lastResolved = nextResolved
    lastCurrent = currentTheme
    for (const listener of [...listeners]) {
      try {
        listener(nextResolved, currentTheme)
      } catch (error) {
        console.error('window.typebook.theme subscriber failed:', error)
      }
    }
  }

  const apply = (theme: Theme) => {
    currentTheme = theme
    applyImageTheme(theme)
    if (theme === 'os') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    const trigger = document.querySelector<HTMLButtonElement>('.theme-trigger')
    if (trigger) {
      trigger.ariaLabel = `Theme: ${labels[theme]}`
      trigger.title = `Theme: ${labels[theme]}`
    }
    for (const choice of document.querySelectorAll<HTMLInputElement>('input[name="reader-theme"]'))
      choice.checked = choice.value === theme
    notify()
  }
  const stored = (): Theme => {
    try {
      const value = localStorage.getItem('reader-theme')
      return value === 'light' || value === 'dark' ? value : 'os'
    } catch {
      return 'os'
    }
  }
  const select = (theme: Theme) => {
    const normalized: Theme = theme === 'light' || theme === 'dark' ? theme : 'os'
    try {
      if (normalized === 'os') localStorage.removeItem('reader-theme')
      else localStorage.setItem('reader-theme', normalized)
    } catch {
      // Storage is optional; the choice still applies to this page.
    }
    apply(normalized)
  }
  apply(stored())
  darkQuery?.addEventListener('change', () => {
    if (currentTheme === 'os') notify()
  })
  window.typebook = {
    theme: {
      current: () => currentTheme,
      resolved: () => resolveTheme(currentTheme),
      set: (theme: Theme) => select(theme),
      subscribe: (listener: ThemeListener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    ready: Promise.resolve(),
  }
  document.addEventListener('reader-updated', () => applyImageTheme(currentTheme))
  addEventListener('pageshow', (event) => {
    if (event.persisted) apply(stored())
  })
  addEventListener('storage', (event) => {
    if (event.key === 'reader-theme') apply(stored())
  })
  document.addEventListener('pointerdown', (event) => {
    pointerSelection = event.target instanceof Element && Boolean(event.target.closest('#theme-menu .theme-choice'))
  })
  document.addEventListener('keydown', (event) => {
    pointerSelection = false
    const input = event.target
    if (event.key === 'Enter' && input instanceof HTMLInputElement && input.name === 'reader-theme') {
      document.getElementById('theme-menu')?.hidePopover()
    }
  })
  document.addEventListener('change', (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.name !== 'reader-theme' || !input.checked) return
    const theme: Theme = input.value === 'light' || input.value === 'dark' ? input.value : 'os'
    select(theme)
  })
  document.addEventListener('click', (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.name !== 'reader-theme') return
    if (!pointerSelection) return
    pointerSelection = false
    document.getElementById('theme-menu')?.hidePopover()
  })
}

type EnvironmentMount = (slot: HTMLElement) => void | Promise<void>

/**
 * Lazily loads a page-declared `environmentControl` module when the reader
 * shows intent on the theme trigger (`pointerenter` / `focusin`) or on the
 * first `beforetoggle` opening `#theme-menu`, and mounts its controls inside
 * `[data-environment-slot]`. Pages without `data-environment-control` load
 * nothing.
 */
function startEnvironmentSlot(): void {
  const menu = document.getElementById('theme-menu')
  if (!menu) return
  let loading: Promise<void> | undefined
  const mount = () => {
    const slot = menu.querySelector<HTMLElement>('[data-environment-slot]')
    const specifier = menu.dataset.environmentControl ?? slot?.dataset.environmentControl
    if (!slot || !specifier || loading) return
    const resolved = new URL(specifier, document.baseURI).href
    loading = import(resolved)
      .then(async (module: Record<string, unknown>) => {
        const mountControl: EnvironmentMount | undefined =
          typeof module['default'] === 'function'
            ? (module['default'] as EnvironmentMount)
            : typeof module['mountEnvironmentControl'] === 'function'
              ? (module['mountEnvironmentControl'] as EnvironmentMount)
              : undefined
        if (!mountControl)
          throw new Error(`Environment control module ${specifier} must export a default function or mountEnvironmentControl(slot)`)
        await mountControl(slot)
        slot.hidden = false
        slot.dataset.environmentLoaded = 'true'
      })
      .catch((error: unknown) => {
        loading = undefined
        console.error('Failed to load environment control module:', error)
      })
  }
  const trigger = document.querySelector<HTMLElement>('[popovertarget="theme-menu"]')
  if (trigger) {
    trigger.addEventListener('pointerenter', mount, { once: true })
    trigger.addEventListener('focusin', mount, { once: true })
  }
  menu.addEventListener('beforetoggle', (event) => {
    if ((event as ToggleEvent).newState === 'open') mount()
  })
}

/** The text a Copy button takes: a code panel's code, or a source listing's whole file without its line numbers. */
function copiedText(button: HTMLButtonElement): string {
  if (button.dataset.copySource === undefined) {
    const panel = button.closest('.code-block, [data-json-block]') ?? button.closest('[data-source-explorer]')?.querySelector('[data-file-panel]:not([hidden])')
    return codeText(panel?.querySelector('[data-json-panel="source"] pre') ?? panel?.querySelector('pre'))
  }
  const lines = [...(button.closest('.source-listing')?.querySelectorAll('.source-line .line-text') ?? [])].map((line) => line.textContent ?? '')
  return lines.length ? `${lines.join('\n')}\n` : ''
}

/**
 * A code panel's code. Rows that are about the code and not part of it (a note of
 * omitted fields, a command's output) are marked, and are left out with their line breaks.
 */
function codeText(code: Element | null | undefined): string {
  if (!code) return ''
  if (!code.querySelector('[data-uncopied]')) return code.textContent ?? ''
  const copy = code.cloneNode(true) as Element
  for (const row of copy.querySelectorAll('[data-uncopied]')) row.remove()
  return copy.textContent ?? ''
}

async function copyCode(button: HTMLButtonElement): Promise<void> {
  const code = copiedText(button)
  const label = button.querySelector('span')
  try {
    await navigator.clipboard.writeText(code)
    if (copiedText(button) !== code) return
    if (label) label.textContent = 'Copied'
  } catch {
    if (copiedText(button) !== code) return
    if (label) label.textContent = 'Select to copy'
  }
  setTimeout(() => {
    if (label) label.textContent = 'Copy'
  }, 2000)
}

function expandImage(button: HTMLButtonElement): void {
  const image = button.parentElement?.querySelector('img')
  if (!image) return
  let dialog = document.getElementById('image-dialog') as HTMLDialogElement | null
  if (!dialog) {
    dialog = document.createElement('dialog')
    dialog.id = 'image-dialog'
    dialog.className = 'image-dialog'
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || (event.target instanceof Element && event.target.closest('[data-close]')))
        dialog?.close()
    })
    document.body.append(dialog)
  }
  dialog.replaceChildren()
  const close = document.createElement('button')
  close.type = 'button'
  close.dataset.close = ''
  close.className = 'image-dialog-close'
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', 'currentColor')
  icon.setAttribute('stroke-width', '1.5')
  icon.setAttribute('stroke-linecap', 'round')
  icon.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M18 6 6 18M6 6l12 12')
  icon.append(path)
  close.append(icon, 'Close')
  const toolbar = document.createElement('div')
  toolbar.className = 'image-dialog-toolbar'
  toolbar.append(close)
  const copy = (image.closest('picture') ?? image).cloneNode(true) as HTMLElement
  const expanded = copy instanceof HTMLImageElement ? copy : copy.querySelector('img')!
  expanded.loading = 'eager'
  dialog.setAttribute('aria-label', image.alt)
  dialog.append(toolbar, copy)
  dialog.showModal()
}
