declare module '*.css' {
  const text: string
  export default text
}

// esbuild loads `.css` files with `loader: { '.css': 'text' }`, so importing
// `@design-axioms/layout/inline.css` in a Shadow-DOM Lit component yields the
// stylesheet text directly.
declare module '@design-axioms/layout/inline.css' {
  const text: string
  export default text
}
