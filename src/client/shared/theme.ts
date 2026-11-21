/**
 * 主题偏好的读写（client.js 10-22）。
 *
 * 为什么不用 matchMedia 做唯一真源：用户显式选过 dark 之后不该被系统设置改回去。
 * 所以偏好（auto/dark/light）存 localStorage，auto 才去问系统。
 * 两处 try/catch 不是防御性编程的套话：隐私模式下 localStorage.getItem 会抛 SecurityError，
 * 某些嵌入式 WebView 根本没有 matchMedia —— 两者都不该让整个面板白屏。
 */

export type ThemePref = 'auto' | 'dark' | 'light';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_KEY = 'cfs.theme';
/** 显式标成 ThemePref[]：cycle 用它取「下一个值」，推断成 string[] 会让 setPref 丢类型。 */
export const THEME_ORDER: ThemePref[] = ['auto', 'dark', 'light'];

/** 读偏好：只认 THEME_ORDER 里的三个值，其余（含读盘抛错）一律 auto。 */
export function readThemePref(): ThemePref {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return THEME_ORDER.indexOf(value as ThemePref) >= 0 ? (value as ThemePref) : 'auto';
  } catch {
    return 'auto';
  }
}

/** 系统主题：问不到就当暗色（面板默认在暗色下设计，亮色需要覆盖样式）。 */
export function systemTheme(): ResolvedTheme {
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}
