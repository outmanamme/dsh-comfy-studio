/**
 * app 层的公共出口（M4-B4）。
 *
 * 为什么单独一层 barrel：验收脚本只接受 --src 入口（见 M4-PLAN §4 B4），
 * 而 B5 的 entry 要从这里取 PageSafe / Page / Icon 去注册 slot。三层各自 barrel、
 * 域内 import 走具体文件，避免 barrel 反向成环（与 features/index.ts 的约定一致）。
 *
 * dragNodes / trackPointer 也在这里导出：client.js 7570-7594 的 __internals 里有它们（7581），
 * 而 features/graph/drag.ts 当初只迁了 canvasShortcutAllowed（见 legacyDrag.ts 顶部说明）。
 */
export { Page } from './Page.ts';
export { PageSafe } from './PageSafe.ts';
export { PanelBoundary } from './PanelBoundary.ts';
export { Icon } from './Icon.ts';
export { toastNode } from './Toast.ts';
export { workspaceLayout, bottomSplit } from './Layout.ts';
export { tabStrip } from './Tabs.ts';
export { dragNodes, trackPointer } from './legacyDrag.ts';