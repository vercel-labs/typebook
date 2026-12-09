import type { InspectionLayout } from './layout.ts'
import type { InspectionSubject, InspectionContinuationAddress } from './model.ts'

/** Static markup supplied by the documentation renderer; Lit owns its instances. */
export interface InspectionTemplate {
  readonly annotation?: string
  /**
   * Said under the level: that it leaves members out (`shown`), or that a deeper
   * level exists the reader does not offer, and why (`next`, said only where levels are).
   */
  readonly notice?: { readonly text: string; readonly about: 'shown' | 'next' }
  readonly template: HTMLTemplateElement
  readonly text: string
  readonly interactive: boolean
}

export type InspectionFragment = InspectionTemplate

/** Resolved content. The inspector does not resolve symbols or URLs. */
export interface InspectionContent {
  readonly expansion?: InspectionContinuationAddress
  readonly subject: InspectionSubject | null
  readonly name: string
  readonly preview?: InspectionFragment
  /** The initial signature followed by distinct compiler expansions. */
  readonly views: readonly [InspectionFragment, ...InspectionFragment[]]
  readonly documentation: readonly InspectionTemplate[]
  readonly definition: string | null
  readonly declaration: boolean
}

export type InspectionMode = InspectionLayout

export type InspectionAction =
  | { readonly kind: 'levels' }
  | { readonly kind: 'open-inspection' }
  | { readonly kind: 'definition'; readonly destination: string }
  | { readonly kind: 'copy' }

export interface InspectionPresentation {
  readonly expansion?: InspectionContinuationAddress | undefined
  readonly subject: InspectionSubject | null
  readonly name: string
  readonly mode: InspectionMode
  readonly clipped: boolean
  readonly views: InspectionContent['views']
  readonly documentation: readonly InspectionTemplate[]
  readonly actions: readonly InspectionAction[]
  readonly role: 'region' | 'dialog' | 'tooltip'
}

/** A preview defers long content to inline inspection; inline exposes every level. */
export function describeInspection(
  content: InspectionContent,
  mode: InspectionMode,
): InspectionPresentation {
  const views = readingViews(content, mode)
  const clipped = mode === 'preview' && needsInlineInspection(content)
  const documentation = visibleDocumentation(content, clipped)
  const actions = inspectionActions(content, mode, views.length, clipped)
  let expansion: InspectionContinuationAddress | undefined
  if (mode === 'inline') expansion = content.expansion
  return {
    expansion,
    name: content.name,
    subject: content.subject,
    mode,
    clipped,
    views,
    documentation,
    actions,
    role: inspectionRole(mode, actions, [views[0], ...documentation]),
  }
}

function readingViews(
  content: InspectionContent,
  mode: InspectionMode,
): InspectionContent['views'] {
  if (mode === 'preview' && content.preview) return [content.preview]
  return content.views
}

function visibleDocumentation(
  content: InspectionContent,
  clipped: boolean,
): readonly InspectionTemplate[] {
  if (clipped) return []
  return content.documentation
}

function inspectionActions(
  content: InspectionContent,
  mode: InspectionMode,
  count: number,
  clipped: boolean,
): readonly InspectionAction[] {
  const actions: InspectionAction[] = []
  if (mode === 'inline' && (count > 1 || content.expansion?.next))
    actions.push({ kind: 'levels' })
  if (clipped) actions.push({ kind: 'open-inspection' })
  if (content.definition)
    actions.push({ kind: 'definition', destination: content.definition })
  // Copying is added in this reader: the shown level, as the definitions on API pages offer it.
  if (mode === 'inline') actions.push({ kind: 'copy' })
  return actions
}

function inspectionRole(
  mode: InspectionMode,
  actions: readonly InspectionAction[],
  fragments: readonly InspectionFragment[],
): InspectionPresentation['role'] {
  if (mode === 'inline') return 'region'
  if (actions.length > 0 || fragments.some((fragment) => fragment.interactive))
    return 'dialog'
  return 'tooltip'
}

function needsInlineInspection(content: InspectionContent): boolean {
  if (content.expansion?.next) return true
  if (content.views.length > 1) return true
  if (content.declaration) return false
  const first = content.preview ?? content.views[0]
  const signature = first.text.trim()
  const length = signature.length
  const multiline = signature.includes('\n')
  const documentation = content.documentation
    .map((section) => section.text)
    .join('')
  return length > 140 || multiline || length + documentation.length > 240
}
