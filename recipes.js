/**
 * 参数束（params bundle）层：参数束 = 某个工作流 + 一组结构性参数。
 *
 * 2026-11-24 重构后的模型与旧的「配方」差别：
 *   - 束不再内嵌节点图：图在 workflows/<workflowId>.json 里，只有一份。
 *   - 束不再自带 bind：参数名 → 节点输入的映射属于工作流，读束时一并回显（运行要用）。
 *   - 束不再自带 ui：表单从工作流 bind + 节点 widget 派生；显式改过才落 uiOverride。
 *   - 束的身份由「工作流 + 参数组合」派生（params-bundle.js 的 bundleId）：
 *     参数填得一模一样就是同一条束，撞键自动复用，名字只是标签。
 *
 * 磁盘布局：~/.dsh/comfy-studio/recipes/{image,video}/<bundleId>.json
 * 旧文件：~/.dsh/comfy-studio/recipes/_legacy/{image,video}/<旧 id>.json（迁移脚本搬过去的备份）
 * 旧 id → 新 id：~/.dsh/comfy-studio/recipes/_migration.json
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

import {
  ComfyError,
  STATE_DIR,
  bindOf,
  compactObjectInfo,
  compactTypeSpec,
  deriveBind,
  discoverBase,
  findWorkflowByTopology,
  listLibrary,
  makeClient,
  mediaKind,
  normalizeWorkflow,
  queuePosition,
  readLibrary,
  rememberJob,
  requireBase,
  saveLibrary,
  stripEditorFields,
  validateWorkflow,
  waitForPrompt,
  writeJson,
} from './comfy.js';
import { deriveUi, normalizeUi, validateAgainstUi } from './recipe-ui.js';
import {
  bundleId,
  canonicalValue,
  isVolatileOverride,
  keyParams,
  splitOverrides,
  stableText,
  suggestBundleName,
  volatileParams,
} from './params-bundle.js';
import { isLoadableJsonFile, raceWithTimeout, workflowSignature } from './signature.js';
import { submitTracked } from './submit.js';
import { ingestMediaParams } from './ingest.js';
import { outputsDir } from './outputs.js';

/** 参数束根目录。 */
export const RECIPES_DIR = join(STATE_DIR, 'recipes');
/** 产物根目录（与 index.js 的 OUTPUT_DIR 是同一个位置；config.json 的 outputDir 说了算）。 */
export const OUTPUTS_DIR = outputsDir(STATE_DIR);
/** 两种束（= 存放目录，也是删除/读写的分区键）。 */
export const RECIPE_KINDS = ['image', 'video'];
/** 旧配方的备份目录（迁移脚本搬进去，不再加载）。 */
export const LEGACY_DIR = join(RECIPES_DIR, '_legacy');
/** 归档目录（未 pin 且长期未运行的束）。 */
export const TRASH_DIR = join(RECIPES_DIR, '_trash');
/** 旧 id → 新 id 的别名表。 */
export const MIGRATION_FILE = join(RECIPES_DIR, '_migration.json');

/**
 * 结构签名与超时等待已迁到 `signature.js`（判定内核，不 import 本项目其他模块，
 * 免得 recipes.js → submit.js → comfy.js 这条链反向成环）。
 * 这里保留同名 re-export：对外 API 与所有调用方一字不变。
 */
export { raceWithTimeout, workflowSignature };

/* ------------------------------------------------------------------ *
 * 目录与 id
 * ------------------------------------------------------------------ */

const KIND_DIR = { image: 'image', video: 'video' };
const OUTPUT_SUBDIR = { image: 'images', video: 'videos' };
const FALLBACK_EXT = { image: 'png', video: 'mp4' };

function normalizeKind(kind) {
  const clean = String(kind ?? '').trim().toLowerCase();
  if (!Object.hasOwn(KIND_DIR, clean)) throw new ComfyError(`参数束 kind 只能是 image 或 video，收到 ${String(kind)}`, 400);
  return clean;
}

function safeRecipeId(id) {
  const clean = String(id ?? '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (clean === '' || clean === '.' || clean === '..') throw new ComfyError(`参数束 id 不合法：${String(id)}`, 400);
  return clean;
}

/** 束目录：recipes/image 或 recipes/video。 */
export function recipeDir(kind) {
  return join(RECIPES_DIR, KIND_DIR[normalizeKind(kind)]);
}

/** 单个束的落盘路径。 */
export function recipeFile(kind, id) {
  return join(recipeDir(kind), `${safeRecipeId(id)}.json`);
}

/**
 * 旧接口保留：id = sha256(kind + ":" + name)。
 * 新模型的 id 由 `bundleId(kind, workflowId, params)` 派生（见 params-bundle.js）。
 * 这个函数只给迁移脚本与历史引用兜底，新代码不要用它派生束 id。
 */
export function recipeId(kind, name) {
  return createHash('sha256').update(`${normalizeKind(kind)}:${String(name)}`).digest('hex').slice(0, 16);
}

/** 旧 id → 新 id 的别名表（文件不存在或读不动 = 空表）。 */
export function recipeAliases() {
  try {
    const data = JSON.parse(readFileSync(MIGRATION_FILE, 'utf8'));
    const map = data !== null && typeof data === 'object' && data.map !== null && typeof data.map === 'object' ? data.map : data;
    const out = {};
    for (const [from, to] of Object.entries(map ?? {})) {
      if (typeof from === 'string' && typeof to === 'string' && from !== '' && to !== '') out[from] = to;
    }
    return out;
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ *
 * 落盘读写
 * ------------------------------------------------------------------ */

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trimText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeAliasList(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const item of list) {
    const text = trimText(item);
    if (text !== '' && !out.includes(text)) out.push(text);
  }
  return out;
}

function normalizeOutput(output, kind, fallbackType) {
  const wanted = trimText(output?.type) || trimText(fallbackType) || kind;
  const type = wanted.toLowerCase();
  if (!Object.hasOwn(OUTPUT_SUBDIR, type)) {
    throw new ComfyError(`参数束 output.type 只能是 image 或 video，收到 ${String(output?.type ?? fallbackType)}`, 400);
  }
  return { type };
}

/**
 * 束文件 → 内存对象（不读工作流，纯文件内容）。
 * 目录定 kind、文件名定 id：文件内部写着什么都不能改变它被怎么找到。
 */
function parseBundleFile(data, { kind, id, file, errors }) {
  if (!isPlainObject(data)) throw new Error('不是 JSON 对象');
  if (typeof data.id === 'string' && data.id !== '' && data.id !== id) {
    errors.push(`${file}：文件内 id「${data.id}」与文件名「${id}」不一致，按文件名处理`);
  }
  if (typeof data.kind === 'string' && data.kind !== '' && data.kind !== kind) {
    // 目录是唯一真相：video/ 里自称 image 的文件会出现在一组、却按另一组装不进运行链路。
    // 这种坏数据必须在这里就拒绝（loadRecipes 记 errors 跳过，readRecipe 直接 400）。
    throw new ComfyError(`${file}：文件内 kind「${data.kind}」与目录「${kind}」不一致`, 400);
  }
  const workflowId = trimText(data.workflowId);
  if (workflowId === '') throw new Error('缺少 workflowId（参数束必须属于某条工作流）');
  return {
    id,
    kind,
    workflowId,
    workflowSig: trimText(data.workflowSig),
    name: trimText(data.name) || id,
    label: trimText(data.label),
    aliases: normalizeAliasList(data.aliases),
    params: (isPlainObject(data.params) ? canonicalValue(data.params) : undefined) ?? {},
    defaults: (isPlainObject(data.defaults) ? canonicalValue(data.defaults) : undefined) ?? {},
    output: normalizeOutput(data.output, kind, ''),
    pinned: data.pinned === true,
    // 配方级扩展配置（H3/Qwen 的钩子会读）：不属于参数键，但要跟着束走。
    ...(isPlainObject(data.h3) ? { h3: data.h3 } : {}),
    ...(isPlainObject(data.qwen) ? { qwen: data.qwen } : {}),
    ...(isPlainObject(data.uiOverride) ? { uiOverride: data.uiOverride } : {}),
    updatedAt: trimText(data.updatedAt),
  };
}

/**
 * 列出参数束。名字命中走 id / name / label / aliases 的小写子串匹配。
 * @param {{kind?: string, name?: string, q?: string, workflowId?: string, params?: object,
 *   exact?: boolean, pinned?: boolean, limit?: number, offset?: number}} [options]
 * @returns {{items: object[], total: number, errors: string[]}}
 */
export function listRecipes(options = {}) {
  const settings = options === null || typeof options !== 'object' ? {} : options;
  const kind = trimText(settings.kind) === '' ? undefined : normalizeKind(settings.kind);
  const needle = trimText(settings.name ?? settings.q ?? settings.query).toLowerCase();
  const exact = settings.exact === true;
  const workflowId = trimText(settings.workflowId);
  const wantedParams = isPlainObject(settings.params) ? keyParams(settings.params) : {};
  const wantedParamText = stableText(wantedParams);
  const pinnedFilter = settings.pinned === true ? true : (settings.pinned === false ? false : undefined);
  const limit = Number.isInteger(settings.limit) && settings.limit >= 0 ? settings.limit : 0;
  const offset = Number.isInteger(settings.offset) && settings.offset > 0 ? settings.offset : 0;

  const errors = [];
  const items = [];
  // 工作流还在不在：列表要标 stale，前端才知道哪条束跑不了。一次读库列表，别逐条 stat。
  const liveWorkflows = new Set(listLibrary().map((item) => String(item.id ?? '')));
  for (const current of (kind === undefined ? RECIPE_KINDS : [kind])) {
    const dir = recipeDir(current);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!isLoadableJsonFile(name)) continue;
      const file = join(dir, name);
      const id = basename(name, '.json');
      try {
        const parsed = parseBundleFile(readJsonFile(file, null), { kind: current, id, file, errors });
        if (needle !== '') {
          const haystack = [parsed.id, parsed.name, parsed.label, ...parsed.aliases].join('\n').toLowerCase();
          if (exact) {
            const exactHit = [parsed.id, parsed.name, parsed.label, ...parsed.aliases]
              .some((text) => text !== '' && text.toLowerCase() === needle);
            if (!exactHit) continue;
          } else if (!haystack.includes(needle)) {
            continue;
          }
        }
        if (workflowId !== '' && parsed.workflowId !== workflowId) continue;
        if (pinnedFilter !== undefined && parsed.pinned !== pinnedFilter) continue;
        if (wantedParamText !== '{}' && stableText(keyParams(parsed.params)) !== wantedParamText) continue;
        // 签名可能因工作流被重建而漂移，那是 readRecipe 的精确判定；列表只做「工作流还在不在」。
        items.push({ ...parsed, stale: !liveWorkflows.has(parsed.workflowId) });
      } catch (error) {
        errors.push(`${file}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  items.sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? ''))
    || left.id.localeCompare(right.id));
  const total = items.length;
  const sliced = items.slice(offset, limit > 0 ? offset + limit : undefined);
  return { items: sliced, total, errors };
}

/**
 * 旧接口保留：loadRecipes 返回数组本身（数组上挂 errors），供 index.js 的 GET recipes 与工具复用。
 * @param {'image'|'video'|{kind?: string, name?: string, q?: string, workflowId?: string,
 *   params?: object, exact?: boolean, pinned?: boolean}} [options]
 */
export function loadRecipes(options) {
  const settings = typeof options === 'string' ? { kind: options } : (isPlainObject(options) ? options : {});
  const { items, errors } = listRecipes(settings);
  items.errors = errors;
  return items;
}

/** 按 id 找束文件（两个目录都找），返回 {kind, file} 或 null。 */
function locateBundle(id) {
  // 不是合法 id 的字符串（中文名、带空格的名字）在这里直接判「没有这个 id」，
  // 交给 resolveRecipeRef 走名称匹配；抛 400 会把「按名字查」整条路堵死。
  const clean = String(id ?? '').trim().replace(/[^a-zA-Z0-9._-]/g, '');
  if (clean === '' || clean === '.' || clean === '..') return null;
  const aliases = recipeAliases();
  const wanted = clean;
  const candidates = [wanted];
  if (typeof aliases[wanted] === 'string' && aliases[wanted] !== '') candidates.push(aliases[wanted].replace(/[^a-zA-Z0-9._-]/g, ''));
  for (const candidate of candidates) {
    if (candidate === '' || candidate === '.' || candidate === '..') continue;
    for (const kind of RECIPE_KINDS) {
      const file = recipeFile(kind, candidate);
      if (existsSync(file)) return { kind, id: candidate, file, aliased: candidate !== wanted, requested: wanted };
    }
  }
  return null;
}

/** 读工作流条目（不存在 → null）。 */
function safeReadLibrary(workflowId) {
  try {
    return readLibrary(workflowId);
  } catch {
    return null;
  }
}

/** detectOutputs 的第一命中（工作流里真有 SaveImage/SaveVideo 才算）。 */
function outputTypeOf(workflow, kind) {
  const found = detectOutputs(workflow);
  if (found.includes(kind)) return kind;
  return found[0] ?? kind;
}

/**
 * 束 + 工作流 + bind + 表单，运行与回填都要的那份完整视图。
 * @param {{id: string, kind: string, file: string}} located
 */
function hydrateBundle(located, errors) {
  const parsed = parseBundleFile(readJsonFile(located.file, null), {
    kind: located.kind, id: located.id, file: located.file, errors,
  });
  const lib = safeReadLibrary(parsed.workflowId);
  const workflow = lib !== null && isPlainObject(lib.workflow) ? lib.workflow : null;
  const liveSig = workflow === null ? '' : workflowSignature(workflow);
  const stale = workflow === null
    || (parsed.workflowSig !== '' && liveSig !== '' && parsed.workflowSig !== liveSig);
  // bind 一律以工作流为准：束自带 bind 是旧模型，读到时只当作兜底（迁移前的文件）。
  const workflowBind = lib === null ? {} : bindOf(lib);
  const fallbackBind = isPlainObject(readJsonFile(located.file, null)?.bind) ? readJsonFile(located.file, null).bind : {};
  const bind = Object.keys(workflowBind).length > 0
    ? workflowBind
    : (Object.keys(fallbackBind).length > 0 ? fallbackBind : deriveBind(workflow ?? {}));
  const recipe = {
    ...parsed,
    workflowId: parsed.workflowId,
    workflowSig: liveSig || parsed.workflowSig,
    workflow,
    bind,
    stale,
    nodeCount: workflow === null ? 0 : Object.keys(workflow).length,
    classes: workflow === null ? [] : [...new Set(Object.values(workflow)
      .filter((node) => node !== null && typeof node === 'object' && typeof node.class_type === 'string')
      .map((node) => node.class_type))],
    outputs: workflow === null ? [parsed.output.type] : (detectOutputs(workflow).length > 0 ? detectOutputs(workflow) : [parsed.output.type]),
    render: parsed.kind === 'video' ? 'graph' : 'form',
    aliasedFrom: located.aliased ? located.requested : '',
  };
  attachUi(recipe, errors);
  return recipe;
}

/**
 * 表单：显式 uiOverride 优先；否则按 params / bind / 工作流节点值推导。
 * 只补内存对象，不写盘（落盘走 saveRecipeUi）。
 */
function attachUi(recipe, errors) {
  if (isPlainObject(recipe.uiOverride)) {
    try {
      const normalized = normalizeUi(recipe.uiOverride);
      // 空表单 + 有 bind 是死路：迁移过来的旧配方带着一个 fields:[] 的表单，
      // 照它渲染创作台就是一片空白（参数一个都改不了）。这种情况退回按 bind 推导。
      if (normalized.fields.length > 0 || Object.keys(recipe.bind ?? {}).length === 0) {
        recipe.ui = normalized;
        return;
      }
      errors.push(`参数束 ${recipe.id}：uiOverride 没有字段而工作流有 ${Object.keys(recipe.bind).length} 个参数，已按 bind 推导表单`);
    } catch (error) {
      errors.push(`参数束 ${recipe.id}：uiOverride 不合法（${error instanceof Error ? error.message : String(error)}），已按 bind 推导`);
    }
  }
  try {
    // 默认值的优先级：结构性参数 > 运行时默认值（defaults）> 节点里烘死的值。
    // deriveUi 只看 recipe.params，而 prompt/seed/参考图 被拆进了 defaults ——
    // 不合并就会显示节点里的旧值（'BAKED'），前端原样回传时还会把这个旧值写回去。
    recipe.ui = deriveUi({
      ...recipe,
      params: { ...(isPlainObject(recipe.defaults) ? recipe.defaults : {}), ...(isPlainObject(recipe.params) ? recipe.params : {}) },
    });
  } catch (error) {
    errors.push(`参数束 ${recipe.id}：推导 ui 失败（${error instanceof Error ? error.message : String(error)}）`);
    recipe.ui = { version: 1, fields: [] };
  }
}

/**
 * 按 id 读一份完整束（含工作流图、bind、ui）。旧 id 会经别名表解析。
 * @param {string} id
 */
export function readRecipe(id) {
  const located = locateBundle(id);
  if (located === null) throw new ComfyError(`找不到参数束 ${id}`, 404);
  const errors = [];
  const recipe = hydrateBundle(located, errors);
  recipe.errors = errors;
  return recipe;
}

/**
 * 按引用解析：id → name 精确 → name 唯一模糊；多命中直接报错列候选。
 * @param {string} ref
 * @returns {object} readRecipe 的结果
 */
export function resolveRecipeRef(ref) {
  const text = trimText(ref);
  if (text === '') throw new ComfyError('需要参数束：id 或名称', 400);
  const byId = locateBundle(text);
  if (byId !== null) return readRecipe(byId.id);
  const byName = listRecipes({ name: text, exact: true });
  if (byName.items.length === 1) return readRecipe(byName.items[0].id);
  const fuzzy = byName.items.length === 0 ? listRecipes({ name: text }) : byName;
  if (fuzzy.items.length === 1) return readRecipe(fuzzy.items[0].id);
  if (fuzzy.items.length === 0) throw new ComfyError(`找不到参数束「${text}」（id 与名称都不匹配）`, 404);
  const names = fuzzy.items.slice(0, 6).map((item) => item.name + '（' + item.id + '）').join('、');
  throw new ComfyError(`「${text}」命中 ${fuzzy.items.length} 条参数束：${names}。请给更具体的名字或用 id。`, 400);
}

/* ------------------------------------------------------------------ *
 * 保存 / 删除
 * ------------------------------------------------------------------ */

/** 把旧配方的 bind 类字段（如果有）收好——只有迁移脚本会用到。 */
function legacyBindOf(input) {
  if (!isPlainObject(input.bind)) return undefined;
  return input.bind;
}

/**
 * 保存一份参数束。撞键（同一工作流 + 同一组结构性参数）时返回既有那条，不覆盖其参数与名字：
 * 这就是「填的参数一样 → 自动匹配为那条束」。名字不同则记进 aliases。
 *
 * @param {{kind: string, name?: string, label?: string, params?: object, workflowId?: string,
 *   workflow?: object, workflowName?: string, bind?: object, output?: object, pinned?: boolean,
 *   ui?: object, h3?: object, qwen?: object}} input
 * @returns {{id: string, kind: string, name: string, workflowId: string, workflowCreated: boolean,
 *   path: string, matched: boolean, aliases: string[], warnings: string[]}}
 */
export function saveRecipe(input = {}) {
  const warnings = [];
  const kind = normalizeKind(input.kind);
  // params 必须是对象：传字符串时以前静默当成 {}，存的是一条「没有参数」的束，
  // 调用方以为存进去了（实测 params:"not-an-object" → saved）。
  if (input.params !== undefined && input.params !== null && !isPlainObject(input.params)) {
    throw new ComfyError(`params 必须是对象（参数名 → 值），收到 ${typeof input.params}`, 400);
  }
  const params = isPlainObject(input.params) ? input.params : {};
  const keyOnly = keyParams(params);
  let workflowId = trimText(input.workflowId);
  let workflow = isPlainObject(input.workflow) ? input.workflow : null;
  let workflowCreated = false;

  // 1) 工作流：显式 id 优先；只给图就顺手存一条（拓扑冻结在 saveLibrary 里）。
  if (workflowId !== '') {
    const lib = safeReadLibrary(workflowId);
    if (lib === null) throw new ComfyError(`找不到工作流 ${workflowId}`, 404);
    if (workflow !== null && workflowSignature(workflow) !== workflowSignature(lib.workflow ?? {})) {
      throw new ComfyError(`参数束的图与工作流 ${workflowId} 结构不一致；参数束不存图，请只传 workflowId`, 400);
    }
    workflow = isPlainObject(lib.workflow) ? lib.workflow : null;
    if (input.bind !== undefined) {
      saveLibrary({
        id: workflowId,
        name: lib.name,
        note: lib.note,
        tags: lib.tags,
        workflow: workflow ?? {},
        bind: input.bind,
      });
    }
  } else {
    if (workflow === null || Object.keys(workflow).length === 0) {
      throw new ComfyError('参数束需要工作流：传 workflowId（推荐），或传 workflow 让插件先存成一条工作流', 400);
    }
    // 同一张图（拓扑相同）只该有一条工作流：参数值不同本来就是多组参数，正是参数束的用途。
    // 拓扑不同才新建 —— 结构冻结在 saveLibrary 里，撞了就报错。newCopy 明确要求独立条目时跳过复用。
    const forceNew = input.newCopy === true;
    const existingId = forceNew ? '' : findWorkflowByTopology(workflow);
    if (existingId !== '') {
      workflowId = existingId;
      if (legacyBindOf(input) !== undefined) {
        const lib = safeReadLibrary(existingId);
        saveLibrary({
          id: existingId,
          name: lib?.name ?? existingId,
          note: lib?.note ?? '',
          tags: lib?.tags ?? [],
          workflow,
          bind: input.bind,
        });
      }
    } else {
      const created = saveLibrary({
        name: trimText(input.workflowName) || trimText(input.label) || trimText(input.name) || '参数束的工作流',
        workflow,
        ...(legacyBindOf(input) === undefined ? {} : { bind: input.bind }),
      }, { newCopy: forceNew });
      workflowId = String(created.id);
      workflowCreated = !created.reused;
    }
  }
  if (workflow === null) throw new ComfyError(`工作流 ${workflowId} 没有节点图，无法建参数束`, 400);

  const workflowSig = workflowSignature(workflow);
  // 结构性参数必须能在工作流的 bind 里找到落点：找不到就拒绝写盘，而不是存下一条
  // 「看起来有 width、跑起来用节点默认值」的束。参数名规则（裸名优先、同名输入带节点前缀）
  // 由 deriveBind 决定，报错里把它列出来，省得用户猜。
  const libBind = (() => {
    const lib = safeReadLibrary(workflowId);
    const explicit = lib === null ? {} : bindOf(lib);
    return Object.keys(explicit).length > 0 ? explicit : deriveBind(workflow);
  })();
  const unboundKeys = Object.keys(keyOnly).filter((key) => !Object.hasOwn(libBind, key));
  if (unboundKeys.length > 0) {
    const available = Object.keys(libBind).slice(0, 12).join('、');
    throw new ComfyError(
      `参数 ${unboundKeys.join('、')} 在工作流 ${workflowId} 的 bind 里没有落点：存下去也是死参数。`
      + `可用参数名（前 12 个）：${available || '（这条工作流没有可用参数）'}`
      + '。同名输入出现在多个节点时会带节点前缀，例如 3.steps；参考 comfy_recipe_list 返回的 bind。',
      400,
    );
  }
  const id = bundleId(kind, workflowId, params);
  const output = normalizeOutput(input.output, kind, outputTypeOf(workflow, kind));
  const existingLocated = (() => {
    for (const current of RECIPE_KINDS) {
      const file = recipeFile(current, id);
      if (existsSync(file)) return { kind: current, file };
    }
    return null;
  })();
  const existing = existingLocated === null
    ? null
    : parseBundleFile(readJsonFile(existingLocated.file, null), {
      kind: existingLocated.kind, id, file: existingLocated.file, errors: warnings,
    });

  const requestedName = trimText(input.name);
  const name = existing !== null
    ? (existing.name || requestedName || id)
    : (requestedName !== '' ? requestedName : suggestBundleName(safeReadLibrary(workflowId)?.name, keyOnly));
  const aliases = existing === null ? normalizeAliasList(input.aliases) : existing.aliases.slice();
  if (existing !== null && requestedName !== '' && requestedName !== existing.name && requestedName !== existing.label
    && !aliases.includes(requestedName)) {
    aliases.push(requestedName);
  }

  // 撞键时的语义：参数与名字以既有为准，只补缺的运行时默认值与 pin 状态。
  const defaults = existing === null
    ? volatileParams(params)
    : { ...volatileParams(params), ...existing.defaults };
  const label = trimText(input.label) || (existing === null ? '' : existing.label);
  const pinned = typeof input.pinned === 'boolean' ? input.pinned : (existing === null ? false : existing.pinned);
  const uiOverride = isPlainObject(input.ui)
    ? normalizeUi(input.ui)
    : (existing === null ? undefined : existing.uiOverride);

  const payload = {
    id,
    kind,
    workflowId,
    workflowSig,
    name,
    ...(label === '' ? {} : { label }),
    ...(aliases.length === 0 ? {} : { aliases }),
    params: existing === null ? keyOnly : existing.params,
    ...(Object.keys(defaults).length === 0 ? {} : { defaults }),
    output: existing === null ? output : existing.output,
    pinned,
    ...(uiOverride === undefined ? {} : { uiOverride }),
    ...(isPlainObject(input.h3) ? { h3: input.h3 } : (existing?.h3 === undefined ? {} : { h3: existing.h3 })),
    ...(isPlainObject(input.qwen) ? { qwen: input.qwen } : (existing?.qwen === undefined ? {} : { qwen: existing.qwen })),
    updatedAt: new Date().toISOString(),
  };
  const file = recipeFile(kind, id);
  writeJson(file, payload);
  if (existing !== null && requestedName !== '' && requestedName !== name) {
    warnings.push(`参数组合已存在参数束「${name}」（${id}），已复用并把「${requestedName}」记作别名`);
  } else if (existing !== null) {
    warnings.push(`参数组合已存在参数束「${name}」（${id}），已复用`);
  }
  if (existing !== null && input.output !== undefined && isPlainObject(input.output)
    && normalizeOutput(input.output, kind, '').type !== existing.output.type) {
    warnings.push(
      `既有束的产物类型是 ${existing.output.type}，本次传的 ${normalizeOutput(input.output, kind, '').type} 未采用（产物类型不同就不是同一条束，要新建）`,
    );
  }
  return {
    id,
    kind,
    name,
    workflowId,
    workflowCreated,
    path: file,
    matched: existing !== null,
    aliases,
    warnings,
  };
}

/**
 * 兼容旧调用点：旧签名是 {kind, name, workflow, bind, output}。
 * 新实现把 workflow 先存成工作流再建束，返回值补 saved 形状。
 */
export function assertRecipeRebindable(recipe = {}) {
  const kind = normalizeKind(recipe.kind);
  const name = trimText(recipe.name);
  if (name === '') throw new ComfyError('参数束需要 name', 400);
  if (!isPlainObject(recipe.workflow) || Object.keys(recipe.workflow).length === 0) {
    throw new ComfyError('参数束需要非空 workflow', 400);
  }
  return { kind, name, id: bundleId(kind, trimText(recipe.workflowId) || 'pending', recipe.params ?? {}) };
}

/** 只改表单：写 uiOverride，其他字段一个字节不动。 */
export function saveRecipeUi(id, ui) {
  const located = locateBundle(id);
  if (located === null) throw new ComfyError(`找不到参数束 ${id}`, 404);
  const data = readJsonFile(located.file, null);
  if (!isPlainObject(data)) throw new ComfyError(`参数束 ${id} 的文件读不动`, 500);
  const normalized = normalizeUi(ui);
  const payload = { ...data, uiOverride: normalized, updatedAt: new Date().toISOString() };
  writeJson(located.file, payload);
  return { id: located.id, kind: located.kind, path: located.file, ui: normalized };
}

/** 设置/取消 pin。 */
export function setRecipePinned(id, pinned) {
  const located = locateBundle(id);
  if (located === null) throw new ComfyError(`找不到参数束 ${id}`, 404);
  const data = readJsonFile(located.file, null);
  if (!isPlainObject(data)) throw new ComfyError(`参数束 ${id} 的文件读不动`, 500);
  const flag = pinned === true;
  writeJson(located.file, { ...data, pinned: flag, updatedAt: new Date().toISOString() });
  return { id: located.id, kind: located.kind, pinned: flag, path: located.file };
}

/**
 * 记一次活动：跑完一次就把 updatedAt 刷新。
 * 归档判据是「30 天没活动」，而 updatedAt 是保存 + 运行两条路共同写入的那个时间戳。
 * 永不抛错 —— 产物已经落盘，时间戳写不进去不该把一次成功的运行打成失败。
 */
export function touchRecipe(id) {
  try {
    const located = locateBundle(id);
    if (located === null) return false;
    const data = readJsonFile(located.file, null);
    if (!isPlainObject(data)) return false;
    writeJson(located.file, { ...data, updatedAt: new Date().toISOString() });
    return true;
  } catch {
    return false;
  }
}

/**
 * 把指向某条束的别名条目删掉（删束时同步）。
 *
 * 别名表以前只增不删：deleteRecipe / archiveIdleBundles 之后映射还在，
 * 于是 readRecipe(旧 id) 永远 404，而 `_migration.json` 看起来仍然有效（实测积了 10 条悬挂）。
 */
function pruneAliasEntries(targetId) {
  const map = recipeAliases();
  const kept = Object.entries(map).filter(([, to]) => String(to) !== String(targetId));
  if (kept.length === Object.keys(map).length) return [];
  const dropped = Object.entries(map).filter(([, to]) => String(to) === String(targetId)).map(([from]) => from);
  try {
    writeJson(MIGRATION_FILE, {
      version: 2,
      at: new Date().toISOString(),
      note: '旧配方 id → 参数束 id。readRecipe / resolveRecipeRef 按这张表解析旧 id。',
      map: Object.fromEntries(kept),
    });
  } catch {
    /* 别名表写不动不该让删除失败：文件已经删了 */
  }
  return dropped;
}

/**
 * 删一份束（不动工作流，也不动已生成的产物）。
 * @returns {{id: string, kind: string, deleted: boolean, path: string}}
 */
export function deleteRecipe(id) {
  const located = locateBundle(id);
  if (located === null) throw new ComfyError(`找不到参数束 ${id}`, 404);
  unlinkSync(located.file);
  const prunedAliases = pruneAliasEntries(located.id);
  return { id: located.id, kind: located.kind, deleted: true, path: located.file, prunedAliases };
}

/** 束文件路径（对外：删除方在动文件前写 tombstone 用）。 */
export function recipeFilePath(id) {
  const located = locateBundle(id);
  if (located === null) throw new ComfyError(`找不到参数束 ${id}`, 404);
  return located.file;
}

/**
 * 某条工作流下的全部束：先按 workflowId 精确找；找不到再按结构签名兜底
 * （删除方手里的可能是 wf-<签名>，也可能是一张刚算出来的裸签名）。
 */
function bundlesMatching(ref) {
  const text = trimText(ref);
  if (text === '') return [];
  const byWorkflow = listRecipes({ workflowId: text }).items;
  if (byWorkflow.length > 0) return byWorkflow;
  const bare = text.replace(/^wf-/i, '').toLowerCase();
  return listRecipes().items.filter((item) => {
    const sig = trimText(item.workflowSig).toLowerCase();
    return sig !== '' && (sig === bare || 'wf-' + sig === text.toLowerCase());
  });
}

/** 某条工作流下的全部束 id（工作流删除时的连坐清单）。 */
export function recipeIdsBySignature(workflowId) {
  return bundlesMatching(workflowId).map((item) => item.id);
}

/**
 * 删掉一条工作流名下的全部束。
 * @param {string} workflowId 库 id / wf-<签名> / 裸签名
 * @param {(id: string) => object} [removeRecipe] 测试钩子，默认 deleteRecipe
 */
export function deleteRecipesBySignature(workflowId, removeRecipe = deleteRecipe) {
  const wanted = trimText(workflowId);
  const hits = bundlesMatching(wanted);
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

/** 归档未 pin 且超过 N 天没更新的束（不删产物）。 */
export function archiveIdleBundles(days = 30) {
  const limitMs = Date.now() - Math.max(1, Number(days) || 30) * 86_400_000;
  const moved = [];
  for (const item of listRecipes().items) {
    if (item.pinned) continue;
    const at = Date.parse(item.updatedAt || '');
    if (!Number.isFinite(at) || at > limitMs) continue;
    const from = recipeFile(item.kind, item.id);
    const to = join(TRASH_DIR, item.kind, basename(from));
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    moved.push({ id: item.id, kind: item.kind, from, to });
  }
  return moved;
}

/* ------------------------------------------------------------------ *
 * 运行
 * ------------------------------------------------------------------ */

/** 运行时占用的参数名：bind 里不许出现，否则 recipe 对象/超时会被当成节点输入写进工作流。 */
const RESERVED_PARAMS = new Set(['recipe', 'wait_seconds']);

/**
 * 缺省判定：undefined / null / 空串 / 空数组 / 空对象 一律等于「这次没给这个参数」。
 *
 * 以前只拦 undefined，于是 `seed: ''` 会一路走到 coerceInputValue → `Number('') === 0`
 * 被静默写成确定种子；`negative_prompt: {}` 直接把对象写进 STRING 输入；`image: []` 六道关全过，
 * 最后由 ComfyUI 报「指向不存在的节点 undefined」。空值必须在写节点之前就统一掉。
 */
function isMissingValue(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/**
 * 把参数写进 workflow 对应节点的 inputs。
 * bind 写成 { 参数名: "节点id.输入名" }，新模型里它来自工作流条目。
 * 节点 id 不存在时直接抛错并点名——静默忽略只会让人对着一个没生效的参数查半天。
 */
export function applyBind(recipe, params = {}, nodes = undefined) {
  const workflow = JSON.parse(JSON.stringify(recipe.workflow ?? {}));
  const ids = Object.keys(workflow);
  if (ids.length === 0) throw new ComfyError(`参数束 ${recipe.id ?? ''} 的工作流为空`, 400);
  const bind = recipe.bind ?? {};
  const applied = [];
  const skipped = [];
  for (const [param, target] of Object.entries(bind)) {
    if (RESERVED_PARAMS.has(param)) continue;
    const spec = String(target);
    const dot = spec.indexOf('.');
    const nodeId = dot > 0 ? spec.slice(0, dot) : '';
    const inputName = dot > 0 ? spec.slice(dot + 1) : '';
    if (nodeId === '' || inputName === '') {
      throw new ComfyError(`参数束 ${recipe.id ?? ''} 的 bind「${param} → ${spec}」不是 "节点id.输入名" 形式`, 400);
    }
    if (!Object.hasOwn(workflow, nodeId)) {
      throw new ComfyError(
        `参数束 ${recipe.id ?? ''} 的 bind「${param} → ${spec}」指向不存在的节点 ${nodeId}（工作流里只有 ${ids.join(', ')}）`,
        400,
      );
    }
    if (!Object.hasOwn(params, param) || isMissingValue(params[param])) {
      skipped.push(param);
      continue;
    }
    const node = workflow[nodeId];
    node.inputs = { ...(node.inputs ?? {}), [inputName]: params[param] };
    applied.push({ param, nodeId, inputName, value: params[param] });
  }
  // 反过来也要查一遍：params 里有、bind 里没有的键会被静默丢掉（用户看到束里写着 40，
  // 实际跑的是节点里的 20）。结构性参数一个都不能丢，交给调用方决定是拒绝还是警告。
  const unbound = Object.keys(params).filter((key) => !isMissingValue(params[key])
    && !RESERVED_PARAMS.has(key)
    && !Object.hasOwn(bind, key));
  // 拿到节点 schema 时顺带校验输入名与类型；没有 schema 就只做结构校验。
  conformBind(workflow, applied, nodes);
  return { workflow, applied, skipped, unbound };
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
    if (!def) continue;
    const required = def.input?.required ?? {};
    const optional = def.input?.optional ?? {};
    const spec = required[item.inputName] ?? optional[item.inputName];
    if (!spec) {
      const known = [...Object.keys(required), ...Object.keys(optional)];
      throw new ComfyError(
        `参数束的 bind「${item.param} → ${item.nodeId}.${item.inputName}」里的输入 ${item.nodeId}.${item.inputName} 不在 schema 中（可用：${known.join(', ')}）`,
        400,
      );
    }
    const value = coerceInputValue(spec, unwrapSingleValue(spec, item.value, `${item.nodeId}.${item.inputName}`), `${item.nodeId}.${item.inputName}`);
    node.inputs = { ...(node.inputs ?? {}), [item.inputName]: value };
    item.value = value;
  }
}

/**
 * 单值输入收数组时取首元素。
 *
 * ComfyUI 用 `[nodeId, slot]` 这种两元数组表示「连线」。把 `["C:\\a.png"]` 原样写进
 * LoadImage.image（COMBO，单值）时，ComfyUI 会把它当连线解析 → 报「指向不存在的节点」，
 * 而 ui 那边 `images` 字段又天然收数组，两条规则一对撞就是死循环。
 * 这里按 schema 判定：单值输入 + 长度 1 → 取首元素；长度 >1 → 明确报错（多图塞单图是数据错误）。
 */
function unwrapSingleValue(spec, value, where) {
  if (!Array.isArray(value)) return value;
  const flat = compactTypeSpec(spec);
  const single = flat.kind === 'combo' || flat.kind === 'string'
    || flat.kind === 'int' || flat.kind === 'float' || flat.kind === 'boolean';
  if (!single) return value;
  if (value.length === 1) return value[0];
  if (value.length === 0) return value;
  throw new ComfyError(
    `bind 目标 ${where} 只接受单个值，收到 ${value.length} 个（${value.slice(0, 3).map(String).join('、')}…）；`
    + '多图请用多图输入，或把这张参数束拆成单图',
    400,
  );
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
 * 配方生效的 ui 段：显式写了就用它，否则按 params/bind 推导。
 */
function effectiveUi(recipe) {
  return isPlainObject(recipe.ui) ? recipe.ui : deriveUi(recipe);
}

/**
 * 生效参数 = 束的运行时默认值 + 束的结构参数 ∪ 调用方参数（调用方优先）。
 * 快照顺序与旧模型一致：默认值打底，调用方覆盖。
 */
function effectiveParams(recipe, ui, params) {
  const merged = {};
  if (isPlainObject(recipe.defaults)) Object.assign(merged, recipe.defaults);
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
    throw new ComfyError(`参数束 ${recipe.id ?? ''} 的参数不合法：${verdict.errors.join('；')}`, 400);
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

/** 配方对象（内联）也补齐 bind/params：内联调用同样只允许白名单覆盖。 */
function resolveInline(input) {
  if (!isPlainObject(input)) throw new ComfyError('需要参数束：id、名称或束对象', 400);
  const kind = normalizeKind(input.kind);
  if (!isPlainObject(input.workflow) || Object.keys(input.workflow).length === 0) {
    throw new ComfyError('内联参数束需要非空 workflow', 400);
  }
  return {
    ...input,
    id: trimText(input.id) || `inline-${kind}`,
    kind,
    params: isPlainObject(input.params) ? canonicalValue(input.params) : {},
    defaults: isPlainObject(input.defaults) ? canonicalValue(input.defaults) : {},
    bind: isPlainObject(input.bind) ? input.bind : deriveBind(input.workflow),
    output: normalizeOutput(input.output, kind, outputTypeOf(input.workflow, kind)),
  };
}

/**
 * 跑一份参数束。
 * @param {{recipe: string|object, wait_seconds?: number}} input 其余键是运行时白名单覆盖。
 * @returns {Promise<{taskId: string, filePath: string, sha256: string, playbackUrl: string}>}
 */
export async function runRecipe(input = {}, hooks = {}) {
  const raw = input.recipe;
  const recipe = typeof raw === 'string' ? resolveRecipeRef(raw) : resolveInline(raw);
  if (recipe.stale === true) {
    throw new ComfyError(
      `参数束 ${recipe.id} 的工作流 ${recipe.workflowId} 已不存在或结构与快照不一致；`
      + '束不存图，请恢复该工作流，或用同结构的工作流重建这条束',
      400,
    );
  }
  const type = recipe.output.type;

  // 运行时只放行「这一次画什么」的覆盖；结构参数要改就新建束（否则跑的东西没有对应的束）。
  const overrides = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'recipe' || key === 'wait_seconds') continue;
    if (value === undefined) continue;
    overrides[key] = value;
  }
  const split = splitOverrides(overrides);
  // 宽容一层：把「值本来就等于束里固化的值」的结构性参数当成重复提交（前端把整张表单
  // 原样回传就会这样），不报错也不覆盖；只有真改值的结构性参数才拒绝。
  const rejected = split.rejected.filter((key) => {
    const stored = recipe.params !== null && typeof recipe.params === 'object' ? recipe.params[key] : undefined;
    if (stored === undefined) return true;
    return stableText(canonicalValue(stored)) !== stableText(canonicalValue(overrides[key]));
  });
  if (rejected.length > 0) {
    throw new ComfyError(
      `参数 ${rejected.join('、')} 属于结构性参数，不能单次覆盖（那样跑出来的东西就没有对应的参数束了）。`
      + '要固化就新建一条束；能临时覆盖的：prompt / negative / seed / 参考图 / wait_seconds / duration_seconds。',
      400,
    );
  }
  const params = { ...(recipe.defaults ?? {}), ...(recipe.params ?? {}), ...split.overrides };

  // 超时先算：wait_seconds 不合法要在建连与入队之前就炸。
  const timeoutMs = resolveTimeoutMs(input.wait_seconds, type);
  // 先应用 bind：指错节点要在联网之前就炸，测试也不必等端口探测。
  const bound = applyBind(recipe, params);
  // 结构性参数在 bind 里找不到落点 = 这条束跑出来的不是它写的样子，宁可报错也不静默跑默认值。
  const looseKeys = bound.unbound.filter((key) => !isVolatileOverride(key, params[key]));
  // volatile（prompt/seed/参考图）没落点不致命，但必须说出来：以前完全静默，
  // 用户以为换了提示词/换了参考图，实际节点里还是烘死的旧值。
  const looseVolatile = bound.unbound.filter((key) => isVolatileOverride(key, params[key]));
  const volatileWarnings = looseVolatile.map(
    (key) => `参数 ${key} 在这条工作流的 bind 里没有落点，本次运行不会生效（节点保留原值）`,
  );
  if (looseKeys.length > 0) {
    const available = Object.keys(recipe.bind ?? {}).slice(0, 12).join('、');
    throw new ComfyError(
      `参数束 ${recipe.id} 的参数 ${looseKeys.join('、')} 在 bind 里没有落点，跑起来只会用节点默认值。`
      + `可用参数名（前 12 个）：${available || '（空）'}`,
      400,
    );
  }
  if (typeof hooks.validate === 'function') {
    await hooks.validate({ recipe, params });
  }
  assertParamsMatchUi(recipe, params);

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
    nodes = undefined;
  }
  conformBind(bound.workflow, bound.applied, nodes);
  const ingested = await ingestMediaParams({ recipe, workflow: bound.workflow, params, client, nodes });
  if (typeof hooks.prepare === 'function') {
    await hooks.prepare({ recipe, workflow: bound.workflow, params, client });
  }

  const prepared = stripEditorFields(normalizeWorkflow(bound.workflow, nodes));
  const report = validateWorkflow(prepared, nodes);
  if (report.errors.length > 0) {
    throw new ComfyError(`参数束 ${recipe.id} 的工作流校验失败：${report.errors.slice(0, 6).join('；')}`, 400);
  }

  const submitted = await submitTracked({
    workflow: prepared,
    origin: hooks.origin === 'ui' ? 'ui' : 'tool',
    source: 'recipe',
    recipe: recipe.id,
    params,
    workflowSig: workflowSignature(prepared),
    waitSeconds: 0,
  }, {
    client,
    waitForPrompt: wait,
    stateDir: typeof hooks.stateDir === 'string' && hooks.stateDir !== '' ? hooks.stateDir : STATE_DIR,
    onBeforeSubmit: (run) => rememberJob({
      promptId: run.promptId,
      at: run.at,
      workflowName: `bundle:${recipe.name ?? recipe.id}`,
      nodeCount: Object.keys(prepared).length,
    }),
  });
  const taskId = submitted.promptId.replace(/[^A-Za-z0-9_-]/g, '');
  // 入队即算一次活动：归档判据看 updatedAt，不刷新的话「30 天没跑过」会误伤刚跑过的束。
  touchRecipe(recipe.id);

  const spot = await queuePosition(client, taskId);
  if (spot.state === 'pending' && (spot.ahead > 0 || spot.running > 0)) {
    return {
      taskId,
      pending: true,
      earlyReturn: spot.ahead > 0 ? 'ahead' : 'busy',
      queuedAhead: spot.ahead,
      queuePosition: spot.ahead + 1,
      timeoutMs,
      submittedAt: new Date().toISOString(),
      ingested: ingested.uploaded,
      bundle: { id: recipe.id, name: recipe.name },
    };
  }

  const donePromise = submitted !== null && typeof submitted === 'object' ? submitted.done : undefined;
  if (donePromise === undefined) {
    throw new ComfyError(`参数束 ${recipe.id} 的提交没有交回收集链（submitTracked 未返回 done）`, 500);
  }
  const result = await raceWithTimeout(donePromise, timeoutMs);
  if (result === null || result.status === 'timeout') {
    if (hooks.returnPending === true) {
      return {
        taskId, pending: true, timeoutMs, submittedAt: new Date().toISOString(),
        ingested: ingested.uploaded, bundle: { id: recipe.id, name: recipe.name },
      };
    }
    throw new ComfyError(`参数束 ${recipe.id} 超时未完成，任务 ${taskId} 仍在 ComfyUI 队列里；可用 comfy_monitor 带 prompt_id 继续查`, 504);
  }
  if (result.status === 'error') {
    throw new ComfyError(`参数束 ${recipe.id} 执行失败：${result.error ?? 'ComfyUI 未给出原因'}`, 500);
  }
  const slots = Array.isArray(result.outputs) ? result.outputs : [];
  const picked = slots.find((item) => item.kind === type && typeof item.file === 'string' && item.file !== '')
    ?? slots.find((item) => typeof item.file === 'string' && item.file !== '');
  if (picked === undefined) {
    const seen = slots.map((item) => item.kind).join(', ') || '（没有产物）';
    throw new ComfyError(`参数束 ${recipe.id} 没有产出 ${type}，ComfyUI 输出的是：${seen}`, 500);
  }
  const bytes = readFileSync(picked.file);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    taskId,
    filePath: picked.file,
    sha256,
    playbackUrl: `/api/comfy-studio/output?id=${encodeURIComponent(picked.id)}`,
    timeoutMs,
    warnings: [...report.warnings, ...volatileWarnings],
    ingested: ingested.uploaded,
    bundle: { id: recipe.id, name: recipe.name },
  };
}

/* ------------------------------------------------------------------ *
 * 展示辅助（前端分组 / 名字兜底）
 * ------------------------------------------------------------------ */

/**
 * 给「只存在于束里的图」起一个可读名字（旧模型的兜底，改束模型后仍留给前端分组用）。
 */
export function baseWorkflowName(recipes, nodeCount) {
  const list = Array.isArray(recipes) ? recipes : [];
  const labels = list.map((item) => (item && typeof item.label === 'string' ? item.label : '').trim())
    .filter((text) => text !== '');
  const count = list.length;
  const nodes = Number(nodeCount) || 0;
  if (labels.length === 0) {
    const named = list.map((item) => (item && typeof item.name === 'string' ? item.name.trim() : ''))
      .filter((text) => text !== '');
    if (named.length > 0) return named[0] + (count > 1 ? ' 等 ' + count + ' 条参数束' : '');
    return '参数束 · ' + nodes + ' 节点';
  }
  const sorted = labels.slice().sort((a, b) => a.localeCompare(b, 'zh'));
  if (labels.length === 1) return sorted[0];
  let prefix = sorted[0];
  for (const label of sorted) {
    while (prefix !== '' && !label.startsWith(prefix)) prefix = prefix.slice(0, -1);
    if (prefix === '') break;
  }
  const cut = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('·'), prefix.lastIndexOf('-'), prefix.lastIndexOf('_'));
  const head = (cut >= 3 ? prefix.slice(0, cut) : prefix).trim();
  if (head.length >= 6) return head + ' · ' + count + ' 条参数束';
  const first = sorted[0];
  const short = first.length > 24 ? first.slice(0, 24) + '…' : first;
  return short + ' 等 ' + count + ' 条参数束';
}

/**
 * 按工作流分组：工作流是本体，参数束是它下面的参数组合。
 * 分组键优先 workflowId（唯一），历史数据没有 workflowId 时退回结构签名。
 */
export function groupRecipes(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();
  for (const item of list) {
    const key = trimText(item.workflowId)
      || (typeof item.workflowSig === 'string' && item.workflowSig !== '' ? 'wf-' + item.workflowSig : 'unknown');
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        workflowId: key,
        signature: typeof item.workflowSig === 'string' ? item.workflowSig : '',
        nodeCount: Number(item.nodeCount) || 0,
        classes: Array.isArray(item.classes) ? item.classes : [],
        kinds: [],
        recipes: [],
      });
    }
    const group = map.get(key);
    group.recipes.push({
      id: item.id, kind: item.kind, name: item.name, label: item.label,
      pinned: item.pinned === true, stale: item.stale === true,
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
