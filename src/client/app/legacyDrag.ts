/**
 * dragNodes / trackPointer 的 app 层落点（M4-B4）。
 *
 * 为什么在本文件而不是 features/graph/drag.ts：B1 只把 canvasShortcutAllowed(4593-4601)
 * 迁进了那个文件，dragNodes(3598-3607) / trackPointer(3614-3635) 当时没有一起导出
 *（drag.ts 头部注释提到了它们，但文件里只有 canvasShortcutAllowed）。
 * 本批的写作用域不含 features/**，而 client.js 7570-7594 的 __internals 里有这两个符号（7581），
 * 缺了 parity 必然报 missing —— 所以按「逐字复制 + 同签名」落在 app 层先顶上，
 * 等 B1 补齐 features/graph/drag.ts 的导出后，这里改成 re-export 即可（本文件只有这两段，改动面小）。
 *
 * 行为要求（smoke 与 parity 都会验）：dragNodes 只改 __ui.x / __ui.y，不动其它键；
 * trackPointer 在 window 上 capture 阶段挂 4 个监听，stop 幂等且摘干净。
 */
/** 拖动：把 base 里每个节点的起始 __ui 加上 dx/dy，返回新的 workflow（不改入参）。 */
export function dragNodes(workflow: any, base: any, dx: number, dy: number) {
  const next = {...workflow};
  if (!base || typeof base !== 'object') return next;
  for (const [id, start] of Object.entries(base)) {
    const node = next[id];
    if (!node || !start) continue;
    next[id] = {...node, __ui: {...node.__ui, x: (start as any).x + dx, y: (start as any).y + dy}};
  }
  return next;
}

/**
 * 指针拖拽：按下后把 pointermove / pointerup 挂到 window（capture 阶段，画布和
 * 表单控件抢不到），松手 / 取消 / 失焦时一并摘掉，不泄漏监听。preventDefault
 * 让拖动过程中不顺手选中页面文字。
 */
export function trackPointer(event: any, onMove: (next: any) => void, onEnd?: () => void) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (typeof window === 'undefined' || !window || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  let done = false;
  const move = (next: any) => { if (!done) onMove(next); };
  const stop = () => {
    if (done) return;
    done = true;
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', stop, true);
    window.removeEventListener('pointercancel', stop, true);
    window.removeEventListener('blur', stop, true);
    if (typeof onEnd === 'function') onEnd();
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', stop, true);
  window.addEventListener('pointercancel', stop, true);
  window.addEventListener('blur', stop, true);
  return stop;
}
