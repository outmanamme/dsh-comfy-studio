/**
 * 级联 JSON 编辑器的模型层（client.js 1135-1376）。
 *
 * 语义必须与服务端权威实现 json-tree.js 对齐（recipe-ui.js 用 checkJsonValue 校验字段）：
 * scripts/json-tree-check.mjs 钉服务端那份，scripts/client-smoke.mjs / json-tree-ui-check.mjs
 * 钉这份渲染出来的树。所以这里的判定函数一律照抄，不做「顺手优化」。
 *
 * 边界口径（B1 的对照测试逐条钉住）：
 *   - 空串 / 纯空白：parseJsonText 返回 {ok:false,error:'内容是空的'}，不是抛；
 *   - 非法 JSON：带上行列（只认 message 里的 position / line+column），message 截到 220 字；
 *   - 循环引用：countJsonNodes / jsonDepth 按访问栈切断（回到 1），cloneJson 不设防（旧行为）；
 *   - 稀疏数组：jsonWithChild/jsonWithoutChild 用下标语义，空槽保留为 undefined。
 */

export const JSON_KIND_LABELS: Record<string, string> = {
  object: '对象', array: '数组', string: '文本', number: '数字', boolean: '布尔', null: 'null',
  undefined: '未定义', function: '函数', symbol: '符号', bigint: '大整数', unknown: '未知',
};

export function kindLabel(kind: any): string {
  return JSON_KIND_LABELS[kind] || String(kind);
}

/** 值的 JSON 类别：与 JSON.stringify 的口径一致（非法类型原样报出来）。 */
export function jsonKind(value: any): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'object' || type === 'string' || type === 'number' || type === 'boolean') return type;
  if (type === 'undefined' || type === 'function' || type === 'symbol' || type === 'bigint') return type;
  return 'unknown';
}

/** 切类别时的空值。 */
export function emptyValueOf(kind: any): any {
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

export function stringifyJson(value: any): string {
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/** 文本 → 值：空文本单独报，语法错误带上行列（只认 message 里的 position）。 */
export function parseJsonText(text: any): { ok: boolean; value?: any; error?: string } {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  if (raw.trim() === '') return {ok: false, error: '内容是空的'};
  try {
    return {ok: true, value: JSON.parse(raw)};
  } catch (error: any) {
    const message = String(error && error.message ? error.message : error);
    const shortened = message.length > 220 ? message.slice(0, 220) + '…' : message;
    const lineColumn = /\(line\s+(\d+)\s+column\s+(\d+)\)/i.exec(message);
    if (lineColumn) {
      return {ok: false, error: '不是合法的 JSON：第 ' + lineColumn[1] + ' 行第 ' + lineColumn[2] + ' 列附近，' + shortened};
    }
    const match = /position\s+(\d+)/i.exec(message);
    if (!match) return {ok: false, error: '不是合法的 JSON：' + shortened};
    const position = Math.min(Number(match[1]), raw.length);
    const before = raw.slice(0, position);
    return {
      ok: false,
      error: '不是合法的 JSON：第 ' + before.split('\n').length + ' 行第 '
        + (position - before.lastIndexOf('\n')) + ' 列附近，' + shortened,
    };
  }
}

/** 节点总数（含自身）。 */
export function countJsonNodes(value: any, seen?: Set<any>): number {
  const stack = seen instanceof Set ? seen : new Set();
  const kind = jsonKind(value);
  if (kind === 'object' || kind === 'array') {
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

/** 最大嵌套深度（标量 1，{a:1} 2）；按访问栈切断循环引用。 */
export function jsonDepth(value: any, seen?: Set<any>): number {
  const stack = seen instanceof Set ? seen : new Set();
  const kind = jsonKind(value);
  if (kind !== 'object' && kind !== 'array') return 1;
  if (stack.has(value)) return 1;
  stack.add(value);
  let deepest = 0;
  const children = kind === 'array' ? value : Object.keys(value).map((key) => value[key]);
  for (const child of children) deepest = Math.max(deepest, jsonDepth(child, stack));
  stack.delete(value);
  return deepest + 1;
}

/**
 * 连线值长这样：[节点id, 槽位]。它是引用不是数据 —— 绝不能当数组去编辑，
 * 否则一次「删掉第 0 项」就把连线打断成普通常量。
 */
export function isLinkRef(value: any): boolean {
  return Array.isArray(value) && value.length === 2
    && (typeof value[0] === 'string' || typeof value[0] === 'number')
    && Number.isFinite(Number(value[1]));
}

/** 树上路径：根是空串，子节点是 key（数组用下标）。只做折叠状态与 React key。 */
export function jsonPathKey(parentPath: string, key: any): string {
  return parentPath === '' ? String(key) : parentPath + '\u203a' + String(key);
}

/** 容器换一个子节点的值（不可变）：数组按下标、对象按键。 */
export function jsonWithChild(container: any, key: any, next: any): any {
  if (Array.isArray(container)) {
    const copy = container.slice();
    copy[Number(key)] = next;
    return copy;
  }
  return Object.assign({}, container, {[key]: next});
}

/** 删子节点：父节点一删，子树跟着没了 —— 数据上就是这一句。 */
export function jsonWithoutChild(container: any, key: any): any {
  if (Array.isArray(container)) return container.filter((_: any, index: number) => index !== Number(key));
  const copy = Object.assign({}, container);
  delete copy[key];
  return copy;
}

/** 对象里下一个不冲突的键名：key、key2、key3…… */
export function jsonUniqueKey(container: any, base: any): string {
  const prefix = base || 'key';
  if (Object.hasOwn(container, prefix) === false) return prefix;
  let index = 2;
  while (Object.hasOwn(container, prefix + index)) index += 1;
  return prefix + index;
}

/** 深拷贝一份 JSON 值：数组加子节点时每个新元素都要独立，不能共享同一个模板引用。 */
export function cloneJson(value: any): any {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJson);
  const out: Record<string, any> = {};
  for (const key of Object.keys(value)) out[key] = cloneJson(value[key]);
  return out;
}

/**
 * 加子节点：对象给一个不冲突的 key，数组追加一项。
 * itemSeed 是白名单给的「数组元素模板」（如 regions 的那条 rect 区域），没给就追加空文本 ——
 * 树本身不认识业务结构，模板由调用方决定。返回 {container, key}。
 */
export function jsonAppendChild(container: any, itemSeed?: any): { container: any; key: string } {
  if (Array.isArray(container)) {
    const item = itemSeed === undefined ? '' : cloneJson(itemSeed);
    return {container: container.concat([item]), key: String(container.length)};
  }
  const key = jsonUniqueKey(container, 'key');
  return {container: Object.assign({}, container, {[key]: ''}), key};
}

/** 重命名键：重名或空名直接拒，不偷偷覆盖旁边的键。 */
export function jsonRenameChild(container: any, from: any, to: any): { container: any; error: string } {
  const next = String(to == null ? '' : to).trim();
  if (next === '') return {container, error: '键名不能为空'};
  if (next === from) return {container, error: ''};
  if (Object.hasOwn(container, next)) return {container, error: '已经有「' + next + '」了'};
  const out: Record<string, any> = {};
  for (const key of Object.keys(container)) {
    const value = key === from ? container[key] : container[key];
    out[key === from ? next : key] = value;
  }
  return {container: out, error: ''};
}

/** 上下移动（数组重排、对象保插入顺序）。delta 为 -1 / +1。 */
export function jsonMoveChild(container: any, key: any, delta: any): any {
  if (Array.isArray(container)) {
    const from = Number(key);
    const to = from + delta;
    if (to < 0 || to >= container.length) return container;
    const copy = container.slice();
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    return copy;
  }
  const keys = Object.keys(container);
  const from = keys.indexOf(key);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= keys.length) return container;
  const reordered = keys.slice();
  const [moved] = reordered.splice(from, 1);
  reordered.splice(to, 0, moved);
  const out: Record<string, any> = {};
  for (const name of reordered) out[name] = container[name];
  return out;
}

/** 切换类别时尽量保住现有值：能转的转，转不了的落空值。 */
export function jsonConvertKind(kind: any, value: any): any {
  const current = jsonKind(value);
  if (current === kind) return value;
  if (kind === 'string') {
    if (current === 'object' || current === 'array') return stringifyJson(value);
    return value === null || value === undefined ? '' : String(value);
  }
  if (kind === 'number') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  if (kind === 'boolean') return value === true || value === 'true' || Number(value) === 1;
  if (kind === 'null') return null;
  if (kind === 'object') {
    if (Array.isArray(value)) {
      const out: Record<string, any> = {};
      value.forEach((item: any, index: number) => { out[String(index)] = item; });
      return out;
    }
    return {};
  }
  if (kind === 'array') {
    if (current === 'object') return Object.keys(value).map((key) => value[key]);
    return value === undefined || value === null ? [] : [value];
  }
  return emptyValueOf(kind);
}

/** 整棵树上所有能折叠的容器路径：全部收起用。 */
export function jsonCollapsiblePaths(value: any, path: any, out?: any, guard?: any): string[] {
  const kind = jsonKind(value);
  const list = out || [];
  const depth = guard || 0;
  if (depth > 24) return list;
  if (kind === 'object') {
    if (path !== '') list.push(path);
    for (const name of Object.keys(value)) jsonCollapsiblePaths(value[name], jsonPathKey(path, name), list, depth + 1);
  } else if (kind === 'array') {
    if (path !== '') list.push(path);
    value.forEach((item: any, index: number) => jsonCollapsiblePaths(item, jsonPathKey(path, index), list, depth + 1));
  }
  return list;
}
