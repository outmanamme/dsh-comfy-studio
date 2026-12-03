/**
 * 参数束（params bundle）判定内核：参数规范化、唯一键、id 派生、运行时覆盖白名单。
 *
 * 为什么单独一个文件：recipes.js 要 → 它，index.js 要 → 它，迁移脚本与 DB 侧车也要同一套口径。
 * 这里是纯函数，不碰磁盘、不发请求、不 import 本项目其它模块（与 signature.js 同一条纪律），
 * 否则 recipes.js → submit.js → comfy.js 那条链会反向成环。
 *
 * 模型（2026-11-24 重构）：
 *   参数束 = 某个工作流 + 一组结构性参数。束不再内嵌节点图、不再自带 bind、不再自带 ui：
 *   图与 bind 都在工作流库条目上。束的身份由「工作流 + 参数组合」派生，参数填得一模一样
 *   就是同一条束（撞键复用），名字只是标签。
 */
import { createHash } from 'node:crypto';

/**
 * 不进唯一键的运行时参数。它们的取值天然每次不同（提示词、随机种子、参考图），
 * 算进键里会让「每次出图都是一条新束」，自动匹配永远不命中。
 *
 * 决定口径的人话版本：结构性参数（模型 / lora / 尺寸 / 时长 / 步数 / cfg / sampler）进键，
 * 「这一次画什么」的参数（prompt / negative / seed / 参考图）不进键。
 */
export const VOLATILE_KEYS = new Set([
  'prompt',
  'positive',
  'positive_prompt',
  'negative',
  'negative_prompt',
  'seed',
  'noise_seed',
  'wait_seconds',
  'recipe',
]);

/**
 * 仍进唯一键、但允许单次运行覆盖的键。
 *
 * 时长是唯一一个这么处理的：它决定「这一次跑多长」，却又便宜、常调、不影响图的结构。
 * 以前它和模型/尺寸一样被锁死，想跑 17 秒只有「新建一条束」一条路，agent 一遇到
 * 拒绝就退回现成的 15 秒束——用户看到的就是「改不动时长」。
 *
 * 注意 VOLATILE_KEYS 与这里刻意分开：bundleKey 仍然把 duration_seconds 算进去，
 * 15 秒束和 17 秒束还是两条不同的束，只是同一条束可以被这次调用临时拉长/缩短。
 */
export const RUNTIME_OVERRIDABLE_KEYS = new Set([
  'duration_seconds',
]);

/**
 * 参考图类键名的词干白名单（不是正则）。
 *
 * 曾经用 `(image|images|mask|...)` 的子串正则判媒体键，`image_mode` 命中 `image_` 被误当成参考图：
 * 不进唯一键、还能单次覆盖 → turbo 与 quality 撞同一个 id，第二次保存静默丢值（实测同一 id）。
 * 现在按「叶子键名」判定：剥掉嵌套前缀与末尾数字后缀，整段必须等于白名单里的词。
 */
const MEDIA_STEMS = new Set([
  'image',
  'images',
  'mask',
  'reference_image',
  'ref_image',
  'ref_images',
  'first_frame',
  'last_frame',
  'init_image',
  'input_image',
  'image_path',
]);

/** 叶子键名去掉槽位后缀后的词干（ref_images.ref_image_0 → ref_image）。 */
function mediaStem(key) {
  const leaf = String(key).split('.').pop() ?? '';
  const bare = leaf.replace(/\[[^\]]*\]/g, '').replace(/_\d+$/, '');
  return MEDIA_STEMS.has(bare.toLowerCase()) ? bare : '';
}

/** 本地媒体路径（与 ingest.js 的 isLocalMediaPath 同口径的窄版：只看扩展名）。 */
const MEDIA_EXT = /\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|mkv)$/i;

/** 值是不是「一张图 / 一段视频」。 */
export function looksLikeMedia(value) {
  return typeof value === 'string' && MEDIA_EXT.test(value.trim());
}

/**
 * 某个参数是否参与唯一键。
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isKeyParam(key, value) {
  if (typeof key !== 'string' || key === '') return false;
  if (VOLATILE_KEYS.has(key)) return false;
  // 点号 / 方括号是嵌套键的展平写法（ref_images.ref_image_0、lora[0].name）：按最内层词干判。
  const leaf = key.split('.').pop() ?? key;
  const bare = leaf.replace(/\[[^\]]*\]$/, '');
  if (VOLATILE_KEYS.has(leaf) || VOLATILE_KEYS.has(bare)) return false;
  if (mediaStem(key) !== '') return false;
  if (looksLikeMedia(value)) return false;
  return true;
}

/**
 * 数值/字符串归一：0.8 与 "0.80" 必须落到同一个键上，否则「填了一样的参数」会被判成两条束。
 * 浮点保留 6 位（够覆盖 lora 强度 / cfg 的精度，又不让 0.30000000000000004 这种浮点噪声分裂键）。
 *
 * 归一覆盖的写法差异（每一条都对应一种真实输入）：
 *   数字串 "1024" / "+5" / ".5" / "1e3" / " 8 "  → 数字
 *   布尔串 "true" / "FALSE"                      → 布尔
 *   字符串 Unicode NFC                            → 同一个词（macOS 输入法会输出 NFD）
 * 返回 undefined = 这个值不参与唯一键（空数组、空对象、null）。
 */
function normalizeScalar(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    if (Number.isInteger(value)) return Object.is(value, -0) ? 0 : value;
    const rounded = Number(value.toFixed(6));
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (text === '') return '';
    // 布尔串按布尔处理："true" 与 true 是同一次运行（ComfyUI 的 BOOLEAN 输入两种都收）。
    if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
    // 纯数字串按数字处理（含正号、前导小数点、指数）：
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text)) {
      const number = Number(text);
      if (Number.isFinite(number)) return normalizeScalar(number);
    }
    // NFC：同一个汉字/带音标字符的两种编码不该分裂成两条束。
    return text.normalize('NFC');
  }
  if (typeof value === 'boolean') return value;
  return value;
}

/**
 * 递归归一：对象键排序、数组元素按稳定串排序（lora 槽位顺序不同不等于不同配置）。
 * 排序是为了让「同一组参数、不同书写顺序」落到同一个键：唯一性在这里必须可交换。
 *
 * 空容器与 null 一律折叠成 undefined（= 这个键不参与唯一键）：
 * `{a: []}` / `{a: {}}` / `{a: null}` 与「根本没有 a」在同一次运行里没有区别，
 * 判成两条束会让「填了一样的参数」反复分裂。
 */
export function canonicalValue(value) {
  if (Array.isArray(value)) {
    const items = value.map(canonicalValue).filter((item) => item !== undefined);
    if (items.length === 0) return undefined;
    items.sort((left, right) => {
      // 按码点比较而不是 localeCompare：后者依赖 ICU 版本，同一份配置在不同机器上可能排出不同顺序 → 不同 id。
      const a = stableText(left);
      const b = stableText(right);
      if (a === b) return 0;
      return a < b ? -1 : 1;
    });
    return items;
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const next = canonicalValue(value[key]);
      if (next !== undefined) out[key] = next;
    }
    return Object.keys(out).length === 0 ? undefined : out;
  }
  if (value === undefined || value === null) return undefined;
  return normalizeScalar(value);
}

/** 稳定串（对象键已排序，数组已排序）：只用于比较与排序，不落盘。 */
export function stableText(value) {
  return JSON.stringify(value ?? null);
}

/**
 * 参与唯一键的参数子集（已归一、已排序）。
 * @param {object} params
 * @returns {Record<string, unknown>}
 */
export function keyParams(params) {
  const out = {};
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return out;
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (!isKeyParam(key, value)) continue;
    const next = canonicalValue(value);
    if (next === undefined) continue;
    out[key] = next;
  }
  return out;
}

/** 不进唯一键的参数（运行时每次可覆盖的那部分，束里只作为默认值保存）。 */
export function volatileParams(params) {
  const out = {};
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return out;
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (isKeyParam(key, value)) continue;
    const next = canonicalValue(value);
    if (next === undefined) continue;
    out[key] = next;
  }
  return out;
}

/**
 * 唯一键串：`kind#workflowId#<canonical key params>`。
 * @param {string} kind
 * @param {string} workflowId
 * @param {object} params
 * @returns {string}
 */
export function bundleKey(kind, workflowId, params) {
  return String(kind) + '#' + String(workflowId) + '#' + stableText(keyParams(params));
}

/**
 * 束 id = 唯一键的 sha256 前 16 位，前缀 `b`。
 * 同一工作流 + 同一组结构性参数必得同一个 id —— 这就是「自动匹配」的全部实现。
 * @returns {string}
 */
export function bundleId(kind, workflowId, params) {
  return 'b' + createHash('sha256').update(bundleKey(kind, workflowId, params)).digest('hex').slice(0, 16);
}

/**
 * 运行时允许的临时覆盖键：束里固化的结构参数不允许单次覆盖（那样跑的东西就没有对应的束了）。
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isVolatileOverride(key, value) {
  if (typeof key !== 'string' || key === '') return false;
  if (VOLATILE_KEYS.has(key)) return true;
  const leaf = key.split('.').pop() ?? key;
  const bare = leaf.replace(/\[[^\]]*\]$/, '');
  if (VOLATILE_KEYS.has(leaf) || VOLATILE_KEYS.has(bare)) return true;
  // 进键但可临时覆盖的键（时长）：仍按「结构性参数」参与束身份，只是不锁死这一次运行。
  if (RUNTIME_OVERRIDABLE_KEYS.has(key) || RUNTIME_OVERRIDABLE_KEYS.has(leaf) || RUNTIME_OVERRIDABLE_KEYS.has(bare)) return true;
  return looksLikeMedia(value) || mediaStem(key) !== '';
}

/**
 * 把调用方参数拆成「允许的临时覆盖」与「应当固化进束、必须新建束」的两组。
 * @param {object} params
 * @returns {{overrides: object, rejected: string[]}}
 */
export function splitOverrides(params) {
  const overrides = {};
  const rejected = [];
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return { overrides, rejected };
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value === undefined) continue;
    if (isVolatileOverride(key, value)) overrides[key] = value;
    else rejected.push(key);
  }
  return { overrides, rejected };
}

/**
 * 束的显示名兜底：没有名字时按「工作流名 + 关键参数摘要」生成，避免列表里全是 b3f9c1d2。
 * 只用于自动命名，不参与唯一性。
 * @param {string} workflowName
 * @param {object} params
 * @returns {string}
 */
export function suggestBundleName(workflowName, params) {
  const base = String(workflowName ?? '').trim() || '参数束';
  const entries = Object.entries(keyParams(params));
  if (entries.length === 0) return base;
  const head = entries.slice(0, 3).map(([key, value]) => key + '=' + compact(value)).join(' ');
  return base + ' · ' + head;
}

function compact(value) {
  if (Array.isArray(value)) return value.length <= 2 ? value.map(compact).join('+') : value.length + '项';
  if (value !== null && typeof value === 'object') return '{…}';
  const text = String(value);
  return text.length > 18 ? text.slice(0, 18) + '…' : text;
}
