/**
 * 宿主 React 的唯一入口（M4-PLAN §6 R6）。
 *
 * 为什么这里不能出现 react 包的静态导入语句：
 * （build.mjs 的 assertNoDirectReactImport 按「from + 引号 + react」文本扫描，注释也算命中，
 *   所以这行不写完整语句 —— 否则门禁会把这条解释本身判成违规。）
 * 产物要被宿主的 `__ModuleLoader__.load({factory(require)})` 消费，React 由宿主注入。
 * 一旦某个模块直接 import 'react'（或走 react/jsx-runtime 的自动 JSX 运行时），
 * 打包器就会内联第二份 React；hooks 的 dispatcher 指向另一份实例，
 * 症状是 `Invalid hook call` 或「状态更新了但界面不动」，而且很难从报错里看出根因。
 *
 * 所以本模块只做「持有 + 转发」：entry 在 factory 里 bindReact(require('react'))，
 * 其余模块从这里拿 h / hooks，jsx 编译成 h('div', …)（见 tsconfig.client.json 的 jsx 设置）。
 *
 * 刻意不做的事：不提供默认桩。未绑定时一律抛点名错误 ——
 * 「静默走一份假 React」会让上面那类 bug 变成线上才出现的幽灵。
 */

export type SetState<T> = (next: T | ((prev: T) => T)) => void;
export type UseStatePair<T> = [T, SetState<T>];

export interface HostReactApi {
  createElement(type: unknown, props?: unknown, ...children: unknown[]): unknown;
  useState<T>(init?: T | (() => T)): UseStatePair<T>;
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useRef<T>(value: T): { current: T };
  useMemo<T>(factory: () => T, deps?: readonly unknown[]): T;
  useCallback<T>(callback: T, deps?: readonly unknown[]): T;
  memo<T>(component: T): T;
  Component: new (props: unknown) => { props: unknown; state: unknown; setState(next: unknown): void };
  Fragment?: unknown;
}

/** 宿主 React 必须提供的 8 个 API —— 与 client.js 第 2 行的解构逐项对应。 */
const REQUIRED_API = ['createElement', 'useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'memo', 'Component'] as const;

let host: HostReactApi | null = null;

/** 绑定宿主那一份 React。entry 每个 factory 调用只绑一次。 */
export function bindReact(react: unknown): HostReactApi {
  if (react === null || typeof react !== 'object') {
    throw new Error('宿主 React 未注入：entry 必须在 factory(require) 里调用 bindReact(require("react"))');
  }
  const table = react as Record<string, unknown>;
  const missing = REQUIRED_API.filter((name) => typeof table[name] !== 'function');
  if (missing.length > 0) {
    throw new Error('宿主 React 不完整，缺：' + missing.join(' / '));
  }
  host = react as HostReactApi;
  return host;
}

/** 解绑（测试与 parity 装载新侧时用；生产路径不会调它）。 */
export function resetReactBinding(): void {
  host = null;
}

/** 取宿主 React 那一份实例；未绑定时抛点名错误。 */
export function hostReact(): HostReactApi {
  if (host === null) {
    throw new Error('宿主 React 未绑定：entry 必须在 factory(require) 里先调用 bindReact(require("react"))');
  }
  return host;
}

/* ---------------- 转发（调用点与旧文件同形：h(...) / useState(...)） ---------------- */

export function h(type: unknown, props?: unknown, ...children: unknown[]): unknown {
  return hostReact().createElement(type, props, ...children);
}

export function useState<T>(init?: T | (() => T)): UseStatePair<T> {
  return hostReact().useState<T>(init);
}

export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
  hostReact().useEffect(effect, deps);
}

export function useRef<T>(value: T): { current: T } {
  return hostReact().useRef<T>(value);
}

export function useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
  return hostReact().useMemo(factory, deps);
}

export function useCallback<T>(callback: T, deps?: readonly unknown[]): T {
  return hostReact().useCallback(callback, deps);
}

export function memo<T>(component: T): T {
  return hostReact().memo(component);
}
