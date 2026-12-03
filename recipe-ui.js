/**
 * 配方表单层：把配方的 params / bind 推导成创作台要渲染的字段 schema。
 *
 * 纯函数，不碰磁盘也不碰网络：deriveUi / normalizeUi / validateAgainstUi 都能在
 * ComfyUI 没启动时跑（scripts/ui-check.mjs 就是靠这一点）。
 *
 * 推导规则见 specs/2026-11-16-comfy-studio-creator-ui.md §5：按参数名与类型定控件，
 * 字符串型数字按对应数值类型处理并标 coerced。
 *
 * 定位：ui 只是「这份配方该怎么显示」的旁注，不参与跑图。跑图仍走 bind，
 * 所以这里既不读也不改配方里的 workflow / bind / params。
 */
import { ComfyError, jsonTextRule } from './comfy.js';
import { QWEN_IMAGE_MODES, QWEN_SPEC } from './recipe-qwen.js';
import { checkJsonValue, jsonKind, parseJsonText } from './json-tree.js';

/**
 * 控件类型集合（text 与 textarea 分开，共 10 个 token）。
 *
 * json 是「结构化值」的那一格：原来对象/数组参数被推成 text，表单里只能手写
 * JSON 字符串，写错要到提交才炸。现在统一交给级联树编辑器（client.js 的 JsonTree），
 * 服务端只看值是不是合法 JSON（validateAgainstUi → checkJsonValue）。
 */
export const FIELD_TYPES = ['textarea', 'text', 'int', 'float', 'bool', 'select', 'seed', 'loras', 'images', 'json'];

/**
 * 类型别名 → 内建类型。
 * `number` 单独存在过一段「被拒」的历史：它既不是 int 也不是 float，写它的人只是想要个数字框。
 * 这里统一映射，避免「我必须先知道白名单」这种无谓的来回。
 */
const TYPE_ALIASES = new Map([
  ['number', 'float'],
  ['numeric', 'float'],
  ['integer', 'int'],
  ['boolean', 'bool'],
  ['string', 'text'],
  ['str', 'text'],
]);

/** 已知参数的中文标签；不认识的键直接用键名当标签。 */
const LABELS = {
  prompt: '画面描述',
  negative_prompt: '反向提示词',
  width: '宽',
  height: '高',
  steps: '步数',
  guidance: '引导强度',
  cfg: '引导强度',
  seed: '种子',
  scheduler: '采样器',
  image_mode: '模式',
  duration_seconds: '时长',
  loras: 'LoRA',
  source_shas: '参考图',
  regions_data: '区域数据',
  caption_json: '字幕 JSON',
  import_json: '导入 JSON',
};

/**
 * 没有 objectInfo 时的采样器兜底表：取 ComfyUI BasicScheduler 常见档。
 * 只给「不知道 provider」的配方用——qwen 配方的选项必须来自 recipe-qwen.js 的
 * QWEN_SCHEDULERS（3 项），否则表单会放出一堆服务端必然 400 的采样器。
 */
const SCHEDULER_FALLBACK = ['simple', 'normal', 'linear', 'sgm_uniform', 'karras', 'exponential', 'ddim_uniform', 'beta', 'kl_optimal', 'lcm'];

/** image_mode 的两档（spec §5 定死）：选项本身也来自 provider，避免两处各写一份。 */
const IMAGE_MODES = QWEN_IMAGE_MODES.slice();

/**
 * 不知道 provider 时的通用数值区间（老行为，h3 与「只有 bind 的配方」沿用它）。
 * qwen 配方一律改用 QWEN_SPEC，那份是 qwenNormalize 真正校验的区间。
 */
const GENERIC_SPEC = {
  width: { min: 256, max: 2048, step: 16 },
  height: { min: 256, max: 2048, step: 16 },
  steps: { min: 1, max: 100 },
  guidance: { min: 0, max: 20, step: 0.05 },
};

/**
 * 配方属于哪个 provider：带 h3 段的是 h3，带 qwen 段（或有 params.image_mode）的是 qwen。
 * 认不出来的返回 undefined，走原来的通用区间。
 */
function providerOf(recipe, params) {
  if (recipe && isPlainObject(recipe.h3)) return 'h3';
  if (recipe && isPlainObject(recipe.qwen)) return 'qwen';
  if (isPlainObject(params) && params.image_mode !== undefined) return 'qwen';
  return undefined;
}

/** 数值字段的区间：qwen 用 QWEN_SPEC（服务端真值），其余用通用表。 */
function numericSpec(provider, key) {
  const table = provider === 'qwen' ? QWEN_SPEC : GENERIC_SPEC;
  const spec = table[key] ?? GENERIC_SPEC[key];
  const out = { min: spec.min, max: spec.max };
  if (spec.step !== undefined) out.step = spec.step;
  return out;
}

/**
 * H3 的帧栅格：frames = 5 + 17k，24 fps。同一公式在 recipe-h3.js 里也有一份，
 * 那边负责换算提交帧数，这边只用来把 workfflow 里的 length 反解成秒
 * （h3 配方没有 params，时长只能从 bind 指向的 5.length=124 反推成 5 秒）。
 */
const H3_FPS = 24;
const H3_GRID_BASE = 5;
const H3_GRID_STEP = 17;
const H3_MAX_SECONDS = 17;
/** 时长默认值：反解不出来时按 5 秒（124 帧）起步。 */
const DEFAULT_DURATION_SECONDS = 5;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 能当数字用的字符串（"5.5"、"-1" 算，"euler"、""、true 不算）。 */
function isNumericString(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value));
}

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (isNumericString(value)) return Number(value);
  return undefined;
}

/** 报错里的值长什么样：字符串带引号，免得 "abc" 与 abc 分不清。 */
function describe(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** 读 bind 指向的节点输入：bind 是 "节点id.输入名"，读不到就是 undefined。 */
function boundValue(recipe, target) {
  if (typeof target !== 'string') return undefined;
  const text = target.trim();
  const dot = text.indexOf('.');
  if (dot <= 0) return undefined;
  const inputs = recipe?.workflow?.[text.slice(0, dot)]?.inputs;
  if (!isPlainObject(inputs)) return undefined;
  return inputs[text.slice(dot + 1)];
}

/** 秒 → 帧（向上吸附到 17k+5 栅格）：1s=39、5s=124、10s=243、15s=362。 */
function framesFor(seconds) {
  const raw = Math.round(seconds * H3_FPS);
  return H3_GRID_BASE + H3_GRID_STEP * Math.ceil((raw - H3_GRID_BASE) / H3_GRID_STEP);
}

/** 帧 → 秒：先按栅格反解，解不出来才按 24 fps 近似。 */
function secondsFromFrames(frames) {
  if (!Number.isFinite(frames)) return undefined;
  for (let seconds = 1; seconds <= H3_MAX_SECONDS; seconds += 1) {
    if (framesFor(seconds) === frames) return seconds;
  }
  return Math.round(frames / H3_FPS);
}

/**
 * 采样器选项：qwen 只给 QWEN_SCHEDULERS 的 3 项（服务端 Unsupported scheduler 那条
 * 校验就认这三个）；其它情况优先取 objectInfo 里 BasicScheduler.scheduler 的枚举，
 * 取不到用兜底表。
 */
function schedulerOptions(objectInfo, provider) {
  if (provider === 'qwen') return QWEN_SPEC.schedulers.slice();
  const declared = objectInfo?.BasicScheduler?.input?.required?.scheduler;
  const list = Array.isArray(declared) && Array.isArray(declared[0]) ? declared[0].filter((name) => typeof name === 'string') : [];
  return list.length > 0 ? [...list] : [...SCHEDULER_FALLBACK];
}

/** 已知参数名的控件规格（spec §5 的表）；不认识的键返回 undefined，交给 fallbackSpec。 */
function knownSpec(key, recipe, objectInfo, provider) {
  switch (key) {
    case 'prompt':
      return { type: 'textarea', rows: 8, required: true };
    case 'negative_prompt':
      return { type: 'textarea', rows: 4 };
    case 'width':
    case 'height':
      return { type: 'int', ...numericSpec(provider, key) };
    case 'steps':
      return { type: 'int', ...numericSpec(provider, 'steps') };
    case 'guidance':
    case 'cfg':
      return { type: 'float', ...numericSpec(provider, 'guidance') };
    case 'seed':
      return { type: 'seed' };
    case 'scheduler':
      return { type: 'select', options: schedulerOptions(objectInfo, provider) };
    case 'image_mode':
      return { type: 'select', options: [...IMAGE_MODES] };
    case 'duration_seconds':
      return { type: 'int', min: 1, max: H3_MAX_SECONDS };
    case 'loras':
      return { type: 'loras', max: 4 };
    case 'source_shas':
      return { type: 'images', max: 8 };
    default:
      return undefined;
  }
}

/**
 * 未知键按 typeof 回退（spec §5 末三行）：number→float、boolean→bool、string→text，
 * 字符串型数字仍按 float 并标 coerced。params 里没有值就看 bind 指向的节点值，
 * 这样「照现有工作流导出的配方」也能猜对控件。
 */
function fallbackSpec(raw, bound) {
  const sample = raw === undefined ? bound : raw;
  if (Array.isArray(sample)) return { type: 'json', rootKind: 'array' };
  if (sample !== null && typeof sample === 'object') return { type: 'json', rootKind: 'object' };
  if (typeof sample === 'number') return { type: 'float' };
  if (typeof sample === 'boolean') return { type: 'bool' };
  if (isNumericString(sample)) return { type: 'float' };
  return { type: 'text' };
}

/**
 * bind 指向「JSON 文本」输入时，字段也得是 json（值是字符串，编辑走树、回写序列化）。
 * bind 形如 "12.regions_data"：从 workflow[12].class_type 反查节点类名，
 * 再问 comfy.js 的白名单。这样配方表单与画布节点看到的是同一套规则。
 */
function jsonTextSpecFor(recipe, target) {
  if (typeof target !== 'string') return undefined;
  const text = target.trim();
  const dot = text.indexOf('.');
  if (dot <= 0) return undefined;
  const classType = recipe?.workflow?.[text.slice(0, dot)]?.class_type;
  if (typeof classType !== 'string') return undefined;
  const rule = jsonTextRule(classType, text.slice(dot + 1));
  if (!rule) return undefined;
  return {type: 'json', jsonText: rule.mode, rootKind: rule.mode === 'array' ? 'array' : 'object'};
}

/**
 * 字段默认值：优先用配方 params 里的值（创作台打开就是这份配方的样子），
 * 没有就顺着 bind 从工作流节点输入里读，再没有才用类型兜底。
 * 返回 { value, coerced }；value 为 undefined 表示这个字段干脆不带默认值。
 */
function deriveDefault(key, field, raw, hasValue, target, recipe) {
  // 种子一律从「随机」起步：留着配方原值会让每次生成都一模一样，
  // 而 Task 7 的 seed 控件就靠 -1 表示随机。原值仍在配方 params 里，没被动过。
  if (field.type === 'seed') return { value: -1 };

  // json 字段：params 里是什么就给什么（不改造用户数据），没有就看 bind 指向的节点值。
  if (field.type === 'json') {
    if (hasValue) return { value: raw };
    const boundJson = boundValue(recipe, target);
    if (boundJson !== undefined && boundJson !== null && typeof boundJson === 'object') {
      return { value: boundJson };
    }
    return { value: field.rootKind === 'array' ? [] : {} };
  }

  if (hasValue) {
    if (field.type === 'int' || field.type === 'float') {
      if (typeof raw === 'number' && Number.isFinite(raw)) return { value: raw };
      if (isNumericString(raw)) return { value: Number(raw), coerced: true };
      // 数字字段里放了非数字（写坏的配方）：原样留着，让 validateAgainstUi 去报。
      return { value: raw };
    }
    if (field.type === 'textarea' || field.type === 'text') {
      return { value: typeof raw === 'string' ? raw : String(raw) };
    }
    if (field.type === 'select') {
      const value = typeof raw === 'string' ? raw : String(raw);
      // 配方自己在用的值一定进选项，否则这份配方会被自己的表单判非法。
      if (!field.options.includes(value)) field.options.push(value);
      return { value };
    }
    if (field.type === 'bool') return { value: Boolean(raw) };
    if (field.type === 'loras' || field.type === 'images') {
      return { value: Array.isArray(raw) ? raw : [] };
    }
    return { value: raw };
  }

  const bound = boundValue(recipe, target);
  if (field.type === 'textarea' || field.type === 'text') {
    return { value: typeof bound === 'string' ? bound : '' };
  }
  if (field.type === 'int' || field.type === 'float') {
    if (typeof bound === 'number' && Number.isFinite(bound)) {
      return { value: key === 'duration_seconds' ? secondsFromFrames(bound) ?? bound : bound };
    }
    return key === 'duration_seconds' ? { value: DEFAULT_DURATION_SECONDS } : {};
  }
  if (field.type === 'select') {
    // 只有 params 里写明了的 select 才有值可填；bind 只给出节点，读不出「合法选项」。
    return {};
  }
  if (field.type === 'loras' || field.type === 'images') return { value: [] };
  return {};
}

/** 单个字段的推导。 */
function deriveField(key, params, bind, recipe, objectInfo, provider) {
  const hasValue = Object.hasOwn(params, key);
  const raw = params[key];
  const target = bind[key];
  const spec = knownSpec(key, recipe, objectInfo, provider)
    ?? jsonTextSpecFor(recipe, target)
    ?? fallbackSpec(raw, boundValue(recipe, target));

  // 参数名带节点前缀（1.vae_name，同名输入跨节点时才有）时，标签用裸输入名：
  // 表单里显示 1.vae_name 对用户没有意义，而 key 必须保留全名（那是写进节点的凭据）。
  const leaf = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
  const field = { key, label: LABELS[key] ?? LABELS[leaf] ?? leaf, type: spec.type };
  if (spec.rows !== undefined) field.rows = spec.rows;
  if (spec.required === true) field.required = true;
  if (spec.min !== undefined) field.min = spec.min;
  if (spec.max !== undefined) field.max = spec.max;
  if (spec.step !== undefined) field.step = spec.step;
  if (spec.options !== undefined) field.options = spec.options;
  if (spec.rootKind !== undefined) field.rootKind = spec.rootKind;
  if (spec.maxDepth !== undefined) field.maxDepth = spec.maxDepth;
  if (spec.jsonText !== undefined) field.jsonText = spec.jsonText;

  const { value, coerced } = deriveDefault(key, field, raw, hasValue, target, recipe);
  if (value !== undefined) field.default = value;
  if (coerced === true) field.coerced = true;
  if (typeof target === 'string' && target.trim() !== '') field.bind = target.trim();
  return field;
}

/**
 * 从配方推导表单：字段集合是 params 的键 + bind 的键的并集（保序）。
 * 并集是必须的——迁移配方 bind 里没有 prompt（只有 params 有），
 * h3 配方反过来只有 bind 没有 params，少任何一边都会漏字段。
 */
export function deriveUi(recipe, objectInfo = undefined) {
  if (!isPlainObject(recipe)) throw new ComfyError('deriveUi 需要一个配方对象', 400);
  const params = isPlainObject(recipe.params) ? recipe.params : {};
  const bind = isPlainObject(recipe.bind) ? recipe.bind : {};
  const keys = [...new Set([...Object.keys(params), ...Object.keys(bind)])];
  const provider = providerOf(recipe, params);
  return { version: 1, fields: keys.map((key) => deriveField(key, params, bind, recipe, objectInfo, provider)) };
}

/** rows 之类的正整数校验。 */
function toPositiveInt(value, what) {
  const numeric = toNumber(value);
  if (numeric === undefined || !Number.isInteger(numeric) || numeric <= 0) {
    throw new ComfyError(`${what} 必须是正整数，收到 ${describe(value)}`, 400);
  }
  return numeric;
}

/** 单字段的规范化：校验 key/type/范围，补 label、seed 的默认值。 */
function normalizeField(raw, index, seen) {
  if (!isPlainObject(raw)) throw new ComfyError(`ui.fields[${index}] 必须是对象`, 400);

  const key = String(raw.key ?? '').trim();
  if (key === '') throw new ComfyError(`ui.fields[${index}] 缺少 key`, 400);
  if (seen.has(key)) throw new ComfyError(`ui.fields 里 key「${key}」重复`, 400);
  seen.add(key);

  // 类型别名：人和模型更常写 number / boolean / string，归一成内建类型再校验。
  // 之前直接拒（「type「number」不合法，可选：…」），写字段的人得先背一遍白名单才有意义。
  const requestedType = String(raw.type ?? '').trim();
  const type = TYPE_ALIASES.get(requestedType.toLowerCase()) ?? requestedType;
  if (!FIELD_TYPES.includes(type)) {
    const aliasHint = TYPE_ALIASES.size > 0 ? `；也接受别名 ${[...TYPE_ALIASES.keys()].join(' / ')}` : '';
    throw new ComfyError(`字段「${key}」的 type「${String(raw.type)}」不合法，可选：${FIELD_TYPES.join(' / ')}${aliasHint}`, 400);
  }

  const label = typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim() : LABELS[key] ?? key;
  const field = { key, label, type };

  if (raw.rows !== undefined) field.rows = toPositiveInt(raw.rows, `字段「${key}」的 rows`);
  if (raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') throw new ComfyError(`字段「${key}」的 required 必须是布尔值`, 400);
    if (raw.required) field.required = true;
  }

  if (type === 'json') {
    for (const name of ['min', 'max', 'step']) {
      if (raw[name] !== undefined) throw new ComfyError(`字段「${key}」的 type 是 json，不该带 ${name}`, 400);
    }
  }

  for (const name of ['min', 'max', 'step']) {
    if (raw[name] === undefined) continue;
    const numeric = toNumber(raw[name]);
    if (numeric === undefined) throw new ComfyError(`字段「${key}」的 ${name} 必须是数字，收到 ${describe(raw[name])}`, 400);
    field[name] = numeric;
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
    throw new ComfyError(`字段「${key}」的 min（${field.min}）不能大于 max（${field.max}）`, 400);
  }
  if (field.step !== undefined && field.step <= 0) {
    throw new ComfyError(`字段「${key}」的 step 必须大于 0，收到 ${field.step}`, 400);
  }

  if (type === 'select') {
    if (!Array.isArray(raw.options) || raw.options.length === 0) {
      throw new ComfyError(`字段「${key}」是 select，需要非空 options 数组`, 400);
    }
    field.options = raw.options.map((name, optionIndex) => {
      const text = String(name).trim();
      if (text === '') throw new ComfyError(`字段「${key}」的 options[${optionIndex}] 不能为空`, 400);
      return text;
    });
  } else if (raw.options !== undefined) {
    throw new ComfyError(`字段「${key}」的 type 是 ${type}，不该带 options`, 400);
  }

  // json 字段：rootKind 决定树根是对象还是数组（默认 object，前端也这么兜）；
  // maxDepth 是给「防手滑粘贴一坨巨大结构」留的闸门。
  if (type === 'json') {
    // rootKind 是约束（校验按它判根类型），不是显示提示，所以缺省也要写出来；
    // 省略会让 validateAgainstUi 拿到 undefined，等于悄悄放宽成「随便什么值」。
    const rootKind = raw.rootKind === undefined ? 'object' : String(raw.rootKind).trim();
    if (!['object', 'array', 'any'].includes(rootKind)) {
      throw new ComfyError(`字段「${key}」的 rootKind 只能是 object / array / any，收到 ${describe(raw.rootKind)}`, 400);
    }
    field.rootKind = rootKind;
    if (raw.jsonText !== undefined) {
      const jsonText = String(raw.jsonText).trim();
      if (!['object', 'array', 'auto'].includes(jsonText)) {
        throw new ComfyError(`字段「${key}」的 jsonText 只能是 object / array / auto，收到 ${describe(raw.jsonText)}`, 400);
      }
      field.jsonText = jsonText;
    }
    if (raw.maxDepth !== undefined) {
      const maxDepth = toPositiveInt(raw.maxDepth, `字段「${key}」的 maxDepth`);
      if (maxDepth > 32) throw new ComfyError(`字段「${key}」的 maxDepth 最大 32，收到 ${maxDepth}`, 400);
      field.maxDepth = maxDepth;
    }
  } else if (raw.rootKind !== undefined || raw.maxDepth !== undefined || raw.jsonText !== undefined) {
    throw new ComfyError(`字段「${key}」的 type 是 ${type}，不该带 rootKind / maxDepth / jsonText`, 400);
  }

  if ((type === 'loras' || type === 'images') && field.max === undefined) {
    // 数量上限可以不给（前端按 4 / 8 兜），给了就必须是正整数。
    delete field.max;
  }

  if (raw.default !== undefined) field.default = raw.default;
  else if (type === 'seed') field.default = -1;

  if (raw.coerced !== undefined) {
    if (typeof raw.coerced !== 'boolean') throw new ComfyError(`字段「${key}」的 coerced 必须是布尔值`, 400);
    if (raw.coerced) field.coerced = true;
  }
  if (raw.bind !== undefined) {
    const target = String(raw.bind).trim();
    if (target === '') throw new ComfyError(`字段「${key}」的 bind 不能是空字符串`, 400);
    field.bind = target;
  }
  return field;
}

/**
 * 规范化一份 ui 段：version 只认 1，字段逐个校验并补默认。
 * 非法项抛 ComfyError(400)，让 index.js 的 handler 直接转成 400。
 */
export function normalizeUi(ui) {
  if (!isPlainObject(ui)) throw new ComfyError('ui 必须是对象', 400);
  const version = ui.version === undefined ? 1 : ui.version;
  if (version !== 1) throw new ComfyError(`ui.version 只支持 1，收到 ${describe(ui.version)}`, 400);
  if (!Array.isArray(ui.fields)) throw new ComfyError('ui.fields 必须是数组', 400);

  const seen = new Set();
  const fields = ui.fields.map((raw, index) => normalizeField(raw, index, seen));
  return { version: 1, fields };
}

/** 数值越界的统一话术。 */
function rangeMessage(field, value) {
  const low = field.min !== undefined ? field.min : '不限';
  const high = field.max !== undefined ? field.max : '不限';
  const step = field.step !== undefined ? `，步长 ${field.step}` : '';
  return `「${field.label}」必须在 ${low} 到 ${high} 之间${step}，收到 ${describe(value)}`;
}

function checkNumeric(field, value, { integer }) {
  const numeric = toNumber(value);
  if (numeric === undefined) {
    return [`「${field.label}」必须是${integer ? '整数' : '数字'}，收到 ${describe(value)}`];
  }
  if (integer && !Number.isInteger(numeric)) {
    return [`「${field.label}」必须是整数，收到 ${describe(value)}`];
  }
  if ((field.min !== undefined && numeric < field.min) || (field.max !== undefined && numeric > field.max)) {
    return [rangeMessage(field, value)];
  }
  return [];
}

/**
 * 按 ui 校验一份参数。返回 { ok:true } 或 { ok:false, errors }（中文、逐条）。
 * 不抛异常：ui 坏了也走 ok:false，让调用方能直接回 400 而不炸 handler。
 * 没出现在 ui.fields 里的参数不校验（ui 是表单，不是参数白名单）。
 */
export function validateAgainstUi(ui, params) {
  let normalized;
  try {
    normalized = normalizeUi(ui);
  } catch (error) {
    return { ok: false, errors: [String(error.message)] };
  }

  const values = isPlainObject(params) ? params : {};
  const errors = [];

  for (const field of normalized.fields) {
    const value = values[field.key];
    const missing = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
    if (missing) {
      if (field.required === true) errors.push(`必填字段「${field.label}」不能为空`);
      continue;
    }

    switch (field.type) {
      case 'int':
      case 'seed':
        errors.push(...checkNumeric(field, value, { integer: true }));
        break;
      case 'float':
        errors.push(...checkNumeric(field, value, { integer: false }));
        break;
      case 'bool':
        if (typeof value !== 'boolean') errors.push(`「${field.label}」必须是 true 或 false，收到 ${describe(value)}`);
        break;
      case 'select':
        if (!field.options.includes(String(value))) {
          errors.push(`「${field.label}」只能是 ${field.options.join(' / ')}，收到 ${describe(value)}`);
        }
        break;
      case 'loras': {
        if (!Array.isArray(value)) {
          errors.push(`「${field.label}」必须是一个数组，收到 ${describe(value)}`);
          break;
        }
        if (field.max !== undefined && value.length > field.max) {
          errors.push(`「${field.label}」最多 ${field.max} 个，收到 ${value.length} 个`);
        }
        break;
      }
      case 'images': {
        // images 允许单张：同一类控件既被用在多图输入（ref_images.*），也被用在单图输入
        // （LoadImage.image）。之前硬要求数组，于是「传路径 → 必须数组」「传数组 → 写进单值输入
        // 被当成连线」变成死循环。单图写入的归一化在 conformBind 里做（数组长度 1 拆成字符串）。
        if (typeof value === 'string') break;
        if (!Array.isArray(value)) {
          errors.push(`「${field.label}」必须是图片路径或路径数组，收到 ${describe(value)}`);
          break;
        }
        if (field.max !== undefined && value.length > field.max) {
          errors.push(`「${field.label}」最多 ${field.max} 个，收到 ${value.length} 个`);
        }
        break;
      }
      case 'textarea':
      case 'text':
        if (typeof value !== 'string') errors.push(`「${field.label}」必须是文本，收到 ${describe(value)}`);
        break;
      case 'json': {
        // 树编辑器保证结构干净，但配方文件是手改得出来的：值里塞了 undefined、
        // 函数、NaN 或者自己套自己（循环引用）都在这里拦，错误带键路径。
        // jsonText 字段（regions_data 这类）提交形状是字符串，先解析再校验结构。
        let parsed = value;
        if (field.jsonText !== undefined) {
          if (typeof value !== 'string') {
            errors.push(`「${field.label}」必须是 JSON 文本（字符串），收到 ${describe(value)}`);
            break;
          }
          if (value.trim() === '') break;
          const result = parseJsonText(value);
          if (!result.ok) {
            errors.push(`「${field.label}」：${result.error}`);
            break;
          }
          parsed = result.value;
        }
        const verdict = checkJsonValue(parsed, {
          rootKind: field.rootKind === undefined ? 'object' : field.rootKind,
          maxDepth: field.maxDepth,
        });
        for (const message of verdict.errors) errors.push(`「${field.label}」：${message}`);
        break;
      }
      default:
        break;
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
