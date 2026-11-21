/**
 * 任务 / 运行记录列表（M4-D3 虚拟滚动 / M4-D4 接进 Page）。通用 renderItem。
 *
 * 两种调用形态，共用同一棵渲染树：
 *   renderJobList(props[, win])  纯渲染器，一个 hook 都不碰 —— Page 直接调用它。
 *   JobList(props)               useVirtual 包装（维护 scrollTop），给 > 阈值的大列表用组件边界。
 *
 * 小列表路径：直接 items.flatMap(renderItem)，返回数组（不额外套 div）——
 * 与 Page.ts 里 group 块原来的 ...rows.flatMap(…) 节点形态一致，接进去不多一个节点。
 * 用 flatMap 而不是 map 是为了「一个条目 = 运行行 + 它展开的详情块」这种复合条目：
 * renderItem 返回数组时会被摊平一层，小列表的树仍与旧的 rows.flatMap 逐节点相同。
 *
 * 大列表路径：外层固定高度 scroll 容器 + translateY 撑偏移，只挂 [start, end)。
 * key 由 renderItem 自己带（运行行是 'run:' + promptId），本组件不另包一层，
 * 免得小列表凭空多出节点、也免得大列表滚动时 key 变化导致重挂。
 *
 * 跨域引用 useVirtual：施工图把虚拟滚动归 features/gallery，jobs 只是复用纯函数 +
 * 薄 hook，不复制第二份窗口算法（两处口径分叉比一条 import 更难维护）。
 */
import { h } from '../../shared/react.ts';
import { computeVirtualWindow, DEFAULT_OVERSCAN, VIRTUAL_THRESHOLD, useVirtual } from '../gallery/useVirtual.ts';
import type { VirtualWindow } from '../gallery/useVirtual.ts';

const DEFAULT_ROW_HEIGHT = 34;
const DEFAULT_VIEWPORT = 520;

export interface JobListProps {
  /** 要渲染的条目（已筛选 / 已分页）。 */
  items: any[];
  /** 返回一个带稳定 key 的节点（key 用 item.promptId / item.id）；返回数组时会被摊平一层。 */
  renderItem: (item: any) => any;
  /** 超过这个条数才虚拟化，默认 VIRTUAL_THRESHOLD。 */
  threshold?: number;
  /** 单行高度（默认 34，.cfs-run 一行的高度）。 */
  rowHeight?: number;
  /** 滚动视口高度（默认 520）。 */
  viewportHeight?: number;
  overscan?: number;
  /** 受控滚动位置（测试 / 自定义容器用）。 */
  scrollTop?: number;
  /** 虚拟化时外层容器的 className。 */
  className?: string;
  /** 虚拟化时外层容器的 role，默认 list。 */
  role?: string;
}

/** 大列表时窗口的完整形状：VirtualWindow + 滚动回调。 */
export interface JobListWindow extends VirtualWindow {
  onScroll?: (event: any) => void;
}

/** 归一后的参数：包装器与纯渲染器共用同一份口径。 */
interface ListParams {
  items: any[];
  renderItem: (item: any) => any;
  rowHeight: number;
  viewportHeight: number;
  overscan: number;
  threshold: number;
  className: string;
  role: string;
}

function listParams(props: JobListProps): ListParams {
  const safe = props || ({} as JobListProps);
  const items = Array.isArray(safe.items) ? safe.items : [];
  const renderItem = typeof safe.renderItem === 'function' ? safe.renderItem : (item: any) => item;
  const rowHeight = Number(safe.rowHeight) > 0 ? Number(safe.rowHeight) : DEFAULT_ROW_HEIGHT;
  const viewportHeight = Number(safe.viewportHeight) > 0 ? Number(safe.viewportHeight) : DEFAULT_VIEWPORT;
  const overscan = Number.isFinite(Number(safe.overscan)) ? Math.max(0, Math.floor(Number(safe.overscan))) : DEFAULT_OVERSCAN;
  const threshold = Number.isFinite(Number(safe.threshold)) ? Number(safe.threshold) : VIRTUAL_THRESHOLD;
  const className = typeof safe.className === 'string' && safe.className !== '' ? safe.className : 'cfs-jlist';
  const role = typeof safe.role === 'string' && safe.role !== '' ? safe.role : 'list';
  return {items, renderItem, rowHeight, viewportHeight, overscan, threshold, className, role};
}

/** 只读 win（不调用任何 hook）：小列表原样摊平，大列表按窗口切。 */
function listTree(p: ListParams, win: JobListWindow) {
  // 小列表：原路径。返回数组，调用方直接展开即可。
  if (p.items.length <= p.threshold) return p.items.flatMap((item: any) => p.renderItem(item));

  const slice = p.items.slice(win.start, win.end);
  const outer: any = {
    className: p.className,
    role: p.role,
    style: {height: p.viewportHeight, overflowY: 'auto'},
  };
  // 纯渲染器（Page 直接调用）没有滚动回调：不塞一个 undefined 进 props。
  if (typeof win.onScroll === 'function') outer.onScroll = win.onScroll;
  return h('div', outer,
    h('div', {style: {height: win.totalHeight, position: 'relative'}},
      h('div', {style: {transform: 'translateY(' + win.offsetY + 'px)'}},
        ...slice.flatMap((item: any) => p.renderItem(item)))));
}

/**
 * 纯渲染器：不调用任何 hook。
 *
 * 小列表返回**数组**（与旧 rows.flatMap 同形）；大列表返回一个滚动容器节点。
 * win 不传时按 props.scrollTop（或 0）现算，测试与自定义容器可以完全受控。
 */
export function renderJobList(props: JobListProps, win?: JobListWindow) {
  const p = listParams(props);
  const window = win ?? computeVirtualWindow({
    count: p.items.length,
    itemHeight: p.rowHeight,
    viewportHeight: p.viewportHeight,
    scrollTop: typeof props.scrollTop === 'number' ? props.scrollTop : 0,
    overscan: p.overscan,
  });
  return listTree(p, window);
}

/**
 * hook 包装：独立使用 / 大列表的组件边界用。
 *
 * useVirtual 必须无条件下调用（哪怕小列表不用窗口）：hook 调用次数一变，
 * React 就会把后续状态错台。小列表只是忽略算出来的窗口。
 */
export function JobList(props: JobListProps) {
  const p = listParams(props);
  // scrollTop 只在调用方显式给的时候才受控 —— 传常量 0 会让 onScroll 永远不生效。
  const win = useVirtual({
    count: p.items.length,
    itemHeight: p.rowHeight,
    viewportHeight: p.viewportHeight,
    overscan: p.overscan,
    scrollTop: typeof props.scrollTop === 'number' ? props.scrollTop : undefined,
    threshold: p.threshold,
  });
  return listTree(p, win);
}
