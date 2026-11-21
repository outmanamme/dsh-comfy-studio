/**
 * ComfyUI HTTP client and workflow algebra for dsh-comfy-studio.
 *
 * Everything here is plain ESM with zero dependencies so the package stays
 * drop-in installable. The workflow helpers (normalize / resolve / validate /
 * layout) are pure functions on the API-format graph, which lets the selfcheck
 * script exercise them without a running ComfyUI server.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/** Where DSH keeps its user data. */
export const DATA_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
/** Per-plugin state directory. */
export const STATE_DIR = join(DATA_HOME, 'comfy-studio');
/** Saved workflows (one JSON file per workflow). */
export const LIBRARY_DIR = join(STATE_DIR, 'workflows');

/**
 * 这个插件对 ComfyUI 说的「我是谁」：提交与监控**共用同一个 client_id**。
 *
 * ComfyUI 的 executing / progress 是按提交时的 client_id 单播的（execution.py）。
 * 以前每次提交都随机一个新 id，监控只能追最后一次提交 —— 连续排 5 条时，正在跑的
 * 那条（client_id=A）跟监控（E）对不上，事件全被丢掉：面板没有节点高亮、没有步数，
 * 队列越长越明显。固定一个身份之后，不管队列里跑的是哪一条、进程重启几次，
 * 只要 WS 连着就能收到它的节点与步数。
 *
 * 带上 pid 是为了跨进程隔离：两个 DSH 实例如果共用同一个 client_id，ComfyUI 的
 * sockets 表会互相覆盖，后连上的那个把事件抢走、另一个永远收不到。
 */
export const STUDIO_CLIENT_ID = 'dsh-comfy-studio-' + String(process.pid);

/**
 * 宿主 token：8188 守卫（custom_nodes/dsh_guard 的 x-dsh-comfy-token）与网关回调
 * （internal/run-claim 的 x-dsh-host-token）共用的唯一凭据。
 *
 * 首次调用生成 24 字节随机串并落 <STATE_DIR>/host.token（0600）。缓存进内存：
 * 不给每个请求都读一次盘；进程重启后从文件读回同一个值，已启动的 ComfyUI 不用跟着重启。
 */
let hostTokenCache;
export function hostToken() {
  if (typeof hostTokenCache === 'string' && hostTokenCache !== '') return hostTokenCache;
  const file = join(STATE_DIR, 'host.token');
  try {
    const text = readFileSync(file, 'utf8').trim();
    if (text !== '') {
      hostTokenCache = text;
      return text;
    }
  } catch { /* 还没生成过 */ }
  const token = randomBytes(24).toString('base64url');
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    // wx 抢占：两个进程同时首次生成时，只有一个能创建，另一个读回它的值。
    // 以前各自 writeFileSync 会互相覆盖 —— 先写者的内存 token 立刻失效，守卫对它全 403。
    const fd = openSync(file, 'wx', 0o600);
    try {
      writeFileSync(fd, token + String.fromCharCode(10));
    } finally {
      closeSync(fd);
    }
    hostTokenCache = token;
    return token;
  } catch {
    try {
      const existing = readFileSync(file, 'utf8').trim();
      if (existing !== '') {
        try { chmodSync(file, 0o600); } catch { /* 权限收紧失败不影响使用 */ }
        hostTokenCache = existing;
        return existing;
      }
    } catch { /* 读不到就退回下面这份内存值 */ }
  }
  hostTokenCache = token;
  return token;
}

export class ComfyError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ComfyError';
    this.status = status;
  }
}

function readJson(file, fallback) {
  try {
    const text = readFileSync(file, 'utf8');
    const data = JSON.parse(text);
    return data ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  // 写临时文件再改名：中途被杀只会留下 tmp，不会把已有工作流截成半截 JSON。
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp already gone */
    }
    throw error;
  }
}

/**
 * Connection settings, read only from the plugin's own config file
 * (`~/.dsh/comfy-studio/config.json`). 8188 is one unified instance that serves
 * both Qwen-Image and H3 video, so there is no second ComfyUI to inherit from.
 */
export function resolveConnection() {
  const own = readJson(join(STATE_DIR, 'config.json'), {});
  const forcedRaw = typeof process.env.COMFY_STUDIO_BASE === 'string' ? process.env.COMFY_STUDIO_BASE.trim() : '';
  const forced = forcedRaw === '' ? undefined : forcedRaw.replace(/\/+$/, '');
  let port = Number(own.port ?? 8188);
  if (forced !== undefined) {
    try {
      const parsed = Number(new URL(forced).port);
      if (Number.isInteger(parsed) && parsed > 0) port = parsed;
    } catch { /* keep configured port */ }
  }
  // 8189 是旧「双实例」时代的备用端口，已退役（Global Constraints：8189 不得监听）：
  // 只有显式写进 config.json 的 alternatePort 才会进候选。
  const alternatePort = Number(own.alternatePort) > 0 && Number.isInteger(Number(own.alternatePort))
    ? Number(own.alternatePort)
    : undefined;
  const candidates = [];
  if (forced !== undefined) {
    candidates.push(forced);
  } else {
    for (const url of [
      own.baseUrl,
      `http://127.0.0.1:${port}`,
      alternatePort === undefined ? undefined : `http://127.0.0.1:${alternatePort}`,
      `http://[::1]:${port}`,
    ]) {
      if (typeof url === 'string' && url !== '' && !candidates.includes(url)) candidates.push(url.replace(/\/+$/, ''));
    }
  }
  const studioDir = typeof own.studioDir === 'string' && own.studioDir !== '' ? own.studioDir : undefined;
  const python = typeof own.python === 'string' && own.python !== '' ? own.python : undefined;
  if (studioDir === undefined || python === undefined) {
    throw new ComfyError(
      'ComfyUI 路径没配置：在 ' + join(STATE_DIR, 'config.json')
        + ' 写 {"studioDir":"D:\\\\AI\\\\h3-video\\\\ComfyUI","python":"D:\\\\AI\\\\h3-video\\\\venv\\\\Scripts\\\\python.exe"}',
    );
  }
  return {
    port,
    alternatePort,
    candidates,
    apiKey: typeof own.apiKey === 'string' && own.apiKey !== '' ? own.apiKey : undefined,
    // 计划任务 dsh-h3-video-comfyui 已退役：只有显式配置时才留个名字给面板看。
    startupTask: typeof own.startupTask === 'string' && own.startupTask !== '' ? own.startupTask : undefined,
    studioDir,
    python,
    configPath: join(STATE_DIR, 'config.json'),
    gatewayPort: Number(own.gatewayPort ?? 19488),
    // 网关部署根：instance.json 在这里，comfy_release 校验所有权时要读它。
    gatewayRoot: gatewayRoot(own),
  };
}

export function guessContentType(filename) {
  const lower = String(filename).toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  return 'application/octet-stream';
}

/** Media extension seen in outputs, used for preview rendering decisions. */
export function mediaKind(filename) {
  const type = guessContentType(filename);
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'file';
}

/* ------------------------------------------------------------------ *
 * Workflow schema helpers
 * ------------------------------------------------------------------ */

const WIDGET_KINDS = new Set(['int', 'float', 'string', 'boolean', 'combo']);

/**
 * 「值是 JSON 文本」的输入白名单。
 *
 * 有些节点把整份结构塞进一个 STRING 输入（builder 的 regions_data、ideogram 的
 * caption_json…）。它们在 object_info 里就是 STRING，前端只能给文本框，于是用户要
 * 在一行里手写或校对整份 JSON —— 长度一截、层级全靠脑补。这里按「节点类名 + 输入名」
 * 把它们标出来，compactObjectInfo 打 jsonText，面板改成级联树编辑、回写序列化回字符串。
 *
 * 字段：
 *   rootKind  树根是对象还是数组（默认 object）
 *   seed      值为空时先摆出来的骨架（只有用户动手才会写回去，不主动改节点值）
 *   arrayItem 往数组里加子节点时的模板（默认 ''）；每个新元素都克隆一份，不共享引用
 */
export const JSON_TEXT_INPUTS = [
  {
    classType: 'Krea2RegionalBuilder',
    input: 'regions_data',
    rootKind: 'object',
    seed: { regions: [] },
    arrayItem: {
      shape: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.3,
      rtype: 'obj', text: '', loras: [],
    },
  },
  { classType: 'Krea2RegionsFromIdeogram', input: 'caption_json', rootKind: 'object' },
];

/**
 * 名字兜底档：这些输入名一看就是整份 JSON。命中时按 'auto' 处理 ——
 * 只有当前值真能解析成对象/数组才上树；空值或普通文本保持文本框，不劫持。
 * 这样新装的节点不用改代码也能吃到树，同时又不会把「以 { 开头的普通提示词」抢走。
 */
const JSON_TEXT_NAME_HINTS = [
  'regions_data', 'region_data', 'builder_state', 'state_data', 'caption_json',
  'config_json', 'json_data', 'params_json', 'kv_data',
];

/**
 * 查一条输入该不该按 JSON 文本编辑。
 * 返回 {mode, seed?, arrayItem?, matched} 或 undefined。
 * mode: 'object' | 'array'（精确白名单，空值也给树）/ 'auto'（名字兜底，能解析才接管）
 */
export function jsonTextRule(classType, inputName) {
  const owner = String(classType ?? '');
  const name = String(inputName ?? '');
  for (const rule of JSON_TEXT_INPUTS) {
    if (rule.classType === owner && rule.input === name) {
      return {
        mode: rule.rootKind === 'array' ? 'array' : 'object',
        seed: rule.seed,
        arrayItem: rule.arrayItem,
        matched: 'exact',
      };
    }
  }
  if (JSON_TEXT_NAME_HINTS.includes(name)) return {mode: 'auto', matched: 'name'};
  return undefined;
}

/**
 * Collapse ComfyUI's positional input spec into a flat, JSON-safe object.
 * `['INT', {default: 5, min: 1, max: 10}]` → `{type:'INT', kind:'int', default:5, ...}`,
 * `[['a','b'], {}]` → `{type:'COMBO', kind:'combo', options:['a','b']}`.
 */
export function compactTypeSpec(spec) {
  if (spec !== null && typeof spec === 'object' && !Array.isArray(spec) && typeof spec.kind === 'string') return spec;
  const raw = Array.isArray(spec) ? spec : [spec];
  const head = raw[0];
  const meta = raw.length > 1 && raw[1] !== null && typeof raw[1] === 'object' ? raw[1] : {};
  const out = { kind: 'link', type: 'LINK' };
  if (Array.isArray(head)) {
    out.kind = 'combo';
    out.type = 'COMBO';
    out.options = head.slice();
  } else if (typeof head === 'string') {
    const upper = head.toUpperCase();
    if (upper === 'COMBO') {
      out.kind = 'combo';
      out.type = 'COMBO';
      out.options = Array.isArray(meta.options) ? meta.options.slice() : [];
    } else if (upper === 'INT' || upper === 'FLOAT' || upper === 'STRING' || upper === 'BOOLEAN') {
      out.kind = upper.toLowerCase();
      out.type = upper;
    } else {
      out.kind = 'link';
      out.type = head;
    }
  }
  if (!Array.isArray(meta.options)) {
    if ('default' in meta) out.default = meta.default;
    if ('min' in meta) out.min = meta.min;
    if ('max' in meta) out.max = meta.max;
    if ('step' in meta) out.step = meta.step;
    if (meta.multiline === true) out.multiline = true;
    if (typeof meta.tooltip === 'string') out.tooltip = meta.tooltip;
    if (meta.dynamicPrompts === true) out.dynamicPrompts = true;
    if (meta.control_after_generate === true || typeof meta.control_after_generate === 'string') out.controlAfterGenerate = meta.control_after_generate;
    if (meta.image_upload === true) out.imageUpload = true;
  } else {
    out.options = meta.options.slice();
  }
  // 自动增长组的 template（names / min）必须一起带过来：compress 之后
  // validateWorkflow 只能看到这个对象，丢了就分不清「min=0 可省略」和「真的缺必填」。
  if (typeof head === 'string' && /^COMFY_AUTOGROW/i.test(head)) {
    const template = meta.template;
    out.autogrow = {
      names: Array.isArray(template?.names) ? template.names.map(String) : [],
      min: Number.isFinite(Number(template?.min)) ? Number(template.min) : 1,
    };
  }
  if (out.kind === 'combo') {
    if (out.default === undefined && out.options.length > 0) out.default = out.options[0];
  }
  if (out.default === undefined && out.kind === 'string') out.default = '';
  if (out.default === undefined && out.kind === 'boolean') out.default = false;
  return out;
}

export function isWidgetSpec(spec) {
  return WIDGET_KINDS.has(compactTypeSpec(spec).kind);
}

/** Reduce `/object_info` to what the editor needs to draw a node. */
export function compactObjectInfo(raw) {
  const nodes = {};
  for (const [name, def] of Object.entries(raw ?? {})) {
    if (!def || typeof def !== 'object') continue;
    const required = def.input?.required ?? {};
    const optional = def.input?.optional ?? {};
    const make = (map) => {
      const out = {};
      for (const [key, spec] of Object.entries(map ?? {})) {
        out[key] = compactTypeSpec(spec);
        // 只给 STRING 输入打标：同名的 INT/COMBO 不该被当成 JSON 文本。
        if (out[key].kind !== 'string') continue;
        const rule = jsonTextRule(name, key);
        if (!rule) continue;
        out[key].jsonText = rule.mode;
        if (rule.seed !== undefined) out[key].jsonSeed = rule.seed;
        if (rule.arrayItem !== undefined) out[key].jsonArrayItem = rule.arrayItem;
      }
      return out;
    };
    const outputs = Array.isArray(def.output) ? def.output.map((t) => (Array.isArray(t) ? 'COMBO' : String(t))) : def.output ? [String(def.output)] : [];
    const outputNames = Array.isArray(def.output_name) ? def.output_name.map(String) : outputs.slice();
    nodes[name] = {
      category: typeof def.category === 'string' ? def.category : 'other',
      description: typeof def.description === 'string' ? def.description : '',
      output: outputs,
      outputName: outputNames.length === outputs.length ? outputNames : outputs,
      outputNode: def.output_node === true,
      outputIsList: Array.isArray(def.output_is_list) ? def.output_is_list.map(Boolean) : [],
      deprecated: def.deprecated === true,
      experimental: def.experimental === true,
      order: {
        required: Object.keys(required),
        optional: Object.keys(optional),
      },
      input: {
        required: make(required),
        optional: make(optional),
      },
    };
  }
  return nodes;
}

/** Every input name in drawing order, with its spec and whether it is required. */
export function nodeInputRows(def) {
  const rows = [];
  for (const [name, spec] of Object.entries(def?.input?.required ?? {})) rows.push({ name, spec, required: true });
  for (const [name, spec] of Object.entries(def?.input?.optional ?? {})) rows.push({ name, spec, required: false });
  return rows;
}

/** Widget rows only (what a fresh node gets as defaults). */
export function widgetRows(def) {
  return nodeInputRows(def).filter((row) => isWidgetSpec(row.spec));
}

/** Build a node's default `inputs` from a schema. */
export function defaultInputs(def) {
  const inputs = {};
  for (const row of nodeInputRows(def)) {
    const spec = compactTypeSpec(row.spec);
    if (spec.kind === 'link') continue;
    if (spec.kind === 'combo') inputs[row.name] = spec.default ?? (spec.options.length > 0 ? spec.options[0] : '');
    else if (spec.kind === 'string') inputs[row.name] = spec.default ?? '';
    else if (spec.kind === 'boolean') inputs[row.name] = spec.default ?? false;
    else if (spec.kind === 'int') inputs[row.name] = Number.isFinite(spec.default) ? spec.default : 0;
    else if (spec.kind === 'float') inputs[row.name] = Number.isFinite(spec.default) ? spec.default : 0;
  }
  return inputs;
}

const LINK_STRING = /^\s*(\d+)\s*(?::\s*(\d+)\s*)?$/;

/**
 * Turn `"3"` / `"3:1"` strings into the `["3", 1]` link form ComfyUI expects.
 *
 * A node id is a small integer string, so `text: "3"` in a prompt box would be
 * mistaken for a link if we only looked at whether node "3" exists. When the
 * schema is available we therefore require the input to be a link input; only
 * without a schema do we fall back to the unambiguous `"3:1"` form.
 */
export function resolveRefs(workflow, nodes) {
  const ids = new Set(Object.keys(workflow ?? {}));
  const kindOf = (classType, key) => {
    const def = nodes?.[classType];
    if (!def) return undefined;
    const spec = def.input?.required?.[key] ?? def.input?.optional?.[key];
    if (spec === undefined) return undefined;
    return compactTypeSpec(spec).kind;
  };
  const out = {};
  for (const [id, node] of Object.entries(workflow ?? {})) {
    const copy = { ...node, inputs: { ...(node.inputs ?? {}) } };
    for (const [key, value] of Object.entries(copy.inputs)) {
      if (Array.isArray(value)) {
        copy.inputs[key] = [String(value[0]), Number(value[1] ?? 0)];
        continue;
      }
      if (typeof value !== 'string') continue;
      const kind = kindOf(node.class_type, key);
      if (kind !== undefined && kind !== 'link') continue; // 明确的控件值，绝不转成连线
      if (ids.has(value)) {
        copy.inputs[key] = [value, 0];
        continue;
      }
      if (LINK_STRING.test(value)) {
        const [, target, slot] = LINK_STRING.exec(value);
        if (ids.has(target)) copy.inputs[key] = [target, Number(slot ?? 0)];
      }
    }
    out[id] = copy;
  }
  return out;
}

/** Strip editor-only fields (`__ui`, comments) before submitting. */
export function stripEditorFields(workflow) {
  const out = {};
  for (const [id, node] of Object.entries(workflow ?? {})) {
    const { __ui, __note, ...rest } = node ?? {};
    out[id] = rest;
  }
  return out;
}

/** Depth-first topological order; falls back to declaration order on cycles. */
export function topoOrder(workflow) {
  const ids = Object.keys(workflow ?? {});
  const deps = new Map();
  for (const id of ids) {
    const seen = new Set();
    for (const value of Object.values(workflow[id]?.inputs ?? {})) {
      if (Array.isArray(value) && Object.hasOwn(workflow, String(value[0]))) seen.add(String(value[0]));
    }
    deps.set(id, seen);
  }
  const order = [];
  const state = new Map();
  const visit = (id) => {
    const mark = state.get(id);
    if (mark === 'done') return;
    if (mark === 'open') return;
    state.set(id, 'open');
    for (const dep of deps.get(id) ?? []) visit(dep);
    state.set(id, 'done');
    order.push(id);
  };
  for (const id of ids) visit(id);
  return order;
}

/**
 * Validate an API-format workflow against the live schema.
 * Returns every problem it can find instead of stopping at the first one.
 */
/**
 * 自动增长输入组（例：TextEncodeQwenImage21.images 的 COMFY_AUTOGROW_V3）。
 * schema 把它列在 required 里，但 template.min = 0 时整组省略是合法的——
 * 旧 qwen-studio 的 Python graph() 就是不写这组，只在 edit 模式写 images.image_N。
 * 传参时槽位名为 <组名>.<槽位>，不是 schema 里的裸名，所以两处都要特判。
 */
function autogrowMeta(spec) {
  if (Array.isArray(spec)) {
    if (typeof spec[0] !== 'string' || !/^COMFY_AUTOGROW/i.test(spec[0])) return undefined;
    const template = spec[1]?.template;
    return {
      names: Array.isArray(template?.names) ? template.names.map(String) : [],
      min: Number.isFinite(Number(template?.min)) ? Number(template.min) : 1,
    };
  }
  if (spec !== null && typeof spec === 'object') {
    if (spec.autogrow !== undefined) return spec.autogrow;
    // 压缩过的 spec 若没带 autogrow（旧缓存），至少认出它是自动增长组。
    if (typeof spec.type === 'string' && /^COMFY_AUTOGROW/i.test(spec.type)) return { names: [], min: 1 };
  }
  return undefined;
}

export function validateWorkflow(workflow, nodes) {
  const errors = [];
  const warnings = [];
  const ids = Object.keys(workflow ?? {});
  if (ids.length === 0) errors.push('工作流为空，至少需要一个节点');

  // 合法链接元组只有一种形状：[节点 id, 输出槽位]，必须两元素、槽位是整数。
  // ["1",0,0] 这种三元素元组以前会被静默按前两位当链接，元素数错误没人报。
  const isLinkTuple = (value) => Array.isArray(value) && value.length === 2
    && (typeof value[0] === 'string' || typeof value[0] === 'number')
    && Number.isInteger(Number(value[1]));

  // 「这个输入必须连线」在 ComfyUI 里没有可靠标志：MODEL 这类是纯连线类型，但自定义
  // widget（COMFY_DYNAMICCOMBO_V3 动态下拉）也走 link kind。判定：标准 widget kind 之外，
  // 只有「没带任何 widget 元数据」且「不是泛型类型」的才算必须连线 —— 宁可少报，不误伤
  // 存量合法工作流（format: "auto" 这类动态下拉）。
  const GENERIC_TYPES = new Set(['*', 'ARRAY', 'DICT', 'JSON', 'ANY']);
  const WIDGET_META_KEYS = ['default', 'min', 'max', 'step', 'multiline', 'options', 'image_upload', 'control_after_generate', 'dynamicPrompts'];
  const needsLink = (spec) => {
    if (isWidgetSpec(spec)) return false;
    if (GENERIC_TYPES.has(String(compactTypeSpec(spec).type))) return false;
    // spec 有两种形态：原始位置参数 ['MODEL', {tooltip}]，或 compactObjectInfo 压过的对象
    // {kind:'link', type:'COMFY_DYNAMICCOMBO_V3', options:[...]}。两种都要看 widget 元数据。
    if (!Array.isArray(spec) && spec !== null && typeof spec === 'object') {
      return !WIDGET_META_KEYS.some((key) => key in spec);
    }
    const meta = Array.isArray(spec) && spec.length > 1 && spec[1] !== null && typeof spec[1] === 'object' ? spec[1] : {};
    return !WIDGET_META_KEYS.some((key) => key in meta);
  };

  // 一个输入值是不是连线：数组一律按连线校验（目标节点存在、输出槽位在范围内）。
  // 自动增长组的槽位（images.image_1 …）走的也是这条路 —— 以前那两处 continue 把
  // 连线检查整段跳过了，槽位指向不存在的节点时只有 ComfyUI 提交后才会 400，
  // 而且错误只说「Prompt outputs failed validation」，不点名哪个槽位。
  const checkLink = (id, name, value, flat) => {
    if (!Array.isArray(value)) return false;
    const src = String(value[0]);
    if (!Object.hasOwn(workflow, src)) {
      errors.push(`节点 ${id} 的 ${name} 指向不存在的节点 ${src}`);
      return true;
    }
    const srcClass = workflow[src]?.class_type;
    const srcDef = nodes?.[srcClass];
    const slot = Number(value[1] ?? 0);
    if (srcDef && srcDef.output.length > 0 && (slot < 0 || slot >= srcDef.output.length)) {
      errors.push(`节点 ${id} 的 ${name} 用了 ${srcClass} 的第 ${slot} 个输出，该节点只有 ${srcDef.output.length} 个`);
    }
    if (srcDef && flat !== undefined && flat.kind !== 'link') {
      warnings.push(`节点 ${id} 的 ${name} 是参数输入，被连线覆盖后原值失效`);
    }
    return true;
  };

  for (const id of ids) {
    const node = workflow[id];
    if (!node || typeof node !== 'object') {
      errors.push(`节点 ${id} 不是对象`);
      continue;
    }
    const cls = node.class_type;
    if (typeof cls !== 'string' || cls === '') {
      errors.push(`节点 ${id} 缺少 class_type`);
      continue;
    }
    const def = nodes ? nodes[cls] : undefined;
    if (nodes && !def) {
      errors.push(`节点 ${id} 的类型 ${cls} 在当前 ComfyUI 中不存在（缺自定义节点或模型）`);
      continue;
    }
    const inputs = node.inputs ?? {};
    if (def) {
      for (const [name, spec] of Object.entries(def.input.required ?? {})) {
        const autogrow = autogrowMeta(spec);
        if (autogrow !== undefined) {
          // 自动增长组按「提供了几个槽位」判，而不是「有没有这个键」。
          const slots = Object.keys(inputs).filter((key) => key.startsWith(name + '.'));
          if (slots.length < autogrow.min) {
            errors.push(`节点 ${id}(${cls}) 的自动增长组 ${name} 至少要 ${autogrow.min} 项，当前 ${slots.length} 项`);
          }
          // 组的数量对了不等于槽位对：每个槽位值仍然要按连线校验。
          for (const key of slots) checkLink(id, key, inputs[key], undefined);
          continue;
        }
        // 必填不是「键存在」就算过：连线型输入给了字面值（"1" / 1）、或者链接元组形状不对
        // （["1",0,0]），ComfyUI 提交时都会 400，以前这里零报错（D-07）。
        if (!Object.hasOwn(inputs, name)) {
          errors.push(`节点 ${id}(${cls}) 缺少必填输入 ${name}`);
        } else if (needsLink(spec)) {
          const value = inputs[name];
          if (!isLinkTuple(value)) {
            errors.push(Array.isArray(value)
              ? `节点 ${id}(${cls}) 的 ${name} 链接格式不对：应为 [节点id, 输出槽位] 两元素，当前是 ${JSON.stringify(value)}`
              : `节点 ${id}(${cls}) 的 ${name} 需要连线，当前是字面值 ${JSON.stringify(value)}`);
          }
        }
      }
      for (const [name, value] of Object.entries(inputs)) {
        const spec = def.input.required?.[name] ?? def.input.optional?.[name];
        if (!spec) {
          // images.image_1 这类槽位名：按组名回查 schema，命中就当作合法输入。
          const dot = name.indexOf('.');
          const groupName = dot > 0 ? name.slice(0, dot) : '';
          const groupSpec = groupName === '' ? undefined : def.input.required?.[groupName] ?? def.input.optional?.[groupName];
          const groupAutogrow = groupSpec === undefined ? undefined : autogrowMeta(groupSpec);
          if (groupAutogrow !== undefined && groupAutogrow.names.includes(name.slice(dot + 1))) {
            checkLink(id, name, value, undefined);
            continue;
          }
          warnings.push(`节点 ${id}(${cls}) 的输入 ${name} 不在 schema 中`);
          continue;
        }
        const flat = compactTypeSpec(spec);
        if (checkLink(id, name, value, flat)) {
          // 已按连线处理（错误/警告都在 checkLink 里）
        } else if (flat.kind === 'combo' && flat.options.length > 0 && !flat.options.includes(value)) {
          warnings.push(`节点 ${id} 的 ${name}=${JSON.stringify(value)} 不在可选项内`);
        } else if (flat.kind === 'int' && !Number.isInteger(value)) {
          warnings.push(`节点 ${id} 的 ${name} 需要整数，当前是 ${JSON.stringify(value)}`);
        } else if ((flat.kind === 'int' || flat.kind === 'float') && typeof value === 'number') {
          if (Number.isFinite(flat.min) && value < flat.min) warnings.push(`节点 ${id} 的 ${name}=${value} 小于下限 ${flat.min}`);
          if (Number.isFinite(flat.max) && value > flat.max) warnings.push(`节点 ${id} 的 ${name}=${value} 大于上限 ${flat.max}`);
        }
      }
    } else {
      // 没有 schema（ComfyUI 离线，或 comfy_build 传了 validate:false）时，节点库相关的
      // 必填与类型比对做不了，但「链接元组必须两元素、目标节点必须存在」只依赖工作流本身，
      // 照样要拦 —— 否则用户以为只是跳过类型对照，坏图却静默通过、提交时才 400（D-09/I1）。
      for (const [name, value] of Object.entries(inputs)) {
        if (!Array.isArray(value)) continue;
        if (!isLinkTuple(value)) {
          errors.push(`节点 ${id}(${cls}) 的 ${name} 链接格式不对：应为 [节点id, 输出槽位] 两元素，当前是 ${JSON.stringify(value)}`);
        } else if (!Object.hasOwn(workflow, String(value[0]))) {
          errors.push(`节点 ${id} 的 ${name} 指向不存在的节点 ${String(value[0])}`);
        }
      }
    }
  }

  // Cycle detection over link edges.
  const edges = new Map();
  for (const id of ids) {
    const set = new Set();
    for (const value of Object.values(workflow[id]?.inputs ?? {})) {
      if (Array.isArray(value) && Object.hasOwn(workflow, String(value[0]))) set.add(String(value[0]));
    }
    edges.set(id, set);
  }
  const visiting = new Set();
  const done = new Set();
  const walk = (id, path) => {
    if (done.has(id)) return;
    if (visiting.has(id)) {
      errors.push(`检测到环形依赖：${[...path, id].join(' → ')}`);
      return;
    }
    visiting.add(id);
    for (const dep of edges.get(id) ?? []) walk(dep, [...path, id]);
    visiting.delete(id);
    done.add(id);
  };
  for (const id of ids) walk(id, []);

  if (nodes) {
    const terminals = ids.filter((id) => nodes[workflow[id]?.class_type]?.outputNode === true);
    if (terminals.length === 0) warnings.push('没有输出节点（如 SaveVideo / SaveImage），任务可能不产出文件');
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Convert a LiteGraph "UI format" export (`{nodes, links}`) into the API format
 * the server accepts. Widget values are positional, so this needs the schema.
 * Node positions are carried over into `__ui` so the graph looks the same.
 */
export function convertUiWorkflow(raw, nodes) {
  const list = Array.isArray(raw?.nodes) ? raw.nodes : [];
  if (list.length === 0) {
    // 「没给 nodes 字段」和「给了但是空图」是两种输入，文案不能都推给「UI 格式」。
    if (raw?.nodes === undefined || raw?.nodes === null) {
      throw new ComfyError('没有 nodes：这不是 LiteGraph UI 格式的导出（UI 格式应为 {nodes, links}）；API 格式请用 workflow 参数直接给');
    }
    throw new ComfyError('工作流里没有节点：nodes 是空数组，画布上没有任何节点（先在 ComfyUI 里搭一张图，或换一份导出）');
  }
  const linkTable = new Map();
  for (const link of Array.isArray(raw.links) ? raw.links : []) {
    if (Array.isArray(link) && link.length >= 5) linkTable.set(link[0], { origin: String(link[1]), originSlot: Number(link[2]) });
    else if (link && typeof link === 'object' && link.id !== undefined) linkTable.set(link.id, { origin: String(link.origin_id ?? link.origin), originSlot: Number(link.origin_slot ?? link.originSlot ?? 0) });
  }
  const workflow = {};
  for (const node of list) {
    if (node?.mode === 4 || node?.mode === 2) continue; // muted / bypassed
    const id = String(node.id);
    const cls = node.type;
    const def = nodes?.[cls];
    const inputs = {};
    if (def) {
      const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
      let index = 0;
      for (const row of widgetRows(def)) {
        if (index < values.length) inputs[row.name] = values[index];
        index += 1;
        // seed / noise_seed 在 UI 上还带一个「生成后行为」控件（fixed 等），它占 widgets_values 一位，
        // 不跳过它，seed 之后的所有控件值都会错位一格。
        const spec = compactTypeSpec(row.spec);
        if (spec.controlAfterGenerate) {
          const next = values[index];
          if (typeof next === 'string' && /^(fixed|increment|decrement|randomize)$/i.test(next)) index += 1;
        }
      }
    }
    for (const port of Array.isArray(node.inputs) ? node.inputs : []) {
      if (port?.link === undefined || port.link === null) continue;
      const link = linkTable.get(port.link);
      if (!link) continue;
      inputs[port.name] = [link.origin, link.originSlot];
    }
    workflow[id] = {
      class_type: cls,
      inputs,
      ...(node.title && node.title !== cls ? { __ui: { title: node.title } } : {}),
    };
    const pos = Array.isArray(node.pos) ? node.pos : undefined;
    const size = Array.isArray(node.size) ? node.size : undefined;
    workflow[id].__ui = {
      ...(workflow[id].__ui ?? {}),
      ...(pos ? { x: pos[0], y: pos[1] } : {}),
      ...(size ? { w: size[0] } : {}),
    };
  }
  return workflow;
}

/** Make sure every node has a layout rect so nothing lands on top of nothing. */
export function applyAutoLayout(workflow, defs) {
  const order = topoOrder(workflow);
  const columns = new Map();
  for (const id of order) {
    const node = workflow[id];
    // 不能因为节点已有 __ui 就跳过深度计算：依赖它的节点会拿到 0，整列塌到最左边。
    const deps = Object.values(node?.inputs ?? {})
      .filter((v) => Array.isArray(v) && Object.hasOwn(workflow, String(v[0])))
      .map((v) => String(v[0]));
    const depth = deps.length === 0 ? 0 : Math.max(...deps.map((d) => columns.get(d) ?? 0)) + 1;
    columns.set(id, depth);
  }
  const perColumn = new Map();
  for (const id of order) {
    if (workflow[id]?.__ui && Number.isFinite(workflow[id].__ui.x)) continue;
    const depth = columns.get(id) ?? 0;
    const row = perColumn.get(depth) ?? 0;
    perColumn.set(depth, row + 1);
    const def = defs?.[workflow[id]?.class_type];
    workflow[id] = {
      ...workflow[id],
      __ui: {
        x: 60 + depth * 300,
        y: 60 + row * 210,
        w: def && def.input ? 250 : 220,
      },
    };
  }
  return workflow;
}

export function normalizeWorkflow(raw, nodes) {
  if (!raw || typeof raw !== 'object') throw new ComfyError('工作流必须是 JSON 对象');
  const isApi = Object.values(raw).some((v) => v && typeof v === 'object' && typeof v.class_type === 'string');
  const workflow = isApi ? raw : convertUiWorkflow(raw, nodes);
  const resolved = resolveRefs(workflow, nodes);
  return applyAutoLayout(resolved, nodes);
}

/* ------------------------------------------------------------------ *
 * Library storage
 * ------------------------------------------------------------------ */

function safeId(id) {
  const clean = String(id).replace(/[^a-zA-Z0-9._-]/g, '');
  if (clean === '') throw new ComfyError('工作流 id 不合法');
  return clean;
}

export function listLibrary() {
  if (!existsSync(LIBRARY_DIR)) return [];
  const items = [];
  for (const name of readdirSync(LIBRARY_DIR)) {
    if (!name.endsWith('.json')) continue;
    const file = join(LIBRARY_DIR, name);
    const data = readJson(file, null);
    if (!data || typeof data !== 'object') continue;
    const workflow = data.workflow ?? {};
    const stat = statSync(file);
    items.push({
      id: data.id ?? basename(name, '.json'),
      name: typeof data.name === 'string' && data.name !== '' ? data.name : basename(name, '.json'),
      note: typeof data.note === 'string' ? data.note : '',
      tags: Array.isArray(data.tags) ? data.tags : [],
      source: typeof data.source === 'string' ? data.source : 'user',
      nodeCount: Object.keys(workflow).length,
      updatedAt: data.updatedAt ?? stat.mtime.toISOString(),
    });
  }
  items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return items;
}

export function readLibrary(id) {
  const file = join(LIBRARY_DIR, `${safeId(id)}.json`);
  const data = readJson(file, null);
  if (!data) throw new ComfyError(`找不到工作流 ${id}`, 404);
  return data;
}

export function saveLibrary(entry) {
  const id = safeId(entry.id ?? `wf-${Date.now().toString(36)}`);
  const payload = {
    id,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id,
    note: typeof entry.note === 'string' ? entry.note : '',
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    source: typeof entry.source === 'string' ? entry.source : 'user',
    updatedAt: new Date().toISOString(),
    workflow: entry.workflow ?? {},
  };
  const file = join(LIBRARY_DIR, `${id}.json`);
  writeJson(file, payload);
  return { id, name: payload.name, path: file, updatedAt: payload.updatedAt };
}

export function deleteLibrary(id) {
  const file = join(LIBRARY_DIR, `${safeId(id)}.json`);
  if (!existsSync(file)) throw new ComfyError(`找不到工作流 ${id}`, 404);
  unlinkSync(file);
  return { id, deleted: true };
}

/* ------------------------------------------------------------------ *
 * HTTP client
 * ------------------------------------------------------------------ */

let cachedBase;
let cacheStamp = 0;
let probed = false;

/** Probe every candidate base URL and remember the first one that answers. */
export async function discoverBase(force = false) {
  const cfg = resolveConnection();
  // 探测失败也要缓存：否则离线时每个请求都重跑全部候选（5 × 1.5s）。
  if (!force && probed && Date.now() - cacheStamp < 15_000) return { base: cachedBase, config: cfg };
  for (const base of cfg.candidates) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      try {
        const response = await fetch(`${base}/system_stats`, { signal: controller.signal });
        if (response.ok) {
          const stats = await response.json().catch(() => undefined);
          // 端口被别的服务占用时 response.ok 也可能是 true，认一下 ComfyUI 的形状。
          if (stats && (stats.system || stats.devices)) {
            cachedBase = base;
            probed = true;
            cacheStamp = Date.now();
            return { base, config: cfg };
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      /* try next candidate */
    }
  }
  cachedBase = undefined;
  probed = true;
  cacheStamp = Date.now();
  return { base: undefined, config: cfg };
}

export function requireBase(base) {
  if (base === undefined) {
    throw new ComfyError('ComfyUI 未运行或端口未监听：先在本面板点「启动 ComfyUI」，或检查 ~/.dsh/comfy-studio/config.json 的 port 与 studioDir', 503);
  }
  return base;
}

export function makeClient(base, apiKey) {
  const root = String(base).replace(/\/+$/, '');
  // 每个请求都带宿主 token：8188 的 dsh_guard 中间件只认它。没有它，守卫一生效
  // 连 DSH 自己的提交都会被 403 —— 这不是可选项，是启动顺序里的硬依赖。
  const headers = () => {
    const out = { 'x-dsh-comfy-token': hostToken() };
    if (apiKey !== undefined) out.authorization = 'Bearer ' + apiKey;
    return out;
  };
  const raw = async (path, init = {}) => {
    const { timeoutMs = 30_000, ...rest } = init;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${root}${path}`, {
        ...rest,
        signal: rest.signal ?? controller.signal,
        headers: { ...headers(), ...(rest.headers ?? {}) },
      });
      return response;
    } catch (error) {
      if (error?.name === 'AbortError') throw new ComfyError(`ComfyUI ${path} 超时（${timeoutMs}ms 无响应）`, 504);
      throw new ComfyError(`ComfyUI ${path} 连接失败：${error?.message ?? error}`, 502);
    } finally {
      clearTimeout(timer);
    }
  };
  const json = async (path, init = {}) => {
    const response = await raw(path, init);
    const text = await response.text();
    if (!response.ok) {
      // ComfyUI 的校验失败是 HTTP 400 + {error, node_errors}：留下结构，别截成一句话。
      let body;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
      const detail = body?.error?.message || body?.error?.type || (text ? text.slice(0, 300) : '');
      const failure = new ComfyError(`ComfyUI ${path} → HTTP ${response.status}${detail ? `：${detail}` : ''}`, response.status);
      failure.body = body;
      failure.text = text;
      throw failure;
    }
    if (text === '') return undefined;
    try {
      return JSON.parse(text);
    } catch {
      throw new ComfyError(`ComfyUI ${path} 返回了非 JSON 内容`);
    }
  };
  return {
    base: root,
    raw,
    json,
    async systemStats() {
      return json('/system_stats');
    },
    async objectInfo() {
      return json('/object_info');
    },
    async queue() {
      return json('/queue');
    },
    async history(promptId) {
      const data = await json(`/history/${encodeURIComponent(promptId)}`);
      return data?.[promptId];
    },
    async recentHistory(limit = 40) {
      // history 的键是 UUID，字典序与时间无关；先让 ComfyUI 只回最近 N 条，再按执行时间戳排。
      let data;
      try {
        data = await json(`/history?max_items=${encodeURIComponent(String(limit))}`);
      } catch {
        data = await json('/history');
      }
      const list = Object.entries(data ?? {}).map(([promptId, entry], index) => {
        let stamp = Number.NaN;
        const messages = entry?.status?.messages;
        if (Array.isArray(messages)) {
          for (const message of messages) {
            const value = Array.isArray(message) && message[1] ? message[1].timestamp : undefined;
            if (Number.isFinite(value)) { stamp = value; break; }
          }
        }
        return {promptId, entry, index, stamp};
      });
      list.sort((left, right) => {
        const a = Number.isFinite(left.stamp) ? left.stamp : -left.index;
        const b = Number.isFinite(right.stamp) ? right.stamp : -right.index;
        return b - a;
      });
      return list.slice(0, limit).map((item) => ({promptId: item.promptId, ...(item.entry ?? {})}));
    },
    async submit(workflow, options = {}) {
      // 提交用的 clientId 必须留给监控：ComfyUI 的 executing / progress 只发给提交者
      // 那个 client（execution.py 按 server.client_id 单播），换了 id 就一条事件都收不到。
      // 默认值固定成 STUDIO_CLIENT_ID：随机 id 会让「后提交的任务」顶掉监控身份，
      // 前面正在跑的那条于是既没有高亮也没有步数。
      const clientId = typeof options.clientId === 'string' && options.clientId !== ''
        ? options.clientId
        : STUDIO_CLIENT_ID;
      const payload = { prompt: workflow, client_id: clientId };
      if (options.promptId !== undefined) payload.prompt_id = options.promptId;
      if (options.front === true) payload.front = true;
      const data = await json('/prompt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const promptId = data?.prompt_id;
      if (typeof promptId !== 'string' || promptId === '') throw new ComfyError('ComfyUI /prompt 没有返回 prompt_id');
      lastSubmitRecord = { clientId, promptId, at: Date.now() };
      return { promptId, number: data?.number ?? 0, nodeErrors: data?.node_errors ?? {} };
    },
    async interrupt(promptId) {
      return json('/interrupt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(promptId === undefined ? {} : { prompt_id: promptId }),
      });
    },
    async deleteQueueItems(ids) {
      return json('/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ids }),
      });
    },
    async clearQueue() {
      return json('/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      });
    },
    async cancel(promptId) {
      const queue = await json('/queue');
      const pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending : [];
      const running = Array.isArray(queue?.queue_running) ? queue.queue_running : [];
      const pendingIds = pending.map((entry) => entry?.[1]).filter((id) => typeof id === 'string');
      const runningIds = running.map((entry) => entry?.[1]).filter((id) => typeof id === 'string');
      if (pendingIds.includes(promptId)) {
        await this.deleteQueueItems([promptId]);
        return { action: 'dequeued', promptId };
      }
      if (runningIds.includes(promptId)) {
        await this.interrupt(promptId);
        return { action: 'interrupted', promptId };
      }
      return { action: 'none', promptId };
    },
    async upload(filename, contentType, bytes) {
      const form = new FormData();
      form.append('image', new Blob([bytes], { type: contentType || 'application/octet-stream' }), filename);
      form.append('overwrite', 'true');
      const response = await raw('/upload/image', { method: 'POST', body: form });
      const text = await response.text();
      if (!response.ok) throw new ComfyError(`上传失败：HTTP ${response.status}${text ? `：${text.slice(0, 200)}` : ''}`, response.status);
      return text === '' ? {} : JSON.parse(text);
    },
    async view(query, options = {}) {
      const params = new URLSearchParams({
        filename: query.filename,
        subfolder: query.subfolder ?? '',
        type: query.type ?? 'output',
      });
      // 视频要能拖进度条就必须把 Range 透传给 ComfyUI。
      return raw(`/view?${params.toString()}`, { timeoutMs: 60_000, ...(options.range ? { headers: { range: options.range } } : {}) });
    },
    /** Every media file a prompt produced, flattened from the history entry. */
    async outputs(promptId) {
      const entry = await this.history(promptId);
      if (!entry) return { status: 'unknown', files: [], entry: undefined };
      const status = entry.status ?? {};
      const completed = status.completed === true || status.status_str === 'success';
      const failed = typeof status.status_str === 'string' && status.status_str === 'error';
      const files = [];
      for (const [nodeId, output] of Object.entries(entry.outputs ?? {})) {
        for (const key of ['images', 'gifs', 'videos', 'audio', 'files']) {
          for (const file of Array.isArray(output?.[key]) ? output[key] : []) {
            if (typeof file?.filename !== 'string') continue;
            files.push({
              nodeId,
              key,
              filename: file.filename,
              subfolder: file.subfolder ?? '',
              type: file.type ?? 'output',
              kind: mediaKind(file.filename),
              url: `/api/comfy-studio/view?filename=${encodeURIComponent(file.filename)}&subfolder=${encodeURIComponent(file.subfolder ?? '')}&type=${encodeURIComponent(file.type ?? 'output')}`,
            });
          }
        }
      }
      const messages = Array.isArray(status.messages) ? status.messages : [];
      const errorText = messages
        .filter((m) => Array.isArray(m) && (m[0] === 'execution_error' || m[0] === 'execution_interrupted'))
        .map((m) => {
          if (m[0] === 'execution_interrupted') return '任务已被中断';
          if (m[1]?.exception_message) return String(m[1].exception_message);
          return m[1]?.node_id !== undefined ? `节点 ${m[1].node_id} 执行失败` : '执行失败';
        })
        .filter((t) => t !== '')
        .join(' | ');
      return {
        status: failed ? 'error' : completed ? 'done' : 'running',
        error: errorText === '' ? undefined : errorText,
        files,
        entry,
      };
    },
  };
}

/**
 * 读一次 /history，容忍瞬时失败：任务已经入队了，一次 ECONNRESET 就抛会把 prompt_id
 * 丢给用户 —— 既不知道任务还在不在，又可能重复提交（D-05）。
 * 连续失败达到 maxFailures 才抛（错误里保留 prompt_id 与「已入队」说明），成功一次即重置计数。
 * 返回 undefined 不是错误：历史里还没有这个 prompt，调用方继续等即可。
 */
export async function pollHistory(client, promptId, options = {}) {
  const maxFailures = Number.isInteger(options.maxFailures) && options.maxFailures > 0 ? options.maxFailures : 3;
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 0 ? options.intervalMs : 0;
  let failures = 0;
  for (;;) {
    try {
      const entry = await client.history(promptId);
      return entry;
    } catch (error) {
      failures += 1;
      if (failures >= maxFailures) {
        throw new ComfyError(
          '任务 ' + String(promptId) + ' 已入队，但连续 ' + failures + ' 次读 /history 失败（'
          + String(error?.message ?? error) + '）：任务仍可能在 ComfyUI 队列里，'
          + '用 comfy_monitor({prompt_id:"' + String(promptId) + '"}) 复查状态，不要重复提交。',
          502,
        );
      }
      if (intervalMs > 0) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}

/**
 * 这条任务在队列里排第几：{ state: 'running' | 'pending' | 'unknown', ahead }。
 *
 * ahead 只对 pending 有意义 —— 它在 queue_pending 里的下标，就等于「前面还有几个任务」。
 * 长队列时这是「该不该等」的唯一依据：H3 一条 8 分钟，排在第五位的任务要等 40 分钟，
 * 任何 wait_seconds 在这时候都只是把调用方挂在那儿。
 *
 * 读不到队列一律返回 unknown（调用方据此退回原来的等待行为），绝不因为一次 500 就
 * 把「已经提交的任务」说成失败。
 *
 * @returns {{state: 'running'|'pending'|'unknown', ahead: number, running: number}}
 *   running 是 queue_running 的长度：调用方靠它区分「队列空、我在队首」与「我在队首但别人占着 GPU」。
 */
export async function queuePosition(client, promptId) {
  const id = String(promptId ?? '');
  if (id === '' || client === undefined || client === null) return { state: 'unknown', ahead: 0, running: 0 };
  let queue;
  try {
    queue = await client.queue();
  } catch {
    return { state: 'unknown', ahead: 0, running: 0 };
  }
  const running = Array.isArray(queue?.queue_running) ? queue.queue_running : [];
  const pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending : [];
  // running 数要交出去：判「我在队首但别人正在跑」需要它，光有 ahead 分不出「队列空」与「别人占着 GPU」。
  const runningCount = running.length;
  if (running.some((entry) => Array.isArray(entry) && entry[1] === id)) return { state: 'running', ahead: 0, running: runningCount };
  const at = pending.findIndex((entry) => Array.isArray(entry) && entry[1] === id);
  if (at >= 0) return { state: 'pending', ahead: at, running: runningCount };
  return { state: 'unknown', ahead: 0, running: runningCount };
}

/** Wait until a prompt leaves the queue and a history entry exists. */
export async function waitForPrompt(client, promptId, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 10 * 60_000;
  const intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : 1200;
  const started = Date.now();
  // 「既不在 history 也不在队列」连续命中才认定任务没了：单次读不到可能只是 ComfyUI 抖了一下。
  // 没有这个出口，面板清队/ComfyUI 重启后后台链会每 1.2s 空转满 6 小时（约 1.8 万次请求）。
  let absentRounds = 0;
  let polls = 0;
  for (;;) {
    // 单次抖动不再直接抛：由 pollHistory 在内部重试，达上限才报（带 prompt_id）。
    const entry = await pollHistory(client, promptId, { maxFailures: 3, intervalMs: 250 });
    if (entry) {
      const status = entry.status ?? {};
      if (status.completed === true || status.status_str === 'success' || status.status_str === 'error') {
        return await client.outputs(promptId);
      }
    }
    if (Date.now() - started > timeoutMs) {
      return { status: 'timeout', files: [], entry: undefined };
    }
    polls += 1;
    if (!entry && polls % 5 === 0 && typeof client.queue === 'function') {
      try {
        const queue = await client.queue();
        const running = Array.isArray(queue?.queue_running) ? queue.queue_running : [];
        const pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending : [];
        const stillQueued = [...running, ...pending].some((item) => Array.isArray(item) && item[1] === promptId);
        absentRounds = stillQueued ? 0 : absentRounds + 1;
        if (absentRounds >= 3) {
          return { status: 'timeout', files: [], entry: undefined, reason: 'vanished' };
        }
      } catch { /* 读不到队列就照常等，绝不因为一次读失败就说任务没了 */ }
    }
    // unref：这条等待不该按着进程不放（复审 I2）。进程退出后由 run 记录对账。
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
  }
}

/**
 * 一个 prompt_id 现在处于哪个状态：running / pending / done / unknown。
 * /queue 的两个数组元素形如 [number, promptId, prompt, extra, outputs]，**promptId 在索引 1**。
 * 只看 /history 是不够的：运行中的任务还没落进历史，于是永远报 unknown（D-02）。
 * 纯函数：queue / history 由调用方传入，形态不对一律按 unknown 处理，绝不抛。
 */
export function resolvePromptStatus(promptId, queue, history, options = {}) {
  // 两路都读失败时不能断言「不存在」：那是把一次网络抖动说成任务丢失（D-05 的教训）。
  if (options.queueFailed === true && options.historyFailed === true) {
    return { status: 'unavailable', queue_position: null, degraded: true };
  }
  const degraded = options.queueFailed === true || options.historyFailed === true;
  const id = typeof promptId === 'string' ? promptId : '';
  const running = Array.isArray(queue?.queue_running) ? queue.queue_running : [];
  if (running.some((item) => Array.isArray(item) && item[1] === id)) {
    // 位次只对排队任务有意义：正在跑的任务没有「第几位」。
    return { status: 'running', queue_position: null, degraded };
  }
  const pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending : [];
  const index = pending.findIndex((item) => Array.isArray(item) && item[1] === id);
  if (index >= 0) return { status: 'pending', queue_position: index + 1, degraded };
  if (history !== null && typeof history === 'object' && Object.hasOwn(history, id) && history[id] !== undefined && history[id] !== null) {
    return { status: 'done', queue_position: null, degraded };
  }
  return { status: 'unknown', queue_position: null, degraded };
}

/**
 * prompt_id 查询的最终状态与中文说明：三态之外还要保住「历史有条目但执行失败」的 error，
 * 否则失败任务会被显示成「已完成：0 个产物」，与改造前自相矛盾（I2）。
 */
export function promptStatusLabel(state, resultStatus) {
  if (resultStatus === 'error') return { status: 'error', label: '执行失败' };
  if (state === 'running') return { status: 'running', label: '正在执行' };
  if (state === 'pending') return { status: 'pending', label: '排队中' };
  if (state === 'unavailable') return { status: 'unavailable', label: '读不到状态' };
  return { status: 'done', label: '已完成' };
}

/** 直启统一实例的命令行参数（与手动在 studioDir 里跑 python main.py 等价）。 */
export function studioArgs(config) {
  const port = Number(config?.port ?? 8188);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new ComfyError('端口配置无效：' + String(config?.port));
  }
  // 统一实例的固定命令行（Global Constraints）：不加 --cache-none，也不加自定义节点白名单。
  return [
    '-s', 'main.py',
    '--listen', '127.0.0.1',
    '--port', String(port),
    '--reserve-vram', '0.6',
    '--disable-auto-launch',
    '--preview-method', 'none',
    '--offline',
  ];
}

/**
 * 最近一次提交记录（clientId + promptId）。监控要用提交时的 clientId 连 WS，
 * 否则 ComfyUI 不会把 executing / progress 发给它。
 */
let lastSubmitRecord;

export function lastSubmit() {
  return lastSubmitRecord;
}

/* 插件直启的 ComfyUI 也要有 stdout：stdlib 为 ignore 时 tqdm 进度、模型加载、
 * 中断与报错全都不落盘，监控就只剩「队列里有个任务」这一条信息。 */
const LOG_DIR = join(STATE_DIR, 'logs');

/** 插件自己拉起的 ComfyUI 的 stdout/stderr 落盘位置（网关那份在 gatewayRoot/comfy.log）。 */
export function comfyLogPath() {
  return join(LOG_DIR, 'comfy.log');
}

let studioLogHandle;

/** 追加模式的日志句柄，懒打开：同一次进程内多次启动复用同一个。 */
function studioLogFd() {
  if (studioLogHandle === undefined) {
    mkdirSync(LOG_DIR, { recursive: true });
    studioLogHandle = openSync(comfyLogPath(), 'a');
  }
  return studioLogHandle;
}

/** 关掉日志句柄（插件卸载 / dispose 时调用）。 */
export function closeStudioLog() {
  if (studioLogHandle === undefined) return;
  try {
    closeSync(studioLogHandle);
  } catch {
    /* 句柄已经关了 */
  }
  studioLogHandle = undefined;
}

/** GPU 显存快照；nvidia-smi 不可用时返回 undefined。 */
export function gpuInfo() {
  try {
    const out = spawnSync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    );
    if (out.status !== 0 || typeof out.stdout !== 'string') return undefined;
    const first = out.stdout.trim().split(/\r?\n/)[0];
    if (!first) return undefined;
    const [name, total, used, free] = first.split(',').map((part) => part.trim());
    return {
      name,
      totalMiB: Number(total) || 0,
      usedMiB: Number(used) || 0,
      freeMiB: Number(free) || 0,
    };
  } catch {
    return undefined;
  }
}

// ── 统一实例（8188）──────────
// 约定：8188 一套 ComfyUI 同时承载 Qwen 图像与 H3 视频，19488 是 qwen 网关。
// 换载（腾显存但不杀进程）由网关的 POST /v1/qwen/free 负责，插件不再做端口互斥编排。

/** 读某端口当前 LISTENING 的进程号（netstat 比 Get-NetTCPConnection 可靠）。 */
export function portOwners(port) {
  const target = ':' + String(port);
  try {
    const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (typeof out.stdout !== 'string') return [];
    const pids = new Set();
    for (const line of out.stdout.split(/\r?\n/)) {
      if (!line.includes('LISTENING')) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length < 4) continue;
      if (!String(parts[1]).endsWith(target)) continue;
      const pid = Number(parts[parts.length - 1]);
      if (Number.isInteger(pid) && pid > 0) pids.add(pid);
    }
    return [...pids];
  } catch {
    return [];
  }
}

/**
 * 杀掉一个进程及其整棵子树。
 * 必须带 /T：venv 的 python.exe 启动 main.py 后会再拉起一个真正的解释器子进程，
 * 只杀父进程会留下继续占着 8188 的孤儿。
 */
export function killTree(pid) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return false;
  try {
    const out = spawnSync('taskkill', ['/PID', String(id), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    return out.status === 0;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 换载：腾显存但不杀进程（POST /free + 实测释放量）
 * ------------------------------------------------------------------ */

/**
 * 换载配置，读插件自己的 config.json。判据与网关一致（free_min_release_mib 512、
 * gpu_wait_seconds 600），采样间隔不同：网关缺省 gpu_poll_seconds=10，本插件缺省 1 秒。
 * 也就是说同一次换载这里确认得更快、失败路径多打几次 /system_stats；判据本身没变。
 * 做成纯函数好离线断言。
 */
export function freeSettings(own = readJson(join(STATE_DIR, 'config.json'), {})) {
  const positive = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  };
  return {
    floorMiB: Math.round(positive(own?.free_min_release_mib, 512)),
    waitSeconds: Math.round(positive(own?.gpu_wait_seconds, 600)),
    pollSeconds: positive(own?.gpu_poll_seconds, 1),
  };
}

/** /system_stats 的显存读数（MiB）：used 由 total - free 算出，与网关同口径；total 用于判「本来就空」。 */
async function vramSample(client) {
  const stats = await client.systemStats();
  const device = Array.isArray(stats?.devices) ? stats.devices[0] ?? {} : {};
  const total = Math.floor(Number(device.vram_total ?? 0) / 1048576);
  const free = Math.floor(Number(device.vram_free ?? 0) / 1048576);
  if (!Number.isFinite(total) || total <= 0) return undefined;
  return { used: Math.max(0, total - free), free: Math.max(0, free), total };
}

/**
 * /queue 里正在执行或排队中的任务 id。ComfyUI 的队列项是数组
 * [number, prompt_id, prompt, extra, outputs]，老版本也可能给对象，两种都认。
 */
function activeQueueIds(queue) {
  const ids = [];
  for (const key of ['queue_running', 'queue_pending']) {
    const list = Array.isArray(queue?.[key]) ? queue[key] : [];
    for (const item of list) {
      const id = Array.isArray(item) ? item[1] : item?.prompt_id;
      if (typeof id === 'string' && id !== '') ids.push(id);
    }
  }
  return ids;
}

/**
 * 清空已载权重腾显存，进程保留：POST /free 后每秒读 /system_stats，直到
 * 「实测释放量 = used(前) - used(后)」在**连续两次**采样里都达到阈值。
 *
 * 连续两次是故意的：/free 之后有个卸载-回填的抖动窗口，单次采样会被抖动骗过
 * （网关 free_models 同样要求 streak>=2）。
 * unloaded 只认实测：没到阈值就是 false，超时那行日志点名等了多少秒。
 * 直连 ComfyUI，不经过 19488 网关——网关挂了也要能换载；代价是要自己补上
 * 网关的 409 保护：/queue 里还有任务就拒绝，绝不把正在生成的任务从显存里抽走。
 * 返回体与网关 POST /v1/qwen/free 保持一致：{unloaded, vram_used, vram_free}。
 * 前置条件不满足（队列有任务、实例读不到基线）抛 ComfyError，不返回 0/0 的假读数。
 *
 * 已经空了就直接成功：网关 120 秒空闲就把显存换掉了（idle_seconds=120 是常态），这时
 * released 永远是 0，再轮询只会在 gpu_wait_seconds（默认 600 秒）里空转，最后报
 * unloaded:false —— 明明无事可做却像失败。判据是「几乎没占」或「几乎全空」，两种都算
 * 已经是空的：直接返回 unloaded:true + already_empty:true，连 /free 都不发。
 */
/**
 * 「显存腾出来了吗」的纯判定：samples[0] 是 /free 之前的基线，其后是实测采样。
 * 只有「相对基线释放 >= floorMiB」**连续两次**成立才算腾出来了 —— 一次采样可能是
 * /free 的懒执行还没生效，单次不足以下结论。
 * floorMiB <= 0 时恒 false：released >= 0 永远成立，会报出假的 unloaded（D-04）。
 */
export function decideUnloaded(samples, floorMiB) {
  const floor = Number(floorMiB);
  if (!Number.isFinite(floor) || floor <= 0) {
    return { unloaded: false, released: 0, reason: 'floor 必须大于 0：0 会让任何释放都算达标（假阳性）' };
  }
  const list = Array.isArray(samples)
    ? samples.filter((item) => item !== null && typeof item === 'object' && Number.isFinite(Number(item.used)))
    : [];
  if (list.length < 3) return { unloaded: false, released: 0, reason: '采样不足：需要基线 + 连续两次采样' };
  const base = Number(list[0].used);
  let streak = 0;
  let released = 0;
  for (const sample of list.slice(1)) {
    released = Math.max(0, base - Number(sample.used));
    streak = released >= floor ? streak + 1 : 0;
    if (streak >= 2) return { unloaded: true, released };
  }
  return { unloaded: false, released };
}

export async function freeModels(client, options = {}) {
  const floorRaw = Number(options.floorMiB);
  // floor<=0 会让任何释放都「达标」：内部一律不接受，交给默认阈值。
  const floor = Number.isFinite(floorRaw) && floorRaw > 0 ? Math.round(floorRaw) : 512;
  const timeoutRaw = Number(options.timeoutMs);
  // timeoutMs=0 是合法值（只采一次样、不等待）：以前 > 0 的判定把它当「没传」，
  // 显式传 0 反而等满默认 600 秒（D-18）。负数/非数才回落默认。
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 0 ? timeoutRaw : 600000;
  const intervalRaw = Number(options.intervalMs);
  const intervalMs = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 1000;
  const logger = options.logger ?? console;
  const warn = (message) => {
    if (logger !== undefined && typeof logger.warn === 'function') logger.warn(message);
  };
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));

  // 网关的 409 语义：还有任务在跑/排队就拒绝换载。直连时自己补，读不到队列也算拒绝（fail closed）。
  let queue;
  try {
    queue = await client.queue();
  } catch (error) {
    throw new ComfyError('换载前读不到 /queue：' + String(error?.message ?? error) + '，未发 /free', 502);
  }
  const active = activeQueueIds(queue);
  if (active.length > 0) {
    const named = active.slice(0, 3).join('、') + (active.length > 3 ? ' 等 ' + active.length + ' 个任务' : '');
    throw new ComfyError('换载被拒：ComfyUI 还有任务在执行或排队（' + named + '），等它跑完或先取消；不在生成中途卸载', 409);
  }

  // 先拿基线：没有 used(前) 就无从「实测」。读不到基线就是实例不可达，抛错让调用方说真话，不返回 0/0。
  const before = await vramSample(client).catch(() => undefined);
  if (before === undefined) {
    throw new ComfyError('换载前读不到 /system_stats：ComfyUI 实例不可达或未响应，未发 /free（不猜显存）', 503);
  }

  // 已经是空的：几乎没占（used <= floor）或几乎全空（free >= total - floor）。
  // 这时立即报成功，不发 /free、不进轮询——否则会白等满 gpu_wait_seconds 再谎报失败。
  const totalMiB = Number.isFinite(before.total) && before.total > 0 ? before.total : before.used + before.free;
  if (before.used <= floor || before.free >= totalMiB - floor) {
    return { unloaded: true, already_empty: true, vram_used: before.used, vram_free: before.free };
  }

  await client.json('/free', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
  });

  // ComfyUI 的 /free 是懒执行的：返回 200 只代表「收到」，显存要等队列循环腾出来。
  const started = Date.now();
  const samples = [before];
  let sample = (await vramSample(client).catch(() => undefined)) ?? before;
  for (;;) {
    samples.push(sample);
    const decision = decideUnloaded(samples, floor);
    if (decision.unloaded) return { unloaded: true, vram_used: sample.used, vram_free: sample.free };
    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) {
      warn('换载超时：已等 ' + Math.round(elapsed / 1000) + ' 秒仍未连续两次释放到 ' + floor + 'MiB（实测只释放 ' + decision.released + 'MiB，vram_used=' + sample.used + 'MiB vram_free=' + sample.free + 'MiB）');
      return { unloaded: false, vram_used: sample.used, vram_free: sample.free };
    }
    await pause(Math.min(intervalMs, Math.max(0, timeoutMs - elapsed)));
    const next = await vramSample(client).catch(() => undefined);
    if (next !== undefined) sample = next;
  }
}

/** 网关部署根：instance.json 在那里。默认就是登录任务启动的 D:/AI/h3-video/gateway。 */
function gatewayRoot(config) {
  const own = readJson(join(STATE_DIR, 'config.json'), {});
  for (const value of [config?.gatewayRoot, own?.gatewayRoot, process.env.COMFY_GATEWAY_ROOT]) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim().replace(/[\\/]+$/, '');
  }
  return 'D:/AI/h3-video/gateway';
}

/** 读一个 pid 的命令行：wmic 优先，取不到再问 CIM；两条都读不到就是「不知道」。 */
function processCommandLine(pid) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return undefined;
  const probes = [
    ['wmic', ['process', 'where', `ProcessId=${id}`, 'get', 'CommandLine', '/value']],
    ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${id}').CommandLine`]],
  ];
  for (const [command, args] of probes) {
    try {
      const out = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      if (out.status !== 0 || typeof out.stdout !== 'string') continue;
      const text = out.stdout.trim();
      if (text === '') continue;
      const matched = /^CommandLine=(.*)$/im.exec(text);
      return (matched ? matched[1] : text).trim();
    } catch {
      /* 换下一条探针 */
    }
  }
  return undefined;
}


/** 进程是否还活着：ESRCH 才是「不存在」，EPERM 说明进程在但无权限（仍算存活）。 */
function pidAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return Boolean(error) && error.code === 'EPERM';
  }
}
/**
 * 一个 pid 是否真是「本插件的 ComfyUI 实例」：记录在案 + 端口一致 + （要求时）命令行是 main.py。
 * 两条归属路径共用这一条判定：端口对得上不等于所有权对得上 —— pid 会被系统复用，
 * 只校验端口就 kill /T /F 会连带杀掉无关进程树（D-06）。
 * 读不到命令行同样判 false：宁可拒绝并点名，也不猜。
 */
export function ownedPid({ pid, commandLine, port, expectedPort, requireMainPy } = {}) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return { owned: false, reason: 'pid 不是正整数' };
  const actual = Number(port);
  const expected = Number(expectedPort);
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return { owned: false, reason: '端口缺失，无法确认归属' };
  if (actual !== expected) return { owned: false, reason: '端口不符（记录 ' + actual + '，期望 ' + expected + '）' };
  if (requireMainPy !== true) return { owned: true, reason: '记录在案且端口一致' };
  if (typeof commandLine !== 'string' || commandLine.trim() === '') {
    return { owned: false, reason: '读不到命令行，无法确认是 main.py' };
  }
  if (!/main\.py/i.test(commandLine)) return { owned: false, reason: '命令行不是 main.py' };
  return { owned: true, reason: '记录在案、端口一致、命令行是 main.py' };
}

/**
 * 谁可以被 comfy_release 杀：只认所有权记录，**绝不**从「谁在监听 8188」推断归属
 * （与网关 qwen_gateway.py:235-257 同一条规则：监听 ≠ 所有权）。
 * 允许的两类 pid：
 *   1) 本插件 started.json 里记的 pid / portPid，端口必须对得上；
 *   2) 网关 instance.json 里记的 pid，端口对得上且命令行确实是 main.py。
 * 其余全部进 refused，交回给用户自己停。
 */
export function releaseTargets(config, deps = {}) {
  const port = Number(config?.port ?? 8188);
  const readStarted = deps.readStarted ?? (() => readJson(join(STATE_DIR, 'started.json'), undefined));
  const readInstance = deps.readInstance ?? (() => readJson(join(gatewayRoot(config), 'instance.json'), undefined));
  const commandLine = deps.commandLine ?? processCommandLine;
  const targets = [];
  const refused = [];
  const started = readStarted();
  if (started !== undefined && started !== null && Number(started.port) === port) {
    for (const raw of [started.pid, started.portPid]) {
      const pid = Number(raw);
      if (!Number.isInteger(pid) || pid <= 0 || targets.includes(pid)) continue;
      // 以前这里只看端口就直接杀整棵树：pid 被复用时会误伤无关进程（D-06）。
      const verdict = ownedPid({ pid, commandLine: commandLine(pid), port: Number(started.port), expectedPort: port, requireMainPy: true });
      if (verdict.owned) {
        targets.push(pid);
      } else if (pidAlive(pid)) {
        // 已死 pid 属陈旧记录，不是外来实例，不报警；活着的才点名。
        refused.push({ pid, reason: verdict.reason });
      }
    }
  }
  const instance = readInstance();
  if (instance !== undefined && instance !== null && Number(instance.port) === port && Number.isInteger(Number(instance.pid))) {
    const pid = Number(instance.pid);
    const line = commandLine(pid);
    const verdict = ownedPid({ pid, commandLine: line, port: Number(instance.port), expectedPort: port, requireMainPy: true });
    if (verdict.owned) {
      if (!targets.includes(pid)) targets.push(pid);
    } else if (pidAlive(pid)) {
      // 只对「确实还活着但不是 main.py」的进程报警；已死 pid 属陈旧记录，不是外来实例。
      refused.push({ pid, reason: verdict.reason });
    }
  }
  return { port, targets, refused };
}

/**
 * 停掉统一实例：只杀所有权记录里的 pid（插件 started.json，或网关 instance.json 里
 * 命令行确为 main.py 的 pid），端口上认不出来的进程一律拒绝并点名。
 * 命名与 comfy_free 相邻但语义不同：comfy_free 只腾显存不杀进程，这里才是停进程。
 */
export function releaseService(config, deps = {}) {
  const port = Number(config?.port ?? 8188);
  const owners = deps.portOwners ?? portOwners;
  const kill = deps.killTree ?? killTree;
  const listeners = owners(port);
  const { targets, refused } = releaseTargets(config, deps);
  for (const pid of listeners) {
    if (targets.includes(pid) || refused.some((item) => item.pid === pid)) continue;
    refused.push({ pid, reason: '端口在监听但不在所有权记录里' });
  }
  if (targets.length === 0) {
    // 端口上没有人监听 = 本来就没在跑；此时残留的 refused 只可能是陈旧记录，不构成拒绝理由。
    if (listeners.length === 0) {
      return { ok: true, port, killed: [], remaining: [], refused: [], message: `端口 ${port} 本来就没有实例在跑。` };
    }
    const named = (refused.length > 0 ? refused.map((item) => item.pid) : listeners).join('、');
    return {
      ok: false,
      // denied = 所有权不明，主动拒绝（不是普通失败）；refused 列出被点名的 pid 与原因。
      denied: true,
      port,
      killed: [],
      remaining: listeners,
      refused,
      message: `拒绝停止：端口 ${port} 上的进程（PID ${named}）不是本插件或网关记录在案的实例。`
        + '所有权只认 started.json / instance.json 且命令行必须是 main.py，不从监听者推断归属，所以不代为结束：'
        + '请在任务管理器里自己结束它，或确认它属于别的程序。',
    };
  }
  const killed = [];
  for (const pid of targets) if (kill(pid)) killed.push(pid);
  const remaining = owners(port);
  if (remaining.length === 0 && killed.length > 0) {
    try {
      unlinkSync(join(STATE_DIR, 'started.json'));
    } catch {
      /* 文件已经不在了，忽略 */
    }
  }
  return {
    ok: remaining.length === 0,
    port,
    killed,
    remaining,
    refused,
    message: remaining.length === 0
      ? (killed.length > 0 ? `已停止统一实例（PID ${killed.join('、')}），端口 ${port} 已释放。` : `端口 ${port} 本来就没有实例在跑。`)
      : `端口 ${port} 仍有进程占用：${remaining.join('、')}`,
  };
}

/** 统一实例总览：video / image 两灯都指向 8188 的同一套实例，另加 19488 网关。 */
export function instances(config) {
  const pick = (port) => {
    const owners = portOwners(port);
    return owners.length === 0 ? { port, online: false } : { port, online: true, pids: owners };
  };
  const record = readJson(join(STATE_DIR, 'started.json'), undefined);
  // 一套实例两种用途：图像与视频不再各占一个端口，两灯取同一个监听判据。
  const studio = { ...pick(Number(config?.port ?? 8188)), startedByPlugin: record !== undefined && record !== null };
  return {
    video: studio,
    image: { ...studio },
    gateway: pick(Number(config?.gatewayPort ?? 19488)),
    gpu: gpuInfo(),
  };
}

/** 直接拉起 ComfyUI 进程（等价手动 python main.py），比计划任务可靠。 */
export function spawnStudio(config) {
  const python = config?.python;
  const dir = config?.studioDir;
  if (typeof python !== 'string' || python === '') {
    throw new ComfyError('没有配置 python 路径：在 ~/.dsh/comfy-studio/config.json 写 {"python":"D:/AI/h3-video/venv/Scripts/python.exe"}');
  }
  if (typeof dir !== 'string' || dir === '') {
    throw new ComfyError('没有配置 ComfyUI 目录：在 ~/.dsh/comfy-studio/config.json 写 {"studioDir":"D:/AI/h3-video/ComfyUI"}');
  }
  if (!existsSync(dir)) throw new ComfyError('ComfyUI 目录不存在：' + dir);
  if (!existsSync(python)) throw new ComfyError('python 不存在：' + python);

  const args = studioArgs(config);
  // stdout+stderr 追加到 <stateDir>/logs/comfy.log：进程照样 detached + windowsHide，
  // 父进程只是多握一个追加句柄（dispose 时由 closeStudioLog 关掉）。
  const logFd = studioLogFd();
  // env 带上 token：dsh_guard 优先读 env，这样即便 <stateDir>/host.token 被删也不会失效。
  const child = spawn(python, args, {
    cwd: dir,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: { ...process.env, DSH_COMFY_TOKEN: hostToken() },
  });
  child.unref();
  const record = {
    pid: child.pid,
    port: Number(config.port ?? 8188),
    python,
    studioDir: dir,
    at: new Date().toISOString(),
  };
  writeJson(join(STATE_DIR, 'started.json'), record);
  return record;
}

/** 轮询到 ComfyUI 真正应答为止（端口监听不等于能服务）。 */
export async function waitOnline(config, { timeoutMs = 120_000, intervalMs = 2_000 } = {}) {
  const started = Date.now();
  for (;;) {
    const found = await discoverBase(true);
    if (found?.base !== undefined) {
      return { ok: true, baseUrl: requireBase(found.base), waitedMs: Date.now() - started };
    }
    if (Date.now() - started >= timeoutMs) return { ok: false, waitedMs: Date.now() - started };
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

/**
 * 启动统一 ComfyUI（8188，一套实例同时承载图像与视频）。只剩两步：
 * 探活复用 → 直接 spawn。排队令牌、显存协商、计划任务兜底都随双实例退役，
 * 换载改由网关的 POST /v1/qwen/free 负责（见 Task 8）。
 */
/**
 * 让网关（19488）把统一实例拉起来。
 * 为什么优先走它：网关是常驻 pythonw，Popen 时带 CREATE_NO_WINDOW + start_new_session，
 * 起的 ComfyUI 既不挂控制台（无窗口），也不会因为 DSH/node 父进程退出收到 console-close 而自杀
 * （插件自己 detached spawn 时实测会 forrtl error 200: window-CLOSE）。
 * 网关不可达时快速返回 undefined，让调用方回退到直启。
 */
async function ensureViaGateway(config, waitMs) {
  const port = Number(config?.gatewayPort ?? 19488);
  const root = gatewayRoot(config);
  let apiKey;
  try { apiKey = readJson(join(root, 'gateway-config.json'), undefined)?.api_key; } catch { apiKey = undefined; }
  if (typeof apiKey !== 'string' || apiKey === '') return undefined;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/qwen/state`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(Math.max(5_000, waitMs)),
    });
    if (!response.ok) return undefined;
    const body = await response.json().catch(() => undefined);
    const waited = await waitOnline(config, { timeoutMs: 30_000 });
    if (!waited.ok) return undefined;
    return {
      ok: true,
      via: 'gateway',
      pid: body?.pid,
      baseUrl: waited.baseUrl,
      waitedMs: waited.waitedMs,
      message: `由网关（127.0.0.1:${port}）拉起统一实例，${Math.round(waited.waitedMs / 1000)} 秒后就绪；实例归属网关，不带控制台窗口。`,
    };
  } catch {
    return undefined;
  }
}
export async function startService(config, { waitMs = 120_000 } = {}) {
  const attempts = [];
  const port = Number(config?.port ?? 8188);

  // 1) 已经有人起好了：直接复用，绝不重复启动（跨插件共用同一个实例）
  const online = await discoverBase(true);
  if (online?.base !== undefined) {
    return {
      ok: true,
      via: 'existing',
      baseUrl: requireBase(online.base),
      waitedMs: 0,
      message: 'ComfyUI 已在运行，直接复用（没有重复启动）。',
    };
  }

  // 1.5) 网关在的话让它来拉：无窗口、且实例归属常驻进程，不会被 DSH 重启带走。
  const viaGateway = await ensureViaGateway(config, waitMs);
  if (viaGateway !== undefined) return viaGateway;

  // 2) 直启
  try {
    const record = spawnStudio(config);
    const waited = await waitOnline(config, { timeoutMs: waitMs });
    if (waited.ok) {
      const portPid = portOwners(port)[0];
      writeJson(join(STATE_DIR, 'started.json'), { ...record, portPid, at: new Date().toISOString() });
      return {
        ok: true,
        via: 'spawn',
        pid: record.pid,
        portPid,
        baseUrl: waited.baseUrl,
        waitedMs: waited.waitedMs,
        attempts,
        message: `已启动 ComfyUI（启动器 PID ${record.pid}${portPid === undefined ? '' : '，端口 PID ' + portPid}），${Math.round(waited.waitedMs / 1000)} 秒后就绪。`,
      };
    }
    attempts.push(`直接启动（PID ${record.pid}）${Math.round(waited.waitedMs / 1000)} 秒内未就绪`);
  } catch (error) {
    attempts.push('直接启动失败：' + error.message);
  }

  const gpu = gpuInfo();
  const others = instances(config);
  const hint = gpu !== undefined && gpu.freeMiB > 0 && gpu.freeMiB < 3000
    ? `显存只剩 ${gpu.freeMiB}MiB，视频模型需要 10GB 以上；先 POST http://127.0.0.1:${Number(config?.gatewayPort ?? 19488)}/v1/qwen/free 卸载已载模型再重试。`
    : '手动在 ComfyUI 目录运行 python main.py 看报错，并核对 ~/.dsh/comfy-studio/config.json 里的 python 与 studioDir。';
  return { ok: false, via: 'none', attempts, gpu, instances: others, message: 'ComfyUI 启动失败：' + attempts.join('；'), hint };
}

/** 网关（19488）是否已在监听。判据与 instances() 同一把尺子（netstat 解析）。 */
export function gatewayOnline(config) {
  return portOwners(Number(config?.gatewayPort ?? 19488)).length > 0;
}

/** 拉起常驻网关（qwen_gateway.py）：无控制台窗口、归属独立进程，不随 DSH 重启消失。 */
export function spawnGateway(config) {
  const root = gatewayRoot(config);
  const script = join(root, 'qwen_gateway.py');
  if (!existsSync(script)) {
    throw new ComfyError('网关脚本不存在：' + script + '（在 ~/.dsh/comfy-studio/config.json 写 {"gatewayRoot":"D:/AI/h3-video/gateway"}）');
  }
  // 与 start-unified-gateway.ps1 同一个解释器偏好：先 venv 的 pythonw（不会弹黑窗），
  // 没有才退到配置里的 pythonw；都没有就报错，绝不用 python.exe 拉出一个控制台窗口。
  const wanted = [
    join(root, '..', 'venv', 'Scripts', 'pythonw.exe'),
    config?.gatewayPython,
    process.env.COMFY_GATEWAY_PYTHON,
  ].filter((value) => typeof value === 'string' && value !== '');
  const pythonw = wanted.find((value) => existsSync(value));
  if (pythonw === undefined) {
    throw new ComfyError('找不到 pythonw：在 ~/.dsh/comfy-studio/config.json 写 {"gatewayPython":"D:/AI/h3-video/venv/Scripts/pythonw.exe"}');
  }
  const child = spawn(pythonw, [script], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return { pid: child.pid, pythonw, script, root, port: Number(config?.gatewayPort ?? 19488) };
}

/**
 * 面板上点「启动网关」：已在监听就复用，否则拉起来并轮询到 19488 开始监听。
 * 为什么必须有这个入口：网关自己没有 UI，计划任务只在登录时跑一次；网关一死，
 * ensureViaGateway() 会静默回退到直启（那条路 detached 启动会被 console-close 打死），
 * 面板上的「网关 ○」此前只是个死标签，用户点它没有任何反应。
 */
export async function startGateway(config, { timeoutMs = 40_000, intervalMs = 500 } = {}) {
  const port = Number(config?.gatewayPort ?? 19488);
  const running = portOwners(port);
  if (running.length > 0) {
    return { ok: true, already: true, port, pids: running, waitedMs: 0, message: '网关已在 ' + port + ' 监听（PID ' + running.join('、') + '），无需重复启动。' };
  }
  const launched = spawnGateway(config);
  const started = Date.now();
  for (;;) {
    const pids = portOwners(launched.port);
    if (pids.length > 0) {
      const seconds = Math.round((Date.now() - started) / 1000);
      return {
        ok: true, already: false, port: launched.port, pid: launched.pid, pids,
        pythonw: launched.pythonw, waitedMs: Date.now() - started,
        message: '网关已启动（启动器 PID ' + launched.pid + '，监听 PID ' + pids.join('、') + '），' + seconds + ' 秒后开始监听 ' + launched.port + '。',
      };
    }
    if (Date.now() - started >= timeoutMs) {
      const errLog = join(launched.root, 'gateway.err.log');
      return {
        ok: false, port: launched.port, pid: launched.pid, waitedMs: Date.now() - started,
        message: '网关进程已拉起（PID ' + launched.pid + '），但 ' + Math.round(timeoutMs / 1000) + ' 秒内没有监听 ' + launched.port + '；看 ' + errLog + '。',
        hint: errLog,
      };
    }
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

/** Keep a rolling record of submitted jobs so the panel can list them. */
export function rememberJob(record) {
  const file = join(STATE_DIR, 'jobs.json');
  const all = readJson(file, []);
  const list = Array.isArray(all) ? all : [];
  list.unshift(record);
  writeJson(file, list.slice(0, 80));
  return record;
}

/**
 * 补写一条已存在任务记录的字段（典型用法：等这次运行结束，再把产物绝对路径写进 files）。
 * 找不到 promptId 就什么都不做并返回 undefined——手改过的 jobs.json 不该让这里抛。
 * 只做浅合并，不认识的新键照样写进去：记录形状以后再加字段不用改这里。
 */
export function updateJob(promptId, patch) {
  if (typeof promptId !== 'string' || promptId === '') return undefined;
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return undefined;
  const file = join(STATE_DIR, 'jobs.json');
  const all = readJson(file, []);
  const list = Array.isArray(all) ? all : [];
  const index = list.findIndex((item) => item !== null && typeof item === 'object' && item.promptId === promptId);
  if (index < 0) return undefined;
  list[index] = { ...list[index], ...patch };
  writeJson(file, list);
  return list[index];
}

export function listJobs() {
  const all = readJson(join(STATE_DIR, 'jobs.json'), []);
  return Array.isArray(all) ? all : [];
}

export { resolve };
