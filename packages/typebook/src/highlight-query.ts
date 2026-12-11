import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import javascript from 'shiki/langs/javascript.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import typescript from 'shiki/langs/typescript.mjs'
import githubDark from 'shiki/themes/github-dark.mjs'
import githubLight from 'shiki/themes/github-light.mjs'
import { CodeHighlighterBase } from './highlight-core.ts'

/**
 * Lean highlighter for the hosted query function: loads only TypeScript, TSX,
 * and JavaScript grammars with the pure-JS regex engine (no Oniguruma WASM and
 * none of the documentation/guide grammars) while producing identical token
 * spans for type inspections and declaration expansions.
 */
export async function createQueryHighlighter(): Promise<CodeHighlighterBase> {
  const highlighter = await createHighlighterCore({
    themes: [githubLight, githubDark],
    langs: [typescript, tsx, javascript],
    engine: createJavaScriptRegexEngine(),
  })
  return CodeHighlighterBase.fromHighlighter(highlighter)
}
