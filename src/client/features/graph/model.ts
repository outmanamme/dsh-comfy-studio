/**
 * 图模型：id 分配 / 连线路径 / 连接引用归一 / 自动排版 / 工作流归一化
 * （client.js 838-1134 中归 graph 的那一段）。
 *
 * 迁移纪律：函数体逐行照抄旧实现。类型只用来标注结构，凡是旧代码依赖 JS 隐式转换的地方
 * （undefined + number → NaN、'6' 这类字符串坐标、__ui.w 为字符串时的 || 兜底），
 * 参数就保持 any —— 换成 number 会让 tsc 通过、让运行期行为变样。
 * scripts/client-smoke.mjs 185 起逐值断言 measure/portPoint/linkPath/hitsInBox/layout/normalize，
 * 这里任何一个字节的偏差都会先把那 23 项打红。
 */
import { DEF_W } from '../../shared/constants.ts';
import { isWidget } from '../../shared/format.ts';
import { cloneJson, isLinkRef } from '../json-tree/model.ts';

/** __ui 在旧代码里是「有就有、值随便」的松散对象，保留这个松散度。 */
export interface UILike {
  x?: any;
  y?: any;
  w?: any;
  title?: any;
  [key: string]: any;
}

export interface GraphNode {
  class_type?: any;
  inputs?: Record<string, any>;
  __ui?: UILike;
  [key: string]: any;
}

export type Workflow = Record<string, GraphNode>;

export interface Point {
  x: number;
  y: number;
}

export interface LinkRef {
  id: string;
  slot: number;
}

/** 下一个空闲的数字 id（字符串形态，与 API 格式的键一致）。 */
export function nextId(workflow: Workflow): string {
  let index = 1;
  while (Object.hasOwn(workflow, String(index))) index += 1;
  return String(index);
}

/** 连线贝塞尔：水平控制点至少外扩 40px，左右反向时按绝对距离取半，避免回环。 */
export function linkPath(from: Point, to: Point): string {
  const dx = Math.max(40, Math.abs(to.x - from.x) * 0.5);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

/* --------- 运行详情里的只读图：归一化纯函数（离线可断言） --------- */

/**
 * 连接引用归一：["6",0] / ["6"] / "6" / "6:0" 都认成 {id, slot}；指向不存在的节点返回 null。
 * 不直接复用 normalize()：它对不认识的格式会抛，详情页不该因为一条脏记录整块白屏。
 */
export function linkRef(value: any, nodes: any): LinkRef | null {
  const table = nodes !== null && typeof nodes === 'object' ? nodes : {};
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    const id = String(value[0]);
    if (!Object.hasOwn(table, id)) return null;
    return {id, slot: Number(value[1]) || 0};
  }
  if (typeof value === 'string') {
    const match = /^(\d+)(?::(\d+))?$/.exec(value.trim());
    if (match === null || !Object.hasOwn(table, match[1])) return null;
    return {id: match[1], slot: Number(match[2] || 0)};
  }
  return null;
}

/** Lay out nodes that have no position yet: columns by dependency depth. */
export function layout(workflow: Workflow): Workflow {
  const ids = Object.keys(workflow);
  const depth = new Map<string, number>();
  const deps = (id: string) => Object.values(workflow[id].inputs || {})
    .filter((value) => Array.isArray(value) && Object.hasOwn(workflow, String(value[0])))
    .map((value) => String(value[0]));
  const visit = (id: string, guard: Set<string>): number => {
    if (depth.has(id)) return depth.get(id) as number;
    if (guard.has(id)) return 0;
    guard.add(id);
    const list = deps(id);
    const value = list.length === 0 ? 0 : Math.max(...list.map((dep) => visit(dep, guard))) + 1;
    depth.set(id, value);
    return value;
  };
  for (const id of ids) visit(id, new Set());
  const rows = new Map<number, number>();
  const out: Workflow = {};
  for (const id of ids) {
    const old = workflow[id].__ui || {};
    const column = depth.get(id) || 0;
    const row = rows.get(column) || 0;
    rows.set(column, row + 1);
    out[id] = {
      ...workflow[id],
      __ui: {
        ...old,
        x: Number.isFinite(old.x) ? old.x : 50 + column * 320,
        y: Number.isFinite(old.y) ? old.y : 40 + row * 240,
        w: Number.isFinite(old.w) ? old.w : DEF_W,
      },
    };
  }
  return out;
}

/**
 * 把用户导入的 JSON 归一成画布用的 API 格式。
 * API 格式：字符串引用按节点定义判断该不该转成 [id, slot]；
 * UI 格式：widgets_values 顺序对位 + links 表还原连线（seed 后面那个 fixed/randomize 要跳过）。
 * 两种都不是就抛 —— 调用方会把 message 直接显示给用户。
 */
/**
 * 这份值能不能当作「图」载入：null / 非对象 / 数组 / 没有键一律算没有图。
 * 放在 normalize 之前判断，因为 normalize({}) 会抛「无法识别的格式」。
 */
/**
 * 工作流只存「节点形态」：连线（[id, slot]）保留，其余标量参数一律剥掉。
 * 参数属于配方（= 这张工作流 + 填进去的模型/参数），不写进工作流文件。
 * 这正是「工作流」与「配方」的分界：前者只有形状，后者带值。
 */
export function stripWorkflowParams(workflow: unknown): Record<string, any> {
  const out: Record<string, any> = {};
  if (workflow === null || typeof workflow !== 'object' || Array.isArray(workflow)) return out;
  for (const [id, node] of Object.entries(workflow as Record<string, any>)) {
    if (node === null || typeof node !== 'object') continue;
    const inputs: Record<string, any> = {};
    const source = node.inputs !== null && typeof node.inputs === 'object' ? node.inputs : {};
    for (const [key, value] of Object.entries(source)) {
      // 只有 [节点 id, 输出槽] 这种连线算「形态」；普通数组/对象参数属于配方。
      if (isLinkRef(value)) inputs[key] = value;
    }
    out[id] = {...node, inputs};
  }
  return out;
}

/**
 * 库条目存什么：默认整张图带参数落库 —— 深拷贝一份、补齐 inputs 对象、__ui 原样保留。
 *
 * 为什么默认不再剥参数：剥成空壳的条目在 comfy_run(library_id) 上根本跑不起来
 * （连 width / height / 模型名都没有），而配方本来就绑在同一张图上 —— 条目带参数，
 * 配方只是在它之上预置值的下一级视图，不是唯一的参数容器。
 *
 * 形状归一与 stripWorkflowParams 严格一致（缺 inputs 补 {}、非对象节点跳过、非对象输入退化成空图）：
 * 同一张图走两条分支必须同形，否则按签名比对的下游会对不上。
 */
export function workflowForLibrary(workflow: unknown, options?: {stripParams?: boolean}): Record<string, any> {
  if (options && options.stripParams) return stripWorkflowParams(workflow);
  const out: Record<string, any> = {};
  if (workflow === null || typeof workflow !== 'object' || Array.isArray(workflow)) return out;
  for (const [id, node] of Object.entries(workflow as Record<string, any>)) {
    if (node === null || typeof node !== 'object') continue;
    // 深拷贝：条目的参数不能还引用画布状态，否则画布上一改，已存条目跟着变。
    const copy: Record<string, any> = cloneJson(node);
    copy.inputs = cloneJson(node.inputs !== null && typeof node.inputs === 'object' ? node.inputs : {});
    out[id] = copy;
  }
  return out;
}

export function isEmptyGraph(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return true;
  return Object.keys(value as Record<string, unknown>).length === 0;
}

export function normalize(raw: any, nodes: Record<string, any>): Workflow {
  if (!raw || typeof raw !== 'object') throw new Error('不是合法的工作流 JSON');
  const isApi = Object.values(raw).some((value: any) => value && typeof value === 'object' && typeof value.class_type === 'string');
  let workflow: Workflow;
  if (isApi) {
    workflow = {};
    for (const [id, node] of Object.entries(raw) as Array<[string, any]>) {
      if (!node || typeof node !== 'object' || typeof node.class_type !== 'string') continue;
      workflow[id] = {class_type: node.class_type, inputs: {...(node.inputs || {})}, ...(node.__ui ? {__ui: node.__ui} : {})};
    }
    for (const node of Object.values(workflow)) {
      const def = nodes[node.class_type];
      for (const [name, value] of Object.entries(node.inputs as Record<string, any>)) {
        if (typeof value !== 'string') continue;
        const ref = /^(\d+)(?::(\d+))?$/.exec(value.trim());
        if (!ref || !workflow[ref[1]]) continue;
        const spec = def ? (def.input.required?.[name] || def.input.optional?.[name]) : null;
        if (spec && isWidget(spec)) continue;
        if (!spec && ref[2] === undefined) continue;
        (node.inputs as Record<string, any>)[name] = [ref[1], Number(ref[2] || 0)];
      }
    }
  } else if (Array.isArray(raw.nodes)) {
    const table = new Map<any, { origin: string; slot: number }>();
    for (const link of raw.links || []) {
      if (Array.isArray(link)) table.set(link[0], {origin: String(link[1]), slot: Number(link[2] || 0)});
    }
    workflow = {};
    for (const node of raw.nodes) {
      if (!node || node.mode === 4 || node.mode === 2) continue;
      const def = nodes[node.type];
      const inputs: Record<string, any> = {};
      if (def) {
        const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
        let index = 0;
        const rows = [...Object.entries(def.input.required || {}), ...Object.entries(def.input.optional || {})];
        for (const [name, spec] of rows) {
          if (!isWidget(spec as any)) continue;
          if (index < values.length) inputs[name] = values[index];
          index += 1;
          // seed 类控件在 UI 格式里还跟一个 fixed/randomize 值，跳过它，否则后面全部错位。
          if (spec && (spec as any).controlAfterGenerate) {
            const next = values[index];
            if (typeof next === 'string' && /^(fixed|increment|decrement|randomize)$/i.test(next)) index += 1;
          }
        }
      }
      for (const port of node.inputs || []) {
        if (port.link === undefined || port.link === null) continue;
        const link = table.get(port.link);
        if (link) inputs[port.name] = [link.origin, link.slot];
      }
      workflow[String(node.id)] = {
        class_type: node.type,
        inputs,
        __ui: {
          ...(Array.isArray(node.pos) ? {x: node.pos[0], y: node.pos[1]} : {}),
          ...(Array.isArray(node.size) ? {w: node.size[0]} : {}),
          ...(node.title && node.title !== node.type ? {title: node.title} : {}),
        },
      };
    }
  } else {
    throw new Error('无法识别的格式：既不是 API 格式也不是 UI 格式');
  }
  return layout(workflow);
}


/**
 * 把任意来源的 workflow 收成「能载入画布的图」，载不进就返回 null。
 * normalize 的抛错不属于调用方能处理的失败（它是数据形状问题），
 * 让它冒到 click handler 只会得到一条控制台异常；这里统一兜住，
 * 由调用方走既有的「这条记录没有可用的节点图」提示分支。
 */
export function normalizeGraphSafe(raw: unknown, nodes: Record<string, any>): Workflow | null {
  if (isEmptyGraph(raw)) return null;
  try {
    const wf = normalize(raw, nodes);
    return Object.keys(wf).length === 0 ? null : wf;
  } catch {
    return null;
  }
}
