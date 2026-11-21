/**
 * 画布几何（client.js 879-913）：节点尺寸、端口坐标、框选命中。
 *
 * 这三个函数被 client-smoke.mjs:185 起逐值断言，也被 GraphPreview 的只读缩略图复用。
 * 尺寸口径写在 measure 里：HEADER + 1 是 border-box 的 1px 边框内侧起点，
 * 否则连线端点会比端口中心高 1px（肉眼看不出来，截图对比会差一行）。
 */
import { ROW, HEADER, PAD, DEF_W, MIN_W } from '../../shared/constants.ts';
import { nodeRows, rowHeight } from '../../shared/format.ts';

export interface Row {
  name: string;
  spec?: any;
  required?: boolean;
  type?: any;
}

export interface Rows {
  inputs: Row[];
  outputs: Row[];
}

export interface MeasureResult {
  rows: Rows;
  inside: Record<string, number>;
  out: number[];
  height: number;
  width: number;
}

export interface Point {
  x: number;
  y: number;
}

export function measure(node: any, def: any): MeasureResult {
  // nodeRows 的返回与旧实现同形；shared/format 的 spec 标成 unknown（那是它的公共契约），
  // 这里需要按字段读 kind/type，故在边界上做一次结构断言，不改变任何运行期值。
  const rows = nodeRows(node, def) as unknown as Rows;
  // 节点有 1px 边框（border-box），内容从边框内侧才开始，否则连线端点比端口中心高 1px。
  let cursor = HEADER + 1;
  const inside: Record<string, number> = {};
  for (const row of rows.inputs) {
    const height = rowHeight(row, node);
    inside[row.name] = cursor + height / 2;
    cursor += height;
  }
  const out: number[] = [];
  for (const _row of rows.outputs) { out.push(cursor + ROW / 2); cursor += ROW; }
  return {rows, inside, out, height: cursor + PAD, width: Math.max(MIN_W, (node.__ui && node.__ui.w) || DEF_W)};
}

export function portPoint(node: any, def: any, kind: string, key: any): Point {
  if (!node) return {x: 0, y: 0};
  const size = measure(node, def);
  const ui = node.__ui || {x: 0, y: 0};
  if (kind === 'in') return {x: ui.x, y: ui.y + (size.inside[key] || HEADER)};
  const index = Number(key);
  return {x: ui.x + size.width, y: ui.y + (size.out[index] || HEADER)};
}

/** 框选：返回与矩形相交的节点 id（矩形用世界坐标）。 */
export function hitsInBox(workflow: any, nodes: any, box: any): string[] {
  const hit: string[] = [];
  for (const [id, node] of Object.entries(workflow || {})) {
    const ui = (node as any).__ui || {x: 0, y: 0};
    const size = measure(node, (nodes || {})[(node as any).class_type]);
    if (ui.x < box.x + box.w && ui.x + size.width > box.x && ui.y < box.y + box.h && ui.y + size.height > box.y) hit.push(id);
  }
  return hit;
}
