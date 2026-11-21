/**
 * 画布拖拽相关的纯判定（client.js 4593-4601 的 canvasShortcutAllowed）。
 *
 * 文件按 M4-PLAN §2 落在 features/graph/drag.ts。dragNodes(3598) / trackPointer(3614)
 * 不属于 B1 的符号清单，等对应批次再往本文件追加（同名导出，互不覆盖）。
 */

/**
 * 键盘快捷键是否作用于画布：图模式一律允许；其它模式只有焦点真的在画布内才允许，
 * 否则在侧栏输入框里按 Delete 会删节点。
 */
export function canvasShortcutAllowed(mode: any, target: any, canvas: any): boolean {
  if (mode === 'graph') return true;
  return Boolean(canvas && target && typeof canvas.contains === 'function' && canvas.contains(target));
}
