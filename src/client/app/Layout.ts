/**
 * 面板布局拼装（M4-B4）。对应 client.js 7272-7373 的骨架与 7376-7377 的拖拽把手。
 *
 * 为什么是「返回 h 树的普通函数」而不是 React 组件：
 *   Page 的渲染树必须与旧实现逐节点等价（parity 的组件样本比的就是这棵树）。
 *   一旦改用组件边界，h 树里会多出一个 type=函数 的节点，跨组件等价就退化成
 *   「只能比 SSR 出来的 html」。用普通函数拼装，树的类型、props、children 顺序与
 *   旧实现完全一致，页面结构（cfs / cfs-top / cfs-main / cfs-bottom）也留在这一处，
 *   不必在 2918 行的 Page 里翻找。
 *
 * 刻意不做的事：不持有状态、不读 ref、不接 hook（R1：所有 hook 都在 Page 体内）。
 * 这里的入参全部是 Page 已经算好的值。
 */
import { h } from '../shared/react.ts';

export interface LayoutParts {
  /** 根节点的 data-theme（'dark' | 'light'，由 useTheme 解析）。 */
  theme: any;
  /** cfs-top 顶栏。 */
  header: any;
  /** cfs-main 画布区（Palette / canvas / Inspector）。 */
  main: any;
  /** cfs-bottom 底部面板。 */
  bottom: any;
  /** 叠层：输出预览、图库预览、提示条 —— 顺序即旧实现的 children 顺序。 */
  overlays: any[];
}

/** 根容器：.cfs[data-theme] 包住顶栏 / 画布 / 底部面板 / 叠层。 */
export function workspaceLayout({theme, header, main, bottom, overlays}: LayoutParts) {
  return h('div', {className: 'cfs', 'data-theme': theme}, header, main, bottom, ...overlays);
}

/** 底部面板的拖拽把手（双击恢复默认高度）。 */
export function bottomSplit({onPointerDown, onDoubleClick}: any) {
  return h('div', {className: 'cfs-hsplit', title: '拖动改高度 · 双击恢复 180px',
    onPointerDown, onDoubleClick});
}
