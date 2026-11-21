/**
 * CSS 以 text loader 打进 bundle（见 build.mjs 的 loader 配置），
 * 所以 `import tokens from './styles/tokens.css'` 的静态类型是 string。
 */
declare module '*.css' {
  const text: string;
  export default text;
}
