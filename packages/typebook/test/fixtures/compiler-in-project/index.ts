import type { UserPreferences } from 'typescript/async'

/** The longest hover this repository's reader asks its own compiler for. */
export type HoverLength = { length: NonNullable<UserPreferences['maximumHoverLength']> }
