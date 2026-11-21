/**
 * 面板尺寸 / 折叠开关的 localStorage 存取（client.js 2621-2671）。
 *
 * 这一族函数存在的唯一理由：localStorage 里的值是不可信的。
 * 用户可能手改过、可能是旧版本写进去的、可能整个 localStorage 都不可用（隐私模式 / SSR）。
 * 所以每个读都是「坏值一律退回 fallback」，每个写都吞掉异常 —— 记不住只影响下次打开，
 * 不该让这次拖拽或这次渲染失败。
 *
 * 夹取（clampSize）与读取（readSize）刻意分开：
 * 读取不夹取（历史值 900 也原样返回），夹取放在使用点，这样「把上限调大」能立刻救回旧值。
 */
import {
  BOTTOM_DEFAULT, BOTTOM_MAX, BOTTOM_MIN,
  SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN,
} from './constants.ts';

/** 只依赖 getItem 的最小存储面：测试注入、服务端渲染注入都够用。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
}

/**
 * 像素尺寸夹取：坏输入（空串 / NaN / 负数 / Infinity）一律退回 fallback，
 * 合法值再夹到 [min,max]——面板尺寸永远不会变成 NaNpx。
 */
export function clampSize(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export const clampSidebarWidth = (value: unknown): number =>
  clampSize(value, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT);

export const clampBottomHeight = (value: unknown): number =>
  clampSize(value, BOTTOM_MIN, BOTTOM_MAX, BOTTOM_DEFAULT);

/**
 * 读一个存下来的像素尺寸：localStorage 可能整个不可用、键不存在、值是 'abc'——都退回 fallback。
 * 第三参可注入 store（测试/SSR 用）；显式传 undefined 才走 window.localStorage。
 */
export function readSize(key: string, fallback: number, store?: KeyValueStore | null): number {
  let raw: string | null = null;
  try {
    const box = store !== undefined ? store : (typeof window === 'undefined' ? undefined : window.localStorage);
    raw = box ? box.getItem(key) : null;
  } catch {
    raw = null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function writeSize(key: string, value: unknown): void {
  try {
    const box = typeof window === 'undefined' ? undefined : window.localStorage;
    if (box) box.setItem(key, String(value));
  } catch {
    /* 记不住只影响下次打开，不影响这次拖拽 */
  }
}

/** 布尔开关（图库抽屉折叠）：只认 '1' / '0'，其余值用 fallback（只有严格 true 才算真）。 */
export function readFlag(key: string, fallback?: unknown): boolean {
  try {
    const box = typeof window === 'undefined' ? undefined : window.localStorage;
    const value = box ? box.getItem(key) : null;
    if (value === '1') return true;
    if (value === '0') return false;
  } catch {
    /* 同上：记不住不影响本次渲染 */
  }
  return fallback === true;
}

export function writeFlag(key: string, on: unknown): void {
  try {
    const box = typeof window === 'undefined' ? undefined : window.localStorage;
    if (box) box.setItem(key, on ? '1' : '0');
  } catch {
    /* 同上 */
  }
}
