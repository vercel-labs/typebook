import type { TypeInspector } from '../shared/type-inspector/component.ts'
import type { OpenInspection } from './inspection.ts'

let openReader: (() => OpenInspection | undefined) | undefined

/** Registers the active inspection module so live updates and Back/Forward restoration can query it without statically bundling `type-inspector`. */
export function registerOpenInspection(read: () => OpenInspection | undefined): void {
  openReader = read
}

/** The inline inspection currently open on the page, or undefined if none (or if the inspector chunk has not loaded). */
export function currentOpenInspection(): OpenInspection | undefined {
  return openReader?.()
}

/** Lazily loads the inspection chunk only when there is an inline inspection to reopen. */
export async function reopenOpenInspection(inspection: OpenInspection | undefined): Promise<TypeInspector | null> {
  if (!inspection) return null
  const mod = await import('./inspection.ts')
  mod.startInspection()
  return mod.reopenInspection(inspection)
}
