/**
 * 判定内核：结构签名 / 内容等价 / 本体判定。
 *
 * 只做纯计算，不碰磁盘、不发请求、不 import 本项目其他模块——
 * recipes.js → submit.js → comfy.js 已成链，这里反向 import 就会成环。
 * 需要签名的地方（recipes.js / index.js / studio-deletion.js）都从这里取。
 */
import { createHash } from 'node:crypto';

/** 把任意输入收窄成节点图对象；非对象一律当空图。 */
function asGraph(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** 是不是一个节点：有字符串 class_type。与 workflowSignature 的过滤口径一致。 */
function isNode(value) {
  return value !== null && typeof value === 'object' && typeof value.class_type === 'string';
}

/**
 * 纯编辑器字段：只影响显示、不影响执行。等价判定、内容串、距离一律忽略。
 * `__ui` 是画布坐标等呈现状态；`_meta`（常见 `_meta.title`）是节点显示名。
 * 少了这一条，同一张图换浏览器重存、或改个节点标题，就会被判成 variant 而永远不合并。
 */
const EDITOR_ONLY_KEYS = new Set(['__ui', '_meta']);

/** 节点输入对象；缺省/非对象当空。 */
function inputsOf(node) {
  const inputs = node !== null && typeof node === 'object' ? node.inputs : undefined;
  return inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {};
}

/** 图里所有节点 id（只看 isNode 的条目）。 */
function nodeIds(graph) {
  return Object.keys(graph).filter((id) => isNode(graph[id]));
}

/** 忽略 key 顺序的稳定值串：对象按键排序，数组保持顺序，undefined 归 null。 */
function stableValue(value) {
  if (Array.isArray(value)) return '[' + value.map(stableValue).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableValue(value[key])).join(',') + '}';
  }
  if (value === undefined) return 'null';
  return JSON.stringify(value);
}

/**
 * 工作流结构签名：只看「节点类型 + 连线拓扑」，不看参数值。
 * 改参数不改签名，所以同一张图派生出的多份配方会归到同一个 base 工作流下。
 *
 * @param {object} workflow
 * @returns {string} 12 位 sha1 前段；拓扑相同则恒等，参数改动不影响
 */
export function workflowSignature(workflow) {
  const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  const nodes = Object.entries(graph)
    .filter(([, node]) => node && typeof node === 'object' && typeof node.class_type === 'string');
  const classes = nodes.map(([, node]) => node.class_type).sort().join('|');
  const edges = [];
  for (const [id, node] of nodes) {
    for (const [key, value] of Object.entries(node.inputs || {})) {
      if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string') continue;
      const from = graph[value[0]];
      edges.push(node.class_type + '<' + key + '<' + (from && typeof from.class_type === 'string' ? from.class_type : '?'));
    }
  }
  return createHash('sha1').update(classes + '#' + edges.sort().join('|')).digest('hex').slice(0, 12);
}

/**
 * 等 promise，但不超过 timeoutMs；超时返回 null。定时器 unref：别把进程按着不放（复审 I2）。
 *
 * @param {Promise<any>} promise
 * @param {number} timeoutMs
 * @returns {Promise<any>} 原值，或超时时的 null（调用方必须把 null 当「没等到」处理）
 */
export function raceWithTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 是不是一条连线：`[源节点 id, 输出槽号]`，且源节点 id 真的在这张图里。
 * 少了「指向图内节点」这一条，`['某个数组参数', 0]` 这种两元数组会被误当连线，
 * 参数就被吃掉、等价判定随之判错。给了 graph 才做存在性校验；不给只看形状。
 *
 * 存在性一律以 `isNode`（class_type 是字符串）为准，不用 `typeof === 'object'`：
 * 图里带个空对象占位不算节点，认它当连线源会让参数判定漂移。
 *
 * @param {unknown} value
 * @param {object} [graph]
 * @returns {boolean}
 */
export function isLinkRef(value, graph) {
  if (!Array.isArray(value) || value.length !== 2) return false;
  if (typeof value[0] !== 'string' || typeof value[1] !== 'number') return false;
  if (graph === undefined || graph === null) return true;
  return isNode(asGraph(graph)[value[0]]);
}

/** 某个节点的参数键（去掉连线与纯编辑字段）。等价判定与计数共用这一口径。 */
function paramKeysOf(node, graph) {
  const inputs = inputsOf(node);
  return Object.keys(inputs)
    .filter((key) => !EDITOR_ONLY_KEYS.has(key) && !isLinkRef(inputs[key], graph));
}

/** 某个节点的连线键。 */
function linkKeysOf(node, graph) {
  const inputs = inputsOf(node);
  return Object.keys(inputs).filter((key) => !EDITOR_ONLY_KEYS.has(key) && isLinkRef(inputs[key], graph));
}

/**
 * 这张图的参数总数：后面拿它算配方的 slotParams，和等价判定同一个口径。
 *
 * @param {object} workflow
 * @returns {number} 非负整数
 */
export function countParams(workflow) {
  const graph = asGraph(workflow);
  let total = 0;
  for (const id of nodeIds(graph)) total += paramKeysOf(graph[id], graph).length;
  return total;
}

/**
 * 内容等价用的稳定串：只取「节点 class_type + 去编辑键后的 inputs」，按 node id 排序、
 * inputs 的 key 递归排序。同一张图换浏览器重存也不会变形。
 *
 * 内容键必须与 compareWorkflows 逐字同口径：只比 class_type 与 inputs。
 * 节点级其它字段（pos / order / widgets_values / `_meta` / `__ui`）纯属呈现或缓存，
 * 序列化进来就会出现「compare 判 equal、distance 0，两串却不等」的三方矛盾。
 * inputs 缺省与 `{}` 产生同一串。
 *
 * @param {object} workflow
 * @returns {string} 稳定串（可直接做内容摘要）
 */
export function canonicalWorkflow(workflow) {
  const graph = asGraph(workflow);
  const ordered = nodeIds(graph).slice().sort().map((id) => [id, canonicalNode(graph[id])]);
  return JSON.stringify(ordered);
}

function canonicalNode(node) {
  const inputs = inputsOf(node);
  const out = {};
  for (const key of Object.keys(inputs).sort()) {
    if (EDITOR_ONLY_KEYS.has(key)) continue;
    out[key] = canonicalValue(inputs[key]);
  }
  return { class_type: node.class_type, inputs: out };
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (EDITOR_ONLY_KEYS.has(key)) continue;
      out[key] = canonicalValue(value[key]);
    }
    return out;
  }
  return value === undefined ? null : value;
}

/**
 * 两张图的关系：
 * - `equal`：同一份内容（class_type、连线、参数键与参数值全同）
 * - `shape-copy`：同一张图的两份拷贝，一方是另一方的子集（典型是「只剩连线的空壳」），
 *   `richer` 指向参数更全的一侧：一方严格更全就是那一侧，完全一致则是 `same`
 * - `variant`：真实变体（同键不同值、节点集合不同、连线不同、互有对方没有的参数键），不合并不删除
 *
 * @param {object} a
 * @param {object} b
 * @returns {{kind: 'equal'|'shape-copy'|'variant', richer: 'a'|'b'|'same'}}
 *   只有 `shape-copy` 的方向有意义；`equal` / `variant` 一律回 `same`
 */
export function compareWorkflows(a, b) {
  const graphs = [asGraph(a), asGraph(b)];
  const idsA = nodeIds(graphs[0]);
  const idsB = nodeIds(graphs[1]);
  const setB = new Set(idsB);
  if (idsA.length !== idsB.length) return { kind: 'variant', richer: 'same' };
  for (const id of idsA) if (!setB.has(id)) return { kind: 'variant', richer: 'same' };

  let aSubsetOfB = true;
  let bSubsetOfA = true;
  for (const id of idsA) {
    const nodeA = graphs[0][id];
    const nodeB = graphs[1][id];
    if (nodeA.class_type !== nodeB.class_type) return { kind: 'variant', richer: 'same' };

    const inputsA = inputsOf(nodeA);
    const inputsB = inputsOf(nodeB);

    // 连线 key 集合不同就是两种拓扑；key 相同但连到的源节点/槽位不同，同样是两种图。
    // 连线值也要逐字比：workflowDistance 与 canonicalWorkflow 都把它算进内容，
    // 这里只看 key 集合会让同一对图得出「equal / 距离 1 / 两串不等」三种结论。
    const linksA = linkKeysOf(nodeA, graphs[0]);
    const linksB = linkKeysOf(nodeB, graphs[1]);
    if (linksA.length !== linksB.length) return { kind: 'variant', richer: 'same' };
    const linkSetB = new Set(linksB);
    for (const key of linksA) {
      if (!linkSetB.has(key)) return { kind: 'variant', richer: 'same' };
      if (stableValue(inputsA[key]) !== stableValue(inputsB[key])) return { kind: 'variant', richer: 'same' };
    }
    const paramsA = paramKeysOf(nodeA, graphs[0]);
    const paramsB = paramKeysOf(nodeB, graphs[1]);
    const paramSetB = new Set(paramsB);
    const paramSetA = new Set(paramsA);
    // 共有参数必须逐字相同；任一不同就是真实变体（同图不同预设的典型形态）。
    for (const key of paramsA) {
      if (!paramSetB.has(key)) { aSubsetOfB = false; continue; }
      if (stableValue(inputsA[key]) !== stableValue(inputsB[key])) return { kind: 'variant', richer: 'same' };
    }
    for (const key of paramsB) if (!paramSetA.has(key)) bSubsetOfA = false;
  }

  if (aSubsetOfB && bSubsetOfA) return { kind: 'equal', richer: 'same' };
  if (aSubsetOfB) return { kind: 'shape-copy', richer: 'b' };
  if (bSubsetOfA) return { kind: 'shape-copy', richer: 'a' };
  return { kind: 'variant', richer: 'same' };
}

/**
 * 两张图差多远（给「这张图该归到哪个本体」用）：
 * - 节点 class_type 不同计 5
 * - 参数值不同计 1，某个输入键只有一侧有计 1
 * - 整个节点只有一侧有计 `5 + 该侧该节点的输入键数`：缺一整节点比任何单参数差异都重，
 *   否则「少一个 KSampler」会和「改了一个 seed」同分，归属会把残缺图当成本体
 *
 * 与 compareWorkflows 共用 isLinkRef 与 EDITOR_ONLY_KEYS：同一份参数判定标准，
 * 否则归属计算会与等价判定打架。
 *
 * @param {object} a
 * @param {object} b
 * @returns {number} 非负整数，0 表示两份内容等价
 */
export function workflowDistance(a, b) {
  const graphs = [asGraph(a), asGraph(b)];
  const ids = new Set([...nodeIds(graphs[0]), ...nodeIds(graphs[1])]);
  let distance = 0;
  for (const id of ids) {
    const nodeA = graphs[0][id];
    const nodeB = graphs[1][id];
    const hasA = nodeA !== undefined;
    const hasB = nodeB !== undefined;
    if (!hasA || !hasB) {
      const node = hasA ? nodeA : nodeB;
      distance += 5 + Object.keys(inputsOf(node)).filter((key) => !EDITOR_ONLY_KEYS.has(key)).length;
      continue;
    }
    if (nodeA.class_type !== nodeB.class_type) distance += 5;
    const inputsA = inputsOf(nodeA);
    const inputsB = inputsOf(nodeB);
    const keys = new Set([...Object.keys(inputsA), ...Object.keys(inputsB)]);
    for (const key of keys) {
      if (EDITOR_ONLY_KEYS.has(key)) continue;
      const inA = key in inputsA && inputsA[key] !== undefined;
      const inB = key in inputsB && inputsB[key] !== undefined;
      if (!inA || !inB) { distance += 1; continue; }
      if (stableValue(inputsA[key]) !== stableValue(inputsB[key])) distance += 1;
    }
  }
  return distance;
}

/**
 * 同签名的多张图里挑本体：被配方指向次数（降序）→ 参数数（降序）→ 创建时间（升序）→ id（字典序升序）。
 * 前两条决定「谁更该留」，后两条只是保证同一批输入永远选出同一个，不随磁盘顺序漂移。
 *
 * @param {Array<{id: string, workflow: object, slotParams: number, pointerCount: number, createdAt: number}>} candidates
 * @returns {string | null} 选中的 id；**candidates 为空（或全不是对象）时返回 null**，调用方必须兜空，
 *   不要当 string 用（没有可回的主时编一个 id 会让调用方去操作不存在的条目）
 */
export function pickPrimary(candidates) {
  const list = Array.isArray(candidates) ? candidates.filter((item) => item !== null && typeof item === 'object') : [];
  if (list.length === 0) return null;
  const sorted = list.slice().sort((x, y) => {
    const byPointer = num(y.pointerCount) - num(x.pointerCount);
    if (byPointer !== 0) return byPointer;
    const byParams = num(y.slotParams) - num(x.slotParams);
    if (byParams !== 0) return byParams;
    const byCreated = num(x.createdAt) - num(y.createdAt);
    if (byCreated !== 0) return byCreated;
    const idX = String(x.id ?? '');
    const idY = String(y.id ?? '');
    if (idX === idY) return 0;
    return idX < idY ? -1 : 1;
  });
  const picked = sorted[0].id;
  return picked === undefined || picked === null ? null : String(picked);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 这个文件名该不该当配方 / 工作流加载。
 *
 * 规则：`.json` 结尾 **且** 文件名不含 `.bak`（大小写不敏感），**不限制字符集**。
 * 备份文件（`ab12.bak-2026-01-01.json`）不再被当成一条正常配方灌进列表；
 * 但中文文件名的历史配方（`旧配方.json`）必须继续可读 —— 收紧字符集就会把它们全丢掉。
 *
 * 放在 signature.js 而不是 recipes.js：recipes.js 的 loadRecipes 与 comfy.js 的
 * listLibrary 都要用同一条规则，而 comfy.js 不能 import recipes.js（会成环）。
 *
 * @param {string} name 目录项名（带扩展名）
 * @returns {boolean} true 表示应该加载
 */
export function isLoadableJsonFile(name) {
  if (typeof name !== 'string' || !name.endsWith('.json')) return false;
  return !name.toLowerCase().includes('.bak');
}
