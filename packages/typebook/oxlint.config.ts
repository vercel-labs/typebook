import { defineConfig } from 'oxlint'

export default defineConfig({
  // This check is the component rules below. The reader has no general lint, so oxlint's default rules stay off.
  categories: { correctness: 'off' },
  overrides: [
    {
      // The reader's browser code: the shared Lit components and the page's own elements (src/shared/README.md).
      files: [
        'src/shared/**/*.ts',
        'src/reader/**/*.ts',
        'packages/typebook/src/shared/**/*.ts',
        'packages/typebook/src/reader/**/*.ts',
        'packages/json/src/**/*.ts',
        'packages/prose/src/**/*.ts',
      ],
      jsPlugins: [
        { name: 'lit', specifier: 'eslint-plugin-lit' },
        { name: 'wc', specifier: 'eslint-plugin-wc' },
      ],
      rules: {
        'lit/attribute-value-entities': 'error',
        'lit/binding-positions': 'error',
        'lit/lifecycle-super': 'error',
        'lit/no-duplicate-template-bindings': 'error',
        'lit/no-invalid-html': 'error',
        'lit/no-legacy-template-syntax': 'error',
        // Omit lit/no-private-properties: native #private fields are the components' encapsulation boundary.
        'lit/no-property-change-update': 'error',
        'wc/no-constructor-attributes': 'error',
        'wc/no-invalid-element-name': 'error',
        'wc/no-self-class': 'error',
      },
    },
  ],
})
