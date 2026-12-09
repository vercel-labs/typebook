/**
 * Greetings, the library the journeys example documents.
 *
 * @packageDocumentation
 * @title Greetings
 * @category Library
 */

/** How formal a greeting is. */
export type Tone = 'casual' | 'formal'

/** Greet someone by name. */
export function greet(name: string, tone: Tone = 'casual'): string {
  if (tone === 'formal') return `Good day, ${name}.`
  return `Hi ${name}!`
}
