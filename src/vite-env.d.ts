/// <reference types="vite/client" />


declare module 'katex' {
  const katex: {
    renderToString(tex: string, options?: any): string
  }
  export default katex
}
declare module 'katex/dist/katex.min.css'
