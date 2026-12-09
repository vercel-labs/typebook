export interface GuideMetadata {
  explains: readonly string[]
  sections: readonly { anchor: string; explains: readonly string[] }[]
}

/** Normalize authored relationships before publishing the document snapshot. */
export function guideMetadata(
  metadata: Readonly<Record<string, unknown>>,
  guidePath: string,
): GuideMetadata {
  function symbols(value: unknown): string[] {
    if (value === undefined) return []
    if (
      !Array.isArray(value) ||
      !value.every((symbol) => typeof symbol === 'string')
    )
      throw new Error(
        `${guidePath}: explains must be an array of qualified symbol names`,
      )
    return [...value]
  }
  const sections: { anchor: string; explains: string[] }[] = []
  if (metadata.sections !== undefined) {
    if (
      !metadata.sections ||
      typeof metadata.sections !== 'object' ||
      Array.isArray(metadata.sections)
    )
      throw new Error(
        `${guidePath}: sections must map heading anchors to their relationships`,
      )
    for (const [anchor, value] of Object.entries(metadata.sections)) {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error(`${guidePath}: invalid section ${anchor}`)
      const explains = symbols((value as Record<string, unknown>).explains)
      if (!explains.length)
        throw new Error(
          `${guidePath}: section ${anchor} must explain at least one symbol`,
        )
      sections.push({ anchor, explains })
    }
  }
  return { explains: symbols(metadata.explains), sections }
}
