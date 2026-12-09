/**
 * Lit ref callback for modal dialogs declaring closedby="any".
 * Remove when Safari N−1 supports closedBy; see compat/README.md.
 */
export function dialogLightDismissFallback(): (
  element: Element | undefined,
) => void {
  let lifetime: AbortController | undefined
  return (element) => {
    lifetime?.abort()
    if ('closedBy' in HTMLDialogElement.prototype) return
    if (!(element instanceof HTMLDialogElement)) return
    lifetime = new AbortController()
    installLightDismiss(element, lifetime.signal)
  }
}

function installLightDismiss(
  dialog: HTMLDialogElement,
  signal: AbortSignal,
): void {
  let outsidePointer: number | undefined
  const reset = () => {
    outsidePointer = undefined
  }
  dialog.addEventListener(
    'pointerdown',
    (event) => {
      reset()
      if (event.isPrimary && event.button === 0 && onBackdrop(dialog, event))
        outsidePointer = event.pointerId
    },
    { signal },
  )
  dialog.addEventListener(
    'pointerup',
    (event) => {
      const startedOutside = outsidePointer === event.pointerId
      reset()
      if (startedOutside && onBackdrop(dialog, event)) dialog.requestClose()
    },
    { signal },
  )
  dialog.addEventListener('pointercancel', reset, { signal })
  dialog.addEventListener('beforetoggle', reset, { signal })
}

function onBackdrop(dialog: HTMLDialogElement, event: PointerEvent): boolean {
  if (!dialog.matches(':modal') || event.composedPath()[0] !== dialog)
    return false
  const bounds = dialog.getBoundingClientRect()
  return (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  )
}
