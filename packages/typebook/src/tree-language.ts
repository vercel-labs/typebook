import { bundledLanguages, type LanguageRegistration } from 'shiki'

/** File lists and conventional tree output share the reader's code themes. */
export const treeLanguage: LanguageRegistration = {
  name: 'tree',
  displayName: 'File tree',
  scopeName: 'source.tree',
  repository: {},
  patterns: [
    { match: '[│├└─┬┐┘┴┼]+|^[ \\t]*(?:\\|[ \\t]*)*(?:\\+--|`--|\\|--)', name: 'comment.line.tree' },
    { match: '[^/\\s]+(?=/)', name: 'meta.directory.tree' },
    { match: '/', name: 'comment.line.separator.tree' },
    { match: '[^/\\s]+', name: 'string.unquoted.filename.tree' },
  ],
}

/** Teach Markdown's fenced-code grammar about the format shown in our guides. */
export async function markdownWithTree(): Promise<LanguageRegistration> {
  const { default: [markdown] } = await bundledLanguages.markdown()
  if (!markdown) throw new Error('The Markdown grammar is missing')
  const grammar = structuredClone(markdown)
  grammar.embeddedLangs = [...(grammar.embeddedLangs ?? []), 'tree']
  grammar.repository.fenced_code_block = {
    patterns: [
      { include: '#fenced_code_block_tree' },
      ...(grammar.repository.fenced_code_block?.patterns ?? []),
    ],
  }
  grammar.repository.fenced_code_block_tree = {
    begin: '(^|\\G)(\\s*)((`|~)\\4{2,})\\s*(?i:(tree))(?=\\s|$)(.*)$',
    beginCaptures: {
      3: { name: 'punctuation.definition.markdown' },
      5: { name: 'keyword.control.tree' },
      6: { patterns: [
        { match: '(source)(=)(\\S+)', captures: {
          1: { name: 'entity.other.attribute-name.tree' },
          2: { name: 'keyword.operator.assignment.tree' },
          3: { name: 'string.unquoted.path.tree' },
        } },
        { match: '\\bpreview\\b', name: 'keyword.control.tree' },
      ] },
    },
    end: '(^|\\G)(\\2|\\s{0,3})(\\3\\4*)\\s*$',
    endCaptures: { 3: { name: 'punctuation.definition.markdown' } },
    name: 'markup.fenced_code.block.markdown',
    contentName: 'meta.embedded.block.tree',
    patterns: [{ include: 'source.tree' }],
  }
  return grammar
}
