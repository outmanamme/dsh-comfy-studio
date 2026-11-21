/**
 * JSON 树工具：值分类、可序列化校验、节点计数/深度、解析与摘要。
 *
 * 纯函数，不碰磁盘/网络/DOM。三处共用同一套 kind 语义：
 *   - recipe-ui.js 的 json 字段校验（validateAgainstUi → checkJsonValue）
 *   - client.js 的 JsonTree 级联编辑器（jsonKind / describeJsonValue / parseJsonText）
 *   - scripts/json-tree-check.mjs 的回归
 *
 * 为什么单独一层：树编辑器最怕「编辑时是对象、提交时变字符串」。把 kind 判定
 * 与校验放在纯函数里，UI 与 schema 两边说的必须是同一件事，脚本能在没有浏览器、
 * 没有 ComfyUI 的情况下把它钉住。
 */

/** 六种 JSON 值类别（判不出来时另返回 undefined / function 等非法名）。 */
export const JSON_KINDS = ['object', 'array', 'string', 'number', 'boolean', 'null'];

/** 用户可以切换的类别（null / undefined 之外的落点）。 */
export const EDITABLE_KINDS = ['object', 'array', 'string', 'number', 'boolean', 'null'];

/**
 * 值的类别。与 JSON.stringify 的口径一致：
 * undefined / function / symbol / bigint 都不是合法 JSON，这里原样报出来，
 * 好让校验给出「第几个键是什么问题」而不是一句 "not serializable"。
 */
export function jsonKind(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'object') return 'object';
  if (type === 'string' || type === 'number' || type === 'boolean') return type;
  if (type === 'undefined') return 'undefined';
  if (type === 'function') return 'function';
  if (type === 'symbol') return 'symbol';
  if (type === 'bigint') return 'bigint';
  return 'unknown';
}

/** 这个 kind 能不能进 JSON。 */
export function isJsonKind(kind) {
  return JSON_KINDS.includes(kind);
}

/** kind 的中文名：类型下拉框与校验文案都念同一套词。 */
const KIND_LABELS = {
  object: '对象', array: '数组', string: '文本', number: '数字', boolean: '布尔', null: 'null',
  undefined: '未定义', function: '函数', symbol: '符号', bigint: '大整数', unknown: '未知',
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] ?? String(kind);
}

/** 这个 kind 能不能再往下挂子节点。 */
export function isContainerKind(kind) {
  return kind === 'object' || kind === 'array';
}

/** 切换类别时的初始值：切到 array 就是空数组，切到 number 就是 0，依次类推。 */
export function emptyValueOf(kind) {
  switch (kind) {
    case 'object': return {};
    case 'array': return [];
    case 'string': return '';
    case 'number': return 0;
    case 'boolean': return false;
    case 'null': return null;
    default: return undefined;
  }
}

/**
 * 把输入框里的文本转成目标类别的值。
 * 返回 { value } 或 { error }（中文，直接能显示在字段旁边）。
 * 数值走 Number 而不是 parseFloat：'abc' 必须报错，不能被悄悄截成 NaN。
 */
export function coerceJsonValue(kind, raw) {
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  switch (kind) {
    case 'string':
      return { value: text };
    case 'number': {
      if (text.trim() === '') return { error: '数字不能为空' };
      const parsed = Number(text);
      if (!Number.isFinite(parsed)) return { error: '「' + text + '」不是合法数字' };
      return { value: parsed };
    }
    case 'boolean': {
      const lowered = text.trim().toLowerCase();
      if (lowered === 'true' || lowered === '1') return { value: true };
      if (lowered === 'false' || lowered === '0' || lowered === '') return { value: false };
      return { error: '布尔只能是 true / false' };
    }
    case 'null':
      return { value: null };
    case 'object':
      return { value: {} };
    case 'array':
      return { value: [] };
    default:
      return { error: '不认识的类型「' + String(kind) + '」' };
  }
}

/** 容器里下一个不冲突的键名：key、key2、key3……（对象加子节点时用）。 */
export function uniqueKey(container, base) {
  const prefix = typeof base === 'string' && base.trim() !== '' ? base.trim() : 'key';
  if (jsonKind(container) !== 'object') return prefix;
  if (!Object.hasOwn(container, prefix)) return prefix;
  let index = 2;
  while (Object.hasOwn(container, prefix + index)) index += 1;
  return prefix + index;
}

/** 节点总数（含自身）。用于「这个对象有点大」的提示与测试断言。 */
export function countJsonNodes(value, seen) {
  const stack = seen instanceof Set ? seen : new Set();
  const kind = jsonKind(value);
  if (kind === 'object' || kind === 'array') {
    // 循环引用按访问栈断开：这个节点只算 1 个，不再往下钻。
    if (stack.has(value)) return 1;
    stack.add(value);
    let total = 1;
    if (kind === 'object') for (const key of Object.keys(value)) total += countJsonNodes(value[key], stack);
    else for (const item of value) total += countJsonNodes(item, stack);
    stack.delete(value);
    return total;
  }
  return 1;
}

/** 最大嵌套深度（标量 = 1，{a:1} = 2）。循环引用按访问栈切断，不会爆栈。 */
export function jsonDepth(value, seen) {
  const stack = seen instanceof Set ? seen : new Set();
  const kind = jsonKind(value);
  if (!isContainerKind(kind)) return 1;
  if (stack.has(value)) return 1;
  stack.add(value);
  let deepest = 0;
  const children = kind === 'array' ? value : Object.keys(value).map((key) => value[key]);
  for (const child of children) deepest = Math.max(deepest, jsonDepth(child, stack));
  stack.delete(value);
  return deepest + 1;
}

/** 定位 JSON.parse 的报错位置：只认 message 里的 position N，取不到就不标行号。 */
export function parseErrorDetail(text, error) {
  const raw = String(error && error.message ? error.message : error);
  // V8 两代措辞都给过位置：旧版 "... at position 12"，新版 "... (line 3 column 10)"。
  // Node 24 起还有第三种完全不报位置的（Unexpected token ',' ... is not valid JSON），
  // 那种就只回消息本身，别硬编一个假行号。
  const message = '不是合法的 JSON：' + (raw.length > 220 ? raw.slice(0, 220) + '…' : raw);
  const lineColumn = /\(line\s+(\d+)\s+column\s+(\d+)\)/i.exec(raw);
  if (lineColumn) return { message, line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
  const match = /position\s+(\d+)/i.exec(raw);
  if (!match) return { message };
  const position = Math.min(Number(match[1]), text.length);
  const before = text.slice(0, position);
  const line = before.split('\n').length;
  const column = position - before.lastIndexOf('\n');
  return { message: '不是合法的 JSON：第 ' + line + ' 行第 ' + column + ' 列附近，' + (raw.length > 220 ? raw.slice(0, 220) + '…' : raw), line, column };
}

/**
 * 文本 → 值。原始视图切回树视图、以及粘贴一段 JSON 时用。
 * 空文本单独报「内容是空的」，不和语法错误混在一起。
 */
export function parseJsonText(text) {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  if (raw.trim() === '') return { ok: false, error: '内容是空的' };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    const detail = parseErrorDetail(raw, error);
    return { ok: false, error: detail.message, line: detail.line, column: detail.column };
  }
}

/** 树 → 文本：2 空格缩进，非法值降级，避免编辑器在坏数据上直接抛。 */
export function stringifyJson(value) {
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/** 一行摘要：折叠行与节点卡片里的紧凑显示都靠它。 */
export function describeJsonValue(value) {
  const kind = jsonKind(value);
  if (kind === 'object') {
    const size = Object.keys(value).length;
    return size === 0 ? '空对象' : '{ ' + size + ' 键 }';
  }
  if (kind === 'array') return value.length === 0 ? '空数组' : '[ ' + value.length + ' 项 ]';
  if (kind === 'string') {
    const text = value.replace(/\s+/g, ' ');
    return '"' + (text.length > 24 ? text.slice(0, 24) + '…' : text) + '"';
  }
  if (kind === 'null') return 'null';
  if (kind === 'number') return Number.isFinite(value) ? String(value) : '非数字（' + String(value) + '）';
  if (kind === 'boolean') return value ? 'true' : 'false';
  return '非法值（' + kind + '）';
}

/**
 * 校验一个值能不能当 json 字段的值。返回 { ok, errors }，errors 是中文短句，
 * 由调用方拼上字段名。检查项：
 *   1. 根类别是否符合 rootKind（'any' 不限制）
 *   2. 整棵树里不能有 undefined / function / symbol / bigint / NaN / Infinity
 *   3. 不能有循环引用
 *   4. 嵌套深度不超过 maxDepth（给了才查）
 */
export function checkJsonValue(value, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const errors = [];
  const kind = jsonKind(value);

  if (opts.rootKind === 'object' || opts.rootKind === 'array') {
    if (kind !== opts.rootKind) {
      errors.push('需要是' + (opts.rootKind === 'object' ? '对象' : '数组') + '，收到 ' + kindLabel(kind));
      return { ok: false, errors };
    }
  } else if (!isJsonKind(kind)) {
    errors.push('不是合法的 JSON 值，收到 ' + kindLabel(kind));
    return { ok: false, errors };
  }

  const walk = (node, path, stack) => {
    const nodeKind = jsonKind(node);
    if (!isJsonKind(nodeKind)) {
      errors.push((path || '根') + ' 是' + kindLabel(nodeKind) + '，不能写进 JSON');
      return;
    }
    if (nodeKind === 'number' && !Number.isFinite(node)) {
      errors.push((path || '根') + ' 不是有限数字（NaN / Infinity 存不进 JSON）');
      return;
    }
    if (!isContainerKind(nodeKind)) return;
    if (stack.has(node)) {
      errors.push((path || '根') + ' 存在循环引用');
      return;
    }
    stack.add(node);
    if (nodeKind === 'object') {
      for (const key of Object.keys(node)) walk(node[key], path === '' ? key : path + '.' + key, stack);
    } else {
      node.forEach((item, index) => walk(item, path + '[' + index + ']', stack));
    }
    stack.delete(node);
  };
  walk(value, '', new Set());

  if (errors.length === 0 && Number.isFinite(opts.maxDepth)) {
    const depth = jsonDepth(value);
    if (depth > opts.maxDepth) errors.push('嵌套深度 ' + depth + ' 层，超过上限 ' + opts.maxDepth + ' 层');
  }

  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
}
