/**
 * 运行详情里的只读缩略节点图（client.js 1945-2028）：无交互、自动 fit、
 * 节点标题按类型着色、连线按槽位类型着色。
 * 复用模块级 layout / measure / portPoint / linkPath / TYPE_COLOR（纯函数）。
 * workflow 传 record.workflow（API 格式）；defs 传页面的 nodes（可缺省）。
 */
import { h, useRef, useState, useEffect, useMemo } from '../../shared/react.ts';
import { TYPE_COLOR } from './constants.ts';
import { measure, portPoint } from './geometry.ts';
import { linkPath } from './model.ts';
import { previewGraph, previewLines, previewOutPoint } from './preview.ts';

export interface GraphPreviewProps {
  workflow: any;
  defs: any;
  height?: any;
}

export function GraphPreview({workflow, defs, height}: GraphPreviewProps) {
  const hostRef = useRef<any>(null);
  const [viewW, setViewW] = useState(720);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;
    setViewW(el.clientWidth || 720);
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth || 720));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const box = useMemo(() => {
    const built = previewGraph(workflow, defs);
    const ids = Object.keys(built.workflow);
    if (ids.length === 0) return null;
    const defOf = (node: any) => (defs && node ? defs[node.class_type] : undefined);
    // 脏记录里出现过 1e6 级坐标：夹一下，别让整张图缩成一条线。
    const clampCoord = (value: any) => (Number.isFinite(value) ? Math.max(-20000, Math.min(20000, value)) : 0);
    const cards: any[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of ids) {
      const node = built.workflow[id];
      const def = defOf(node);
      const size = measure(node, def);
      const raw = node.__ui || {};
      const ui = {x: clampCoord(raw.x), y: clampCoord(raw.y)};
      minX = Math.min(minX, ui.x);
      minY = Math.min(minY, ui.y);
      maxX = Math.max(maxX, ui.x + size.width);
      maxY = Math.max(maxY, ui.y + size.height);
      cards.push({id, node, def, size, ui,
        title: (node.__ui && node.__ui.title) || node.class_type,
        lines: previewLines(node)});
    }
    const pad = 14;
    const width = Math.max(1, maxX - minX + pad * 2);
    const full = Math.max(1, maxY - minY + pad * 2);
    const viewH = Number.isFinite(height) && height > 0 ? height : 190;
    // 同时卡宽度与高度：只按高度缩会把宽图压成一根竖条。
    const k = Math.max(0.02, Math.min(1, viewH / full, (Number.isFinite(viewW) && viewW > 0 ? viewW : 720) / width));
    const paths: any[] = [];
    for (const link of built.links) {
      const src = built.workflow[link.from];
      const dst = built.workflow[link.id];
      if (!src || !dst) continue;
      const srcDef = defOf(src);
      const type = srcDef && Array.isArray(srcDef.output) ? srcDef.output[link.slot] : undefined;
      paths.push({key: link.key,
        d: linkPath(previewOutPoint(src, srcDef, link.slot), portPoint(dst, defOf(dst), 'in', link.name)),
        color: TYPE_COLOR[type] || 'var(--cfs-border-strong)'});
    }
    return {cards, paths, width, full, k, minX, minY, viewH};
  }, [workflow, defs, height, viewW]);
  if (box === null) {
    return h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}},
      '这份记录里没有可画的工作流（老记录或别处提交的任务）');
  }
  return h('div', {className: 'cfs-gview', ref: hostRef, style: {height: box.viewH}},
    h('div', {className: 'cfs-gfit',
      style: {width: Math.round(box.width * box.k), height: Math.round(box.full * box.k)}},
      h('div', {className: 'cfs-gworld',
        style: {width: box.width, height: box.full, transform: 'scale(' + box.k + ')'}},
        h('svg', {className: 'cfs-glinks', width: box.width, height: box.full},
          box.paths.map((path: any) => h('path', {key: path.key, d: path.d, fill: 'none',
            stroke: path.color, strokeWidth: 1.6 / box.k, opacity: 0.85}))),
        box.cards.map((card: any) => h('div', {
          key: card.id,
          className: 'cfs-gnode',
          title: card.id + ' · ' + card.node.class_type,
          style: {
            left: card.ui.x - box.minX + 14,
            top: card.ui.y - box.minY + 14,
            width: card.size.width,
            height: card.size.height,
          },
        },
          h('span', {className: 'cfs-ghead', title: card.title}, card.title),
          card.lines.map((line: any, index: number) => h('span', {key: 'l' + index, className: 'cfs-gline'}, line)))))),
    h('span', {className: 'cfs-gscale'}, Math.round(box.k * 100) + '%'));
}
