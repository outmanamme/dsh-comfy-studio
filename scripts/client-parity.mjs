/**
 * client-parity.mjs —— M4 前端重构的对照裁判。
 *
 * 为什么必须有它：旧前端是 7610 行的单文件 factory（client.js），重构把它切成 38 个模块。
 * 「行为没变」不能靠读 diff 判断：属性顺序会变、注释会搬、对象字面量会重排，
 * 但 __internals 的 143 个符号、每个纯函数的输出、每个字面量常量必须逐字节一致。
 * 这里用同一批固定输入喂新旧两代实现，产出差集。
 *
 * 三种模式：
 *   node scripts/client-parity.mjs --baseline
 *       装载旧 client.js，采集并写出基线 JSON（确定性：不含时间戳/随机数）。
 *   node scripts/client-parity.mjs
 *       装载「新侧」（--dist 指定构建产物，或默认 src/client/shared/index.ts），与基线逐符号比对并打印差集。
 *   node scripts/client-parity.mjs --strict
 *       同上，但差集非空（或有已迁移符号不一致、或新侧一个符号都没装载到）时 exit 1。
 *
 * 判据口径（与 M4-PLAN §5.2 对齐）：
 *   - 只比「键集合 + 值」，不比属性顺序：对象编码时按键排序，数组保留顺序。
 *   - 用带标记的编码保留 undefined / NaN / -0 / Infinity / Date / 循环引用，不用 JSON.stringify 抹平。
 *   - 纯函数比「同输入同输出」，并有副作用的一并比调用后的 localStorage 快照（writeSize/writeFlag 的语义全在副作用上）。
 *   - 组件与非纯函数只比 typeof 与 arity（arity 差异记提示，不判失败：用 rest 参数重写不该被误伤）。
 */
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, resolve, relative, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(HERE, '..');
export const LEGACY_FILE = resolve(PLUGIN_ROOT, 'client.js');
export const DEFAULT_BASELINE = resolve(PLUGIN_ROOT, 'artifacts/comfy-studio-refactor/m4-baseline.json');
const DEFAULT_NEW_SIDE = resolve(PLUGIN_ROOT, 'src/client/shared/index.ts');

/**
 * 裁判范围：旧侧 __internals 的 143 个符号，顺序即 client.js 7570-7594 的定义顺序。
 * 这份清单是「硬编码的契约」：client.js 一旦增删符号，--baseline 与测试会同时红，
 * 强迫改动者显式更新这里（而不是让新侧静默少一个符号）。
 */
export const LEGACY_INTERNALS = [
  'measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'nodeRows', 'rowHeight', 'nextId',
  'isWidget', 'hitsInBox', 'slotMediaKind', 'mediaNameItem', 'ownMediaItem', 'slotMediaOf',
  'MediaChip', 'NodeCard', 'GalleryCell', 'Widget', 'recipeFormValues', 'normalizeFieldValue',
  'CreatorField', 'CreatorControl', 'JsonTree', 'JsonTextTree', 'JsonTreeRow', 'jsonKind',
  'kindLabel', 'isLinkRef', 'parseJsonText', 'stringifyJson', 'countJsonNodes', 'jsonDepth',
  'jsonWithChild', 'jsonWithoutChild', 'jsonAppendChild', 'cloneJson', 'jsonRenameChild',
  'jsonMoveChild', 'jsonConvertKind', 'jsonCollapsiblePaths', 'jsonPathKey', 'framesForSeconds',
  'durationHint', 'loraNamesFromNodes', 'loraRefable', 'loraRefOf', 'serializeLoras',
  'loraRowsFromParams', 'referenceShasFromParams', 'appendReference', 'serializeReferences',
  'editModeAdjust', 'resolveSeed', 'referenceUrl', 'LoraField', 'ImagesField', 'LoraRefresh',
  'GalleryPanel', 'GraphBar', 'canvasShortcutAllowed', 'generateStatusText', 'draftStore',
  'draftOf', 'dropDraft', 'Page', 'filterGalleryItems', 'galleryHaystack', 'clampSidebarWidth',
  'clampBottomHeight', 'clampSize', 'readSize', 'writeSize', 'readFlag', 'writeFlag', 'dragNodes',
  'trackPointer', 'jobIsRecipe', 'jobGroupOf', 'jobLabel', 'jobRecipeId', 'groupJobs', 'filterJobs',
  'jobsPage', 'relativeTime', 'jobDateTexts', 'jobStatusText', 'jobFiles', 'jobThumbUrl',
  'jobThumbKind', 'jobRecordNodes', 'stampText', 'formatDuration', 'statusBadge', 'runSourceLabel',
  'runSummaryLine', 'groupRuns', 'outputUrl', 'outputKind', 'flattenOutputs', 'paramValue',
  'filterRuns', 'legacyToRun', 'runDetailSections', 'JOB_PAGE_SIZE', 'JOB_RECIPE_FOLD_KEY',
  'JOB_CANVAS_FOLD_KEY', 'JOB_UNKNOWN_FOLD_KEY', 'RUN_LIST_LIMIT', 'NODE_FOLD_LIMIT',
  'RUN_LEGACY_NOTICE', 'GALLERY_CANVAS_KEY', 'JOB_LOST_DETAIL', 'queuePromptInfo', 'queueInfoBits',
  'queueTextBrief', 'queueProgressText', 'PanelBoundary', 'linkRef', 'previewGraph', 'previewLines',
  'previewOutPoint', 'previewText', 'GraphPreview', 'jobKeyFacts', 'DETAIL_GRAPH_KEY',
  'SIDEBAR_DEFAULT', 'SIDEBAR_MIN', 'SIDEBAR_MAX', 'BOTTOM_DEFAULT', 'BOTTOM_MIN', 'BOTTOM_MAX',
  'SIDEBAR_STORE_KEY', 'BOTTOM_STORE_KEY', 'GALLERY_FOLD_KEY', 'pickDefaultRecipeId',
  'fallbackRecipeFor', 'readStoredRecipe', 'rememberRecipe', 'DEFAULT_RECIPE_BY_KIND',
  'LORA_CACHE_TTL_MS', 'LORA_RETRY_MS', 'GENERATE_POLL_MS', 'RECIPE_STORE_KEY',
];

/* ------------------------------------------------------------------ */
/* 最小宿主：React 桩 + DOM/localStorage mock                          */
/* ------------------------------------------------------------------ */

/** React 桩：只需撑起 factory 顶层解构与组件函数体，不做真渲染。 */
export function createReactStub(overrides = {}) {
  const stub = {
    createElement(type, props, ...children) {
      const merged = Object.assign({}, props);
      const kid = children.length === 0 ? undefined : children.length === 1 ? children[0] : children;
      if (kid !== undefined) merged.children = kid;
      return { type, props: merged };
    },
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useEffect() {},
    useRef(value) { return { current: value }; },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    memo(fn) { return fn; },
    Component: class { constructor(props) { this.props = props; this.state = {}; } setState() {} },
    Fragment: 'Fragment',
  };
  return Object.assign(stub, overrides);
}

/**
 * 宿主 mock：localStorage 可预置、可快照（按键排序），document.head.append 收 CSS。
 * 快照是「副作用对照」的唯一证据：writeSize 返回 undefined，语义全在写进去的那条键上。
 */
export function createHostMock({ store = {}, matchMedia } = {}) {
  const data = new Map(Object.entries(store).map(([key, value]) => [key, String(value)]));
  const storage = {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    clear() { data.clear(); },
    key(index) { return [...data.keys()][index] ?? null; },
    get length() { return data.size; },
  };
  const styles = [];
  const registered = [];
  const media = matchMedia ?? (() => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  const windowMock = {
    localStorage: storage,
    matchMedia: media,
    __ModuleLoader__: { load(spec) { registered.push(spec); } },
  };
  const documentMock = {
    createElement() { return { textContent: '', remove() {} }; },
    head: { append(node) { styles.push(node); } },
  };
  return {
    window: windowMock,
    document: documentMock,
    storage,
    styles,
    registered,
    snapshot() {
      return Object.fromEntries([...data.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
    },
    reset(next = {}) {
      data.clear();
      for (const [key, value] of Object.entries(next)) data.set(key, String(value));
      styles.length = 0;
      registered.length = 0;
    },
  };
}

/** 装载旧 client.js：走它自己的宿主契约（__ModuleLoader__.load + factory(require)）。 */
export function loadLegacyClient({ file = LEGACY_FILE, react = null, host = null } = {}) {
  const source = readFileSync(file, 'utf8');
  const reactApi = react ?? createReactStub();
  const env = host ?? createHostMock();
  const requireStub = (name) => {
    if (name === 'react') return reactApi;
    throw new Error('旧侧只该 require("react")，实际要了：' + name);
  };
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'require', source + '\n//# sourceURL=' + file)(env.window, env.document, requireStub);
  // 取最后一个 spec：允许同一个 host 被装载多次（注入式对照需要），
  // 否则第二次装载会拿到第一次的 mod —— 注入的 __internals 静默失效。
  const spec = env.registered[env.registered.length - 1];
  if (!spec) throw new Error('client.js 没有调用 window.__ModuleLoader__.load');
  const mod = spec.factory(requireStub);
  return { source, spec, mod, host: env, internals: mod.__internals, registered: env.registered };
}

/**
 * 注入式装载：旧 client.js 的 __internals（7570-7594）没把某些符号列进去，
 * 但它们确实是那个 factory 里的顶层声明（施工图把它们归到 graph/json-tree/gallery 各域）。
 * 不改 client.js 本体：只在内存里把名字插进 __internals 字面量、写一份临时文件交给同一个 loader，
 * 装载完立刻删临时目录（factory 已经把函数闭包捕获住了，删文件不影响已装载的实现）。
 *
 * 为什么必须这么做：这些符号没有旧句柄时，裁判只能对新侧「比 typeof」，
 * 注入 bug 也不会红 —— B2 已经实测过这个盲区。
 */
export const LEGACY_INJECTED = [
  /* graph（client.js 2114-2127 的 dependsOn，+ 三个组件） */
  'dependsOn', 'Palette', 'Inspector', 'NumberField',
  /* json-tree（1135-1381） */
  'JSON_KIND_LABELS', 'emptyValueOf', 'jsonUniqueKey', 'JsonKeyName',
  /* gallery 模型（2736-2851）：旧 __internals 只导出了 filterGalleryItems/galleryHaystack/GALLERY_CANVAS_KEY */
  'galleryMs', 'gallerySizeOf', 'sortGalleryItems', 'galleryRangeFilter', 'startOfTodayMs',
  'galleryRangeBucket', 'rangeInRange', 'gallerySourceFilter', 'groupGalleryByTime', 'formatBytes',
  'GALLERY_PAGE_SIZE', 'GALLERY_SORT_KEY', 'GALLERY_RANGE_KEY', 'GALLERY_SOURCE_KEY', 'GALLERY_LINK_KEY',
  'GALLERY_LINKS', 'GALLERY_LINK_LABEL', 'GALLERY_GROUP_KEY', 'GALLERY_SORTS', 'GALLERY_RANGES',
  'GALLERY_SOURCES', 'GALLERY_SORT_LABEL', 'GALLERY_RANGE_LABEL', 'GALLERY_SOURCE_LABEL',
  /* recipes / creator（B3）：旧 __internals 也没导出，但它们是 client.js 的顶层声明。
   * LORA_SHA / REFERENCE_SHA 在 2240-2241（LoRA 与参考图的 sha 白名单），
   * CreatorPane 在 3930-4409（创作台主面板）。
   * 不注入它们就只能比 typeof —— 正则的内容改一个字符也发现不了。 */
  'LORA_SHA', 'REFERENCE_SHA', 'CreatorPane',
];

/**
 * 注入式装载：返回带额外符号的 __internals（临时文件用完即删）。
 *
 * host 必须与采集方共用同一个：旧侧函数的 window 是装载时注入的形参，
 * 闭包里读的是那个 localStorage。若这里新建 host，采集时 reset 的却是另一个，
 * readStoredRecipe / rememberRecipe 这类符号会稳定地假红（实测踩过）。
 */
export function loadLegacyWithInjected(names = LEGACY_INJECTED, host = null) {
  const source = readFileSync(LEGACY_FILE, 'utf8');
  const anchorText = '    __internals: {';
  if (!source.includes(anchorText)) {
    throw new Error('client.js 的 __internals 锚点变了，注入式对照需要更新：' + anchorText);
  }
  const injected = source.replace(anchorText, anchorText + ' ' + names.join(', ') + ',');
  const dir = mkdtempSync(join(tmpdir(), 'cfs-parity-legacy-'));
  const file = join(dir, 'client-with-internals.js');
  writeFileSync(file, injected, 'utf8');
  try {
    return loadLegacyClient({ file, host: host ?? undefined }).mod.__internals;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* 值编码：确定性 + 保真（JSON.stringify 会把 undefined/NaN 抹成 null）   */
/* ------------------------------------------------------------------ */

export function encodeValue(value, seen = new Set()) {
  if (value === undefined) return { $: 'undefined' };
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return { $: 'NaN' };
    if (Object.is(value, -0)) return { $: '-0' };
    if (value === Infinity) return { $: 'Infinity' };
    if (value === -Infinity) return { $: '-Infinity' };
    return value;
  }
  if (typeof value === 'bigint') return { $: 'bigint', v: String(value) };
  if (typeof value === 'symbol') return { $: 'symbol', v: String(value.description) };
  // 函数只记「存在」，不记名字：组件每次渲染都新建闭包，名字不是契约。
  // （B3 的 CreatorControl 对照就被这一点坑过 —— 他们用 project() 把函数折叠成 '[fn]' 才能比。）
  if (typeof value === 'function') return { $: 'function' };
  if (value === null) return null;
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return { $: 'cycle' };
  seen.add(value);
  let out;
  if (value instanceof Date) out = { $: 'date', v: value.toISOString() };
  // 正则常量必须记 source+flags：LORA_SHA / REFERENCE_SHA 是校验白名单，
  // 只记 {} 的话「把 /dsh/ 改成 /dshx/」这种篡改在基线里完全看不出来。
  else if (value instanceof RegExp) out = { $: 'regexp', source: value.source, flags: value.flags };
  else if (value instanceof Map) out = { $: 'map', entries: [...value.entries()].map(([k, v]) => [encodeValue(k, seen), encodeValue(v, seen)]) };
  else if (value instanceof Set) out = { $: 'set', values: [...value.values()].map((item) => encodeValue(item, seen)) };
  else if (Array.isArray(value)) {
    out = [];
    for (let index = 0; index < value.length; index += 1) out.push(encodeValue(value[index], seen));
  } else {
    out = {};
    // 对象键排序：§5.2 只比键集合与值 —— 对象字面量重排不该被判成行为变化。
    for (const key of Object.keys(value).sort()) out[key] = encodeValue(value[key], seen);
  }
  seen.delete(value);
  return out;
}

/* ------------------------------------------------------------------ */
/* 样本表：每个可调用符号的固定输入                                      */
/* ------------------------------------------------------------------ */

const DEF = {
  input: {
    required: {
      model: { kind: 'link', type: 'MODEL' },
      seed: { kind: 'int', type: 'INT', default: 0, min: 0, max: 1000 },
      steps: { kind: 'int', type: 'INT', default: 20 },
      sampler_name: { kind: 'combo', type: 'COMBO', options: ['euler', 'dpmpp_2m'], default: 'euler' },
      positive: { kind: 'link', type: 'CONDITIONING' },
      text: { kind: 'string', type: 'STRING', multiline: true, default: '' },
    },
    optional: { denoise: { kind: 'float', type: 'FLOAT', default: 1 } },
  },
  output: ['LATENT', 'MODEL'],
  outputName: ['LATENT', 'MODEL'],
};
const NODE = { class_type: 'KSampler', inputs: { seed: 7, steps: 20 }, __ui: { x: 0, y: 0, w: 300 } };

/** 可复用的图夹具：两节点 + 一条连线。 */
const GRAPH = {
  1: { class_type: 'CheckpointLoader', inputs: {}, __ui: { x: 0, y: 0 } },
  2: { class_type: 'KSampler', inputs: { model: ['1', 0], seed: 7 }, __ui: { x: 320, y: 40 } },
};
const DEFS = { CheckpointLoader: { input: { required: {} }, output: ['MODEL'], outputName: ['MODEL'] }, KSampler: DEF };

/**
 * 样本表：符号名 → 样本数组。
 * 每个样本 { label, args | make, env? }：
 *   - args 会被 structuredClone（每个样本一份新值，防止函数改写参数串味）；
 *   - make 用于造 structuredClone 表达不了的值（Symbol / bigint / 循环引用 / 带方法的 store）；
 *   - env.store 决定调用前的 localStorage 初值（副作用对照的起点）。
 * 未列入的符号记 no-sample，只比 typeof / arity —— B1-B5 迁到哪个符号就在这加样本。
 */
export const SAMPLE_TABLE = {
  /* ---- shared/format ---- */
  isWidget: [
    { label: 'int', args: [{ kind: 'int' }] },
    { label: 'float', args: [{ kind: 'float' }] },
    { label: 'string', args: [{ kind: 'string' }] },
    { label: 'boolean', args: [{ kind: 'boolean' }] },
    { label: 'combo', args: [{ kind: 'combo' }] },
    { label: 'link', args: [{ kind: 'link' }] },
    { label: '大写 COMBO', args: [{ kind: 'COMBO' }] },
    { label: '空 spec', args: [{}] },
    { label: 'null', args: [null] },
    { label: 'undefined', args: [undefined] },
  ],
  rowHeight: [
    { label: '标量输入', args: [{ name: 'seed' }, { inputs: { seed: 7 } }] },
    { label: '连线值固定一行', args: [{ name: 'seed' }, { inputs: { seed: ['6', 0] } }] },
    { label: '无 inputs', args: [{ name: 'seed' }, {}] },
    { label: 'multiline', args: [{ name: 'any', spec: { kind: 'string', multiline: true } }, {}] },
    { label: 'name=prompt', args: [{ name: 'prompt', spec: { kind: 'string' } }, {}] },
    { label: 'name=text_g', args: [{ name: 'text_g', spec: { kind: 'string' } }, {}] },
    { label: '普通 string', args: [{ name: 'other', spec: { kind: 'string' } }, {}] },
    { label: 'combo', args: [{ name: 'other', spec: { kind: 'combo' } }, {}] },
    { label: '缺 spec', args: [{ name: 'other' }, {}] },
  ],
  nodeRows: [
    { label: '有 def', args: [NODE, DEF] },
    { label: '无 def', args: [NODE, undefined] },
    { label: 'def 缺 input', args: [NODE, {}] },
    { label: 'def 缺 outputName', args: [NODE, { input: { required: { a: { kind: 'int' } } }, output: ['X'] }] },
    { label: '从 inputs 推断', args: [{ inputs: { a: 1, b: ['1', 0] } }, undefined] },
    { label: '空节点', args: [{}, undefined] },
  ],

  /* ---- features/graph 几何（B1 的对照数据先攒着） ---- */
  measure: [
    { label: 'KSampler/DEF', args: [NODE, DEF] },
    { label: '无 def', args: [{ class_type: 'X' }, undefined] },
    { label: '带 __ui.w', args: [{ inputs: { a: 1, b: [2, 0] }, __ui: { x: 10, y: 20, w: 100 } }, undefined] },
    { label: '__ui.w 小于 MIN_W', args: [{ inputs: {}, __ui: { x: 0, y: 0, w: 10 } }, undefined] },
  ],
  portPoint: [
    { label: 'in/seed', args: [NODE, DEF, 'in', 'seed'] },
    { label: 'in/未知键', args: [NODE, DEF, 'in', 'nope'] },
    { label: 'out/0', args: [NODE, DEF, 'out', '0'] },
    { label: 'node=null', args: [null, DEF, 'in', 'seed'] },
  ],
  hitsInBox: [
    { label: '框住两个', args: [GRAPH, DEFS, { x: -10, y: -10, w: 900, h: 900 }] },
    { label: '框住空处', args: [GRAPH, DEFS, { x: 5000, y: 5000, w: 10, h: 10 }] },
    { label: '只框住第二个', args: [GRAPH, DEFS, { x: 300, y: 30, w: 200, h: 200 }] },
    { label: '空图', args: [{}, {}, { x: 0, y: 0, w: 1, h: 1 }] },
  ],
  linkPath: [
    { label: '向右', args: [{ x: 0, y: 0 }, { x: 100, y: 50 }] },
    { label: '向左（dx 取绝对值）', args: [{ x: 100, y: 0 }, { x: 0, y: 50 }] },
    { label: '同 x（dx 保底 40）', args: [{ x: 10, y: 10 }, { x: 10, y: 90 }] },
  ],
  linkRef: [
    { label: '数组', args: [['6', 0], { 6: {} }] },
    { label: '数组缺槽位', args: [['6'], { 6: {} }] },
    { label: '字符串', args: ['6', { 6: {} }] },
    { label: '字符串带槽位', args: ['6:2', { 6: {} }] },
    { label: '指向不存在的节点', args: [['9', 0], {}] },
    { label: '空数组', args: [[], {}] },
    { label: 'null', args: [null, {}] },
  ],
  previewText: [
    { label: '压空白并截断', args: ['a  b\n c', 3] },
    { label: '刚好不截断', args: ['abc', 3] },
    { label: '数字', args: [42, 10] },
  ],
  previewLines: [
    { label: '白名单命中', args: [{ inputs: { prompt: 'hi', seed: 1, steps: 20, cfg: 7, extra: 'x' } }] },
    { label: '白名单外的字段', args: [{ inputs: { unknown: 1, other: 'x', third: 'y', fourth: 'z' } }] },
    { label: '空输入', args: [{ inputs: {} }] },
    { label: '连线值跳过', args: [{ inputs: { model: ['1', 0], prompt: 'p' } }] },
  ],
  previewGraph: [
    { label: '两节点一链路', args: [{ 1: { class_type: 'A', inputs: {} }, 2: { class_type: 'B', inputs: { x: ['1', 0] } } }] },
    { label: 'null workflow', args: [null] },
    { label: '脏节点被跳过', args: [{ 1: null, 2: { class_type: 3, inputs: [] }, 3: { class_type: 'C', inputs: { a: '1:0' } } }] },
  ],
  previewOutPoint: [
    { label: '无 def 估算', args: [{ __ui: { x: 0, y: 0 } }, undefined, 1] },
    { label: '有 def 走 portPoint', args: [NODE, DEF, 0] },
  ],
  nextId: [
    { label: '空表', args: [{}] },
    { label: '占用 1', args: [{ 1: {} }] },
    { label: '占用 1/2/3', args: [{ 1: {}, 2: {}, 3: {} }] },
    { label: '占用 2', args: [{ 2: {} }] },
  ],
  layout: [
    { label: '线性依赖', args: [{ 1: { class_type: 'A', inputs: {} }, 2: { class_type: 'B', inputs: { x: ['1', 0] } } }] },
    { label: '空图', args: [{}] },
  ],

  /* ---- json-tree 模型 ---- */
  jsonKind: [
    { label: 'null', args: [null] },
    { label: 'array', args: [[]] },
    { label: 'object', args: [{}] },
    { label: 'string', args: ['s'] },
    { label: 'number', args: [1] },
    { label: 'boolean', args: [true] },
    { label: 'undefined', args: [undefined] },
    { label: 'symbol', make: () => [Symbol('x')] },
    { label: 'bigint', make: () => [10n] },
  ],
  kindLabel: [
    { label: '已知', args: ['object'] },
    { label: '未知原样', args: ['weird'] },
    { label: 'undefined', args: [undefined] },
  ],
  stringifyJson: [
    { label: '对象', args: [{ a: 1 }] },
    { label: '数组', args: [[1, 2]] },
    { label: 'undefined 回落 String', args: [undefined] },
    { label: '循环引用回落 String', make: () => { const value = { a: 1 }; value.self = value; return [value]; } },
  ],
  parseJsonText: [
    { label: '空文本', args: [''] },
    { label: '纯空白', args: ['   '] },
    { label: '合法对象', args: ['{"a":1}'] },
    { label: '语法错误', args: ['{bad}'] },
    { label: '带换行的错误', args: ['x\n  y]'] },
    { label: '不完整数组', args: ['[1,2,'] },
    { label: 'null 输入', args: [null] },
  ],
  countJsonNodes: [
    { label: '嵌套对象', args: [{ a: { b: 1 } }] },
    { label: '嵌套数组', args: [[1, [2, 3]]] },
    { label: '标量', args: [1] },
    { label: '循环引用', make: () => { const value = { a: 1 }; value.self = value; return [value]; } },
  ],
  jsonDepth: [
    { label: '嵌套对象', args: [{ a: { b: 1 } }] },
    { label: '嵌套数组', args: [[1, [2, 3]]] },
    { label: '标量', args: [1] },
    { label: '循环引用', make: () => { const value = { a: 1 }; value.self = value; return [value]; } },
  ],
  isLinkRef: [
    { label: '标准引用', args: [['6', 0]] },
    { label: '缺槽位', args: [['6']] },
    { label: '三项', args: [['6', 0, 1]] },
    { label: '数字 id', args: [[6, 0]] },
    { label: '槽位非数', args: [['x', 'y']] },
    { label: '空数组', args: [[]] },
    { label: '非数组', args: ['6:0'] },
  ],
  jsonPathKey: [
    { label: '根', args: ['', 'a'] },
    { label: '一级', args: ['a', 'b'] },
    { label: '数组下标', args: ['a', 0] },
  ],
  jsonWithChild: [
    { label: '对象换值', args: [{ a: 1, b: 2 }, 'a', 9] },
    { label: '数组换值', args: [[1, 2, 3], '1', 'x'] },
  ],
  jsonWithoutChild: [
    { label: '对象删键', args: [{ a: 1, b: 2 }, 'a'] },
    { label: '数组删项', args: [[1, 2, 3], '1'] },
  ],
  jsonAppendChild: [
    { label: '对象加键', args: [{ a: 1 }] },
    { label: '对象键冲突', args: [{ key: 1, key2: 2 }] },
    { label: '数组追加', args: [[1, 2]] },
    { label: '数组带模板', args: [[1, 2], { rect: 1 }] },
  ],
  cloneJson: [
    { label: '嵌套对象', args: [{ a: { b: [1] } }] },
    { label: '数组', args: [[1, { x: 2 }]] },
    { label: '标量', args: ['s'] },
  ],
  jsonRenameChild: [
    { label: '正常改名', args: [{ a: 1, b: 2 }, 'a', 'c'] },
    { label: '空名拒绝', args: [{ a: 1 }, 'a', ''] },
    { label: '同名不动', args: [{ a: 1 }, 'a', 'a'] },
    { label: '撞键拒绝', args: [{ a: 1, b: 2 }, 'a', 'b'] },
  ],
  jsonMoveChild: [
    { label: '数组上移', args: [[1, 2, 3], '0', 1] },
    { label: '数组越界', args: [[1, 2, 3], '0', -1] },
    { label: '对象下移', args: [{ a: 1, b: 2 }, 'a', 1] },
    { label: '对象越界', args: [{ a: 1, b: 2 }, 'b', -1] },
  ],
  jsonConvertKind: [
    { label: '对象转文本', args: ['string', { a: 1 }] },
    { label: '文本转数字', args: ['number', '12'] },
    { label: '坏数字', args: ['number', 'abc'] },
    { label: '文本转布尔', args: ['boolean', 'true'] },
    { label: '转 null', args: ['null', 1] },
    { label: '数组转对象', args: ['object', [1, 2]] },
    { label: '对象转数组', args: ['array', { a: 1 }] },
    { label: 'null 转数组', args: ['array', null] },
    { label: 'null 转文本', args: ['string', null] },
    { label: '未知类别', args: ['unknown', 1] },
  ],
  jsonCollapsiblePaths: [
    { label: '混合嵌套', args: [{ a: { b: 1 }, c: [1] }] },
    { label: '根数组', args: [[1, [2]]] },
    { label: '标量', args: [1] },
  ],

  /* ---- shared/persist ---- */
  clampSize: [
    { label: '区间内', args: [100, 10, 200, 50] },
    { label: '字符串数字', args: ['100', 10, 200, 50] },
    { label: '超上限', args: [1000, 10, 200, 50] },
    { label: '负数', args: [-5, 10, 200, 50] },
    { label: '零', args: [0, 10, 200, 50] },
    { label: 'NaN', args: [NaN, 10, 200, 50] },
    { label: 'Infinity', args: [Infinity, 10, 200, 50] },
    { label: '非数字串', args: ['abc', 10, 200, 50] },
    { label: '小数四舍五入', args: [199.6, 10, 200, 50] },
    { label: 'null', args: [null, 10, 200, 50] },
    { label: 'undefined', args: [undefined, 10, 200, 50] },
    { label: '空串', args: ['', 10, 200, 50] },
  ],
  clampSidebarWidth: [
    { label: '区间内', args: [100] },
    { label: '字符串', args: ['300'] },
    { label: 'NaN', args: [NaN] },
    { label: '零', args: [0] },
    { label: '超上限', args: [9999] },
    { label: '负数', args: [-1] },
  ],
  clampBottomHeight: [
    { label: '区间内', args: [100] },
    { label: 'NaN', args: [NaN] },
    { label: '零', args: [0] },
    { label: '超上限', args: [9999] },
  ],
  readSize: [
    // 第三参带方法，structuredClone 克隆不了 → 一律用 make 现造（顺带保证每个样本一份新 store）
    { label: '合法值不夹取', make: () => ['k', 200, { getItem: (key) => (key === 'k' ? '300' : null) }] },
    { label: '坏值回退', make: () => ['bad', 200, { getItem: () => 'abc' }] },
    { label: '零回退', make: () => ['zero', 200, { getItem: () => '0' }] },
    { label: '负数回退', make: () => ['neg', 200, { getItem: () => '-5' }] },
    { label: '缺键回退', make: () => ['missing', 200, { getItem: () => null }] },
    { label: '无 store 时读 localStorage', args: ['k', 200, undefined] },
  ],
  writeSize: [
    { label: '写数字', args: ['k', 300], env: { store: {} } },
    { label: '写字符串', args: ['w', '280'], env: { store: {} } },
    { label: '写 0', args: ['n', 0], env: { store: {} } },
    { label: '覆盖旧值', args: ['k', 400], env: { store: { k: '300' } } },
  ],
  readFlag: [
    { label: '存 1', args: ['k', false], env: { store: { k: '1' } } },
    { label: '存 0', args: ['k', true], env: { store: { k: '0' } } },
    { label: '存其它', args: ['k', true], env: { store: { k: 'yes' } } },
    { label: '缺键 fallback=true', args: ['k', true], env: { store: {} } },
    { label: '缺键 fallback=false', args: ['k', false], env: { store: {} } },
    { label: '缺键 fallback=真值字符串', args: ['k', 'truthy'], env: { store: {} } },
  ],
  writeFlag: [
    { label: '写 true', args: ['k', true], env: { store: {} } },
    { label: '写 false', args: ['k', false], env: { store: {} } },
    { label: '覆盖旧值', args: ['k', true], env: { store: { k: '0' } } },
  ],

  /* ---- shared/constants ---- */
  framesForSeconds: [
    { label: '0', args: [0] },
    { label: '1', args: [1] },
    { label: '2.5', args: [2.5] },
    { label: '5', args: [5] },
    { label: '10', args: [10] },
    { label: '15', args: [15] },
    { label: '15.1', args: [15.1] },
    { label: '负秒', args: [-3] },
    { label: 'NaN', args: [NaN] },
    { label: 'Infinity', args: [Infinity] },
    { label: '字符串', args: ['5'] },
    { label: 'null', args: [null] },
    { label: 'undefined', args: [undefined] },
  ],
};

/* ------------------------------------------------------------------ */
/* 第二批样本：B1（graph + json-tree）与 B2（jobs + gallery）             */
/* ------------------------------------------------------------------ */

/**
 * 这批样本从 test/client/m4-b1-graph-json-tree.test.mjs 与 m4b2-{jobs,gallery}.test.mjs
 * 里「已经被验证过的固定输入」搬过来，只留有区分度的边界：
 * 空串 / 非法 JSON / -0 / NaN / undefined / 稀疏数组 / 未知状态 / NaN 坐标 / w=0 / 空目录 / 环状依赖。
 *
 * 三个刻意的设计：
 *   1) 追加而不是重写：用 EXTRA_SAMPLES 合并进 SAMPLE_TABLE，B0 的样本保持原样，
 *      避免同一符号在两处维护时互相覆盖。
 *   2) 时间样本带 clock: NOW：startOfTodayMs / galleryRangeBucket / galleryRangeFilter /
 *      groupGalleryByTime / stampText / jobDateTexts 内部直接读时钟，不钉住就会让基线
 *      随运行时刻漂移（跨零点还会假红）。
 *   3) 组件样本用 make 造 props：props 里带回调，structuredClone 克隆不了函数；
 *      回调统一用模块级 noop（编码后是 {name:'noop'}，两侧一致）。
 *      组件从「只比 typeof」升级成「比渲染树」，能抓到少一个子节点 / className 写错这类转录错误。
 */
const NOW = new Date(2026, 10, 21, 10, 0, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const noop = () => {};

/** graph 的 def 夹具（与 B1 测试同一份）。 */
const B1_DEF = {
  input: {
    required: {
      model: { kind: 'link', type: 'MODEL' },
      seed: { kind: 'int', type: 'INT', default: 0, min: 0, max: 10 },
      text: { kind: 'string', type: 'STRING', multiline: true },
    },
    optional: { denoise: { kind: 'float' } },
  },
  output: ['LATENT', 'MODEL'],
  outputName: ['LATENT', 'MODEL'],
  category: 'sampling',
};
const B1_NODE = { class_type: 'KSampler', inputs: { seed: 7, model: ['1', 0], text: 'hi' }, __ui: { x: 10, y: 20, w: 300, title: 'my node' } };

/** 一次性把「新增符号」与「已有符号的追加样本」合并进 SAMPLE_TABLE。 */
const EXTRA_SAMPLES = {
  /* ================== graph ================== */
  measure: [
    { label: '缺 __ui', args: [{ class_type: 'X', inputs: {} }, B1_DEF] },
    { label: '__ui.w=0（夹到 MIN_W）', args: [{ class_type: 'X', inputs: {}, __ui: { x: 0, y: 0, w: 0 } }, B1_DEF] },
    { label: 'NaN 坐标 + w 是字符串', args: [{ class_type: 'X', inputs: { text: 'hi' }, __ui: { x: NaN, y: 10, w: '300' } }, B1_DEF] },
  ],
  portPoint: [
    { label: 'out 越界槽位（无 def）', args: [B1_NODE, undefined, 'out', '5'] },
  ],
  linkPath: [
    { label: 'NaN 坐标', args: [{ x: NaN, y: 0 }, { x: 10, y: NaN }] },
  ],
  /**
   * normalize（client.js 1045-1134）：两种格式（API / UI）与五种非法输入。
   * 旧实现在非法格式时抛错，采集器记 throws 的 message —— 文案也必须逐字一致
   *（面板把这句话直接显示给用户）。
   */
  normalize: [
    { label: 'API 格式（有 defs）', args: [
      { 1: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, 2: { class_type: 'KSampler', inputs: { seed: '7', model: '1:0', denoise: '0.5', unknown: '1' } } },
      { KSampler: { input: { required: { seed: { kind: 'int' }, model: { kind: 'link', type: 'MODEL' } }, optional: { denoise: { kind: 'float' } } }, output: ['LATENT'] },
        LoadImage: { input: { required: { image: { kind: 'string' } } }, output: ['IMAGE'] } },
    ] },
    { label: 'API 格式（无 defs）', args: [{ 1: { class_type: 'KSampler', inputs: { seed: 7 } } }, {}] },
    { label: 'UI 格式（pos/size/widgets_values/mode）', args: [
      {
        nodes: [
          { id: 1, type: 'LoadImage', pos: [10, 20], size: [200], widgets_values: ['a.png'] },
          { id: 2, type: 'KSampler', mode: 0, pos: [300, 40], widgets_values: [7, 20, 'euler', 'fixed'], inputs: [{ name: 'model', link: 9 }, { name: 'positive', link: null }] },
          { id: 3, type: 'KSampler', mode: 4 },
          { id: 4, type: 'KSampler', mode: 2 },
        ],
        links: [[9, 1, 0]],
        extra: { ignored: true },
      },
      { KSampler: { input: { required: { seed: { kind: 'int' } } }, output: ['LATENT'] } },
    ] },
    { label: 'null（应抛错）', args: [null, B1_DEF] },
    { label: '字符串（应抛错）', args: ['x', B1_DEF] },
    { label: '空数组（应抛错）', args: [[], B1_DEF] },
    { label: '无关对象（应抛错）', args: [{ foo: 'bar' }, B1_DEF] },
  ],
  hitsInBox: [
    { label: '超大框（±1e6）', args: [
      { 1: { class_type: 'A', inputs: {} }, 2: { class_type: 'A', inputs: { x: ['1', 0] }, __ui: { x: 50, y: 60 } } },
      { A: B1_DEF },
      { x: -1e6, y: -1e6, w: 2e6, h: 2e6 },
    ] },
  ],
  /** canvasShortcutAllowed（client.js 4593-4596）：工作流模式一律放行，创作模式看焦点是否落在画布内。 */
  canvasShortcutAllowed: [
    { label: 'graph 模式', args: ['graph', null, null] },
    { label: 'creator 模式无焦点', args: ['creator', null, null] },
    { label: 'creator 模式焦点在画布内', make: () => {
      const target = { id: 'target' };
      return ['creator', target, { contains: (node) => node === target }];
    } },
    { label: 'creator 模式焦点在画布外', make: () => ['creator', { id: 'x' }, { contains: () => false }] },
    { label: 'canvas 缺 contains 方法', args: ['creator', { id: 'x' }, {}] },
    { label: 'mode 未定义（按 creator 处理）', make: () => {
      const target = { id: 'target' };
      return [undefined, target, { contains: (node) => node === target }];
    } },
  ],
  /** dependsOn（client.js 2114-2127）：间接依赖为真、反向为假、环不能把访问栈卡死。 */
  dependsOn: [
    { label: '间接依赖', args: [
      { 1: { class_type: 'A', inputs: {} }, 2: { class_type: 'B', inputs: { x: ['1', 0] } }, 3: { class_type: 'C', inputs: { y: ['2', 0] } } }, '3', '1',
    ] },
    { label: '反向不成立', args: [
      { 1: { class_type: 'A', inputs: {} }, 2: { class_type: 'B', inputs: { x: ['1', 0] } }, 3: { class_type: 'C', inputs: { y: ['2', 0] } } }, '1', '3',
    ] },
    { label: '环状依赖', args: [{ 1: { inputs: { a: ['2', 0] } }, 2: { inputs: { a: ['1', 0] } } }, '1', '2'] },
    { label: '指向不存在的节点', args: [{ 1: { inputs: {} } }, '1', '9'] },
  ],
  layout: [
    { label: '环状依赖', args: [{ 1: { inputs: { a: ['2', 0] } }, 2: { inputs: { a: ['1', 0] } } }] },
  ],

  /* ================== json-tree ================== */
  jsonKind: [
    { label: '-0', args: [-0] },
    { label: 'NaN', args: [NaN] },
  ],
  /**
   * parseJsonText（client.js 1177-1201）：空 / 纯空白 / 合法 / 语法错误 / 带换行 /
   * 超深（300 层）/ 大数组（5000 项）/ '[NaN]' / 尾逗号。错误文案里的行列位置也要一致。
   */
  parseJsonText: [
    { label: '超深 300 层', make: () => ['['.repeat(300) + ']'.repeat(300)] },
    { label: '大数组 5000 项', make: () => [JSON.stringify(Array.from({ length: 5000 }, (_, index) => index))] },
    { label: '[NaN]', args: ['[NaN]'] },
    { label: '尾逗号', args: ['{"a":1,}'] },
    { label: '数字 0', args: [0] },
  ],
  jsonWithChild: [
    { label: '稀疏数组按字符串下标写', make: () => [[1, , 3], '0', 9] },
    { label: '-0/NaN/undefined 混合数组', make: () => [[-0, NaN, undefined], '1', 0] },
  ],
  jsonWithoutChild: [
    { label: '稀疏数组删项', make: () => [[1, , 3], '1'] },
  ],
  jsonConvertKind: [
    { label: '文本转数字 "-0"', args: ['number', '-0'] },
    { label: '文本转数字 "abc"（落 0）', args: ['number', 'abc'] },
    { label: '数字 1 转布尔', args: ['boolean', 1] },
    { label: 'undefined 转文本', args: ['string', undefined] },
  ],
  isLinkRef: [
    { label: '[-0, 0]', args: [[-0, 0]] },
    { label: '["1", NaN]', args: [['1', NaN]] },
  ],
  jsonPathKey: [
    { label: '根 + 数字 0', args: ['', 0] },
  ],
  jsonCollapsiblePaths: [
    { label: '循环引用 + 显式 guard', make: () => {
      const cyclic = { a: 1 };
      cyclic.self = cyclic;
      return [cyclic, '', [], 0];
    } },
  ],
  /** jsonUniqueKey（client.js 1265-1271）：空 base 回落 key、连续占用递增。 */
  jsonUniqueKey: [
    { label: '空表', args: [{}, 'key'] },
    { label: '占用 key', args: [{ key: 1 }, 'key'] },
    { label: '占用 key/key2/key3', args: [{ key: 1, key2: 2, key3: 3 }, 'key'] },
    { label: '空 base 回落 key', args: [{}, ''] },
    { label: 'base=undefined', args: [{}, undefined] },
  ],
  /** emptyValueOf（client.js 1155-1165）：六种可切类别 + 未知类别。 */
  emptyValueOf: [
    { label: 'object', args: ['object'] },
    { label: 'array', args: ['array'] },
    { label: 'string', args: ['string'] },
    { label: 'number', args: ['number'] },
    { label: 'boolean', args: ['boolean'] },
    { label: 'null', args: ['null'] },
    { label: 'weird', args: ['weird'] },
    { label: 'undefined', args: [undefined] },
  ],

  /* ================== jobs ================== */
  /** 任务分组与标签（client.js 2855-2906）：空名 / recipe 前缀 / 配方 id 三路兜底。 */
  jobIsRecipe: [
    { label: 'canvas 名', args: [{ workflowName: 'canvas-x' }] },
    { label: 'recipe 前缀', args: [{ workflowName: 'recipe:qwen-turbo' }] },
    { label: '空名', args: [{ workflowName: '' }] },
    { label: 'null job', args: [null] },
    { label: '名带前导空格', args: [{ workflowName: ' Recipe:x' }] },
  ],
  jobGroupOf: [
    { label: 'recipe 前缀', args: [{ workflowName: 'recipe:qwen-turbo' }] },
    { label: 'canvas 名', args: [{ workflowName: 'canvas-x' }] },
    { label: '空名', args: [{ workflowName: '' }] },
    { label: '无 workflowName', args: [{}] },
    { label: 'undefined', args: [undefined] },
  ],
  jobLabel: [
    { label: 'recipe 前缀', args: [{ workflowName: 'recipe:qwen-turbo' }] },
    { label: 'recipe 后为空', args: [{ workflowName: 'recipe:   ' }] },
    { label: '只有 recipe 字样', args: [{ workflowName: 'recipe' }] },
    { label: '数字名', args: [{ workflowName: 42 }] },
    { label: 'null', args: [null] },
  ],
  jobRecipeId: [
    { label: '显式 recipe 字段优先', args: [{ workflowName: 'recipe:a', recipe: 'direct-id' }] },
    { label: 'params.recipe 兜底', args: [{ workflowName: 'recipe:a', params: { recipe: 'from-params' } }] },
    { label: 'params.recipe 是空白', args: [{ workflowName: 'recipe:a', params: { recipe: '   ' } }] },
    { label: 'params 是数组', args: [{ workflowName: 'recipe:a', params: [] }] },
    { label: '无 recipe 线索', args: [{ workflowName: 'canvas' }] },
  ],
  /** jobKeyFacts（2888-2906）：从节点摘要摘 seed/steps/cfg/尺寸/帧数，最多 6 段。 */
  jobKeyFacts: [
    { label: '一条摘要含六类', args: [{ nodes: [{ summary: 'seed: 7 steps: 20 cfg: 7.5 尺寸 832×1216 frames: 124 → 前缀A' }] }] },
    { label: '三条摘要 + null 元素', args: [{ nodes: [{ summary: 'seed: 1' }, null, { summary: 'seed: 2 steps: 3' }] }] },
    { label: 'nodes 不是数组', args: [{ nodes: 'not-an-array' }] },
    { label: '空摘要', args: [{ nodes: [{ summary: '' }, {}] }] },
    { label: 'null job', args: [null] },
  ],
  groupJobs: [
    { label: '两桶保序含脏元素', args: [[
      { workflowName: 'recipe:a', promptId: 'p1' }, null, { workflowName: 'canvas', promptId: 'p2' },
      'junk', { workflowName: 'recipe:b', promptId: 'p3' },
    ]] },
    { label: 'null 列表', args: [null] },
    { label: '非数组', args: ['not-array'] },
    { label: '空数组', args: [[]] },
  ],
  /** filterJobs / jobsPage（2954-2976）：空查询全量、promptId 前缀、日期串、分页边界。 */
  filterJobs: [
    { label: '空查询全量', args: [[
      { promptId: 'abcdef123456', workflowName: 'recipe:qwen-turbo', at: '2026-11-20T02:03:04.000Z' },
      { promptId: 'zzz', workflowName: 'canvas-shot', at: '2026-11-19T22:33:44.000Z' },
      null,
    ], ''] },
    { label: 'promptId 前缀', args: [[{ promptId: 'abcdef123456' }, { promptId: 'zzz' }], 'abc'] },
    { label: '日期串', args: [[{ at: '2026-11-20T02:03:04.000Z' }, { at: '2026-11-19T22:33:44.000Z' }], '2026-11-20'] },
    { label: '未知查询', args: [[{ promptId: 'x' }], 'nope'] },
    { label: 'null 列表', args: [null, 'x'] },
    { label: '非字符串查询（42）', args: [[{ promptId: 'x42' }], 42] },
  ],
  jobsPage: [
    { label: 'shown=0', args: [[{ promptId: 'a' }, { promptId: 'b' }], 0] },
    { label: 'shown=1', args: [[{ promptId: 'a' }, { promptId: 'b' }], 1] },
    { label: 'shown 超总数', args: [[{ promptId: 'a' }], 99] },
    { label: 'shown=-1', args: [[{ promptId: 'a' }], -1] },
    { label: 'shown=NaN', args: [[{ promptId: 'a' }], NaN] },
    { label: 'shown="2"（字符串）', args: [[{ promptId: 'a' }, { promptId: 'b' }], '2'] },
  ],
  /** jobStatusText / statusBadge（2977-2990 / 3138-3160）：五态 + 已失效 + 未知一律有可读文案。 */
  jobStatusText: [
    { label: '空串', args: [''] },
    { label: 'unknown', args: ['unknown'] },
    { label: 'success', args: ['success'] },
    { label: 'Done（大小写混合）', args: ['Done'] },
    { label: 'error', args: ['error'] },
    { label: 'lost', args: ['lost'] },
    { label: 'weird', args: ['weird'] },
    { label: 'null', args: [null] },
    { label: '数字 7', args: [7] },
  ],
  statusBadge: [
    { label: '空串', args: [''] },
    { label: 'queued', args: ['queued'] },
    { label: 'running', args: ['running'] },
    { label: 'cancelled', args: ['cancelled'] },
    { label: 'canceled（少一个 l）', args: ['canceled'] },
    { label: 'external', args: ['external'] },
    { label: 'undefined', args: [undefined] },
  ],
  /** relativeTime（2921-2939）：注入 nowMs（不注入就走时钟，这里只用注入那条）。 */
  relativeTime: [
    { label: '3 分钟前', args: ['2026-11-21T02:00:00.000Z', NOW] },
    { label: '超过一天', args: ['2026-11-20T23:00:00.000Z', NOW] },
    { label: '跨月', args: ['2026-10-01T00:00:00.000Z', NOW] },
    { label: '2024 年', args: ['2024-01-02T03:04:05.000Z', NOW] },
    { label: '坏时间串', args: ['not-a-date', NOW] },
    { label: 'null 时间', args: [null, NOW] },
    { label: 'nowMs=NaN（走时钟）', args: ['2026-11-21T02:00:00.000Z', NaN], clock: NOW },
  ],
  jobDateTexts: [
    { label: '当天', args: [{ at: '2026-11-21T02:00:00.000Z' }], clock: NOW },
    { label: '前一天', args: [{ at: '2026-11-20T23:00:00.000Z' }], clock: NOW },
    { label: '坏时间串', args: [{ at: 'not-a-date' }], clock: NOW },
    { label: 'null', args: [null], clock: NOW },
  ],
  stampText: [
    { label: '当天', args: ['2026-11-21T02:00:00.000Z'], clock: NOW },
    { label: '去年', args: ['2024-01-02T03:04:05.000Z'], clock: NOW },
    { label: '空串', args: [''], clock: NOW },
    { label: 'null', args: [null], clock: NOW },
  ],
  /** formatDuration（3124-3137）：<1 秒 / 秒 / 分 / 小时四档与坏值。 */
  formatDuration: [
    { label: 'null', args: [null] },
    { label: '0.4（不足 1 秒）', args: [0.4] },
    { label: '1', args: [1] },
    { label: '59.6（进位到 1 分）', args: [59.6] },
    { label: '75', args: [75] },
    { label: '3900（1 小时 5 分）', args: [3900] },
    { label: '负数', args: [-1] },
    { label: 'Infinity', args: [Infinity] },
    { label: '字符串 "61"', args: ['61'] },
  ],
  /** jobFiles / jobThumbUrl / jobThumbKind（2991-3014）：旧侧导出但 B1/B2 测试没覆盖，按实现行号补。 */
  jobFiles: [
    { label: '正常两条', args: [{ files: ['a.png', 'b.mp4'] }] },
    { label: '空数组', args: [{ files: [] }] },
    { label: '脏元素被过滤', args: [{ files: ['a.png', '', '   ', 42, null, 'b.mp4'] }] },
    { label: 'files 不是数组', args: [{ files: 'a.png' }] },
    { label: 'null job', args: [null] },
  ],
  jobThumbUrl: [
    { label: '/api 地址直通', args: [{ files: ['/api/comfy-studio/output?id=abc'] }] },
    { label: 'http 地址直通', args: [{ files: ['https://x.test/a.png'] }] },
    { label: '绝对路径按 stem 拼', args: [{ files: ['C:/tmp/abc_123.png'] }] },
    { label: 'stem 含非法字符（不给地址）', args: [{ files: ['C:/tmp/a b.png'] }] },
    { label: '空 files', args: [{ files: [] }] },
  ],
  jobThumbKind: [
    { label: 'mp4', args: [{ files: ['a.mp4'] }] },
    { label: 'webm', args: [{ files: ['a.webm'] }] },
    { label: 'png', args: [{ files: ['a.png'] }] },
    { label: '空 files', args: [{ files: [] }] },
  ],
  /** runSourceLabel / runSummaryLine（3161-3187）：三态 + 缺字段 + 未知值。 */
  runSourceLabel: [
    { label: 'recipe', args: [{ source: 'recipe', recipe: 'qwen-turbo' }] },
    { label: 'recipe 缺配方名', args: [{ source: 'recipe' }] },
    { label: 'canvas', args: [{ source: 'canvas' }] },
    { label: 'external', args: [{ source: 'external' }] },
    { label: 'weird', args: [{ source: 'weird' }] },
    { label: '空对象', args: [{}] },
  ],
  runSummaryLine: [
    { label: 'canvas 完整', args: [{ source: 'canvas', nodeCount: 12.7, status: 'done', durationSec: 75 }] },
    { label: 'recipe 错误态', args: [{ source: 'recipe', recipe: 'r', nodeCount: 0, status: 'error', durationSec: null }] },
    { label: 'nodeCount 是字符串', args: [{ source: 'canvas', nodeCount: '3', status: 'running' }] },
    { label: 'null', args: [null] },
  ],
  groupRuns: [
    { label: '三桶保序含脏元素', args: [[{ source: 'recipe' }, null, { source: 'canvas' }, { source: 'external' }, { source: '' }, 'x']] },
    { label: 'null 列表', args: [null] },
    { label: '空数组', args: [[]] },
  ],
  /** outputUrl / outputKind / flattenOutputs（3200-3228 / 3335-3370）。 */
  outputUrl: [
    { label: '含空格文件名', args: ['a b.png', 'sub dir', 'output'] },
    { label: 'null 文件名', args: [null, undefined, ''] },
    { label: '空文件名 + temp 类型', args: ['x', '', 'temp'] },
  ],
  outputKind: [
    { label: 'png/output', args: ['a.png', ''] },
    { label: 'mp4/output', args: ['a.mp4', 'output'] },
    { label: 'txt 但 type=video', args: ['a.txt', 'video'] },
    { label: 'mp3/output', args: ['a.mp3', 'output'] },
    { label: 'mp4/temp', args: ['a.mp4', 'temp'] },
    { label: '大写扩展名', args: ['A.MP4', ''] },
    { label: '空文件名', args: ['', ''] },
  ],
  flattenOutputs: [
    { label: '指定顺序取三项', args: [{
      1: { images: [{ filename: ' a.png ', subfolder: 's', type: 'output' }, { filename: '' }] },
      2: { videos: [{ filename: 'b.mp4' }], audio: [{ filename: 'c.mp3', type: 'temp' }] },
      3: { files: 'nope' },
      4: null,
    }, ['1', '2', '9']] },
    { label: 'executed 是对象', args: [{ 1: { images: [{ filename: 'a.png' }] } }, { 5: true }] },
    { label: 'null', args: [null, null] },
    { label: '空数组', args: [[], []] },
  ],
  /** paramValue（3371-3383）：null / 空串 / 数组 / 对象 / 标量。 */
  paramValue: [
    { label: 'null', args: [null] },
    { label: '空串', args: [''] },
    { label: '空数组', args: [[]] },
    { label: '对象', args: [{ a: 1 }] },
    { label: '标量 true', args: [true] },
    { label: 'NaN', args: [NaN] },
  ],
  filterRuns: [
    { label: '空查询', args: [[{ promptId: 'abc123', source: 'recipe', at: '2026-11-20T02:03:04.000Z' }], ''] },
    { label: '按来源标签搜', args: [[{ promptId: 'zzz', source: 'canvas' }], '画布'] },
    { label: '按日期搜', args: [[{ at: '2026-11-20T02:03:04.000Z' }], '2026-11-20'] },
    { label: 'null 列表', args: [null, 'x'] },
  ],
  /** legacyToRun（3399-3435）：旧记录 → 运行记录。 */
  legacyToRun: [
    { label: '完整成功记录', args: [{ promptId: 'p', status: 'success', workflowName: 'recipe:x', at: '2026-11-20T02:03:04.000Z', files: ['a.png'] }] },
    { label: '状态大写 DONE + nodeCount 字符串', args: [{ promptId: 'q', status: 'DONE', workflowName: 'canvas', nodeCount: '7' }] },
    { label: '未知状态', args: [{ promptId: 'r', status: 'weird', at: '2026-01-01T00:00:00.000Z' }] },
    { label: '只有 status', args: [{ status: 'pending' }] },
    { label: 'null', args: [null] },
  ],
  /** queuePromptInfo / queueInfoBits / queueTextBrief / queueProgressText（3028-3114）。 */
  queuePromptInfo: [
    { label: '三节点图（sampler + save）', args: [{
      1: { class_type: 'SaveImage', inputs: {} },
      2: { class_type: 'KSampler', inputs: { prompt: ' a\n b ', steps: 20, seed: 7, sampler_name: 'euler', width: 832, height: 1216 } },
      3: { class_type: 'SaveVideo', inputs: { fps: 24, length: 124 } },
    }] },
    { label: 'null', args: [null] },
    { label: '空数组', args: [[]] },
    { label: '脏节点', args: [{ 1: null, 2: { class_type: 'X', inputs: [] } }] },
  ],
  queueInfoBits: [
    { label: '视频完整信息', args: [{ kind: 'video', nodeCount: 3, size: '1×2', frames: 24, fps: 24, steps: 20, sampler: 'euler' }] },
    { label: 'NaN/Infinity 混入', args: [{ kind: 'image', nodeCount: 0, size: '', frames: NaN, fps: Infinity, steps: 0, sampler: '' }] },
    { label: 'null', args: [null] },
    { label: '空对象', args: [{}] },
  ],
  queueProgressText: [
    { label: '视频完整信息', args: [{ kind: 'video', nodeCount: 3, size: '1×2', frames: 24, fps: 24, steps: 20, sampler: 'euler' }] },
    { label: 'NaN/Infinity 混入', args: [{ kind: 'image', nodeCount: 0, frames: NaN, fps: Infinity }] },
    { label: 'null', args: [null] },
  ],
  queueTextBrief: [
    { label: '压空白 + 截断 60', args: [{ text: '  a   b  ' }, 60] },
    { label: '截断 3', args: [{ text: 'abcdef' }, 3] },
    { label: 'max=0', args: [{ text: '' }, 0] },
    { label: 'max=-1', args: [{ text: 'x' }, -1] },
    { label: 'max 非数字', args: [{ text: 'x' }, 'y'] },
    { label: '缺 text', args: [{}, 10] },
    { label: 'null info', args: [null, 10] },
    { label: 'max=2.9', args: [{ text: 'x' }, 2.9] },
  ],
  /** 媒体槽位（3232-3334）：kind 识别、文件名合法性、own/连线三跳解析。 */
  slotMediaKind: [
    { label: 'IMAGE', args: ['IMAGE'] },
    { label: 'VIDEO', args: ['VIDEO'] },
    { label: '数组 [IMAGE,MASK]', args: [['IMAGE', 'MASK']] },
    { label: '逗号串 IMAGE,MASK', args: ['IMAGE,MASK'] },
    { label: '空串', args: [''] },
    { label: 'null', args: [null] },
    { label: '数字 42', args: [42] },
  ],
  mediaNameItem: [
    { label: 'png 无期望类型', args: ['a.png', undefined] },
    { label: 'mp4 期望 video', args: ['a.mp4', 'video'] },
    { label: 'mp4 期望 image（不匹配）', args: ['a.mp4', 'image'] },
    { label: '带引号与空格的文件名', args: ['  "a b.jpg"  '] },
    { label: '子目录路径', args: ['sub/a.png', undefined] },
    { label: 'txt（非媒体）', args: ['a.txt'] },
    { label: '空串', args: [''] },
    { label: '超长 stem（513 字符）', make: () => ['x'.repeat(513) + '.png'] },
    { label: '大写扩展名', args: ['a.PNG'] },
  ],
  ownMediaItem: [
    { label: 'loader 节点（出图）', args: [{ class_type: 'LoadImage', inputs: { image: 'sub/a.png' } }, { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE'] }, undefined] },
    { label: '消费节点（无输出槽）', args: [{ class_type: 'ImageScale', inputs: { image: 'b.png' } }, { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE'] }, undefined] },
    { label: '无 def 的节点', args: [{ inputs: { image: 'c.png' } }, undefined, undefined] },
    { label: 'null', args: [null, null, null] },
  ],
  slotMediaOf: [
    { label: '连线回溯到 LoadImage 产物', make: () => {
      const env = {
        workflow: {
          1: { class_type: 'LoadImage', inputs: { image: 'in/a.png' } },
          2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
        },
        nodes: { LoadImage: { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE', 'MASK'] },
          SaveImage: { input: { required: { images: { kind: 'link', type: 'IMAGE' } } }, output: [] } },
        outputs: new Map([['1', [{ kind: 'image', url: '/x' }]]]),
      };
      return [env, '2', 'images', undefined];
    } },
    { label: '自引用槽位（不递归死）', make: () => {
      const env = { workflow: { 4: { class_type: 'SaveImage', inputs: { images: ['4', 0] } } }, nodes: { SaveImage: { input: { required: {} }, output: [] } } };
      return [env, '4', 'images', undefined];
    } },
    { label: '期望类型不匹配', make: () => {
      const env = {
        workflow: { 1: { class_type: 'LoadImage', inputs: { image: 'in/a.png' } } },
        nodes: { LoadImage: { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE'] } },
      };
      return [env, '1', 'image', 'video'];
    } },
    { label: 'null env', args: [null, '1', 'image', undefined] },
    { label: '空 workflow', args: [{ workflow: {}, nodes: {} }, '1', 'image', undefined] },
  ],
  /** jobRecordNodes（4571-4592）：组件式返回节点数组。 */
  jobRecordNodes: [
    { label: '无 files', args: [{ promptId: 'p1', at: '2026-11-20T02:03:04.000Z', files: [], workflowName: 'recipe:x', kind: 'recipe', nodeCount: 2 }] },
    { label: '单图', args: [{ promptId: 'p2', at: '2026-11-20T02:03:04.000Z', files: ['a.png'], workflowName: 'canvas' }] },
    { label: '视频', args: [{ promptId: 'p3', at: '2026-11-20T02:03:04.000Z', files: ['b.mp4'], nodeCount: '3' }] },
    { label: '已是 /api 地址 + 坏日期', args: [{ promptId: 'p4', at: 'bad-date', files: ['/api/comfy-studio/output?id=x'] }] },
    { label: 'null', args: [null] },
    { label: '字符串', args: ['junk'] },
  ],
  /** runDetailSections（3436-3597）：三态外壳 / 参数表 / 折叠 / 输出网格 / 错误块。 */
  runDetailSections: [
    { label: 'null', make: () => [null, detailView()] },
    { label: '加载中', make: () => [{ phase: 'loading' }, detailView()] },
    { label: '错误态', make: () => [{ phase: 'error', error: '读取失败' }, detailView()] },
    { label: '完整记录', make: () => [{ phase: 'ready', record: detailRecord() }, detailView()] },
    { label: '记录缺 params/nodes', make: () => [
      { phase: 'ready', record: { promptId: 'p', params: null, nodes: [], outputs: {}, executed: [] } },
      { busy: true },
    ] },
    { label: '直接给裸记录（无 phase）', make: () => [detailRecord(), detailView()] },
  ],

  /* ================== gallery ================== */
  galleryHaystack: [
    { label: '四个直系字段', args: [{ taskId: 'T1', file: 'a.png', kind: 'image', name: 'N' }] },
    { label: 'meta 四字段', args: [{ meta: { recipe: 'R', name: 'N2', label: 'L', kind: 'video' } }] },
    { label: 'meta.params 深度展平', args: [{ meta: { params: { a: 'X', b: ['Y', { c: 'Z' }] } } }] },
    { label: 'meta.params 超过深度 4 的字段被剪掉', args: [{ meta: { params: { l1: { l2: { l3: { l4: { l5: 'DEEP' } } } } } } }] },
    { label: 'meta 是字符串', args: [{ meta: 'not-object' }] },
    { label: 'null', args: [null] },
  ],
  filterGalleryItems: [
    { label: '空查询 + all', args: [[
      { taskId: 'A1', kind: 'image', meta: { recipe: 'Qwen Turbo', params: { prompt: '一只猫 Cat' } } },
      { taskId: 'B2', kind: 'video', file: 'clip.mp4', meta: null },
      null,
    ], '', 'all'] },
    { label: '大小写不敏感 + kind=image', args: [[
      { taskId: 'A1', kind: 'image', meta: { recipe: 'Qwen Turbo' } },
      { taskId: 'B2', kind: 'video' },
    ], 'QWEN', 'image'] },
    { label: '深层 params 命中', args: [[{ taskId: 'C3', kind: 'image', meta: { params: { nested: { deep: 'DEEPWORD' } } } }], 'deepword', 'all'] },
    { label: '未知 kind 过滤', args: [[{ taskId: 'A', kind: 'image' }], '', 'weird'] },
    { label: 'null 列表', args: [null, 'x', 'image'] },
    { label: '非数组列表', args: ['not-array', '', 'all'] },
  ],
  /** galleryMs / gallerySizeOf（2752-2762）：坏时间给 0、非正尺寸给 0。 */
  galleryMs: [
    { label: '空对象', args: [{}] },
    { label: '空 mtime', args: [{ mtime: '' }] },
    { label: '坏 mtime', args: [{ mtime: 'bad' }] },
    { label: '合法 ISO', args: [{ mtime: '2026-11-20T02:03:04.000Z' }] },
    { label: '数字 mtime', args: [{ mtime: 123 }] },
    { label: 'null', args: [null] },
  ],
  gallerySizeOf: [
    { label: 'size=0', args: [{ size: 0 }] },
    { label: 'size=-5', args: [{ size: -5 }] },
    { label: 'size="1.5"', args: [{ size: '1.5' }] },
    { label: 'size="x"', args: [{ size: 'x' }] },
    { label: 'size=Infinity', args: [{ size: Infinity }] },
    { label: 'null', args: [null] },
  ],
  /** sortGalleryItems（2763-2772）：四向排序 + 同时间戳保持输入顺序。 */
  sortGalleryItems: [
    { label: 'new 稳定排序', args: [[
      { taskId: 'a', mtime: '2026-11-21T09:00:00.000Z', size: 10 },
      { taskId: 'b', mtime: '2026-11-21T08:00:00.000Z', size: 30 },
      { taskId: 'c', mtime: '2026-11-21T09:00:00.000Z', size: 20 },
      { taskId: 'd', mtime: '2026-11-21T09:59:00.000Z', size: 10 },
      { taskId: 'e', mtime: 'bad', size: 20 },
    ], 'new'] },
    { label: 'old', args: [[{ taskId: 'a', mtime: '2026-11-21T09:00:00.000Z' }, { taskId: 'b', mtime: '2026-11-20T09:00:00.000Z' }], 'old'] },
    { label: 'sizeDesc', args: [[{ taskId: 'a', size: 10 }, { taskId: 'b', size: 30 }], 'sizeDesc'] },
    { label: 'sizeAsc', args: [[{ taskId: 'a', size: 10 }, { taskId: 'b', size: 30 }], 'sizeAsc'] },
    { label: '未知排序键', args: [[{ taskId: 'a', size: 1 }], 'weird'] },
    { label: 'null 列表', args: [null, 'new'] },
  ],
  /** 时间范围（2773-2822）：today/7d/30d 桶与筛选，全部钉住时钟。 */
  galleryRangeFilter: [
    { label: 'range=all', args: [rangeItems(), 'all'], clock: NOW },
    { label: 'range=today', args: [rangeItems(), 'today'], clock: NOW },
    { label: 'range=7d', args: [rangeItems(), '7d'], clock: NOW },
    { label: 'range=30d', args: [rangeItems(), '30d'], clock: NOW },
    { label: 'range=weird', args: [rangeItems(), 'weird'], clock: NOW },
    { label: 'null 列表', args: [null, 'today'], clock: NOW },
  ],
  startOfTodayMs: [
    { label: '固定时钟', args: [], clock: NOW },
  ],
  galleryRangeBucket: [
    { label: '1 小时前', args: [NOW - 3600 * 1000], clock: NOW },
    { label: '6 天前', args: [NOW - 6 * 86400000], clock: NOW },
    { label: '7 天前（边界）', args: [NOW - 7 * 86400000], clock: NOW },
    { label: '29 天前', args: [NOW - 29 * 86400000], clock: NOW },
    { label: '30 天前（边界）', args: [NOW - 30 * 86400000], clock: NOW },
    { label: '0', args: [0], clock: NOW },
    { label: '-1', args: [-1], clock: NOW },
    { label: 'NaN', args: [NaN], clock: NOW },
  ],
  rangeInRange: [
    { label: 'today/all', args: ['today', 'all'] },
    { label: 'today/today', args: ['today', 'today'] },
    { label: '7d/today', args: ['7d', 'today'] },
    { label: 'older/30d', args: ['older', '30d'] },
    { label: 'weird/7d', args: ['weird', '7d'] },
  ],
  gallerySourceFilter: [
    { label: 'all', args: [sourceItems(), 'all'] },
    { label: 'recipe（meta.recipe 非空）', args: [sourceItems(), 'recipe'] },
    { label: 'canvas', args: [sourceItems(), 'canvas'] },
    { label: 'nometa', args: [sourceItems(), 'nometa'] },
    { label: 'weird', args: [sourceItems(), 'weird'] },
    { label: 'null 列表', args: [null, 'all'] },
  ],
  groupGalleryByTime: [
    { label: '四个时间桶', args: [rangeItems()], clock: NOW },
    { label: 'null 列表', args: [null], clock: NOW },
  ],
  /** formatBytes（2841-2851）：四档单位与坏值。 */
  formatBytes: [
    { label: 'null', args: [null] },
    { label: '0', args: [0] },
    { label: '-1', args: [-1] },
    { label: '1023', args: [1023] },
    { label: '1536', args: [1536] },
    { label: '1048576', args: [1048576] },
    { label: '1073741824', args: [1073741824] },
    { label: 'NaN', args: [NaN] },
    { label: 'Infinity', args: [Infinity] },
    { label: '字符串 "2048"', args: ['2048'] },
  ],

  /* ================== 组件（渲染树对照） ================== */
  Widget: [
    { label: 'int', make: () => [{ row: { name: 'seed', spec: { kind: 'int', default: 0, min: 0, max: 10 } }, value: 7, onChange: noop }] },
    { label: 'link 连线', make: () => [{ row: { name: 'model', spec: { kind: 'link', type: 'MODEL' } }, value: ['1', 0], onChange: noop }] },
    { label: 'combo', make: () => [{ row: { name: 'opt', spec: { kind: 'combo', options: ['a', 'b'] } }, value: 'b', onChange: noop }] },
    { label: 'boolean', make: () => [{ row: { name: 'flag', spec: { kind: 'boolean' } }, value: true, onChange: noop }] },
    { label: 'multiline string', make: () => [{ row: { name: 'txt', spec: { kind: 'string', multiline: true } }, value: 'x', onChange: noop }] },
    { label: 'object 结构化', make: () => [{ row: { name: 'json', spec: { kind: 'object' } }, value: { a: 1 }, onChange: noop }] },
    { label: 'jsonText', make: () => [{ row: { name: 'rd', spec: { kind: 'string', jsonText: 'object' } }, value: '{"a":1}', onChange: noop }] },
    { label: 'literal', make: () => [{ row: { name: 'lit', spec: { kind: 'literal' } }, value: 5, onChange: noop }] },
  ],
  MediaChip: [
    { label: '图片', make: () => [{ item: { kind: 'image', url: '/x.png', filename: 'x.png' }, onPreview: noop }] },
    { label: '视频', make: () => [{ item: { kind: 'video', url: '/x.mp4', filename: 'x.mp4' }, onPreview: noop }] },
    { label: '无产物（返回 null）', make: () => [{ item: null, onPreview: noop }] },
  ],
  NodeCard: [
    { label: '有 def + 选中', make: () => [nodeCardProps({ selected: true })] },
    { label: '无 def + 运行中 + 带产物', make: () => [nodeCardProps({ selected: false, running: true, progress: 42.5, outputs: [{ kind: 'image', url: '/o.png', filename: 'o.png' }] })] },
  ],
  GraphPreview: [
    { label: '两节点一链路', make: () => [{ workflow: { 1: { class_type: 'KSampler', inputs: { seed: 1 } }, 2: { class_type: 'KSampler', inputs: { model: ['1', 0] } } }, defs: { KSampler: B1_DEF }, height: 200 }] },
    { label: '空 workflow 空态', make: () => [{ workflow: null, defs: null, height: 100 }] },
  ],
  GraphBar: [
    { label: '图模式整条工具条', make: () => [graphBarProps('graph')] },
    { label: '非图模式返回 null', make: () => [{ mode: 'creator' }] },
  ],
  JsonTree: [
    { label: '嵌套对象', make: () => [{ value: { a: 1, b: [1, 2], c: { d: null } }, onChange: noop }] },
    { label: '数组根 + 紧凑 + maxNodes', make: () => [{ value: [1, 'two', false], rootKind: 'array', compact: true, maxNodes: 10, onChange: noop }] },
  ],
  JsonTextTree: [
    { label: '合法 JSON', make: () => [{ text: '{"a":1}', onChange: noop, mode: 'object' }] },
    { label: '纯文本（原文回退）', make: () => [{ text: 'plain', onChange: noop, mode: 'auto' }] },
    { label: '坏 JSON', make: () => [{ text: '{bad}', onChange: noop, mode: 'object' }] },
    { label: 'undefined + 数组种子', make: () => [{ text: undefined, onChange: noop, mode: 'array', seed: [] }] },
  ],
  GalleryCell: [
    { label: '图片未选中', make: () => [galleryCellProps({})] },
    { label: '视频 + 选择模式选中', make: () => [galleryCellProps({ kind: 'video', url: '/v.mp4', selectMode: true, checked: true })] },
    { label: 'recipe 来源 + 空 mtime', make: () => [galleryCellProps({ source: 'recipe', size: 0, mtime: '' })] },
  ],
  GalleryPanel: [
    { label: '有侧车元数据', make: () => [galleryPanelProps({ meta: { recipe: 'qwen-turbo', params: { a: 1 }, elapsed: 12.34 } })] },
    { label: '无侧车的画布产物', make: () => [galleryPanelProps({ meta: null, recovery: null })] },
    { label: '恢复成功', make: () => [galleryPanelProps({ meta: null, recovery: { ok: true, note: '找到了', workflow: { 1: {} }, recipe: 'r' } })] },
    { label: '恢复失败 + 恢复中', make: () => [galleryPanelProps({ meta: null, recovery: { ok: false, note: '没找到' }, recovering: true })] },
  ],
  Palette: [
    { label: '有分类的节点清单', make: () => [{
      nodes: {
        KSampler: { input: { required: {} }, output: ['LATENT'], category: 'sampling' },
        LoadImage: { input: { required: {} }, output: ['IMAGE'], category: 'image' },
      },
      onAdd: noop,
    }] },
  ],
  Inspector: [
    { label: '选中节点 + def', make: () => [{ node: B1_NODE, def: B1_DEF, id: '2', onValue: noop, onRename: noop, onDisconnect: noop, onRemove: noop, onDuplicate: noop }] },
    { label: '未选中（空态）', make: () => [{ node: null, def: null, id: null }] },
  ],
  NumberField: [
    { label: '整数带范围', make: () => [{ value: 7, min: 0, max: 10, step: 1, onChange: noop }] },
    { label: 'undefined 值', make: () => [{ value: undefined, onChange: noop }] },
  ],
  JsonKeyName: [
    { label: '普通键名', make: () => [{ name: 'key', onCommit: noop }] },
    { label: '禁用态', make: () => [{ name: 'key', onCommit: noop, disabled: true }] },
  ],
};

/* 组件 props 的构造器：写成函数，避免同一条 props 被多个样本共享时被就地改写。 */
function detailModel() {
  return {
    busy: false, expanded: false, onCopy: noop, onPreview: noop, onToggleNodes: noop, onRefresh: noop,
    onDelete: noop, onLoadCanvas: noop, onClose: noop,
  };
}
function detailView() { return detailModel(); }
function detailRecord() {
  return {
    promptId: 'abcdef1234567890', status: 'done', source: 'recipe', recipe: 'qwen-turbo',
    at: '2026-11-20T02:03:04.000Z', startedAt: '2026-11-20T02:03:04.000Z', finishedAt: '2026-11-20T02:04:19.000Z',
    durationSec: 75, nodeCount: 2, params: { prompt: 'hi', seed: 7 }, executed: ['1', '2'],
    nodes: [{ id: 1, classType: 'LoadImage', summary: 'image: a.png' }, { id: 2, classType: 'KSampler', summary: 'seed: 7' }],
    outputs: { 1: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] },
      2: { videos: [{ filename: 'b.mp4', subfolder: '', type: 'output' }] } },
    workflow: { 1: { class_type: 'LoadImage', inputs: {} } },
    error: { message: 'boom', nodeId: '2', nodeType: 'KSampler' },
  };
}
function nodeCardProps(overrides) {
  return Object.assign({
    id: '2', node: B1_NODE, def: B1_DEF, selected: false, running: false, progress: 0, outputs: [],
    onChange: noop, onSelect: noop, onDragStart: noop, onPortDown: noop, onValue: noop,
    onDisconnect: noop, onRename: noop, onResize: noop, onPreview: noop, mediaOf: null,
  }, overrides);
}
function graphBarProps(mode) {
  return {
    mode, busy: '', online: true, name: 'wf', onName: noop, onNew: noop, onLibrary: noop, onImport: noop,
    onExport: noop, onSave: noop, onValidate: noop, onArrange: noop, onInterrupt: noop, onRun: noop,
    fileRef: { current: null }, onFile: noop,
  };
}
function galleryCellProps(overrides) {
  const item = Object.assign({
    taskId: 't1', url: '/api/comfy-studio/view?filename=a.png', size: 2048,
    mtime: '2026-11-20T02:03:04.000Z', kind: 'image', source: 'canvas',
  }, overrides);
  return { item, selected: Boolean(overrides.selected), checked: Boolean(overrides.checked),
    selectMode: Boolean(overrides.selectMode), onOpen: noop, onDelete: noop, onCheck: noop };
}
function galleryPanelProps(overrides) {
  const pick = { kind: 'video', taskId: 'abcdef123456', url: '/u.mp4', mtime: '2026-11-20T02:03:04.000Z', source: 'recipe' };
  return Object.assign({ pick, meta: null, onReuse: noop, onDefaults: noop, onOpenViewer: noop, onRecover: noop }, overrides);
}
function rangeItems() {
  return [
    { taskId: 'today', mtime: iso(NOW - 60 * 60 * 1000) },
    { taskId: 'yesterday', mtime: iso(NOW - 20 * 60 * 60 * 1000) },
    { taskId: 'd6', mtime: iso(NOW - 6 * 86400000) },
    { taskId: 'd7', mtime: iso(NOW - 7 * 86400000) },
    { taskId: 'd29', mtime: iso(NOW - 29 * 86400000) },
    { taskId: 'd40', mtime: iso(NOW - 40 * 86400000) },
    { taskId: 'bad', mtime: 'bad' },
  ];
}
function sourceItems() {
  return [
    { taskId: 'a', source: 'canvas' },
    { taskId: 'b', source: 'recipe', meta: { recipe: 'r1' } },
    { taskId: 'c', meta: { recipe: '' } },
    { taskId: 'd' },
    { taskId: 'e', source: 'canvas', meta: { recipe: 'r2' } },
    null,
  ];
}

for (const [name, samples] of Object.entries(EXTRA_SAMPLES)) {
  SAMPLE_TABLE[name] = [...(SAMPLE_TABLE[name] ?? []), ...samples];
}
/* ------------------------------------------------------------------ */
/* 第三批样本：B3（recipes + creator）                                   */
/* ------------------------------------------------------------------ */

/**
 * 来源与上一批同规则：test/client/m4b3-recipes.test.mjs（21 条）与 m4b3-creator.test.mjs（16 条）
 * 里已验证过的固定输入直接搬过来，只保留有区分度的边界。
 *
 * 三处刻意的取舍：
 *   1) resolveSeed 只放「非负有限值」：它的另一条分支是 Math.random()，放进基线会让 SHA 每次不同
 *      （违反确定性）。随机分支的语义由 B3 自己的测试守住。
 *   2) durationHint / appendReference / normalizeFieldValue 的边界全搬：这三处是文案与上限，
 *      改一个比较符或一个字都会让用户看到不同的提示。
 *   3) 5 个组件（LoraField / ImagesField / LoraRefresh / CreatorField / CreatorControl）+ CreatorPane
 *      给渲染树样本：它们的 props 里 loraNames/error 这类接线最容易接错，只比 typeof 抓不到。
 */
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

/** 配方表单字段表（recipes/form.ts 的 recipeFormValues 第二参）。 */
const UI_FIELDS = [
  { key: 'prompt', type: 'text', default: 'a cat' },
  { key: 'steps', type: 'int', min: 4, default: 20 },
  { key: 'denoise', type: 'float', default: 0.6 },
  { key: 'seed', type: 'seed', default: -1 },
  { key: 'upscale', type: 'bool', default: true },
  { key: 'scheduler', type: 'select', options: ['linear', 'karras'], default: 'karras' },
  { key: 'extra', type: 'json', rootKind: 'object' },
  { key: 'loras', type: 'loras' },
  { key: 'images', type: 'images' },
];

/** 默认配方候选（pickDefaultRecipeId / fallbackRecipeFor 的夹具）。 */
const RECIPE_ITEMS = [
  { id: 'qwen-quality', kind: 'image' },
  { id: 'qwen-turbo', kind: 'image' },
  { id: 'h3-turbo480', kind: 'video' },
  { id: 'both', kind: 'video' },
];

function creatorPaneProps(mode) {
  return {
    mode, onNotify: noop, onGenerated: noop, prefill: null, defaultsReq: null,
    sidebarWidth: 220, onSidebarDrag: noop, onSidebarReset: noop,
  };
}
function creatorFieldProps(field, value, extra) {
  return Object.assign({ field, value, onChange: noop, onUpload: noop, loraNames: [], loraError: '', loraRefresh: noop, loraRefreshing: false }, extra);
}

const EXTRA_SAMPLES_B3 = {
  /* ================== recipes/form.ts ================== */
  /** normalizeFieldValue（client.js 2549-2575）：9 种字段 × 原始值的类型兜底。 */
  normalizeFieldValue: [
    { label: 'json/object ← 对象（原样返回）', args: [{ key: 'extra', type: 'json', rootKind: 'object' }, { a: 1 }] },
    { label: 'json/object ← undefined', args: [{ key: 'x', type: 'json', rootKind: 'object' }, undefined] },
    { label: 'json/array ← undefined', args: [{ key: 'x', type: 'json', rootKind: 'array' }, undefined] },
    { label: 'json 无 rootKind ← null', args: [{ key: 'x', type: 'json' }, null] },
    { label: 'int min=2 ← 0（应夹到下限）', args: [{ key: 'n', type: 'int', min: 2 }, 0] },
    { label: 'int ← " 7 "', args: [{ key: 'n', type: 'int' }, ' 7 '] },
    { label: 'int ← NaN', args: [{ key: 'n', type: 'int' }, NaN] },
    { label: 'int ← Infinity', args: [{ key: 'n', type: 'int' }, Infinity] },
    { label: 'float ← "5.5"', args: [{ key: 'f', type: 'float' }, '5.5'] },
    { label: 'float ← -0', args: [{ key: 'f', type: 'float' }, -0] },
    { label: 'seed min=0 ← -3', args: [{ key: 's', type: 'seed', min: 0 }, -3] },
    { label: 'bool ← "TRUE"', args: [{ key: 'b', type: 'bool' }, 'TRUE'] },
    { label: 'bool ← 1', args: [{ key: 'b', type: 'bool' }, 1] },
    { label: 'select ← 非法选项 z', args: [{ key: 'sel', type: 'select', options: ['a', 'b'] }, 'z'] },
    { label: 'select 空选项 ← b', args: [{ key: 'empty', type: 'select', options: [] }, 'b'] },
    { label: 'text ← 数字', args: [{ key: 'txt', type: 'text' }, 5.5] },
    { label: 'text ← 空数组', args: [{ key: 'txt', type: 'text' }, []] },
  ],
  /** recipeFormValues（2580-2594）：params / 字段 default / 类型兜底三层。 */
  recipeFormValues: [
    { label: '配方 undefined', args: [undefined, UI_FIELDS] },
    { label: 'params=null', args: [{ id: 'r1', params: null }, UI_FIELDS] },
    { label: '完整 params + loras/source_sha', args: [
      { id: 'r1', params: { prompt: 'dog', steps: '12', upsell: 1, extra: { x: 1 }, loras: [{ sha: SHA_A, scale: 0.5 }], source_sha: SHA_B } },
      UI_FIELDS,
    ] },
    { label: 'name 形式 lora + source_shas', args: [
      { id: 'r1', params: { loras: [{ name: 'dsh/x.safetensors', scale: 2 }], source_shas: [SHA_A, 'nope', SHA_B] } },
      UI_FIELDS,
    ] },
    { label: 'images 非法 + source_sha 非法', args: [{ id: 'r1', params: { images: 1, source_sha: 'x' } }, UI_FIELDS] },
  ],
  /** referenceUrl（2595-2602）：缩略图地址。 */
  referenceUrl: [
    { label: '64 hex', args: [SHA_A] },
    { label: '含空格', args: ['a b'] },
    { label: '空串', args: [''] },
    { label: 'undefined', args: [undefined] },
    { label: '数字 123', args: [123] },
  ],

  /* ================== recipes/model.ts ================== */
  /** loraNamesFromNodes（2334-2349）：原始 /object_info 与 compactTypeSpec 两种形状。 */
  loraNamesFromNodes: [
    { label: 'undefined', args: [undefined] },
    { label: 'null', args: [null] },
    { label: '空对象', args: [{}] },
    { label: 'LoraLoader 无 input', args: [{ LoraLoader: {} }] },
    { label: '原始 [options, meta]', args: [{ LoraLoader: { input: { required: { lora_name: [['a.safetensors', 'b.safetensors'], {}] } } } }] },
    { label: '嵌套数组 [options]', args: [{ LoraLoader: { input: { required: { lora_name: [['a', 'b'], {}] } } } }] },
    { label: 'compactTypeSpec {kind:combo}', args: [{ LoraLoader: { input: { required: { lora_name: { kind: 'combo', options: ['c', 'd'] } } } } }] },
    { label: '裸字符串', args: [{ LoraLoader: { input: { required: { lora_name: 'plain' } } } }] },
  ],
  /** loraRefable（2350-2356）：目录穿越 / 绝对路径 / UNC 一律拒。 */
  loraRefable: [
    { label: 'undefined', args: [undefined] },
    { label: 'null', args: [null] },
    { label: '空串', args: [''] },
    { label: '纯空白', args: ['  '] },
    { label: '合法 dsh/<sha>.safetensors', args: ['dsh/' + SHA_A + '.safetensors'] },
    { label: '反斜杠路径', args: ['dsh\\x.safetensors'] },
    { label: '目录穿越 ../etc/passwd', args: ['../etc/passwd'] },
    { label: '内部 ..', args: ['a/../b'] },
    { label: '绝对路径 /abs', args: ['/abs.safetensors'] },
    { label: 'UNC \\\\unc', args: ['\\unc'] },
    { label: 'Windows 盘符 C:/', args: ['C:/x.safetensors'] },
    { label: '子目录 cnface/', args: ['cnface/a.safetensors'] },
  ],
  /** loraRefOf（2363-2370）：64hex 取 sha、其余退回 name、scale 夹 0–1。 */
  loraRefOf: [
    { label: 'dsh/<sha> + 0.5', args: ['dsh/' + SHA_A + '.safetensors', 0.5] },
    { label: '反斜杠 + 大写 sha + "0.333"', args: ['dsh\\' + SHA_A.toUpperCase() + '.safetensors', '0.333'] },
    { label: '普通名 + scale=2（夹到 1）', args: ['cnface/a.safetensors', 2] },
    { label: '普通名 + scale=-1（夹到 0）', args: ['plain', -1] },
    { label: 'scale="x"', args: ['plain', 'x'] },
    { label: 'scale=undefined', args: ['plain', undefined] },
    { label: 'name=undefined + 0.8', args: [undefined, 0.8] },
  ],
  /** serializeLoras（2371-2385）：去重 + 首现顺序 + 过滤非法行。 */
  serializeLoras: [
    { label: 'undefined', args: [undefined] },
    { label: '空数组', args: [[]] },
    { label: '同名去重（保留后者 scale）', args: [[{ name: 'a', scale: 0.5 }, { name: 'a', scale: 0.9 }]] },
    { label: '非法行被过滤', args: [[{ name: '', scale: 1 }, null, 0, 'x']] },
    { label: 'sha 名与普通名混排', args: [[{ name: 'dsh/' + SHA_A + '.safetensors', scale: 1 }, { name: 'b', scale: 0.25 }]] },
  ],
  /** loraRowsFromParams（2386-2401）：sha 反推文件名、坏行跳过。 */
  loraRowsFromParams: [
    { label: 'undefined', args: [undefined] },
    { label: '空数组', args: [[]] },
    { label: '[{sha, scale}]', args: [[{ sha: SHA_A, scale: 0.5 }]] },
    { label: '[{name, scale:2}]', args: [[{ name: 'x', scale: 2 }]] },
    { label: '[null, 3, 空 sha/name]', args: [[null, 3, { sha: '', name: '' }]] },
    { label: '[{sha: SHA_B}] 无 scale', args: [[{ sha: SHA_B }]] },
  ],
  /** referenceShasFromParams（2402-2409）：单张 / 多张 / 非法值。 */
  referenceShasFromParams: [
    { label: 'undefined', args: [undefined] },
    { label: '空对象', args: [{}] },
    { label: '单张 source_sha', args: [{ source_sha: SHA_A }] },
    { label: '非法 source_sha', args: [{ source_sha: 'zz' }] },
    { label: '多张（含非法项）', args: [{ source_shas: [SHA_A, 'no', SHA_B] }] },
    { label: '空 source_shas', args: [{ source_shas: [] }] },
    { label: '单张 + 多张同时存在', args: [{ source_sha: SHA_A, source_shas: [SHA_B] }] },
  ],
  /** appendReference（2410-2423）：去重、上限（默认 8）、非法 sha 不入列。 */
  appendReference: [
    { label: '空列表追加', args: [[], SHA_A] },
    { label: '显式 max=1', args: [[], SHA_A, 1] },
    { label: '已存在（去重）', args: [[SHA_A], SHA_A] },
    { label: '已有 1 张 + max=1（拒绝）', args: [[SHA_A], SHA_B, 1] },
    { label: '已有 1 张 + max=2（接收）', args: [[SHA_A], SHA_B, 2] },
    { label: '列表里有非法 sha', args: [['bad'], SHA_B] },
    { label: '待加 sha 非法', args: [[], 'zz'] },
    { label: '列表 undefined', args: [undefined, SHA_A] },
    { label: 'sha undefined + max=0', args: [[SHA_A], undefined, 0] },
    { label: '7→8 张（默认上限内，第 8 张能进）', make: () => [
      Array.from({ length: 7 }, (_, index) => String(index).repeat(64).slice(0, 64)), 'e'.repeat(64),
    ] },
    { label: '8→9 张（默认上限外，第 9 张进不去）', make: () => [
      [...Array.from({ length: 7 }, (_, index) => String(index).repeat(64).slice(0, 64)), 'e'.repeat(64)], 'f'.repeat(64),
    ] },
  ],
  /** serializeReferences（2424-2436）：0 / 1 / 2+ 三种提交形状。 */
  serializeReferences: [
    { label: 'undefined', args: [undefined] },
    { label: '空数组', args: [[]] },
    { label: '全是非法 sha', args: [['bad']] },
    { label: '单张', args: [[SHA_A]] },
    { label: '两张', args: [[SHA_A, SHA_B]] },
    { label: '两张夹非法项', args: [[SHA_A, 'no', SHA_B]] },
  ],
  /** editModeAdjust（2437-2463）：32 吸附 / 512–2048 夹取 + 提示文案，且就地改 params。 */
  editModeAdjust: [
    { label: '仅一张参考图', args: [{ source_shas: [SHA_A] }] },
    { label: '两张 + karras + 越界尺寸 1000×3072', args: [{ source_shas: [SHA_A, SHA_B], scheduler: 'karras', width: 1000, height: 3072 }] },
    { label: '两张 + 33×500（吸附与下限）', args: [{ source_shas: [SHA_A, SHA_B], width: 33, height: 500 }] },
    { label: '两张 + 非数字尺寸', args: [{ source_shas: [SHA_A, SHA_B], width: 'abc', height: null }] },
    { label: '两张 + linear + 1024 正则尺寸', args: [{ source_shas: [SHA_A, SHA_B], scheduler: 'linear', width: 1024, height: 1024 }] },
    { label: '空 params', args: [{}] },
  ],
  /** resolveSeed（2464-2469）：只放确定性输入（非负有限值原样截断）。随机分支不进基线。 */
  resolveSeed: [
    { label: '0', args: [0] },
    { label: '7', args: [7] },
    { label: '"12"', args: ['12'] },
    { label: '" 9 "', args: [' 9 '] },
    { label: '3.9（截断）', args: [3.9] },
    { label: '"0"', args: ['0'] },
    { label: '1e9', args: [1e9] },
  ],
  /** generateStatusText（3695-3707）：排队 / 运行 / 都没动 三种文案。 */
  generateStatusText: [
    { label: '0 秒 + 无快照', args: [0, undefined] },
    { label: '5 秒 + 都空', args: [5, { running: [], pending: [] }] },
    { label: '5 秒 + 运行中', args: [5, { running: [1], pending: [] }] },
    { label: '5 秒 + 排队中', args: [5, { running: [], pending: [1, 2] }] },
    { label: '0 秒 + 排队中', args: [0, { running: [], pending: [1] }] },
    { label: '耗时非数字 + 空快照', args: ['abc', {}] },
    { label: '负数耗时 + 运行中', args: [-3, { running: [1] }] },
    { label: '小数耗时 + 运行中', args: [12.7, { running: [1] }] },
  ],

  /* ================== recipes/defaults.ts ================== */
  /** pickDefaultRecipeId（3641-3655）：记住的优先 → 钉 qwen-turbo → 同 kind 第一份。 */
  pickDefaultRecipeId: [
    { label: '记住 qwen-quality', args: [RECIPE_ITEMS, 'qwen-quality'] },
    { label: '记住 h3-turbo480', args: [RECIPE_ITEMS, 'h3-turbo480'] },
    { label: '记住已消失的配方', args: [RECIPE_ITEMS, 'gone'] },
    { label: '没记住（应钉 qwen-turbo）', args: [RECIPE_ITEMS, ''] },
    { label: '空列表', args: [[], 'qwen-quality'] },
    { label: '只有视频配方', args: [[{ id: 'v', kind: 'video' }], 'qwen-turbo'] },
    { label: 'items undefined', args: [undefined, 'qwen-turbo'] },
  ],
  /** fallbackRecipeFor（3656-3669）：kind 过滤 + remembered 只对 image 生效。 */
  fallbackRecipeFor: [
    { label: 'image + 记住 qwen-quality', args: ['image', RECIPE_ITEMS, 'qwen-quality'] },
    { label: 'video + 记住 qwen-quality（不该被 image 的偏好带跑）', args: ['video', RECIPE_ITEMS, 'qwen-quality'] },
    { label: 'video + 记住 h3-turbo480', args: ['video', RECIPE_ITEMS, 'h3-turbo480'] },
    { label: 'audio（没有候选）', args: ['audio', RECIPE_ITEMS, 'qwen-turbo'] },
    { label: 'kind undefined', args: [undefined, RECIPE_ITEMS, 'qwen-turbo'] },
    { label: '空 items', args: ['image', [], 'qwen-turbo'] },
  ],
  /** readStoredRecipe（2603-2612）：localStorage 不可用 / 缺键 / 有值时都不抛。 */
  readStoredRecipe: [
    { label: '存过 qwen-turbo', args: [], env: { store: { 'dsh-comfy-studio:last-recipe': 'qwen-turbo' } } },
    { label: '空 store', args: [], env: { store: {} } },
    { label: '存了空串', args: [], env: { store: { 'dsh-comfy-studio:last-recipe': '' } } },
  ],
  /** rememberRecipe（2613-2624）：空 / 非字符串不写，合法 id 写进同一个键。 */
  rememberRecipe: [
    { label: '写 qwen-turbo', args: ['qwen-turbo'], env: { store: {} } },
    { label: '空串不写', args: [''], env: { store: {} } },
    { label: 'null 不写', args: [null], env: { store: {} } },
    { label: '覆盖旧值', args: ['h3-turbo480'], env: { store: { 'dsh-comfy-studio:last-recipe': 'qwen-turbo' } } },
  ],

  /* ================== creator ================== */
  /** durationHint（2312-2333）：三档文案 + 越界必须标红并说明「不会自动截断」。 */
  durationHint: [
    { label: 'undefined', args: [undefined] },
    { label: '"abc"', args: ['abc'] },
    { label: '0（低于下限）', args: [0] },
    { label: '0.5（低于下限）', args: [0.5] },
    { label: '1（下限）', args: [1] },
    { label: '2.5', args: [2.5] },
    { label: '5', args: [5] },
    { label: '10', args: [10] },
    { label: '15（上限）', args: [15] },
    { label: '15.1（超上限）', args: [15.1] },
    { label: '-3', args: [-3] },
    { label: '"5"（字符串）', args: ['5'] },
  ],
  /** draftStore（creator/drafts.ts）：不可变写入，未改动的草稿共享引用。 */
  draftStore: [
    { label: '新增一份草稿', args: [{ a: { x: 1 } }, 'b', { y: 2 }] },
    { label: 'null store', args: [null, 'a', { x: 1 }] },
    { label: '空 id', args: [{}, '', { x: 1 }] },
    { label: '数字 id', args: [{}, 5, { x: 1 }] },
    { label: 'values=null', args: [{ a: 1 }, 'b', null] },
    { label: 'values 是字符串', args: [{ a: 1 }, 'b', 'str'] },
  ],
  draftOf: [
    { label: '没改过（undefined）', args: [{ a: { x: 1 } }, 'b'] },
    { label: '改过（返回副本）', args: [{ a: { x: 1 } }, 'a'] },
    { label: 'null store', args: [null, 'a'] },
    { label: '空 id', args: [{}, ''] },
    { label: '数字 id', args: [{}, 5] },
  ],
  dropDraft: [
    { label: '删指定配方', args: [{ a: { x: 1 }, b: { y: 2 } }, 'a'] },
    { label: 'null store', args: [null, 'a'] },
    { label: '空 id（原样返回）', args: [{ a: 1 }, ''] },
    { label: '不存在的 id', args: [{ a: 1 }, 'zz'] },
  ],

  /* ================== 组件（渲染树） ================== */
  /** CreatorControl（client.js 3843-3914）：9 种字段类型的分派。 */
  CreatorControl: [
    { label: 'json/object 走级联树', make: () => [{ field: { key: 'extra', label: '扩展参数', type: 'json', rootKind: 'object' }, value: { a: 1 }, onChange: noop }] },
    { label: 'jsonText 走文本树', make: () => [{ field: { key: 'regions', type: 'json', jsonText: 'object' }, value: '{"a":1}', onChange: noop }] },
    { label: 'textarea', make: () => [{ field: { key: 'p', type: 'textarea', rows: 6 }, value: 'hi', onChange: noop }] },
    { label: 'textarea ← 数字', make: () => [{ field: { key: 'p', type: 'textarea' }, value: 5, onChange: noop }] },
    { label: 'text', make: () => [{ field: { key: 't', type: 'text' }, value: 'x', onChange: noop }] },
    { label: 'int 带范围', make: () => [{ field: { key: 'n', type: 'int', min: 1, max: 9 }, value: 3, onChange: noop }] },
    { label: 'float 带 step', make: () => [{ field: { key: 'f', type: 'float', step: 0.5 }, value: 1.5, onChange: noop }] },
    { label: 'seed ← -1', make: () => [{ field: { key: 's', type: 'seed' }, value: -1, onChange: noop }] },
    { label: 'seed ← 42', make: () => [{ field: { key: 's', type: 'seed' }, value: 42, onChange: noop }] },
    { label: 'bool ← true', make: () => [{ field: { key: 'b', type: 'bool' }, value: true, onChange: noop }] },
    { label: 'bool ← undefined', make: () => [{ field: { key: 'b', type: 'bool' }, value: undefined, onChange: noop }] },
    { label: 'select ← b', make: () => [{ field: { key: 'sel', type: 'select', options: ['a', 'b'] }, value: 'b', onChange: noop }] },
    { label: 'select 空选项', make: () => [{ field: { key: 'sel', type: 'select', options: [] }, value: 'b', onChange: noop }] },
    { label: 'images', make: () => [{ field: { key: 'i', type: 'images', max: 2 }, value: [], onChange: noop }] },
    { label: 'loras + 名字/错误/刷新', make: () => [{ field: { key: 'l', type: 'loras', max: 2 }, value: [], loraNames: ['dsh/x.safetensors'], loraError: 'err', onChange: noop }] },
    { label: '未知字段类型（返回 null）', make: () => [{ field: { key: 'z', type: 'nope' }, value: 1, onChange: noop }] },
  ],
  /** CreatorField（3915-3929）：duration_seconds 挂帧网格提示，其它字段不挂。 */
  CreatorField: [
    { label: 'duration_seconds 越界（20）', make: () => [creatorFieldProps({ key: 'duration_seconds', type: 'float', label: '时长' }, 20)] },
    { label: 'duration_seconds 正常（5）', make: () => [creatorFieldProps({ key: 'duration_seconds', type: 'float' }, 5)] },
    { label: '普通字段不带提示', make: () => [creatorFieldProps({ key: 'prompt', type: 'text' }, 5)] },
  ],
  /** LoraField（3724-3787）：B3 测试只经 CreatorControl 间接覆盖，这里按签名直补渲染样本。 */
  LoraField: [
    { label: '单行 lora + 名字表', make: () => [{
      field: { key: 'loras', type: 'loras', max: 2 },
      value: [{ name: 'dsh/x.safetensors', scale: 0.5 }],
      names: ['dsh/x.safetensors', 'y.safetensors'],
      onChange: noop, onRefresh: noop, refreshing: false,
    }] },
    { label: '空值 + 错误 + 刷新中', make: () => [{
      field: { key: 'loras', type: 'loras' }, value: [], names: [], error: '列表加载失败',
      onChange: noop, onRefresh: noop, refreshing: true,
    }] },
    { label: 'value 非数组', make: () => [{ field: { key: 'loras', type: 'loras' }, value: 'bad', names: [], onChange: noop }] },
  ],
  /** ImagesField（3788-3842）：参考图上传区。 */
  ImagesField: [
    { label: '已有参考图', make: () => [{ field: { key: 'images', type: 'images', max: 2 }, value: ['a.png', 'b.png'], onChange: noop, onUpload: noop }] },
    { label: '空值 + 上传中', make: () => [{ field: { key: 'images', type: 'images' }, value: [], onChange: noop, onUpload: noop, uploading: true }] },
    { label: 'value 非数组', make: () => [{ field: { key: 'images', type: 'images' }, value: 5, onChange: noop }] },
  ],
  /** LoraRefresh（3708-3723）：重新拉取 LoRA 列表的按钮。 */
  LoraRefresh: [
    { label: '空闲', make: () => [{ onRefresh: noop, busy: false }] },
    { label: '刷新中', make: () => [{ onRefresh: noop, busy: true }] },
  ],
  /** CreatorPane（client.js 3930-4409）：创作台主面板（注入句柄，见 LEGACY_INJECTED）。 */
  CreatorPane: [
    { label: 'graph 模式（整块 display:none）', make: () => [creatorPaneProps('graph')] },
    { label: 'creator 模式骨架', make: () => [creatorPaneProps('creator')] },
  ],
};

for (const [name, samples] of Object.entries(EXTRA_SAMPLES_B3)) {
  SAMPLE_TABLE[name] = [...(SAMPLE_TABLE[name] ?? []), ...samples];
}


/* ------------------------------------------------------------------ */
/* 宿主 React：组件样本的前置条件                                        */
/* ------------------------------------------------------------------ */

/**
 * 组件样本（Widget / NodeCard / JsonTree / GalleryCell…）会调 h，
 * 而新侧组件的 h 来自 src/client/shared/react.ts 的宿主绑定。
 * 裁判不能假设调用方已经 bindReact —— B1 的测试直接对 features barrel 跑 collectSymbols，
 * 一行绑定都没有；那种情况下组件样本会记成「宿主 React 未绑定」的 throws，
 * 与旧侧（h 来自 factory 的桩）天然不一致，制造假红。
 *
 * 所以采集前统一 ensure 一次：未绑就绑一份与既有脚本同形的桩；已经绑过就尊重调用方的。
 */
let sharedReact = null;
try {
  sharedReact = await import(pathToFileURL(resolve(PLUGIN_ROOT, 'src/client/shared/react.ts')).href);
} catch {
  sharedReact = null;
}

export function ensureHostReact() {
  if (sharedReact === null) return false;
  try {
    sharedReact.hostReact();
    return true;
  } catch {
    /* 未绑定，下面补一份 */
  }
  try {
    sharedReact.bindReact(createReactStub());
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 采集                                                                */
/* ------------------------------------------------------------------ */

function messageOf(error) {
  return String(error && error.message ? error.message : error);
}

/**
 * 固定时钟：把 Date.now() 与 new Date() 钉在给定毫秒上（new Date(x) 的显式参数照常）。
 * 为什么需要：gallery 的时间桶（startOfTodayMs / galleryRangeBucket / galleryRangeFilter /
 * groupGalleryByTime）和 jobs 的 stampText / jobDateTexts 直接读时钟，
 * 不钉住就会「跨零点假红」，基线也会随运行时刻漂移（违反确定性）。
 * 注意：本地时间格式化仍用进程时区 —— 同机重跑稳定，跨时区环境重采基线需对齐 TZ。
 */
function installClock(nowMs) {
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }
  globalThis.Date = FixedDate;
  return () => { globalThis.Date = RealDate; };
}

/** 采一个符号：常量记编码值，函数记样本输出（或 null 表示无样本）。 */
export function collectSymbol(name, value, host) {
  if (typeof value !== 'function') return { type: typeof value, value: encodeValue(value) };
  const record = { type: 'function', arity: value.length, samples: null };
  const table = SAMPLE_TABLE[name];
  if (!Array.isArray(table) || table.length === 0) return record;
  const env = host ?? createHostMock();
  const samples = [];
  for (const sample of table) {
    env.reset(sample.env && sample.env.store ? sample.env.store : {});
    const args = sample.make ? sample.make() : structuredClone(sample.args ?? []);
    const previous = globalThis.window;
    globalThis.window = env.window;
    const restoreClock = sample.clock === undefined ? null : installClock(sample.clock);
    try {
      const out = value(...args);
      samples.push({ label: sample.label, out: encodeValue(out), store: env.snapshot() });
    } catch (error) {
      samples.push({ label: sample.label, throws: messageOf(error), store: env.snapshot() });
    } finally {
      if (restoreClock !== null) restoreClock();
      if (previous === undefined) delete globalThis.window; else globalThis.window = previous;
    }
  }
  record.samples = samples;
  return record;
}

/** 按名单批量采集。缺符号记 type:'absent'（比对时算 missing）。 */
export function collectSymbols(source, names, host = null) {
  ensureHostReact();
  const env = host ?? createHostMock();
  const symbols = {};
  const noSample = [];
  for (const name of names) {
    const present = source !== null && source !== undefined && name in source;
    if (!present) { symbols[name] = { type: 'absent' }; continue; }
    const record = collectSymbol(name, source[name], env);
    symbols[name] = record;
    if (record.type === 'function' && record.samples === null) noSample.push(name);
  }
  return { symbols, noSample };
}

/** 同一套样本再采一次（测试用来验证确定性）。 */
export function sampleSymbol(name, source, host = null) {
  ensureHostReact();
  const env = host ?? createHostMock();
  const value = source[name];
  if (value === undefined) throw new Error('没有这个符号：' + name);
  return collectSymbol(name, value, env);
}

/* ------------------------------------------------------------------ */
/* 比对                                                                */
/* ------------------------------------------------------------------ */

export function compareSides(baseline, current) {
  const oldSymbols = (baseline && baseline.symbols) || {};
  const newSymbols = (current && current.symbols) || {};
  const matched = [];
  const missing = [];
  const mismatch = [];
  const notices = [];

  for (const name of Object.keys(oldSymbols)) {
    const before = oldSymbols[name];
    const now = newSymbols[name];
    if (now === undefined || now.type === 'absent') { missing.push(name); continue; }
    if (before.type !== now.type) {
      mismatch.push({ name, kind: 'type', expected: before.type, actual: now.type });
      continue;
    }
    if (before.type !== 'function') {
      if (isDeepStrictEqual(before.value, now.value)) matched.push(name);
      else mismatch.push({ name, kind: 'value', expected: before.value, actual: now.value });
      continue;
    }
    if (before.arity !== undefined && now.arity !== undefined && before.arity !== now.arity) {
      notices.push({ name, kind: 'arity', expected: before.arity, actual: now.arity });
    }
    if (before.samples === null || before.samples === undefined) { matched.push(name); continue; }
    if (now.samples === null || now.samples === undefined) {
      mismatch.push({ name, kind: 'samples-missing', note: '基线有样本，新侧没有' });
      continue;
    }
    if (before.samples.length !== now.samples.length) {
      mismatch.push({ name, kind: 'sample-count', expected: before.samples.length, actual: now.samples.length });
      continue;
    }
    let firstBad = null;
    for (let index = 0; index < before.samples.length; index += 1) {
      if (!isDeepStrictEqual(before.samples[index], now.samples[index])) { firstBad = index; break; }
    }
    if (firstBad === null) matched.push(name);
    else {
      mismatch.push({
        name, kind: 'sample',
        label: before.samples[firstBad].label,
        expected: before.samples[firstBad], actual: now.samples[firstBad],
      });
    }
  }

  const extra = Object.keys(newSymbols).filter((name) => !(name in oldSymbols));
  return { matched, missing, mismatch, notices, extra };
}

/* ------------------------------------------------------------------ */
/* 首屏 class 多重集（可选：拿不到真 React 就跳过，不判失败）              */
/* ------------------------------------------------------------------ */

/**
 * 取真 React 做首屏 SSR。
 * 解析顺序：自然解析（插件根 node_modules，既有 smoke 就用这条）→ 环境变量指定的 profile。
 * 为什么不是「profile 优先」：这台机器上 react 装在插件根（实测 profile/desktop 里没有），
 * 硬编码 profile 会让首屏采集永远静默跳过，而「静默跳过」比采集失败更难发现。
 */
function loadProfileReact() {
  const require = createRequire(import.meta.url);
  const bases = [];
  const profile = process.env.COMFY_STUDIO_PROFILE;
  if (profile) bases.push(profile.replace(/\/+$/, '') + '/node_modules');
  else bases.push('C:/Users/xuping/.dsh/profiles/desktop/node_modules');
  const resolveIn = (id) => {
    let lastError;
    for (const base of [null, ...bases]) {
      try { return require(require.resolve(id, base ? { paths: [base] } : undefined)); }
      catch (error) { lastError = error; }
    }
    throw lastError;
  };
  return { React: resolveIn('react'), server: resolveIn('react-dom/server') };
}

/** 渲染首屏并把 class 拆成计数多重集（排序后写盘，确定性）。 */
export function collectFirstScreen({ legacy }) {
  let react;
  let server;
  try { ({ React: react, server } = loadProfileReact()); }
  catch (error) { return { ok: false, reason: 'profile 里取不到 react：' + messageOf(error) }; }
  try {
    const host = createHostMock();
    const fresh = loadLegacyClient({ react, host });
    const slots = [];
    const ctx = {
      effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
      slots: { inject(_name, factory) { factory(); }, register(options, view) { slots.push({ options, view }); return () => {}; } },
    };
    fresh.mod.apply(ctx);
    const main = slots.find((item) => item.options && item.options.name === 'main');
    if (!main) return { ok: false, reason: 'apply 没有注册 main 槽位' };
    const html = server.renderToStaticMarkup(react.createElement(main.view));
    const counts = {};
    for (const match of html.matchAll(/class="([^"]*)"/g)) {
      for (const name of match[1].split(/\s+/).filter(Boolean)) counts[name] = (counts[name] || 0) + 1;
    }
    return { ok: true, classCounts: Object.fromEntries(Object.entries(counts).sort((a, b) => (a[0] < b[0] ? -1 : 1))) };
  } catch (error) {
    return { ok: false, reason: '首屏渲染失败：' + messageOf(error) };
  }
}

/* ------------------------------------------------------------------ */
/* 新侧装载                                                            */
/* ------------------------------------------------------------------ */

/**
 * 新侧装载。两条来源：
 *   --dist <file>   构建产物（与 client.js 同形态，取 __internals）
 *   --src <file...> 源码入口，可给多个（逗号分隔或重复 --src），符号表合并 ——
 *                   B1/B2/B3 各自的 barrel 互不 import（施工图要求），
 *                   一个入口装不全，只能由裁判合并。
 *
 * 组件样本需要宿主 React：源码模式先 bindReact(createReactStub())，
 * 否则 shared/react.ts 的 hostReact() 会抛「未绑定」。
 */
export async function collectNewSide({ dist, src } = {}) {
  if (dist) {
    const file = resolve(dist);
    if (!existsSync(file)) return { kind: 'dist', file, names: [], symbols: {}, note: '产物不存在：' + file };
    const host = createHostMock();
    const react = createReactStub();
    const legacyLike = loadLegacyClient({ file, react, host });
    const table = legacyLike.mod.__internals ?? legacyLike.mod;
    const names = Object.keys(table);
    return { kind: 'dist', file, names, table, host, ...collectSymbols(table, names, host) };
  }

  const entries = (Array.isArray(src) ? src : [src]).filter((item) => typeof item === 'string' && item !== '');
  const list = entries.length > 0 ? entries.map((item) => resolve(item)) : [DEFAULT_NEW_SIDE];
  const missingEntries = list.filter((entry) => !existsSync(entry));
  if (missingEntries.length > 0) {
    return { kind: 'src', file: list.join(', '), names: [], symbols: {}, note: '新侧入口不存在：' + missingEntries.join(', ') };
  }

  // 组件样本 & 组件 typeof 都要求宿主 React 已绑定；绑定失败不致命（纯函数样本照样能采）。
  let reactBound = false;
  try {
    const reactModule = await import(pathToFileURL(resolve(PLUGIN_ROOT, 'src/client/shared/react.ts')).href);
    reactModule.bindReact(createReactStub());
    reactBound = true;
  } catch (error) {
    reactBound = false;
  }

  const table = {};
  const owners = new Map();
  for (const entry of list) {
    const mod = await import(pathToFileURL(entry).href);
    for (const name of Object.keys(mod)) {
      if (owners.has(name)) {
        // barrel 与 model.ts 会同时导出同一个函数引用（barrel 只是 re-export）：同引用不算冲突。
        // 真正的冲突是两个入口给了不同的实现 —— 那时符号表本身就有歧义，必须报错。
        if (Object.is(table[name], mod[name])) continue;
        throw new Error('两个新侧入口导出了同名但不同实现的符号：' + name + '（' + owners.get(name) + ' / ' + entry + '）');
      }
      owners.set(name, entry);
      table[name] = mod[name];
    }
  }
  const names = Object.keys(table);
  return {
    kind: 'src', file: list.join(', '), files: list, names, table, host: null, reactBound,
    ...collectSymbols(table, names, null),
  };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const options = { mode: 'compare', strict: false, json: false, inject: true, dist: '', src: [], out: DEFAULT_BASELINE, baselineFile: DEFAULT_BASELINE, legacy: LEGACY_FILE };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--baseline') options.mode = 'baseline';
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-inject') options.inject = false;
    else if (arg === '--dist') { options.dist = argv[index + 1]; index += 1; }
    else if (arg === '--src') {
      // 允许多个入口：--src a --src b 或 --src a,b（B1/B2/B3 的 barrel 互不 import）
      const value = argv[index + 1];
      index += 1;
      for (const piece of String(value ?? '').split(',')) {
        const trimmed = piece.trim();
        if (trimmed !== '') options.src.push(trimmed);
      }
    }
    else if (arg === '--out') { options.out = resolve(argv[index + 1]); index += 1; }
    else if (arg === '--baseline-file') { options.baselineFile = resolve(argv[index + 1]); index += 1; }
    else if (arg === '--legacy') { options.legacy = resolve(argv[index + 1]); index += 1; }
    else throw new Error('不认识的参数：' + arg);
  }
  return options;
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);

  if (options.mode === 'baseline') {
    // 一个 host 贯穿「注入装载 → 采集」：两侧的 window/localStorage 必须是同一个，
    // 否则带 localStorage 的样本（readStoredRecipe / rememberRecipe）会假红。
    const host = createHostMock();
    const legacy = loadLegacyClient({ file: options.legacy, host });
    // 判据面 = 旧 __internals 的 143 个 + 施工图归属各域、但旧侧没导出的 35 个（注入式取句柄）。
    // 后者没有句柄时只能比 typeof，注入 bug 不会红 —— 这正是 B2 实测到的盲区。
    const withInjected = options.inject === false ? null : loadLegacyWithInjected(LEGACY_INJECTED, host);
    const names = withInjected === null ? LEGACY_INTERNALS : [...LEGACY_INTERNALS, ...LEGACY_INJECTED];
    const side = withInjected === null ? legacy.internals : withInjected;
    const { symbols, noSample } = collectSymbols(side, names, host);
    const firstScreen = collectFirstScreen({ legacy });
    // 组件清单：首字母大写且 typeof === 'function'。单独列出来，是因为 §5.1 第 3 条要求
    // 「所有组件 typeof === 'function'」必须可一眼核对，而不是翻 143 条记录。
    const components = names.filter((name) => /^[A-Z]/.test(name) && symbols[name] && symbols[name].type === 'function');
    const baseline = {
      schema: 2,
      legacy: {
        file: relative(PLUGIN_ROOT, options.legacy) || options.legacy,
        internalsCount: LEGACY_INTERNALS.length,
        injectedCount: names.length - LEGACY_INTERNALS.length,
      },
      symbols,
      noSample,
      components,
      firstScreen,
    };
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    const sampled = Object.values(symbols).filter((item) => item.type === 'function' && item.samples !== null).length;
    const constants = Object.values(symbols).filter((item) => item.type !== 'function').length;
    const renderSampled = Object.entries(symbols).filter(([name, item]) => /^[A-Z]/.test(name) && item.type === 'function' && item.samples !== null).length;
    console.log('[baseline] 旧 client.js：' + names.length + ' 个符号（__internals ' + LEGACY_INTERNALS.length + ' + 注入句柄 ' + (names.length - LEGACY_INTERNALS.length) + '）');
    console.log('  已采样函数 ' + sampled + ' / 无样本 ' + noSample.length + ' / 常量 ' + constants);
    console.log('  组件（typeof=function）' + components.length + ' 个，其中有渲染样本 ' + renderSampled + ' 个');
    console.log('  首屏 class：' + (firstScreen.ok ? Object.keys(firstScreen.classCounts).length + ' 种' : '跳过（' + firstScreen.reason + '）'));
    console.log('  写出：' + options.out);
    return 0;
  }

  if (!existsSync(options.baselineFile)) {
    console.error('基线不存在：' + options.baselineFile + '\n 先跑：node scripts/client-parity.mjs --baseline');
    return 2;
  }
  const baseline = JSON.parse(readFileSync(options.baselineFile, 'utf8'));
  const current = await collectNewSide({ dist: options.dist, src: options.src });
  const report = compareSides(baseline, current);

  const source = current.kind === 'dist' ? 'dist 产物 ' + current.file : '源码 ' + current.file;
  const summary = {
    baselineSymbols: Object.keys(baseline.symbols || {}).length,
    newSymbols: current.names.length,
    source,
    matched: report.matched.length,
    missing: report.missing.length,
    mismatch: report.mismatch.length,
    extra: report.extra.length,
    notices: report.notices.length,
  };

  if (options.json) {
    console.log(JSON.stringify({ summary, report, noSample: current.noSample ?? [] }, null, 2));
  } else {
    console.log('[parity] 基线 ' + summary.baselineSymbols + ' 符号 / 新侧 ' + summary.newSymbols + ' 符号（' + source + '）');
    if (current.note) console.log('  注意：' + current.note);
    console.log('  一致 ' + summary.matched + ' / 未迁移 ' + summary.missing + ' / 不一致 ' + summary.mismatch + ' / 多出 ' + summary.extra + ' / 提示 ' + summary.notices);
    const screen = baseline.firstScreen;
    console.log('  首屏基线：' + (screen && screen.ok
      ? Object.keys(screen.classCounts).length + ' 种 class（B5 的 entry 落地后逐项对照）'
      : '未采集' + (screen && screen.reason ? '（' + screen.reason + '）' : '')));
    if (report.mismatch.length > 0) {
      console.log('\n不一致（这是必须修的行为差异）：');
      for (const item of report.mismatch) {
        console.log('  ✗ ' + item.name + '  [' + item.kind + ']' + (item.label ? ' 样本=' + item.label : ''));
        if ('expected' in item) console.log('      期望：' + JSON.stringify(item.expected));
        if ('actual' in item) console.log('      实际：' + JSON.stringify(item.actual));
      }
    }
    if (report.notices.length > 0) {
      console.log('\n提示（不影响判定）：');
      for (const item of report.notices) console.log('  · ' + item.name + '  ' + item.kind + ' ' + JSON.stringify(item.expected) + ' → ' + JSON.stringify(item.actual));
    }
    if (report.missing.length > 0) {
      console.log('\n未迁移（' + report.missing.length + '，B1-B5 逐步消化）：');
      console.log('  ' + report.missing.join(', '));
    }
    if (report.extra.length > 0) console.log('\n新侧多出：' + report.extra.join(', '));
    const noSample = current.noSample ?? [];
    if (noSample.length > 0) console.log('\n新侧无样本（只比了 typeof）：' + noSample.join(', '));
    if (report.mismatch.length === 0) console.log('\n差集 ∅：已迁移符号与旧实现一致。');
  }

  if (options.strict) {
    if (current.names.length === 0) {
      console.error('\n[strict] 新侧一个符号都没装载到（' + source + '）：裁判不能空跑通过。');
      return 1;
    }
    if (report.mismatch.length > 0) {
      console.error('\n[strict] 差集非空：' + report.mismatch.length + ' 个符号与旧实现不一致。');
      return 1;
    }
    console.log('[strict] 通过。');
  }
  return 0;
}

const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return pathToFileURL(resolve(entry)).href === import.meta.url; } catch { return false; }
})();

if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(String(error && error.stack ? error.stack : error));
    process.exitCode = 1;
  });
}
