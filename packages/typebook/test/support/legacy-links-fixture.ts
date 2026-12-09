/** Authored examples shared by the HTML checks and actual browser navigation. */
export const legacyLinksSource = `
export const LegacyKey: unique symbol = Symbol('legacy')
/** Options presented on LegacyLinks' page. */
export interface linkoptions {
  /** Supporting collision. */ bAr: string
  /** Supporting retry setting. */ retryLimit: number
  /** Exact supporting flag. */ flag: boolean
  /** Uppercase supporting flag. */ Flag: boolean
}
/** Supporting type with an authored mixed-case name. */
export interface LinkOptions {
  /** Mixed-case prefix stays intact. */ maxRetries: number
}
/**
 * [Jump to skills](#discoverskills).
 * @see LegacyKey
 */
export class LegacyLinks {
  /** Its old name collides with the page heading, which has an exact ID. */ See = ''
  /** Lowercase count. */ count = 0
  /** Uppercase count. */ Count = 1
  /** Uppercase title. */ Title = ''
  /** Lowercase title. */ title = ''
  /** First ambiguous member. */ ModeName = ''
  /** Second ambiguous member. */ MODENAME = ''
  /** Main collision. */ 'supporting-linkoptions-Bar' = ''
  /** Options for this instance. */ options!: linkoptions
  /** Mixed-case supporting type. */ settings!: LinkOptions
  /** Main retry setting. */ retryLimit = 2
  /** Find the skills. */ discoverSkills(): void {}
  /** Rebuild the cache. */ rebuildCache(): void {}
  /** Quoted key. */ 'Two Words' = ''
  /** Percent key. */ '100%Done' = ''
  /** Unicode key. */ caféValue = '';
  /** Symbol key. */ [LegacyKey] = ''
  /** First call. */ parseInput(value: string): string
  /** Second call. */ parseInput(value: number): number
  parseInput(value: string | number): string | number { return value }
  /** Class factory, with no historical instance address. */ static makeStore(): void {}
}
/** A compact definition also retains its old member links. */
export interface CompactLinks { camelCase: string }
`
