/**
 * graph 域的 barrel（M4-B1）。
 *
 * 约束：这里导出的名字必须与 client.js __internals 里的**一字不差** ——
 * scripts/client-parity.mjs 直接 import 本文件当「新侧」的符号表。
 * 因此：不导出 h / useState 这类宿主绑定，也不导出 TYPE_COLOR / PREVIEW_KEYS
 * （它们是域内常量，不在 143 符号清单里，从具体模块 import 即可，避免污染对照面）。
 *
 * isWidget / rowHeight / nodeRows 的落点是 shared/format.ts（B0）：这里只做同名 re-export，
 * 不复制第二份 —— 画布几何与 shared 的行表必须永远同源。
 */
export { measure, portPoint, hitsInBox } from './geometry.ts';
export { linkPath, linkRef, layout, normalize, nextId } from './model.ts';
export { previewGraph, previewText, previewLines, previewOutPoint } from './preview.ts';
export { isWidget, rowHeight, nodeRows } from '../../shared/format.ts';
export { NumberField } from './NumberField.ts';
export { MediaChip } from './MediaChip.ts';
export { Widget, NodeCard } from './NodeCard.ts';
export { GraphPreview } from './GraphPreview.ts';
export { Palette } from './Palette.ts';
export { Inspector, dependsOn } from './Inspector.ts';
export { GraphBar } from './GraphBar.ts';
export { canvasShortcutAllowed } from './drag.ts';
