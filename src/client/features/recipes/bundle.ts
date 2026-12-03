/**
 * 参数束的派生层（纯函数）。不 import React、不碰磁盘、不发请求 —— node --test 直接装载。
 *
 * 为什么要有这一层：旧模型里「配方」自带 ui.fields，表单是束文件的一部分；新模型把 bind
 * 下沉到工作流（{参数名: "节点id.输入名"}），ui 变成「响应带就用、不带就从 bind + params 现推」。
 * 这里四个派生点是这件事的全部逻辑：
 *   1) 显示名 / pin 文案（列表与创作台共用同一口径，别在两处各写一遍 if）；
 *   2) 列表查询串（kind + name 模糊查，名字要 encodeURIComponent —— 束名里有空格和中文）；
 *   3) 表单字段（ui 优先，其次 bind + params；params 里有而 bind 里没有的键也要列出来，
 *      否则 prompt / seed 这类白名单参数在界面上根本改不了）；
 *   4) 画布 → 束的参数取值（按 bind 从节点 inputs 里读标量，连线值必须跳过）。
 */
import type { RecipeBind } from '../../shared/api.ts';

/** 名称搜索的防抖：每敲一个字就打一次 /recipes 会把列表打成闪烁。 */
export const RECIPE_SEARCH_DEBOUNCE_MS = 250;

/** 列表项 / 全量记录都能用：label 优先（用户可见名），其次 name，最后 id。 */
export function recipeDisplayName(item: any): string {
  if (item === null || item === undefined || typeof item !== 'object') return '';
  for (const key of ['label', 'name']) {
    const value = item[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return typeof item.id === 'string' ? item.id : '';
}

/** 束的 bind：非对象一律当空映射（旧数据没有这个字段）。 */
export function recipeBindOf(item: any): RecipeBind {
  const raw = item !== null && item !== undefined && typeof item === 'object' ? item.bind : undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: RecipeBind = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value !== '') out[key] = value;
  }
  return out;
}

/** 束的参数值：非对象一律当空（params 允许为空 —— 全用工作流默认值）。 */
export function recipeParamsOf(item: any): Record<string, any> {
  const raw = item !== null && item !== undefined && typeof item === 'object' ? item.params : undefined;
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : {};
}

/** bind 的键数：保存回执里要显示「bind 几项」，让人知道这套参数落在几个节点输入上。 */
export function recipeBindCount(item: any): number {
  return Object.keys(recipeBindOf(item)).length;
}

export function recipeIsPinned(item: any): boolean {
  return Boolean(item !== null && item !== undefined && typeof item === 'object' && item.pinned === true);
}

/**
 * pin 徽标文案。pinned=false 必须显式写「未固定」：不说的话用户不知道
 * 「30 天没跑就被归档到 _trash」这件事，只会觉得束自己消失了。
 */
export function recipePinText(item: any): string {
  return recipeIsPinned(item) ? '已固定' : '未固定';
}

/** pin 徽标的 title：把后果说清楚（固定 = 永不归档；未固定 = 30 天无 run 归档）。 */
export function recipePinHint(item: any): string {
  return recipeIsPinned(item)
    ? '已固定：30 天没有生成也不会被归档'
    : '未固定：30 天没有生成会被归档到 _trash（产物不删）';
}

/**
 * GET recipes 的路径。空值不写进 query（服务端按「没这个参数」处理），
 * name 走 encodeURIComponent：束名里常有空格、中文、斜杠。
 */
export function recipesPath(kind?: any, name?: any): string {
  const parts: string[] = [];
  const wanted = typeof kind === 'string' ? kind.trim() : '';
  if (wanted !== '' && wanted !== 'all') parts.push('kind=' + encodeURIComponent(wanted));
  const needle = typeof name === 'string' ? name.trim() : '';
  if (needle !== '') parts.push('name=' + encodeURIComponent(needle));
  return parts.length === 0 ? 'recipes' : 'recipes?' + parts.join('&');
}

/** 回执 → 列表项数组。字段名不对（旧宿主 / 报错体）时给空数组，绝不让 undefined.map 炸掉面板。 */
export function recipeItemsOf(data: any): any[] {
  if (data === null || data === undefined || typeof data !== 'object') return [];
  return Array.isArray(data.items) ? data.items : [];
}

/** 回执 → total：缺就退回 items.length（排序/计数跟着列表走，不要显示 NaN）。 */
export function recipeTotalOf(data: any): number {
  if (data !== null && data !== undefined && typeof data === 'object') {
    const total = Number(data.total);
    if (Number.isFinite(total) && total >= 0) return total;
  }
  return recipeItemsOf(data).length;
}

/* ------------------------------------------------------------------ */
/* 表单字段：ui 优先，其次 bind + params                                */
/* ------------------------------------------------------------------ */

/** 名字看起来是整数参数（宽度/步数/帧数这类）。 */
const INT_KEY = /(?:^|_)(?:width|height|steps|batch|frames|length|fps|count|limit|offset|max|min)(?:$|_)/i;
/** 名字看起来是浮点参数（cfg / denoise / 强度 / 缩放 / 时长秒数）。 */
const FLOAT_KEY = /(?:^|_)(?:cfg|denoise|strength|scale|weight|shift|guidance|temperature|ratio|epsilon|seconds|duration)(?:$|_)/i;
/** 名字看起来是多行文本。 */
const TEXTAREA_KEY = /prompt|negative|text|caption|description/i;

function isScalar(value: any): boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** 值看着就是 LoRA 行（[{sha|name, scale}]）：束里 loras 是数组，控件要的是行。 */
function looksLikeLoras(value: any): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every((row: any) => row !== null && typeof row === 'object'
    && (typeof row.sha === 'string' || typeof row.name === 'string'));
}

/**
 * 一个参数 → 一个表单字段。
 *
 * 类型判定分两步：**值在就先看值**（最可信），值缺缺（bind 里有、params 里没有）才按名字猜。
 * 猜错也不会丢参数 —— CreatorControl 只是换成文本控件，提交值不变。
 */
export function paramFieldOf(key: string, value: any, bind?: any): any {
  const target = bind !== null && typeof bind === 'object' && typeof bind[key] === 'string' ? bind[key] : '';
  const name = String(key);
  const field: any = { key: name, label: name };
  if (target !== '') field.bind = target;

  if (name === 'loras' || looksLikeLoras(value)) {
    field.type = 'loras';
    field.max = 8;
    return field;
  }
  if (name === 'source_sha' || name === 'source_shas' || name === 'images') {
    field.type = 'images';
    field.max = 8;
    return field;
  }
  if (typeof value === 'boolean') { field.type = 'bool'; field.default = value; return field; }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // 值是整数但名字明显是浮点参数（denoise=1 这种）时仍按 float：控件步长才对。
    field.type = /seed/i.test(name) ? 'seed'
      : (Number.isInteger(value) && !FLOAT_KEY.test(name) ? 'int' : 'float');
    field.default = value;
    return field;
  }
  if (typeof value === 'string') {
    // 字符串数字（"1080"）也按名字给出数值控件：控件会 normalizeFieldValue 成数字再提交。
    field.type = TEXTAREA_KEY.test(name) ? 'textarea' : hintTypeOfName(name);
    field.default = value;
    if (field.type === 'textarea') field.rows = 4;
    return field;
  }
  if (value !== null && typeof value === 'object') {
    // 结构化参数（regions_data / extra 这类）：原样交给树编辑器，别退化成 [object Object]。
    field.type = 'json';
    field.rootKind = Array.isArray(value) ? 'array' : 'object';
    field.default = value;
    return field;
  }
  // 值缺：按名字猜（bind 有键、params 没有值 = 用工作流默认值）。
  field.type = hintTypeOfName(name);
  if (field.type === 'textarea') field.rows = 4;
  return field;
}

/** 只按名字猜类型（值缺失时的退路）。 */
function hintTypeOfName(name: string): string {
  if (/seed/i.test(name)) return 'seed';
  if (FLOAT_KEY.test(name)) return 'float';
  if (INT_KEY.test(name)) return 'int';
  if (TEXTAREA_KEY.test(name)) return 'textarea';
  return 'text';
}

/**
 * bind + params → 表单字段列表。
 *
 * 顺序：先 bind 的键（结构性参数，服务端排序时也是它们进键），再补 params 里 bind 没有的键
 * ——prompt / seed / 参考图这类「不进键」的白名单参数通常不在 bind 里，漏掉就等于改不了。
 */
export function fieldsFromBind(bind: any, params: any): any[] {
  const map = recipeBindOf({ bind });
  const values = params !== null && typeof params === 'object' && !Array.isArray(params)
    ? params as Record<string, any> : {};
  const fields: any[] = [];
  const seen = new Set<string>();
  for (const key of Object.keys(map)) {
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push(paramFieldOf(key, Object.hasOwn(values, key) ? values[key] : undefined, map));
  }
  for (const key of Object.keys(values)) {
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push(paramFieldOf(key, values[key], map));
  }
  return fields;
}

/**
 * 一份束的表单字段：响应带 ui 且 ui.fields 非空就**优先用 ui**（工作流可能带 uiOverride：
 * 显式改过的表单顺序 / 标签 / 选项，派生结果不该覆盖它）；没有 ui 才从 bind + params 推。
 */
export function bundleFields(item: any): any[] {
  if (item === null || item === undefined || typeof item !== 'object') return [];
  const ui = item.ui;
  if (ui !== null && typeof ui === 'object' && Array.isArray(ui.fields) && ui.fields.length > 0) {
    return ui.fields;
  }
  return fieldsFromBind(recipeBindOf(item), recipeParamsOf(item));
}

/* ------------------------------------------------------------------ */
/* 画布 → 参数 / 参数 → 画布                                            */
/* ------------------------------------------------------------------ */

/** "12.width" → {nodeId:'12', input:'width'}；不合法返回 null（bind 是用户可改的字符串）。 */
export function splitBindTarget(target: any): { nodeId: string; input: string } | null {
  if (typeof target !== 'string') return null;
  const at = target.indexOf('.');
  if (at <= 0 || at === target.length - 1) return null;
  return { nodeId: target.slice(0, at), input: target.slice(at + 1) };
}

/**
 * 按 bind 从工作流里取值：只读标量（字符串/数字/布尔）。
 * 数组是连线引用（["6",0]）或结构化参数，硬塞回节点会把图写坏，所以一律跳过。
 */
export function paramsFromBind(workflow: any, bind: any): Record<string, any> {
  const map = recipeBindOf({ bind });
  const graph = workflow !== null && typeof workflow === 'object' ? workflow : {};
  const out: Record<string, any> = {};
  for (const [key, target] of Object.entries(map)) {
    const ref = splitBindTarget(target);
    if (ref === null) continue;
    const node = (graph as any)[ref.nodeId];
    if (node === null || typeof node !== 'object') continue;
    const inputs = (node as any).inputs;
    if (inputs === null || typeof inputs !== 'object' || !Object.hasOwn(inputs, ref.input)) continue;
    const value = inputs[ref.input];
    if (!isScalar(value)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * 从节点图推导 bind（服务端「自动推导」的客户端同一口径）：
 * 遍历每个节点的 inputs，值是连线引用（数组）的跳过，其余就是 widget 参数，
 * 参数名直接用 "节点id.输入名"（没有节点 schema 时推不出更漂亮的名字）。
 */
export function deriveBind(workflow: any): RecipeBind {
  const graph = workflow !== null && typeof workflow === 'object' ? workflow : {};
  const bind: RecipeBind = {};
  for (const nodeId of Object.keys(graph as any)) {
    const node = (graph as any)[nodeId];
    if (node === null || typeof node !== 'object') continue;
    const inputs = (node as any).inputs;
    if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) continue;
    for (const name of Object.keys(inputs)) {
      const value = inputs[name];
      // __ui / 连线引用 / 嵌套结构都不是可预置的单值参数。
      if (name.startsWith('__')) continue;
      if (!isScalar(value)) continue;
      const target = nodeId + '.' + name;
      bind[target] = target;
    }
  }
  return bind;
}

/**
 * 该用哪份 bind 保存：调用方有映射且形态合法就用它（保住「width」这种可读参数名），
 * 否则从图推导。只认非空字符串目标 —— 半截 bind 比推导结果更糟（参数会静默丢失）。
 */
export function resolveBind(workflow: any, preferred?: any): RecipeBind {
  const given = recipeBindOf({ bind: preferred });
  const keys = Object.keys(given);
  if (keys.length > 0 && keys.every((key) => given[key] !== '')) return { ...given };
  return deriveBind(workflow);
}

/* ------------------------------------------------------------------ */
/* 保存回执 → 用户看的那句话                                             */
/* ------------------------------------------------------------------ */

/**
 * POST recipe/save 的回执 → 一句话。
 *
 * 为什么要专门做这个映射：撞键复用是**正常的成功路径**，但它必须说清「复用的是哪一条」，
 * 否则用户以为自己新建了束、回头改名改到别人头上。同时带上 workflowId 与 bind 键数 ——
 * 这两个数是「挂在哪张图上、影响几个节点输入」的唯一线索。
 *
 * requestedName 是用户这次输入的名字：撞键复用时服务端保留既有名字，新名字进 aliases，
 * 这种情况要明说「你的名字已记为别名」，否则用户会以为自己的名字被吞了。
 */
export function saveNotice(result: any, bind?: any, requestedName?: any): string {
  const name = recipeDisplayName(result) || '（未命名）';
  const matched = Boolean(result !== null && result !== undefined && typeof result === 'object' && result.matched === true);
  const head = matched
    ? '该参数组合已存在参数束「' + name + '」，已复用'
    : '已新建参数束「' + name + '」';
  const extras: string[] = [];
  const workflowId = result !== null && result !== undefined && typeof result === 'object' ? result.workflowId : '';
  if (typeof workflowId === 'string' && workflowId !== '') {
    extras.push('工作流 ' + (workflowId.length > 12 ? workflowId.slice(0, 12) + '…' : workflowId));
  }
  if (result !== null && result !== undefined && typeof result === 'object' && result.workflowCreated === true) {
    extras.push('新建了工作流');
  }
  const count = recipeBindCount({ bind });
  if (count > 0) extras.push('bind ' + count + ' 项');
  const asked = typeof requestedName === 'string' ? requestedName.trim() : '';
  const tail = matched && asked !== '' && asked !== name
    ? '；你给的名字「' + asked + '」已记为该束的别名，按名字搜索能命中'
    : '';
  return head + (extras.length === 0 ? '' : '（' + extras.join(' · ') + '）') + tail;
}
