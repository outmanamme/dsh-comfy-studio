/**
 * shared 层的公共出口（barrel）。
 *
 * 两个用途，两个约束：
 *   1) scripts/client-parity.mjs 直接 import 本文件当「新侧」的符号表 —— 所以这里只导出
 *      与旧 __internals 同名、且行为可对照的符号；宿主 React 绑定（bindReact/h/useState…）
 *      刻意不导出：它们在旧侧是 factory 顶层的解构，不属于 __internals 的对照面。
 *   2) 后续批次的模块之间一律 import 具体文件，不 import 本 barrel ——
 *      barrel 再被 feature 反向 import 就会成环（ESM 里表现为某个导出在初始化时为 undefined）。
 */
export * from './constants.ts';
export * from './theme.ts';
export * from './format.ts';
export * from './persist.ts';
export * from './api.ts';
export { useTheme } from './hooks/useTheme.ts';
