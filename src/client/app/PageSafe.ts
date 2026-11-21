/**
 * 注册进 main slot 的就是这一层（M4-B4）。逐字迁自 client.js 4636-4638：
 * Page 抛出的异常由 PanelBoundary 接住，其它面板不受影响。
 */
import { h } from '../shared/react.ts';
import { PanelBoundary } from './PanelBoundary.ts';
import { Page } from './Page.ts';

export function PageSafe() {
  return h(PanelBoundary, null, h(Page));
}
