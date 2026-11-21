/**
 * 图库网格（M4-D3 虚拟滚动 / M4-D4 接进 Page）。
 *
 * 两种调用形态，共用同一棵渲染树：
 *   renderGalleryGrid(props[, win])  纯渲染器，一个 hook 都不碰 —— Page 直接调用它。
 *   GalleryGrid(props)               useVirtual 包装（维护 scrollTop），给 > 阈值的大列表用组件边界，
 *                                    滚动状态落在自己的 hook 槽里，不会把 hook 塞进 Page 的调用序列。
 *
 * 小列表路径与 app/Page.ts 旧的内联写法逐节点相同：
 *   h('div', {key:'ggrid', className:'cfs-ggrid', role:'list'}, ...items.map(h(GalleryCell, …)))
 * 所以 count ≤ VIRTUAL_THRESHOLD 时渲染树一个节点都不变（client-parity 的组件样本不会红）。
 *
 * 大列表路径：外层固定高度的 scroll 容器 + 内层按行 padding 撑总高，只挂 [start, end) 行。
 * 按「行」而不是按「格」做窗口：CSS grid 的 auto-fill 列数由容器宽度决定，
 * 按格切会把一行切一半，paddingTop 也对不齐；按行切整行进出，布局才稳定。
 *
 * 列数不猜：gallery.css 的 .cfs-ggrid 是 repeat(auto-fill, minmax(132px, 1fr)) + gap:8px，
 * 列数只由「可用宽度」决定。这里把 CSS 里的那两个数抄成常量并提供 columnsForWidth()，
 * 调用方按面板宽度注入；测试覆盖 1/2/3/4 列，并核对常量与 CSS 文本一致。
 */
import { h } from '../../shared/react.ts';
import { GalleryCell } from './GalleryCell.ts';
import { computeVirtualWindow, DEFAULT_OVERSCAN, VIRTUAL_THRESHOLD, useVirtual } from './useVirtual.ts';
import type { VirtualWindow } from './useVirtual.ts';

/** 单行高度默认值：缩略图 132px 宽 + 标签行，与 gallery.css 的 .cfs-gitem 实测接近。 */
const DEFAULT_ROW_HEIGHT = 188;
/** 默认视口高度：面板里一屏大约这么多像素。 */
const DEFAULT_VIEWPORT = 560;

/** gallery.css: .cfs-ggrid{grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:8px} */
export const GALLERY_GRID_MIN_COL = 132;
/** 同上：.cfs-ggrid 的 gap。 */
export const GALLERY_GRID_GAP = 8;
/** 面板默认可用宽度（显式常量；Page / 测试可以换成真实测量值，列数随之变化）。 */
export const GALLERY_GRID_WIDTH = 560;

/**
 * auto-fill 网格在给定宽度下能放几列。
 *
 * 与 CSS 同一条不等式：n 列需要 n*min + (n-1)*gap ≤ width，
 * 解出 n = floor((width + gap) / (min + gap))，至少 1 列。
 * 非正数 / NaN / Infinity 一律按 1 列（绝不把 NaN 流进 perRow）。
 */
export function columnsForWidth(width: unknown): number {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return 1;
  return Math.max(1, Math.floor((w + GALLERY_GRID_GAP) / (GALLERY_GRID_MIN_COL + GALLERY_GRID_GAP)));
}

/** 默认每行几格 = 560px 下的列数（4）。 */
const DEFAULT_PER_ROW = columnsForWidth(GALLERY_GRID_WIDTH);

export interface GalleryGridProps {
  /** 当前要显示的产物（已筛选 / 已排序）。 */
  items: any[];
  /** 当前打开的产物 taskId。 */
  selected?: string;
  /** 已勾选的文件名集合（Set 或数组）。 */
  checkedFiles?: Set<string> | string[];
  selectMode?: boolean;
  onOpen?: (item: any) => void;
  onDelete?: (item: any) => void;
  onCheck?: (item: any, event: any) => void;
  /** 超过这个条数才虚拟化，默认 VIRTUAL_THRESHOLD。 */
  threshold?: number;
  /** 每行几格（默认 = columnsForWidth(GALLERY_GRID_WIDTH) = 4）。 */
  perRow?: number;
  /** 单行高度（默认 188）。 */
  rowHeight?: number;
  /** 滚动视口高度（默认 560）。 */
  viewportHeight?: number;
  overscan?: number;
  /** 受控滚动位置（测试 / 自定义滚动容器用）。 */
  scrollTop?: number;
  /** 网格 className，默认 cfs-ggrid（与旧实现一致）。 */
  className?: string;
}

/** 渲染大列表时窗口的完整形状：VirtualWindow + 滚动回调。 */
export interface GalleryGridWindow extends VirtualWindow {
  onScroll?: (event: any) => void;
}

/** 归一后的参数：包装器与纯渲染器共用同一份口径，避免两处默认值分叉。 */
interface GridParams {
  items: any[];
  className: string;
  perRow: number;
  rowHeight: number;
  viewportHeight: number;
  overscan: number;
  threshold: number;
  checkedSet: Set<string>;
}

function gridParams(props: GalleryGridProps): GridParams {
  const safe = props || ({} as GalleryGridProps);
  const items = Array.isArray(safe.items) ? safe.items : [];
  const className = typeof safe.className === 'string' && safe.className !== '' ? safe.className : 'cfs-ggrid';
  const perRow = Math.max(1, Math.floor(Number(safe.perRow)) || DEFAULT_PER_ROW);
  const rowHeight = Number(safe.rowHeight) > 0 ? Number(safe.rowHeight) : DEFAULT_ROW_HEIGHT;
  const viewportHeight = Number(safe.viewportHeight) > 0 ? Number(safe.viewportHeight) : DEFAULT_VIEWPORT;
  const overscan = Number.isFinite(Number(safe.overscan)) ? Math.max(0, Math.floor(Number(safe.overscan))) : DEFAULT_OVERSCAN;
  const threshold = Number.isFinite(Number(safe.threshold)) ? Number(safe.threshold) : VIRTUAL_THRESHOLD;
  const checkedSet = safe.checkedFiles instanceof Set
    ? (safe.checkedFiles as Set<string>)
    : new Set(Array.isArray(safe.checkedFiles) ? safe.checkedFiles : []);
  return {items, className, perRow, rowHeight, viewportHeight, overscan, threshold, checkedSet};
}

/** 一个格子的 props：与 Page.ts 旧内联写法里的 h(GalleryCell, …) 逐字段相同。 */
function cellOf(item: any, props: GalleryGridProps, p: GridParams) {
  return h(GalleryCell, {
    key: String(item && item.taskId) + ':' + String(item && item.file),
    item,
    selected: props.selected === item.taskId,
    checked: p.checkedSet.has(item.file),
    selectMode: props.selectMode === true,
    onOpen: props.onOpen,
    onDelete: props.onDelete,
    onCheck: props.onCheck,
  });
}

/** 只读 win（不调用任何 hook）：小列表原样全挂，大列表按行切窗口。 */
function gridTree(p: GridParams, props: GalleryGridProps, win: GalleryGridWindow) {
  // 小列表：原路径，一行都不变。
  if (p.items.length <= p.threshold) {
    return h('div', {key: 'ggrid', className: p.className, role: 'list'},
      ...p.items.map((item: any) => cellOf(item, props, p)));
  }

  // 大列表：只挂 [start, end) 行。
  const from = win.start * p.perRow;
  const to = Math.min(p.items.length, win.end * p.perRow);
  const slice = p.items.slice(from, to);
  const padTop = win.start * p.rowHeight;
  const padBottom = Math.max(0, win.totalHeight - win.end * p.rowHeight);
  const outer: any = {
    key: 'ggrid',
    className: 'cfs-gscroll',
    style: {height: p.viewportHeight, overflowY: 'auto'},
  };
  // 纯渲染器（Page 直接调用）没有滚动回调：不塞一个 undefined 进 props。
  if (typeof win.onScroll === 'function') outer.onScroll = win.onScroll;
  return h('div', outer,
    h('div', {className: p.className, role: 'list', style: {paddingTop: padTop, paddingBottom: padBottom}},
      ...slice.map((item: any) => cellOf(item, props, p))));
}

/**
 * 纯渲染器：不调用任何 hook。
 *
 * Page 直接调用它（直接函数调用，不多一层组件节点）；小列表因此与旧内联写法逐节点相同。
 * win 只在「需要虚拟化」时才被读；不传时按 props.scrollTop（或 0）现算，
 * 测试与自定义滚动容器可以完全受控地驱动窗口。
 */
export function renderGalleryGrid(props: GalleryGridProps, win?: GalleryGridWindow) {
  const p = gridParams(props);
  const window = win ?? computeVirtualWindow({
    count: Math.ceil(p.items.length / p.perRow),
    itemHeight: p.rowHeight,
    viewportHeight: p.viewportHeight,
    scrollTop: typeof props.scrollTop === 'number' ? props.scrollTop : 0,
    overscan: p.overscan,
  });
  return gridTree(p, props, window);
}

/**
 * hook 包装：独立使用 / 大列表的组件边界用。
 *
 * 注意 useVirtual 必须无条件下调用（哪怕小列表不用窗口）：hook 调用次数一变，
 * React 就会把后续状态错台。小列表只是忽略算出来的窗口。
 */
export function GalleryGrid(props: GalleryGridProps) {
  const p = gridParams(props);
  const win = useVirtual({
    count: Math.ceil(p.items.length / p.perRow),
    itemHeight: p.rowHeight,
    viewportHeight: p.viewportHeight,
    overscan: p.overscan,
    // scrollTop 只在调用方显式给的时候才受控 —— 传一个常量 0 会让 onScroll 永远不生效。
    scrollTop: typeof props.scrollTop === 'number' ? props.scrollTop : undefined,
  });
  return gridTree(p, props, win);
}
