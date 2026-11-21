/**
 * 节点尺寸与行表（client.js 844-878）。
 *
 * 这两个函数是画布几何的地基：measure/portPoint/hitsInBox/previewOutPoint 全建立在
 * nodeRows + rowHeight 之上，而 client-smoke.mjs 会逐值断言 measure 的输出。
 * 所以它们搬到 shared 时保持「同输入同输出」，包括那个容易被"优化"掉的细节：
 * isWidget(spec) 在 spec 为空时返回 spec 本身（undefined / null），不是 false ——
 * 调用方是拿它当真值判断的，改成 false 不改变行为，但会让 parity 的 typeof/返回值对照出现噪音。
 */
import { ROW } from './constants.ts';

export interface WidgetSpec {
  kind?: unknown;
  multiline?: unknown;
  [key: string]: unknown;
}

export interface NodeRowInputs {
  inputs?: Record<string, unknown> | null;
}

export interface RowLike {
  name: string;
  spec?: WidgetSpec | null;
}

export interface NodeLike {
  inputs?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface NodeDef {
  input?: {
    required?: Record<string, WidgetSpec>;
    optional?: Record<string, WidgetSpec>;
  } | null;
  output?: unknown[] | null;
  outputName?: unknown[] | null;
  [key: string]: unknown;
}

export interface InputRow {
  name: string;
  spec: unknown;
  required: boolean;
}

export interface OutputRow {
  type: unknown;
  name: unknown;
}

/** widget 类别：这五种在卡片上是可以直接编辑的控件，其余（link 等）只显示值。 */
export function isWidget(spec: WidgetSpec | null | undefined): boolean | null | undefined {
  return spec && ['int', 'float', 'string', 'boolean', 'combo'].includes(spec.kind as string);
}

/**
 * 一行输入的高度：连线值没有可编辑控件，固定一行；
 * 多行文本（multiline 或名字命中 prompt/text/text_g）给 64px，够看到两行。
 */
export function rowHeight(row: RowLike, node: NodeLike): number {
  const value = node.inputs ? node.inputs[row.name] : undefined;
  if (Array.isArray(value)) return ROW;
  const spec = row.spec || {};
  if (!isWidget(spec)) return ROW;
  if (spec.kind === 'string' && (spec.multiline || row.name === 'prompt' || row.name === 'text' || row.name === 'text_g')) return 64;
  return ROW;
}

/**
 * 一个节点要画哪些行。
 * def 缺失时（老工作流 / 自定义节点）退化成「按 node.inputs 的键推断」，
 * 绝不能抛：画布把异常交给 PanelBoundary，整块面板会被换成错误页，比少画两行严重得多。
 */
export function nodeRows(
  node: NodeLike | null | undefined,
  def: NodeDef | null | undefined,
): { inputs: InputRow[]; outputs: OutputRow[] } {
  const inputs: InputRow[] = [];
  const outputs: OutputRow[] = [];
  if (def) {
    const required = (def.input && def.input.required) || {};
    const optional = (def.input && def.input.optional) || {};
    for (const [name, spec] of Object.entries(required)) inputs.push({ name, spec, required: true });
    for (const [name, spec] of Object.entries(optional)) inputs.push({ name, spec, required: false });
    const names = def.outputName || def.output || [];
    const types = def.output || [];
    for (let index = 0; index < types.length; index += 1) {
      outputs.push({ type: types[index], name: names[index] || types[index] });
    }
  } else {
    for (const [name, value] of Object.entries((node && node.inputs) || {})) {
      inputs.push({ name, spec: { kind: Array.isArray(value) ? 'link' : 'literal' }, required: false });
    }
  }
  return { inputs, outputs };
}
