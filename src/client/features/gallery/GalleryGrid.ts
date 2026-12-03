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
import { h, useEffect, useRef, useState } from '../../shared/react.ts';
import { GalleryCell } from './GalleryCell.ts';
import { computeVirtualWindow, DEFAULT_OVERSCAN, VIRTUAL_THRESHOLD, useVirtual } from './useVirtual.ts';
import type { VirtualWindow } from './useVirtual.ts';

/** 单行高度默认值：缩略图 132px 宽 + 标签行，与 gallery.css 的 .cfs-gitem 实测接近。 */
const DEFAULT_ROW_HEIGHT = 188;
/** 默认视口高度：面板里一屏大约这么多像素。 */
const DEFAULT_VIEWPORT = 560;
/**
 * 虚拟化要求的最低可用高度：一屏连大半行都放不下时不值得切窗口。
 * 此时退回全量渲染，让网格跟随抽屉滚动 —— 之前这种情况下会退回 DEFAULT_VIEWPORT(560)，
 * 而抽屉只有 144px：容器比外层还高，底部内容永远压在分页条下面。
 */
export const MIN_VIRTUAL_VIEWPORT = 120;

/**
 * 是否真的做窗口裁剪。三个条件缺一不可：条数过阈值、已经量过（或还没量先按调用方参数）、
 * 可用高度够放一屏。抽屉被拖到 144px 时扣掉工具栏与分页条只剩二三十像素 —— 这时候
 * 切窗口只会得到一个比外层还高的容器，底部内容被吸底分页条压住，所以退回全量渲染。
 */
export function shouldVirtualize(input: {items: number; threshold: number; viewportHeight: number; measured: boolean}): boolean {
  const count = Number(input && input.items);
  const threshold = Number(input && input.threshold);
  if (!Number.isFinite(count) || !Number.isFinite(threshold) || count <= threshold) return false;
  if (!input || input.measured !== true) return true;
  const viewport = Number(input.viewportHeight);
  return Number.isFinite(viewport) && viewport >= MIN_VIRTUAL_VIEWPORT;
}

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

/* ------------------------------------------------------------------ *
 * 实测：列数 / 行高 / 可视高度必须从真实布局量出来，不能靠常量猜
 *
 * 事故（2026-11-22 图库分页白屏）：面板宽 1580px 时 .cfs-ggrid 是 9 列、
 * 行高 143px，而这里按「4 列 × 188px」算窗口 —— 96 项只挂 24 格（429px），
 * 却撑出 padding-bottom: 3384px 的空白。用户为够到分页条把外层滚了 551px，
 * 翻页后那块滚动位置落进空区，整片图库看不见（没有任何异常，纯几何）。
 *
 * 因此：组件挂载后量一次宽度 → columnsForWidth，量一次格子高 → 行高，
 * 量一次外层滚动祖先的可见高度 → 视口。量不到的项一律退回调用方给的值，
 * 纯渲染器（renderGalleryGrid）不测量、不碰 hook，行为与旧路径逐字节相同。
 * ------------------------------------------------------------------ */

/** 实测结果的形状：三者都是可用的像素/列数（已过 columnsForWidth 等兜底）。 */
export interface GridMetrics {
  perRow: number;
  rowHeight: number;
  viewportHeight: number;
  /** 是否真的量到过（false = 全部沿用 fallback，虚拟化参数与旧实现一致）。 */
  measured: boolean;
}

/**
 * 由实测量出的几何推出窗口参数。
 *
 * 每个字段独立兜底：宽量为 0 只影响列数，不影响行高；高度量不到就用 fallback。
 * rowHeight 用「格子实际高度 + gap」：CSS grid 的 row-gap 不计在格子盒里，
 * 少加这一份会让整表总高比真实布局短 8px × 行数，末尾几行会被裁掉。
 */
export function metricsFromMeasure(input: GridMeasureInput, fallback: {perRow: number; rowHeight: number; viewportHeight: number}): GridMetrics {
  const width = Number(input && input.width);
  const perRow = Number.isFinite(width) && width > 0 ? columnsForWidth(width) : fallback.perRow;
  const cell = Number(input && input.cellHeight);
  const rowHeight = Number.isFinite(cell) && cell > 0 ? Math.round(cell + GALLERY_GRID_GAP) : fallback.rowHeight;
  const viewport = Number(input && input.viewportHeight);
  const viewportHeight = Number.isFinite(viewport) && viewport > 0
    ? Math.round(viewport)
    : fallback.viewportHeight;
  const measured = perRow !== fallback.perRow
    || rowHeight !== fallback.rowHeight
    || viewportHeight !== fallback.viewportHeight;
  return {perRow, rowHeight, viewportHeight, measured};
}

/** 实测输入：三个都可能是 undefined / 0（DOM 不可用、还没布局）。 */
export interface GridMeasureInput {
  width?: number;
  cellHeight?: number;
  viewportHeight?: number;
}

/**
 * 找视口所在的祖先：图库挂在抽屉（.cfs-body）里，真正决定可见高度的是它，不是网格容器。
 *
 * 两轮：先找当前已经溢出的可滚动祖先（用户此刻真的在滚它）；一个都没有时（比如这一页
 * 刚好没超出、或网格还按旧高度渲染），退回「最近的有明确高度的祖先」—— 宁可量到 144px
 * 这种小视口，也不能退回 560px 常量：容器比外层高，翻页后照样落进看不见的区域。
 * 完全找不到（SSR / 测试）返回 null，由调用方用 fallback。
 */
function scrollParentOf(node: any): any {
  const ancestors: any[] = [];
  let el = node && node.parentElement;
  while (el) {
    const height = Number(el.clientHeight);
    if (Number.isFinite(height) && height > 0) ancestors.push(el);
    el = el.parentElement;
  }
  for (const ancestor of ancestors) {
    if (Number(ancestor.scrollHeight) > Number(ancestor.clientHeight)) return ancestor;
  }
  return ancestors.length > 0 ? ancestors[0] : null;
}

/** 分页条的高度：视口要把它扣掉，否则网格底部永远压在分页条下面。 */
function pagerHeightOf(node: any): number {
  const walk = (el: any): any => {
    if (!el) return null;
    if (el.querySelector) {
      const found = el.querySelector('.cfs-pager');
      if (found) return found;
    }
    return walk(el.parentElement);
  };
  const pager = walk(node);
  const height = pager ? Number(pager.offsetHeight) : 0;
  return Number.isFinite(height) && height > 0 ? height : 0;
}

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

/**
 * 只读 win（不调用任何 hook）：小列表原样全挂，大列表按行切窗口。
 * rootRef 只有组件路径才传（纯渲染器不挂 ref，树的形状与旧内联写法逐节点相同）。
 */
function gridTree(p: GridParams, props: GalleryGridProps, win: GalleryGridWindow, rootRef?: any) {
  // 小列表：原路径，一行都不变。
  if (p.items.length <= p.threshold) {
    const head: any = {key: 'ggrid', className: p.className, role: 'list'};
    if (rootRef !== undefined) head.ref = rootRef;
    return h('div', head, ...p.items.map((item: any) => cellOf(item, props, p)));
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
  if (rootRef !== undefined) outer.ref = rootRef;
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
 *
 * 挂载后量一次真实几何（宽度 → 列数、格子 → 行高、滚动祖先 → 视口），量到就用实测值，
 * 量不到就沿用调用方给的值 —— 首帧因此与旧行为完全一致（parity / 静态树测试不受影响），
 * 浏览器里 effect 立刻把 4 列/188px 修正成真实的 9 列/143px，padding 空白随之消失。
 */
export function GalleryGrid(props: GalleryGridProps) {
  const base = gridParams(props);
  const rootRef = useRef<any>(null);
  const [metrics, setMetrics] = useState<GridMetrics | null>(null);
  const needVirtual = base.items.length > base.threshold;

  useEffect(() => {
    if (!needVirtual) return undefined;
    const node = rootRef.current;
    if (!node || typeof node.getBoundingClientRect !== 'function') return undefined;
    const fallback = {perRow: base.perRow, rowHeight: base.rowHeight, viewportHeight: base.viewportHeight};
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const scroller = scrollParentOf(node);
      const scrollerHeight = scroller ? Number(scroller.clientHeight) : 0;
      // 视口 = 滚动祖先的高度 − 网格上方已占用的高度（搜索/筛选工具栏）− 分页条。
      // 偏移必须用「rect 差 + scrollTop」算：它不随滚动变化（rect.top 减小、scrollTop 增大，
      // 两者抵消），否则滚一次就重测成新值，网格高度跟着跳。
      const scrollerRect = scroller && typeof scroller.getBoundingClientRect === 'function'
        ? scroller.getBoundingClientRect()
        : null;
      const offsetAbove = scrollerRect === null
        ? 0
        : Math.max(0, Math.round((rect.top - scrollerRect.top) + Number(scroller.scrollTop || 0)));
      const available = scrollerHeight > 0 ? scrollerHeight - offsetAbove - pagerHeightOf(node) : 0;
      const cell = typeof node.querySelector === 'function' ? node.querySelector('.cfs-gitem') : null;
      const cellRect = cell && typeof cell.getBoundingClientRect === 'function' ? cell.getBoundingClientRect() : null;
      setMetrics(metricsFromMeasure({
        width: rect && rect.width,
        cellHeight: cellRect && cellRect.height,
        // 量到的可用高度如实带回（不再用 60px 门槛退回 560：那是「容器比外层高」的源头）。
        // 太矮由渲染决策处理 —— 见下面 virtualAllowed。
        viewportHeight: available > 0 ? available : 0,
      }, fallback));
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => measure());
      try {
        observer.observe(node);
        // 滚动祖先（抽屉）也要观察：用户拖大/拖小抽屉时网格节点自身尺寸可能还没变，
        // 只盯自己的话视口会停在旧值（实测：抽屉 144 → 940px 后仍按 105px 渲染）。
        const ancestor = scrollParentOf(node);
        if (ancestor) observer.observe(ancestor);
      } catch { /* 不可观察就只量这一次 */ }
      return () => observer.disconnect();
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    return undefined;
  }, [needVirtual, base.perRow, base.rowHeight, base.viewportHeight]);

  const box = metrics === null
    ? {perRow: base.perRow, rowHeight: base.rowHeight, viewportHeight: base.viewportHeight, measured: false}
    : metrics;
  /**
   * 什么时候才真的做窗口裁剪：条数过阈值，且量到的可用高度够放下一屏内容。
   * 抽屉被拖到只剩 144px 时，扣掉工具栏与分页条后只剩二三十像素 —— 这时候切窗口
   * 只会得到「一个比外层还高的容器」，底部内容永远被分页条压住。退回全量渲染，
   * 让网格跟着抽屉滚，是唯一自洽的选择。
   */
  // 首帧还没有实测值（metrics === null）时先按调用方给的参数走虚拟化：
  // 这样静态渲染树/测试与旧行为一致，浏览器里下一帧测到真实高度再决定要不要退回全量。
  const virtualAllowed = shouldVirtualize({
    items: base.items.length,
    threshold: base.threshold,
    viewportHeight: box.viewportHeight,
    measured: metrics !== null,
  });
  const p: GridParams = {
    ...base,
    perRow: box.perRow,
    rowHeight: box.rowHeight,
    viewportHeight: box.viewportHeight,
    // 不虚拟化时把阈值抬到条数本身：gridTree 走小列表分支（不套固定高度滚动容器）。
    threshold: virtualAllowed ? base.threshold : Math.max(base.threshold, base.items.length),
  };
  const win = useVirtual({
    count: Math.ceil(p.items.length / p.perRow),
    itemHeight: p.rowHeight,
    viewportHeight: p.viewportHeight,
    overscan: p.overscan,
    // scrollTop 只在调用方显式给的时候才受控 —— 传一个常量 0 会让 onScroll 永远不生效。
    scrollTop: typeof props.scrollTop === 'number' ? props.scrollTop : undefined,
  });
  // 需要测量的路径都要挂 ref（含退回全量后仍要观察抽屉变大），不虚拟化的小列表不挂。
  return gridTree(p, props, win, needVirtual ? rootRef : undefined);
}
