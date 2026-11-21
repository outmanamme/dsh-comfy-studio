/**
 * 侧栏面板列表图标（M4-B4）。逐字迁自 client.js 7558-7566：纯 SVG，无状态。
 */
import { h } from '../shared/react.ts';

export function Icon({size = 16}: {size?: number}) {
  return h('svg', {width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round'},
    h('rect', {x: 2.5, y: 4, width: 8, height: 6, rx: 1.6}),
    h('rect', {x: 13.5, y: 14, width: 8, height: 6, rx: 1.6}),
    h('path', {d: 'M10.5 7h5.2a2 2 0 0 1 2 2v5'}),
    h('path', {d: 'M13 2.8h5.6a2 2 0 0 1 2 2v3'}),
    h('path', {d: 'M5.5 10v4.4a2 2 0 0 0 2 2h2.6'}));
}
