/**
 * 图库 / 任务列表的虚拟滚动（M4-D3）。
 *
 * 为什么阈值触发而不是一律虚拟化：
 *   小列表（≤ VIRTUAL_THRESHOLD）的渲染树必须与旧实现逐节点相同 —— scripts/client-parity.mjs
 *   的组件渲染树样本是「行为没变」的唯一等价证据。超过阈值才切到只挂视口的窗口，
 *   此时列表本来就已经滚出屏幕，多挂的节点只会拖慢首屏。
 *
 * 纯函数优先：computeVirtualWindow 不碰 React、不读 DOM，单测直接喂数字；
 * useVirtual 只做「滚动位置 → 窗口」的薄封装。
 */

import { useCallback, useState } from '../../shared/react.ts';

/** 超过这个条数才启用虚拟滚动（默认 60）。小列表一行都不变。 */
export const VIRTUAL_THRESHOLD = 60;

/** 视口上下各多挂几行，滚动时不会先看到空白。 */
export const DEFAULT_OVERSCAN = 3;

export interface VirtualWindowInput {
  /** 列表条数（非负整数；负数 / NaN 当 0）。 */
  count: number;
  /** 单行高度（像素）。非正数时退化成整表渲染，绝不让 NaN 流进 style。 */
  itemHeight: number;
  /** 视口高度（像素）。0 表示没有可视区：不挂行，但仍撑住总高。 */
  viewportHeight: number;
  /** 已滚动距离（像素；负值当 0，超过最大滚动距离按末尾算）。 */
  scrollTop: number;
  /** 视口外上下各多挂几行，默认 DEFAULT_OVERSCAN。 */
  overscan?: number;
}

export interface VirtualWindow {
  /** 第一个要挂载的下标（含）。 */
  start: number;
  /** 最后一个要挂载的下标（不含）。 */
  end: number;
  /** 已渲染内容相对列表顶部的偏移（paddingTop / translateY 用）。 */
  offsetY: number;
  /** 列表总高（撑滚动条用）。 */
  totalHeight: number;
}

/** 非负有限数，否则回退。 */
function positiveOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 条数：非负整数，NaN / 负数 / 小数一律收敛。 */
function countOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * 计算要挂载的窗口。
 *
 * 不变式（单测逐条钉住）：
 *   - 0 ≤ start ≤ end ≤ count；
 *   - offsetY === start * itemHeight（itemHeight 合法时）；
 *   - totalHeight === count * itemHeight；
 *   - scrollTop 增大时 start / end 单调不减；
 *   - 任何输入都不产出 NaN / Infinity。
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const count = countOf(input && input.count);
  const itemHeight = positiveOr(input && input.itemHeight, 0);
  const viewportHeight = positiveOr(input && input.viewportHeight, 0);
  const overscan = Math.floor(positiveOr(input && input.overscan, 0));

  if (count === 0) return { start: 0, end: 0, offsetY: 0, totalHeight: 0 };

  // itemHeight 非正数：没有行高就没法定位。退化成整表渲染，至少不会白屏。
  if (itemHeight <= 0) return { start: 0, end: count, offsetY: 0, totalHeight: 0 };

  const totalHeight = count * itemHeight;

  // viewportHeight=0：没有可视区。仍返回总高，滚动条不会突然塌掉。
  if (viewportHeight <= 0) return { start: 0, end: 0, offsetY: 0, totalHeight };

  const rawTop = Number(input && input.scrollTop);
  const scrollTop = Number.isFinite(rawTop) ? rawTop : 0;
  const maxTop = Math.max(0, totalHeight - viewportHeight);
  const top = Math.min(Math.max(0, scrollTop), maxTop);

  const first = Math.floor(top / itemHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, Math.ceil((top + viewportHeight) / itemHeight) + overscan);
  return {
    start,
    end: Math.max(start, end),
    offsetY: start * itemHeight,
    totalHeight,
  };
}

export interface UseVirtualOptions {
  /** 列表条数（行数或条目数，由调用方决定）。 */
  count: number;
  /** 单行高度（像素）。 */
  itemHeight: number;
  /** 视口高度（像素）。 */
  viewportHeight: number;
  /** 受控滚动位置（测试 / 自定义滚动容器用）；不给就由 onScroll 维护。 */
  scrollTop?: number;
  /** 视口外上下各多挂几行。 */
  overscan?: number;
  /** 超过这个条数才算虚拟化，默认 VIRTUAL_THRESHOLD。 */
  threshold?: number;
}

export interface UseVirtualResult extends VirtualWindow {
  /** 是否处于虚拟化路径（count > threshold）。 */
  virtual: boolean;
  /** 当前用于计算的滚动位置。 */
  scrollTop: number;
  /** 绑到滚动容器的 onScroll。 */
  onScroll: (event: any) => void;
}

/**
 * 薄封装：维护 scrollTop，其余全部交给 computeVirtualWindow。
 * 不读 DOM、不测高度 —— 高度由调用方给（CSS 决定），这样测试不依赖布局。
 */
export function useVirtual(options: UseVirtualOptions): UseVirtualResult {
  const [innerTop, setInnerTop] = useState(0);
  const controlled = options && typeof options.scrollTop === 'number' && Number.isFinite(options.scrollTop);
  const scrollTop = controlled
    ? (options.scrollTop as number)
    : innerTop;
  const computed = computeVirtualWindow({
    count: options.count,
    itemHeight: options.itemHeight,
    viewportHeight: options.viewportHeight,
    scrollTop,
    overscan: options.overscan,
  });
  const threshold = (options && Number.isFinite(Number(options.threshold)))
    ? Number(options.threshold)
    : VIRTUAL_THRESHOLD;
  return {
    ...computed,
    virtual: Number(options && options.count) > threshold,
    scrollTop,
    onScroll: useCallback((event: any) => {
      const top = event && event.currentTarget ? event.currentTarget.scrollTop : 0;
      setInnerTop(Number.isFinite(top) ? top : 0);
    }, []),
  };
}
