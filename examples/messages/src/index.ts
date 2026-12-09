/**
 * A small library for introducing messages.
 *
 * @packageDocumentation
 * @title Messages
 * @category Library
 */
// #region message
/** The person who wrote a message. */
export interface Author {
  readonly name: string
  readonly profile: { readonly handle: string; readonly joined: number }
}

/** A message with enough context to introduce its author. */
export interface Message {
  readonly text: string
  readonly author: Author
}
// #endregion message

/** Introduce the author before their message. */
export function introduce(message: Message): string {
  const name = message.author.name
  return `${name}: ${message.text}`
}
