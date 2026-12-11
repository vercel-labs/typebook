import { createHighlighterCore } from 'shiki/core'
import { createOnigurumaEngine } from 'shiki/engine/oniguruma'
import css from 'shiki/langs/css.mjs'
import diff from 'shiki/langs/diff.mjs'
import html from 'shiki/langs/html.mjs'
import javascript from 'shiki/langs/javascript.mjs'
import json from 'shiki/langs/json.mjs'
import jsonc from 'shiki/langs/jsonc.mjs'
import shellscript from 'shiki/langs/shellscript.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import typescript from 'shiki/langs/typescript.mjs'
import yaml from 'shiki/langs/yaml.mjs'
import githubDark from 'shiki/themes/github-dark.mjs'
import githubLight from 'shiki/themes/github-light.mjs'
import wasm from 'shiki/wasm'
import { CodeHighlighterBase, renderSlice, type HighlightContext, type NameMark, type TextLink } from './highlight-core.ts'
import { markdownWithTree, treeLanguage } from './tree-language.ts'

export { renderSlice, type HighlightContext, type NameMark, type TextLink }

/**
 * Full documentation highlighter used by `build`, `dev`, and `serve`: loads
 * only the reader's explicit TextMate grammars and GitHub themes via
 * `shiki/core` instead of the full 200+ language bundle.
 */
export class CodeHighlighter extends CodeHighlighterBase {
  static async create(): Promise<CodeHighlighter> {
    const highlighter = await createHighlighterCore({
      themes: [githubLight, githubDark],
      langs: [
        typescript,
        tsx,
        javascript,
        json,
        jsonc,
        shellscript,
        yaml,
        css,
        html,
        diff,
        treeLanguage,
        markdownWithTree(),
      ],
      engine: createOnigurumaEngine(wasm),
    })
    return new CodeHighlighter(highlighter)
  }
}
