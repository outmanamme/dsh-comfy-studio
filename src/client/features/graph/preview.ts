/**
 * 运行详情里的只读缩略图（client.js 945-1008）：
 * 脏 workflow → 可画的图 + 连线 + 每张卡片显示的几行摘要。
 *
 * 这里刻意不复制 __ui：记录里的坐标动辄跨几千像素，沿用会把整张图缩成一条线（实测 8%）。
 * 详情预览一律交给 layout() 按依赖深度重新排。
 */
import { HEADER, ROW } from '../../shared/constants.ts';
import { layout, linkRef, type Workflow } from './model.ts';
import { measure, portPoint, type Point } from './geometry.ts';

export interface PreviewLink {
  key: string;
  id: string;
  name: string;
  from: string;
  slot: number;
}

/**
 * 记录里的 workflow（API 格式 {id:{class_type,inputs}}）-> 可画的图。
 * 先把连线归一成数组再交给 layout：layout 的依赖判定只看 Array.isArray，
 * 不归一化的话字符串引用会被当成「没有上游」，所有节点都挤在第 0 列。
 */
export function previewGraph(workflow: any, defs: any): { workflow: Workflow; links: PreviewLink[] } {
  const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  const nodes: Record<string, any> = {};
  for (const [id, raw] of Object.entries(graph) as Array<[string, any]>) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    nodes[id] = {
      class_type: typeof raw.class_type === 'string' ? raw.class_type : 'unknown',
      inputs: raw.inputs !== null && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs) ? {...raw.inputs} : {},
      // 故意不复制 __ui：画布坐标动辄跨几千像素，沿用会把整张图缩成一条线（实测 8%）。
      // 详情预览一律交给 layout() 按依赖深度重新排。
    };
  }
  const links: PreviewLink[] = [];
  for (const [id, node] of Object.entries(nodes)) {
    for (const [name, value] of Object.entries(node.inputs)) {
      const ref = linkRef(value, nodes);
      if (ref === null) continue;
      node.inputs[name] = [ref.id, ref.slot];
      links.push({key: id + '.' + name, id, name, from: ref.id, slot: ref.slot});
    }
  }
  return {workflow: layout(nodes), links};
}

/** 缩略节点上能塞下的短文本。 */
export function previewText(value: any, max: number): string {
  const flat = String(value).replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}

/** 节点卡片上标哪几个 widget：先按白名单找，找不到再退回输入顺序。 */
export const PREVIEW_KEYS = ['prompt', 'text', 'text_g', 'model', 'unet_name', 'ckpt_name', 'lora_name',
  'width', 'height', 'steps', 'cfg', 'guidance', 'seed', 'noise_seed', 'length', 'fps',
  'sampler_name', 'filename_prefix'];

export function previewLines(node: any): string[] {
  const inputs = (node && node.inputs) || {};
  const out: string[] = [];
  for (const name of PREVIEW_KEYS) {
    if (!Object.hasOwn(inputs, name)) continue;
    const value = inputs[name];
    if (Array.isArray(value) || value === null || value === undefined || typeof value === 'object') continue;
    out.push(name + '=' + previewText(value, 18));
    if (out.length >= 3) break;
  }
  if (out.length === 0) {
    for (const [name, value] of Object.entries(inputs)) {
      if (Array.isArray(value) || value === null || value === undefined || typeof value === 'object') continue;
      out.push(name + '=' + previewText(value, 18));
      if (out.length >= 2) break;
    }
  }
  return out;
}

/** 出端口坐标：有节点定义走精确的 measure/portPoint，没有就按行高估算。 */
export function previewOutPoint(node: any, def: any, slot: number): Point {
  if (def && Array.isArray(def.output) && def.output[slot] !== undefined) return portPoint(node, def, 'out', String(slot));
  const size = measure(node, def);
  const ui = node.__ui || {x: 0, y: 0};
  return {x: ui.x + size.width, y: ui.y + HEADER + 1 + slot * ROW + ROW / 2};
}
