/**
 * 配方层：把「工作流 + 参数绑定 + 产物类型」存成一份配方，运行时把参数写进
 * 对应节点，再走 comfy.js 已有的提交 / 轮询 / 下载通道。
 *
 * 磁盘布局：~/.dsh/comfy-studio/recipes/{image,video}/<id>.json
 * 产物落盘：~/.dsh/comfy-studio/outputs/{images,videos}/<taskId>.<ext>
 *
 * 这里不另写 HTTP 客户端：提交用 makeClient().submit，轮询用 waitForPrompt，
 * 取回用 makeClient().view，与 comfy_run 是同一条路。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

import {
  ComfyError,
  STATE_DIR,
  compactObjectInfo,
  compactTypeSpec,
  discoverBase,
  makeClient,
  mediaKind,
  normalizeWorkflow,
  queuePosition,
  rememberJob,
  requireBase,
  stripEditorFields,
  validateWorkflow,
  waitForPrompt,
  writeJson,
} from './comfy.js';
import { deriveUi, normalizeUi, validateAgainstUi } from './recipe-ui.js';
import { submitTracked } from './submit.js';

/** 配方库根目录。 */
export const RECIPES_DIR = join(STATE_DIR, 'recipes');
/** 产物根目录（与 index.js 的 OUTPUT_DIR 是同一个位置）。 */
export const OUTPUTS_DIR = join(STATE_DIR, 'outputs');
/** 两种配方（= 存放目录，也是删除/读写的分区键）。 */
export const RECIPE_KINDS = ['image', 'video'];

/**
 * 工作流结构签名：只看「节点类型 + 连线拓扑」，不看参数值。
 * 改参数不改签名，所以同一张图派生出的多份配方会归到同一个 base 工作流下。
 */
/** 等 promise，但不超过 timeoutMs；超时返回 null。定时器 unref：别把进程按着不放（复审 I2）。 */
function raceWithTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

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
 * 把配方按 base 工作流分组：工作流是本体（节点图，参数手填），
 * 配方是它下面的预置参数版本。返回按「配方数」降序，同数时按节点数升序。
 */
/**
 * 给「只存在于配方里的图」起一个可读名字。
 * 这类图没有磁盘文件名，只有结构签名；直接用签名前 6 位会变成「工作流 3cb3dd」，谁也认不出。
 * 规则：配方名有共同前缀就用前缀；否则用排序第一个配方名 + 「等 N 份配方」。
 */
export function baseWorkflowName(recipes, nodeCount) {
  const list = Array.isArray(recipes) ? recipes : [];
  const labels = list.map((item) => (item && typeof item.label === 'string' ? item.label : '').trim())
    .filter((text) => text !== '');
  const count = list.length;
  const nodes = Number(nodeCount) || 0;
  if (labels.length === 0) {
    // 没有 label 的配方（早期 hash 文件名）还有 name：用它兜底，比「配方图 · N 节点」可读。
    const named = list.map((item) => (item && typeof item.name === 'string' ? item.name.trim() : ''))
      .filter((text) => text !== '');
    if (named.length > 0) return named[0] + (count > 1 ? ' 等 ' + count + ' 份配方' : '');
    return '配方图 · ' + nodes + ' 节点';
  }
  const sorted = labels.slice().sort((a, b) => a.localeCompare(b, 'zh'));
  // 只有一份配方：它的名字就是这张图的名字，既不截断也不加「1 份配方」。
  if (labels.length === 1) return sorted[0];
  let prefix = sorted[0];
  for (const label of sorted) {
    while (prefix !== '' && !label.startsWith(prefix)) prefix = prefix.slice(0, -1);
    if (prefix === '') break;
  }
  // 前缀通常停在半截词上（「V2 全身精简」）：退到最后一个分隔符，词更完整。
  const cut = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('·'), prefix.lastIndexOf('-'), prefix.lastIndexOf('_'));
  const head = (cut >= 3 ? prefix.slice(0, cut) : prefix).trim();
  // 阈值 6：太短的前缀（「V2 裸」）比配方名本身更难认。
  if (head.length >= 6) return head + ' · ' + count + ' 份配方';
  const first = sorted[0];
  const short = first.length > 24 ? first.slice(0, 24) + '…' : first;
  return short + ' 等 ' + count + ' 份配方';
}

export function groupRecipes(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();
  for (const item of list) {
    const sig = typeof item.workflowSig === 'string' && item.workflowSig !== '' ? item.workflowSig : 'unknown';
    if (!map.has(sig)) {
      map.set(sig, {
        id: 'wf-' + sig,
        signature: sig,
        nodeCount: Number(item.nodeCount) || 0,
        classes: Array.isArray(item.classes) ? item.classes : [],
        kinds: [],
        recipes: [],
      });
    }
    const group = map.get(sig);
    group.recipes.push({
      id: item.id, kind: item.kind, name: item.name, label: item.label,
      render: item.render, outputs: item.outputs,
    });
    for (const kind of (Array.isArray(item.outputs) ? item.outputs : [item.kind])) {
      if (typeof kind === 'string' && kind !== '' && !group.kinds.includes(kind)) group.kinds.push(kind);
    }
  }
  return [...map.values()].sort((left, right) => right.recipes.length - left.recipes.length
    || left.nodeCount - right.nodeCount);
}

/**
 * 从节点图推断产物类型：图里的输出节点才是真相，目录名只说明它存在哪。
 * 一张图可能同时挂两条输出链（例如既存静帧又存视频），所以返回数组。
 * 识别不出就返回空数组，调用方退回「按目录」。
 */
export function detectOutputs(workflow) {
  const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  const found = new Set();
  for (const node of Object.values(graph)) {
    if (node === null || typeof node !== 'object') continue;
    const cls = typeof node.class_type === 'string' ? node.class_type.toLowerCase() : '';
    if (cls === '') continue;
    if (cls.includes('saveimage') || cls.includes('saveanimated') || cls.includes('savewebp')) found.add('image');
    else if (cls.includes('savevideo') || cls.includes('createvideo')) found.add('video');
    else if (cls.includes('saveaudio')) found.add('audio');
  }
  return [...found];
}

const KIND_DIR = { image: 'image', video: 'video' };
const OUTPUT_SUBDIR = { image: 'images', video: 'videos' };
const FALLBACK_EXT = { image: 'png', video: 'mp4' };

function normalizeKind(kind) {
  const clean = String(kind ?? '').trim().toLowerCase();
  if (!Object.hasOwn(KIND_DIR, clean)) throw new ComfyError(`配方 kind 只能是 image 或 video，收到 ${String(kind)}`, 400);
  return clean;
}

function safeRecipeId(id) {
  const clean = String(id ?? '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (clean === '' || clean === '.' || clean === '..') throw new ComfyError(`配方 id 不合法：${String(id)}`, 400);
  return clean;
}

/** 配方目录：recipes/image 或 recipes/video。 */
export function recipeDir(kind) {
  return join(RECIPES_DIR, KIND_DIR[normalizeKind(kind)]);
}

/** 单个配方的落盘路径。 */
export function recipeFile(kind, id) {
  return join(recipeDir(kind), `${safeRecipeId(id)}.json`);
}

/** id = sha256(kind + ":" + name) 前 16 位：同名同类型必得同一个 id。 */
export function recipeId(kind, name) {
  return createHash('sha256').update(`${normalizeKind(kind)}:${String(name)}`).digest('hex').slice(0, 16);
}

/** 运行时占用的参数名：bind 里不许出现，否则 recipe 对象/超时会被当成节点输入写进工作流。 */
const RESERVED_PARAMS = new Set(['recipe', 'wait_seconds']);

function normalizeBind(bind) {
  const out = {};
  for (const [param, target] of Object.entries(bind ?? {})) {
    if (RESERVED_PARAMS.has(param)) {
      throw new ComfyError(`bind 参数名「${param}」是保留名：recipe 与 wait_seconds 由运行时占用，换一个参数名`, 400);
    }
    if (typeof target !== 'string' || target.trim() === '') {
      throw new ComfyError(`bind「${param}」必须是 "节点id.输入名" 形式的字符串`, 400);
    }
    out[param] = target.trim();
  }
  return out;
}

function normalizeOutput(output, kind) {
  const type = String(output?.type ?? kind).trim().toLowerCase();
  if (!Object.hasOwn(OUTPUT_SUBDIR, type)) {
    throw new ComfyError(`配方 output.type 只能是 image 或 video，收到 ${String(output?.type)}`, 400);
  }
  return { type };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 解析 loadRecipes 的入参：既接受旧的 kind 字符串（'image' / 'video'），
 * 也接受 { kind, slim }。slim 给创作台的列表用：不带 workflow，体积小一个数量级。
 */
function normalizeLoadOptions(options) {
  if (options === undefined || options === null || options === '') return { kind: undefined, slim: false };
  if (typeof options === 'string') return { kind: options, slim: false };
  if (isPlainObject(options)) return { kind: options.kind, slim: options.slim === true };
  throw new ComfyError('loadRecipes 只接受 kind 字符串或 { kind, slim } 对象', 400);
}

/**
 * 给读出来的配方补 ui：文件写了就用（规范化后），没写就在内存里按 params/bind 推导。
 * 只补内存对象，配方文件一个字节都不动；落盘由 saveRecipeUi 负责。
 */
function attachUi(recipe, file, errors) {
  if (isPlainObject(recipe.ui)) {
    try {
      recipe.ui = normalizeUi(recipe.ui);
      return;
    } catch (error) {
      errors.push(`${file}：ui 不合法（${error instanceof Error ? error.message : String(error)}），已按 params 推导`);
    }
  }
  try {
    recipe.ui = deriveUi(recipe);
  } catch (error) {
    // ui 必须每项都在：推导也失败时给一份空表单，而不是让调用方拿到 undefined。
    errors.push(`${file}：推导 ui 失败（${error instanceof Error ? error.message : String(error)}）`);
    recipe.ui = { version: 1, fields: [] };
  }
}

/**
 * 读配方库。坏文件跳过并记进返回值上的 errors（不改仓库里的任何文件）。
 * @param {'image'|'video'|{kind?: 'image'|'video', slim?: boolean}} [options] 只看一种时传 kind；
 *   slim=true 时剥掉 workflow（创作台列表只要元数据 + ui），每项仍带 id/kind/name/label/bind/params/output/ui。
 * @returns {Array<object>} 数组本身挂 errors。
 */
export function loadRecipes(options) {
  const { kind, slim } = normalizeLoadOptions(options);
  const kinds = kind === undefined || kind === null || kind === '' ? RECIPE_KINDS : [normalizeKind(kind)];
  const items = [];
  const errors = [];
  for (const current of kinds) {
    const dir = recipeDir(current);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = join(dir, name);
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('不是 JSON 对象');
        if (!data.workflow || typeof data.workflow !== 'object') throw new Error('缺少 workflow');
        // 以目录定 kind、文件名定 id：文件内部写着什么都不能改变它被怎么找到，
        // 否则 video/ 里一份自称 kind:image 的文件会列在 video 下却删不掉。
        const storedId = basename(name, '.json');
        if (typeof data.id === 'string' && data.id !== '' && data.id !== storedId) {
          errors.push(`${file}：文件内 id「${data.id}」与文件名「${storedId}」不一致，按文件名处理`);
        }
        if (typeof data.kind === 'string' && data.kind !== '' && data.kind !== current) {
          errors.push(`${file}：文件内 kind「${data.kind}」与目录「${current}」不一致，按目录处理`);
        }
        const graph = data.workflow !== null && typeof data.workflow === 'object' && !Array.isArray(data.workflow)
          ? data.workflow : {};
        const graphNodes = Object.values(graph)
          .filter((node) => node && typeof node === 'object' && typeof node.class_type === 'string');
        const outputs = detectOutputs(graph);
        const recipe = {
          ...data,
          id: storedId,
          // kind 仍是目录（读写/删除都靠它），outputs 才是「这张图到底产出什么」。
          kind: current,
          outputs: outputs.length > 0 ? outputs : [current],
          // base 工作流：结构签名 + 节点规模。slim 列表也带着，UI 才能做两级。
          workflowSig: workflowSignature(graph),
          nodeCount: Object.keys(graph).length,
          classes: [...new Set(graphNodes.map((node) => node.class_type))],
          name: typeof data.name === 'string' && data.name !== '' ? data.name : storedId,
          bind: data.bind && typeof data.bind === 'object' ? data.bind : {},
          // 渲染器描述：配方 = 工作流 + 渲染方式。
          // video 默认按工作流（节点图）呈现，image 默认按注册组件（表单）呈现；
          // 单份配方可以用 render 字段覆盖，客户端也允许临时切换。
          render: data.render === 'graph' || data.render === 'form'
            ? data.render
            : (current === 'video' ? 'graph' : 'form'),
          output: normalizeOutput(data.output, current),
        };
        // ui 必须在剥 workflow 之前补：deriveUi 要靠 workflow 里的节点值反查默认值。
        attachUi(recipe, file, errors);
        if (slim) delete recipe.workflow;
        items.push(recipe);
      } catch (error) {
        // 手改坏一个 JSON 不该让整个列表消失：记下来，继续读下一个。
        errors.push(`${file}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  items.sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')));
  items.errors = errors;
  return items;
}

/** 按 id 找一份配方（两种 kind 都找）。 */
export function readRecipe(id) {
  const wanted = safeRecipeId(id);
  const found = loadRecipes().find((item) => item.id === wanted);
  if (!found) throw new ComfyError(`找不到配方 ${id}`, 404);
  return found;
}

/**
 * 保存一份配方；同 kind + name 覆盖同一份文件。临时文件 + rename，
 * 中途被杀只会留 tmp，不会写出半截 JSON。
 * @returns {{id: string, kind: string, name: string, path: string}}
 */
export function saveRecipe(recipe = {}) {
  const kind = normalizeKind(recipe.kind);
  const name = typeof recipe.name === 'string' ? recipe.name.trim() : '';
  if (name === '') throw new ComfyError('配方需要 name', 400);
  if (!recipe.workflow || typeof recipe.workflow !== 'object' || Object.keys(recipe.workflow).length === 0) {
    throw new ComfyError('配方需要非空 workflow', 400);
  }
  // 调用方给的 id 一律忽略：只按 kind + name 派生，否则两份配方可以共用一个名字。
  const id = recipeId(kind, name);
  // label / params 只在调用方给了才写：它们是创作台表单的默认值来源，丢了就等于
  // 「用户改过的表单默认值被静默清空」。ui 不在这里写——整份重写会把它弄丢，
  // 由 saveRecipeUi 单独改那一段。
  const label = typeof recipe.label === 'string' ? recipe.label.trim() : '';
  const payload = {
    id,
    kind,
    name,
    ...(label === '' ? {} : { label }),
    workflow: recipe.workflow,
    // 强约束：配方必须基于某张工作流。签名由节点图算出（改参数不改签名），
    // UI 的两级树就是按它把配方挂到工作流下面的。
    baseSig: workflowSignature(recipe.workflow),
    bind: normalizeBind(recipe.bind),
    ...(isPlainObject(recipe.params) ? { params: recipe.params } : {}),
    output: normalizeOutput(recipe.output, kind),
    updatedAt: new Date().toISOString(),
  };
  const file = recipeFile(kind, id);
  writeJson(file, payload);
  return { id, kind, name, path: file };
}

/** 跳过一段 JSON 字符串，返回结束引号之后的下标。 */
function skipJsonString(text, start) {
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '"') return index + 1;
    index += 1;
  }
  throw new ComfyError('配方文件里的字符串没有闭合', 500);
}

/** 跳过一段 JSON 值（对象 / 数组 / 字符串 / 数字 / 字面量），返回值之后的下标。 */
function skipJsonValue(text, start) {
  const first = text[start];
  if (first === '"') return skipJsonString(text, start);
  if (first === '{' || first === '[') {
    let depth = 0;
    let index = start;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '"') {
        index = skipJsonString(text, index);
        continue;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) return index + 1;
      }
      index += 1;
    }
    throw new ComfyError('配方文件里的对象或数组没有闭合', 500);
  }
  let index = start;
  while (index < text.length && !/[,\]}]/.test(text[index]) && !/\s/.test(text[index])) index += 1;
  return index;
}

/**
 * 在根对象的原文里定位某个成员「值」的字符区间。
 * saveRecipeUi 只替换这一段，其余字节原样保留（workflow / bind / params 因此不可能被改写）。
 */
function findRootMemberValue(text, key) {
  let index = text.indexOf('{');
  if (index < 0) throw new ComfyError('配方文件不是 JSON 对象', 500);
  index += 1;
  let expectKey = true;
  while (index < text.length) {
    const ch = text[index];
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === ',') {
      expectKey = true;
      index += 1;
      continue;
    }
    if (ch === '}') return undefined;
    if (!expectKey || ch !== '"') {
      index += 1;
      continue;
    }
    const keyStart = index;
    index = skipJsonString(text, index);
    const name = JSON.parse(text.slice(keyStart, index));
    while (index < text.length && /\s/.test(text[index])) index += 1;
    if (text[index] !== ':') {
      index += 1;
      continue;
    }
    index += 1;
    while (index < text.length && /\s/.test(text[index])) index += 1;
    const start = index;
    const end = skipJsonValue(text, index);
    if (name === key) return { start, end };
    index = end;
    expectKey = false;
  }
  return undefined;
}

/**
 * 保存一份配方的 ui 段：只写 `ui` 这一个键，workflow / bind / params 的字节一个不动。
 *
 * 做法不是「读出整份 JSON 再整体重写」，而是在原文里替换或追加 ui 这一段：
 * 手写过的缩进、键顺序、数字写法因此都能原样留住；重写整份文件在格式稍有出入时
 * 就会把 workflow / params 的字节改掉，那是本任务明令禁止的。
 * ui 先过 normalizeUi：非法 ui 在落盘之前就抛 ComfyError(400)，文件不动。
 *
 * @returns {{saved: true, id: string}}
 */
export function saveRecipeUi(id, ui) {
  const wanted = safeRecipeId(id);
  const normalized = normalizeUi(ui);
  const kind = RECIPE_KINDS.find((current) => existsSync(recipeFile(current, wanted)));
  if (!kind) throw new ComfyError(`找不到配方 ${id}`, 404);
  const file = recipeFile(kind, wanted);
  // 统一 UTF-8 且不带 BOM：读的时候剥掉，写回去也就不带。
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new ComfyError(`配方 ${wanted} 的文件不是合法 JSON：${error instanceof Error ? error.message : String(error)}`, 500);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ComfyError(`配方 ${wanted} 的文件不是 JSON 对象`, 500);
  }

  // 2 空格缩进，与现有配方文件一致；嵌进根对象后再整体右移 2 格。
  const body = JSON.stringify(normalized, null, 2).replace(/\n/g, '\n  ');
  const span = findRootMemberValue(raw, 'ui');
  let next;
  if (span) {
    next = raw.slice(0, span.start) + body + raw.slice(span.end);
  } else {
    const close = raw.lastIndexOf('}');
    if (close < 0) throw new ComfyError(`配方 ${wanted} 的文件不是 JSON 对象`, 500);
    let insertAt = close;
    while (insertAt > 0 && /\s/.test(raw[insertAt - 1])) insertAt -= 1;
    const head = raw.slice(0, insertAt);
    next = `${head}${head.trim() === '{' ? '' : ','}\n  "ui": ${body}${raw.slice(insertAt)}`;
  }

  // 写前自检：改完必须还是合法 JSON，且 workflow / params 深比较没变——宁可不写也不改坏配方。
  let check;
  try {
    check = JSON.parse(next);
  } catch (error) {
    throw new ComfyError(
      `给配方 ${wanted} 写 ui 后不是合法 JSON，已放弃写入：${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
  if (JSON.stringify(check.workflow) !== JSON.stringify(data.workflow) || JSON.stringify(check.params) !== JSON.stringify(data.params)) {
    throw new ComfyError(`给配方 ${wanted} 写 ui 会改动 workflow / params，已放弃写入`, 500);
  }
  writeBytesAtomic(file, Buffer.from(next, 'utf8'));
  return { saved: true, id: wanted };
}

/** 删除一份配方（测试与面板清理用）。 */
export function deleteRecipe(id) {
  const wanted = safeRecipeId(id);
  for (const kind of RECIPE_KINDS) {
    const file = recipeFile(kind, wanted);
    if (!existsSync(file)) continue;
    unlinkSync(file);
    return { id: wanted, kind, deleted: true, path: file };
  }
  throw new ComfyError(`找不到配方 ${id}`, 404);
}

/**
 * 按工作流结构签名列出挂在上面的配方（不含 workflow，列表用）。
 * 级联删除工作流前要先知道会删掉什么：这个清单既做确认提示，也做结果回执。
 * @returns {Array<{id: string, kind: string, name: string, label: string}>}
 */
export function recipeIdsBySignature(signature) {
  const wanted = typeof signature === 'string' ? signature.trim() : '';
  if (wanted === '') return [];
  return loadRecipes({ slim: true })
    .filter((item) => item.workflowSig === wanted)
    .map((item) => ({ id: item.id, kind: item.kind, name: item.name, label: item.label }));
}

/**
 * 删除某个签名下的全部配方：工作流本体被删时，挂在它上面的配方就地一起清掉。
 * 单份删除失败（权限、文件被占）不中断整批——失败项随结果返回，由调用方决定报错口径，
 * 否则一份坏文件就能把整组配方永远留在磁盘上。
 *
 * @param {string} signature 工作流结构签名
 * @param {(id: string) => object} [removeRecipe] 测试钩子：默认 deleteRecipe。
 *   「删一半失败」在真实文件系统上造不出来（只读属性与 ACL 都挡不住 Node 的 unlink），
 *   调用方要验证失败回执时从这里注入；与 runRecipe 第二参数是同一套约定。
 * @returns {{signature: string, ids: string[], removed: Array<object>, failed: Array<{id: string, message: string}>}}
 */
export function deleteRecipesBySignature(signature, removeRecipe = deleteRecipe) {
  const wanted = typeof signature === 'string' ? signature.trim() : '';
  const hits = recipeIdsBySignature(wanted);
  const removed = [];
  const failed = [];
  for (const hit of hits) {
    try {
      removed.push({ ...removeRecipe(hit.id), name: hit.name, label: hit.label });
    } catch (error) {
      failed.push({ id: hit.id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { signature: wanted, ids: hits.map((hit) => hit.id), removed, failed };
}

/** 配方 id → 配方对象；传对象就原样用（顺手补齐 kind/output）。 */
function resolveRecipe(input) {
  if (input && typeof input === 'object') {
    const kind = normalizeKind(input.kind);
    if (!input.workflow || typeof input.workflow !== 'object' || Object.keys(input.workflow).length === 0) {
      throw new ComfyError('配方需要非空 workflow', 400);
    }
    return {
      ...input,
      id: typeof input.id === 'string' && input.id !== '' ? input.id : `inline-${kind}`,
      kind,
      // 内联配方也要 trim：磁盘上的配方经 normalizeBind 修过，内联的不能少这一步。
      bind: normalizeBind(input.bind && typeof input.bind === 'object' ? input.bind : {}),
      output: normalizeOutput(input.output, kind),
    };
  }
  if (typeof input === 'string' && input.trim() !== '') return readRecipe(input.trim());
  throw new ComfyError('需要 recipe：配方 id 或配方对象', 400);
}

/**
 * 把参数写进 workflow 对应节点的 inputs。
 * bind 写成 { 参数名: "节点id.输入名" }；参数没传就保留工作流里的默认值。
 * 节点 id 不存在时直接抛错并点名——静默忽略只会让人对着一个没生效的参数查半天。
 */
export function applyBind(recipe, params = {}, nodes = undefined) {
  const workflow = JSON.parse(JSON.stringify(recipe.workflow ?? {}));
  const ids = Object.keys(workflow);
  if (ids.length === 0) throw new ComfyError(`配方 ${recipe.id ?? ''} 的 workflow 为空`, 400);
  const bind = recipe.bind ?? {};
  const applied = [];
  const skipped = [];
  for (const [param, target] of Object.entries(bind)) {
    const spec = String(target);
    const dot = spec.indexOf('.');
    const nodeId = dot > 0 ? spec.slice(0, dot) : '';
    const inputName = dot > 0 ? spec.slice(dot + 1) : '';
    if (nodeId === '' || inputName === '') {
      throw new ComfyError(`配方 ${recipe.id ?? ''} 的 bind「${param} → ${spec}」不是 "节点id.输入名" 形式`, 400);
    }
    if (!Object.hasOwn(workflow, nodeId)) {
      throw new ComfyError(
        `配方 ${recipe.id ?? ''} 的 bind「${param} → ${spec}」指向不存在的节点 ${nodeId}（工作流里只有 ${ids.join(', ')}）`,
        400,
      );
    }
    if (!Object.hasOwn(params, param) || params[param] === undefined) {
      skipped.push(param);
      continue;
    }
    const node = workflow[nodeId];
    node.inputs = { ...(node.inputs ?? {}), [inputName]: params[param] };
    applied.push({ param, nodeId, inputName, value: params[param] });
  }
  // 拿到节点 schema 时顺带校验输入名与类型；没有 schema 就只做结构校验。
  conformBind(workflow, applied, nodes);
  return { workflow, applied, skipped };
}

/**
 * 按节点 schema 校验 bind 的输入名并做类型转换。
 * 「节点 id 对、输入名打错」是最难查的一类：validateWorkflow 只警告，
 * 结果参数静默写成一个没人读的键。这里直接抛错并点名 nodeId.inputName。
 */
export function conformBind(workflow, applied, nodes) {
  if (!nodes) return;
  for (const item of applied) {
    const node = workflow[item.nodeId];
    const def = nodes[node?.class_type];
    if (!def) continue; // 节点类型不存在交给 validateWorkflow 报
    const required = def.input?.required ?? {};
    const optional = def.input?.optional ?? {};
    const spec = required[item.inputName] ?? optional[item.inputName];
    if (!spec) {
      const known = [...Object.keys(required), ...Object.keys(optional)];
      throw new ComfyError(
        `配方 ${workflow[item.nodeId]?.class_type ?? ''} 的 bind「${item.param} → ${item.nodeId}.${item.inputName}」里的输入 ${item.nodeId}.${item.inputName} 不在 schema 中（可用：${known.join(', ')}）`,
        400,
      );
    }
    const value = coerceInputValue(spec, item.value, `${item.nodeId}.${item.inputName}`);
    node.inputs = { ...(node.inputs ?? {}), [item.inputName]: value };
    item.value = value;
  }
}

/** 面板/工具常把数字写成字符串：按 schema 的 INT/FLOAT/BOOLEAN 还原，别让 "33" 进 INT 输入。 */
function coerceInputValue(spec, value, where) {
  if (typeof value !== 'string') return value;
  const flat = compactTypeSpec(spec);
  const text = value.trim();
  if (flat.kind === 'int') {
    const number = Number(text);
    if (!Number.isInteger(number)) throw new ComfyError(`bind 目标 ${where} 需要整数，收到「${value}」`, 400);
    return number;
  }
  if (flat.kind === 'float') {
    const number = Number(text);
    if (!Number.isFinite(number)) throw new ComfyError(`bind 目标 ${where} 需要数字，收到「${value}」`, 400);
    return number;
  }
  if (flat.kind === 'boolean') {
    if (/^(true|1|yes|on)$/i.test(text)) return true;
    if (/^(false|0|no|off)$/i.test(text)) return false;
    throw new ComfyError(`bind 目标 ${where} 需要布尔值，收到「${value}」`, 400);
  }
  return value;
}

/** 超时：默认图像 600 秒、视频 1800 秒；调用方明确给了就原样用（不设 5 秒下限）。 */
function resolveTimeoutMs(rawWait, type) {
  const fallback = type === 'video' ? 1800 : 600;
  const text = rawWait === undefined || rawWait === null ? '' : String(rawWait).trim();
  if (text === '') return fallback * 1000;
  const seconds = Number(text);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new ComfyError(`wait_seconds 必须是正数秒，收到「${String(rawWait)}」`, 400);
  }
  return Math.round(seconds * 1000);
}

/**
 * 配方生效的 ui 段：显式写了 ui 就用它，否则按 params/bind 推导。
 * 只读不写——配方文件里的 ui 由 saveRecipeUi 负责落盘。
 */
function effectiveUi(recipe) {
  return isPlainObject(recipe.ui) ? recipe.ui : deriveUi(recipe);
}

/**
 * 生效参数 = 配方默认值（params，再补 ui 字段默认值）∪ 调用方参数，调用方优先。
 * 缺省字段因此在必填检查里不会误报：没传的宽度用配方自己的 1024，而不是空值。
 */
function effectiveParams(recipe, ui, params) {
  const merged = {};
  if (isPlainObject(recipe.params)) Object.assign(merged, recipe.params);
  const fields = Array.isArray(ui?.fields) ? ui.fields : [];
  for (const field of fields) {
    if (merged[field.key] === undefined && field.default !== undefined) merged[field.key] = field.default;
  }
  if (isPlainObject(params)) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

/**
 * 前置校验只跑「有约束」的字段：必填、数值范围、选项、数组上限。
 *
 * 自由文本（text / textarea 且非必填）不在这里判类型：只写在 bind 里的手误键
 * （如 stpes: 33）会被 deriveUi 按 typeof 兜成 text，断言它「必须是文本」只会
 * 盖掉真正精确的错误——conformBind 会点名 2.stpes 这个不存在的输入名。
 */
function constrainedFields(ui) {
  const fields = Array.isArray(ui?.fields) ? ui.fields : [];
  return fields.filter((field) => field.required === true || (field.type !== 'text' && field.type !== 'textarea'));
}

/** ui 前置校验：违反就以 ComfyError(400) 抛出 validateAgainstUi 的中文消息。 */
function assertParamsMatchUi(recipe, params) {
  const ui = effectiveUi(recipe);
  const verdict = validateAgainstUi(
    { version: ui.version ?? 1, fields: constrainedFields(ui) },
    effectiveParams(recipe, ui, params),
  );
  if (!verdict.ok) {
    throw new ComfyError(`配方 ${recipe.id ?? ''} 的参数不合法：${verdict.errors.join('；')}`, 400);
  }
}

/** 产物落盘：tmp + rename，与 writeJson 同一套路，/output 不会流到半截文件。 */
function writeBytesAtomic(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp 已经不在 */
    }
    throw error;
  }
  return file;
}

function fileExtension(filename, type) {
  const ext = extname(String(filename ?? '')).slice(1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : FALLBACK_EXT[type];
}

function pickFile(files, type) {
  const list = Array.isArray(files) ? files : [];
  return list.find((file) => mediaKind(file.filename) === type) ?? undefined;
}

/**
 * 跑一份配方。
 * @param {{recipe: string|object, wait_seconds?: number}} input 其余键会按 bind 写进工作流。
 * @returns {Promise<{taskId: string, filePath: string, sha256: string, playbackUrl: string}>}
 */
export async function runRecipe(input = {}, hooks = {}) {
  const recipe = resolveRecipe(input.recipe);
  const type = recipe.output.type;
  // 超时先算：wait_seconds 不合法要在建连与入队之前就炸。
  const timeoutMs = resolveTimeoutMs(input.wait_seconds, type);
  // 先应用 bind：指错节点要在联网之前就炸，测试也不必等端口探测。
  const bound = applyBind(recipe, input);
  // 纯参数校验也放在建连之前（H3：时长上限、参考图必填）：
  // 端口没起来时，越界参数应该报越界，而不是先撞一个连不上的 503。
  if (typeof hooks.validate === 'function') {
    await hooks.validate({ recipe, params: input });
  }
  // 表单层前置校验：与创作台同一套 ui 规则，越界 / 必填在联网之前就以中文原因失败。
  // 放在 hooks.validate 之后：H3 / Qwen 的专属校验消息更具体（帧栅格、参考图必填），
  // 两者都在建连之前，谁先报都满足「零 HTTP 调用」。
  assertParamsMatchUi(recipe, input);

  // hooks 只给测试用：注入 fake client / fake waitForPrompt，整条链路仍跑真实代码。
  let client = hooks.client;
  if (!client) {
    const { base, config } = await discoverBase(false);
    client = makeClient(requireBase(base), config.apiKey);
  }
  const wait = typeof hooks.waitForPrompt === 'function' ? hooks.waitForPrompt : waitForPrompt;

  let nodes;
  try {
    nodes = compactObjectInfo(await client.objectInfo());
  } catch {
    nodes = undefined; // 拿不到节点库就跳过类型校验，交给 ComfyUI 自己拒
  }
  // schema 到位后补一次输入名校验与类型转换：节点对、输入名打错不能静默写进一个没用的键。
  conformBind(bound.workflow, bound.applied, nodes);
  // 配方级前处理（H3：秒转帧、参考图上传接线）：放在 conformBind 之后，
  // 否则它改过的 length 会被 conformBind 按 bind 里的原始秒数覆盖回去。
  if (typeof hooks.prepare === 'function') {
    await hooks.prepare({ recipe, workflow: bound.workflow, params: input, client });
  }

  const prepared = stripEditorFields(normalizeWorkflow(bound.workflow, nodes));
  const report = validateWorkflow(prepared, nodes);
  if (report.errors.length > 0) {
    throw new ComfyError(`配方 ${recipe.id} 的工作流校验失败：${report.errors.slice(0, 6).join('；')}`, 400);
  }

  // 配方提交同样走唯一入口：记录与 planned 占位在入队之前就落盘（以前是提交完只写一条 job）。
  // 产物落盘仍由本函数负责（v1 命名），见设计文档 §12.4 的已知偏差。
  const submitted = await submitTracked({
    workflow: prepared,
    origin: hooks.origin === 'ui' ? 'ui' : 'tool',
    source: 'recipe',
    recipe: recipe.id,
    params: input !== null && typeof input === 'object' ? input : {},
    waitSeconds: 0,
  }, {
    client,
    // 必须透传：waitSeconds=0 时 submitTracked 会在后台用同一个 wait 收产物，
    // 漏传就会在测试/自检里退回真实 HTTP 轮询（对 mock client 空转到 6 小时上限，进程不退）。
    waitForPrompt: wait,
    stateDir: typeof hooks.stateDir === 'string' && hooks.stateDir !== '' ? hooks.stateDir : STATE_DIR,
    onBeforeSubmit: (run) => rememberJob({
      promptId: run.promptId,
      at: run.at,
      workflowName: `recipe:${recipe.name ?? recipe.id}`,
      nodeCount: Object.keys(prepared).length,
    }),
  });
  const taskId = submitted.promptId.replace(/[^A-Za-z0-9_-]/g, '');

  // 长队列的守门人：这条配方排在别人后面时，等下去只是把调用方挂住。
  // H3 一条 8 分钟，排在第五位就是 40 分钟后才轮到 —— 立刻交回 taskId 与队位，
  // 由调用方决定是继续等、先干别的，还是用 comfy_monitor 追。
  const spot = await queuePosition(client, taskId);
  // 「我还没开始跑」有两种情形：前面还有 pending（ahead>0），或队列里别人正占着 GPU（running>0、排在第 0 位）。
  // 两者都该立刻交回队位；只有「队列空 + 我在队首」要照常等——那时候等的是自己马上开跑。
  if (spot.state === 'pending' && (spot.ahead > 0 || spot.running > 0)) {
    return {
      taskId,
      pending: true,
      // 早退原因交给调用方：ahead=0 但 running>0 时「前面没有 pending」不等于「没在等别人」，
      // 消费端拿它区分「排队早退」「GPU 忙」「真超时」，别把毫秒级返回说成等了 600 秒。
      earlyReturn: spot.ahead > 0 ? 'ahead' : 'busy',
      queuedAhead: spot.ahead,
      queuePosition: spot.ahead + 1,
      timeoutMs,
      submittedAt: new Date().toISOString(),
    };
  }

  // 收集者唯一化（复审 C1）：submitTracked 的后台链已经负责等完 + 落盘 + 写侧车。
  // 这里只等它，绝不再自己 wait/view/write —— 两处都收会把同一产物下载两次，
  // 图库里还会出现一条无侧车的 v1 幽灵（没参数、不能复现）。
  const donePromise = submitted !== null && typeof submitted === 'object' ? submitted.done : undefined;
  if (donePromise === undefined) {
    throw new ComfyError(`配方 ${recipe.id} 的提交没有交回收集链（submitTracked 未返回 done）`, 500);
  }
  const result = await raceWithTimeout(donePromise, timeoutMs);
  if (result === null || result.status === 'timeout') {
    // 超时不等于失败：任务已经入队，promptId 是调用方唯一能继续追踪的凭据。
    // 默认（hooks.returnPending !== true）保留旧的 504 语义给路由/测试；
    // 工具与 recipe/run 传 returnPending=true，改成返回结构化 pending 结果，
    // 调用方永远能从返回值拿 prompt_id，不必靠正则去解析错误消息。
    if (hooks.returnPending === true) {
      return { taskId, pending: true, timeoutMs, submittedAt: new Date().toISOString() };
    }
    throw new ComfyError(`配方 ${recipe.id} 超时未完成，任务 ${taskId} 仍在 ComfyUI 队列里；可用 comfy_monitor 带 prompt_id 继续查`, 504);
  }
  if (result.status === 'error') {
    throw new ComfyError(`配方 ${recipe.id} 执行失败：${result.error ?? 'ComfyUI 未给出原因'}`, 500);
  }
  const slots = Array.isArray(result.outputs) ? result.outputs : [];
  const picked = slots.find((item) => item.kind === type && typeof item.file === 'string' && item.file !== '')
    ?? slots.find((item) => typeof item.file === 'string' && item.file !== '');
  if (picked === undefined) {
    const seen = slots.map((item) => item.kind).join(', ') || '（没有产物）';
    throw new ComfyError(`配方 ${recipe.id} 没有产出 ${type}，ComfyUI 输出的是：${seen}`, 500);
  }
  const bytes = readFileSync(picked.file);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    taskId,
    filePath: picked.file,
    sha256,
    playbackUrl: `/api/comfy-studio/output?id=${encodeURIComponent(picked.id)}`,
    timeoutMs,
    warnings: report.warnings.slice(),
  };
}

