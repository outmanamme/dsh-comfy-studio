/**
 * 运行记录（Task 12）：每次提交都落一份 <stateDir>/runs/<promptId>.json。
 *
 * 为什么要有它：comfy.js 的 jobs.json 只留 8 个元数据字段，工作流与节点产物全在
 * ComfyUI 的**内存** /history 里，DSH 或 ComfyUI 一重启就全没了 —— 面板既看不到
 * 这次是怎么拼的图，也看不到每个节点产出了什么。所以提交那一刻把工作流原样落盘，
 * 跑完再把 /history 的产物合并进来。
 *
 * 这个文件是纯模块：不建连接、不起定时器、不认识 req/res。
 * 只做「读写 + 摘要 + 合并 + 剪枝」，HTTP 与轮询在 index.js。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 记录目录名（相对 stateDir）。 */
const RUNS_DIR = 'runs';
/** 提示词摘要长度上限：够 UI 认出来，又不至于把整段提示词塞进节点表。 */
const PROMPT_CHARS = 80;
const VALUE_CHARS = 64;

/** promptId 只用 [A-Za-z0-9_-]，与 comfy.js 里 taskId 的清洗口径一致。 */
function safeId(promptId) {
  return String(promptId ?? '').replace(/[^A-Za-z0-9_-]/g, '');
}

/** 一条记录的落盘路径。调用方给空 promptId 属于编程错误，这里抛，免得写出 runs/.json。 */
export function runPath(stateDir, promptId) {
  const id = safeId(promptId);
  if (id === '') throw new Error('runs：promptId 不能为空');
  return join(String(stateDir), RUNS_DIR, id + '.json');
}

function runsDir(stateDir) {
  return join(String(stateDir), RUNS_DIR);
}

function readJsonFile(file) {
  try {
    const text = readFileSync(file, 'utf8');
    if (text === '') return undefined;
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 原子写：先写同目录 tmp，再 rename 覆盖（rename 在同一卷上是原子的）。 */
export function writeRun(stateDir, run) {
  if (run === null || typeof run !== 'object' || Array.isArray(run)) throw new Error('runs：要写的是记录对象');
  const file = runPath(stateDir, run.promptId);
  mkdirSync(runsDir(stateDir), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(run, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* tmp 已经不在 */ }
    throw error;
  }
  return file;
}

/** 读一条；不存在 / 读坏 / 不是对象都返回 undefined（手改过的记录不该让面板 500）。 */
export function readRun(stateDir, promptId) {
  const id = safeId(promptId);
  if (id === '') return undefined;
  return readJsonFile(runPath(stateDir, id));
}

/**
 * 读-改-写（tmp + rename）。找不到记录返回 undefined —— 只补写已存在的记录，
 * 不凭一次 update 凭空造记录。
 */
export function updateRun(stateDir, promptId, patch) {
  const id = safeId(promptId);
  if (id === '') return undefined;
  const current = readRun(stateDir, id);
  if (current === undefined) return undefined;
  const clean = patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const next = { ...current, ...clean, promptId: id, updatedAt: new Date().toISOString() };
  writeRun(stateDir, next);
  return next;
}

/* ------------------------------------------------------------------ *
 * 节点摘要：让 UI 不用重新推导就能画出一张可读的节点表
 * ------------------------------------------------------------------ */

function flatten(text, max) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}

/** ["6", 0] 这种是连线，不是值：摘要里要跳过它。 */
function isLink(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number';
}

const TEXT_KEYS = ['prompt', 'text'];
const MODEL_KEYS = [
  'unet_name', 'ckpt_name', 'clip_name', 'vae_name', 'lora_name', 'model_name',
  'control_net_name', 'clip_vision_name', 'style_model_name', 'filename', 'image', 'video',
];
const SEED_KEYS = ['seed', 'noise_seed'];
const FRAME_KEYS = ['length', 'num_frames', 'frames'];

function nodeSummary(inputs) {
  const source = inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {};
  const pieces = [];

  for (const key of TEXT_KEYS) {
    if (typeof source[key] === 'string' && source[key].trim() !== '') {
      pieces.push(key + ': ' + flatten(source[key], PROMPT_CHARS));
      break;
    }
  }
  for (const key of MODEL_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value.trim() !== '' && !isLink(value)) {
      pieces.push(flatten(value, VALUE_CHARS));
    }
  }
  const width = source.width;
  const height = source.height;
  if (Number.isFinite(width) && Number.isFinite(height)) pieces.push(width + '×' + height);
  if (Number.isFinite(source.batch_size) && source.batch_size > 1) pieces.push('×' + source.batch_size);
  if (Number.isFinite(source.steps)) pieces.push('steps: ' + source.steps);
  if (Number.isFinite(source.cfg)) pieces.push('cfg: ' + source.cfg);
  for (const key of SEED_KEYS) {
    if (Number.isFinite(source[key])) { pieces.push('seed: ' + source[key]); break; }
  }
  for (const key of FRAME_KEYS) {
    if (Number.isFinite(source[key])) { pieces.push('frames: ' + source[key]); break; }
  }
  if (Number.isFinite(source.fps)) pieces.push('fps: ' + source.fps);
  if (typeof source.sampler_name === 'string' && source.sampler_name !== '') pieces.push('sampler: ' + source.sampler_name);
  if (typeof source.scheduler === 'string' && source.scheduler !== '') pieces.push('scheduler: ' + source.scheduler);
  if (typeof source.filename_prefix === 'string' && source.filename_prefix !== '') {
    pieces.push('→ ' + flatten(source.filename_prefix, VALUE_CHARS));
  }
  return pieces.length > 0 ? pieces.join('；') : '—';
}

/**
 * 工作流 -> {nodeCount, nodes:[{id, classType, summary}]}。
 * 节点 id 顺序照图里的书写顺序（ComfyUI 的 API 格式本身就是按 id 排的）。
 */
export function summarizeWorkflow(workflow) {
  const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  const nodes = [];
  for (const [id, node] of Object.entries(graph)) {
    const classType = node !== null && typeof node === 'object' && typeof node.class_type === 'string' ? node.class_type : '';
    nodes.push({ id: String(id), classType, summary: nodeSummary(node?.inputs) });
  }
  return { nodeCount: nodes.length, nodes };
}

/** 类别只看图上有没有决定性节点：视频优先（H3 图里也可能有中间图节点）。 */
export function deriveKind(workflow) {
  const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  let sawImage = false;
  for (const node of Object.values(graph)) {
    const classType = node !== null && typeof node === 'object' && typeof node.class_type === 'string' ? node.class_type.toLowerCase() : '';
    if (classType === '') continue;
    if (classType.includes('savevideo') || classType.includes('createvideo')) return 'video';
    if (classType.includes('saveimage')) sawImage = true;
  }
  return sawImage ? 'image' : 'unknown';
}

/* ------------------------------------------------------------------ *
 * 写入：提交时一条，跑完再合并
 * ------------------------------------------------------------------ */

/**
 * 提交成功后的初始记录（status='queued'）。
 * 落盘失败不抛：产物已经进了 ComfyUI 队列，记录写不进去只该少一份快照，不该把成功的提交打成失败。
 */
export function recordSubmit(stateDir, input = {}) {
  const promptId = safeId(input?.promptId);
  if (promptId === '') throw new Error('runs：recordSubmit 需要 promptId');
  const at = new Date().toISOString();
  const summarized = summarizeWorkflow(input.workflow);
  const source = input.source === 'recipe' ? 'recipe'
    : input.source === 'external' ? 'external'
      : 'canvas';
  const recipe = source === 'recipe' && typeof input.recipe === 'string' && input.recipe.trim() !== ''
    ? input.recipe.trim()
    : null;
  const params = source === 'recipe'
    ? (input.params !== null && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {})
    : null;
  const run = {
    promptId,
    at,
    source,
    kind: input.kind === 'image' || input.kind === 'video' ? input.kind : deriveKind(input.workflow),
    recipe,
    params,
    workflow: input.workflow !== null && typeof input.workflow === 'object' && !Array.isArray(input.workflow) ? input.workflow : {},
    nodeCount: summarized.nodeCount,
    nodes: summarized.nodes,
    clientId: typeof input.clientId === 'string' && input.clientId !== '' ? input.clientId : null,
    status: 'queued',
    startedAt: at,
    finishedAt: null,
    durationSec: null,
    executed: [],
    outputs: {},
    error: null,
    updatedAt: at,
  };
  try {
    writeRun(stateDir, run);
  } catch {
    /* 记录是旁路，不能影响已成功的提交 */
  }
  return run;
}

function statusOf(entry) {
  const status = entry !== null && typeof entry === 'object' && entry.status !== null && typeof entry.status === 'object' && !Array.isArray(entry.status)
    ? entry.status
    : {};
  const str = typeof status.status_str === 'string' ? status.status_str : '';
  if (str === 'error') return 'error';
  if (str === 'success' || status.completed === true) return 'done';
  return 'running';
}

function outputsOf(entry) {
  const raw = entry !== null && typeof entry === 'object' ? entry.outputs : undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const outputs = {};
  for (const [nodeId, value] of Object.entries(raw)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) outputs[nodeId] = value;
  }
  return outputs;
}

function messagesOf(entry) {
  const status = entry !== null && typeof entry === 'object' && entry.status !== null && typeof entry.status === 'object' ? entry.status : {};
  return Array.isArray(status.messages) ? status.messages : [];
}

/** executed = 有产物的节点 + 执行消息里出现过的节点，去重保序。 */
function executedOf(entry, outputs) {
  const ids = [];
  const push = (value) => {
    const id = typeof value === 'number' && Number.isFinite(value) ? String(value) : (typeof value === 'string' ? value : '');
    if (id !== '' && !ids.includes(id)) ids.push(id);
  };
  for (const nodeId of Object.keys(outputs)) push(nodeId);
  for (const message of messagesOf(entry)) {
    if (!Array.isArray(message)) continue;
    const payload = message[1];
    if (payload !== null && typeof payload === 'object') push(payload.node_id);
  }
  return ids;
}

function errorOf(entry) {
  for (const message of messagesOf(entry)) {
    if (!Array.isArray(message)) continue;
    const event = message[0];
    const payload = message[1] !== null && typeof message[1] === 'object' ? message[1] : {};
    if (event === 'execution_interrupted') {
      return { message: '任务已被中断', nodeId: payload.node_id === undefined || payload.node_id === null ? null : String(payload.node_id), nodeType: typeof payload.node_type === 'string' ? payload.node_type : null };
    }
    if (event !== 'execution_error') continue;
    const text = typeof payload.exception_message === 'string' && payload.exception_message !== ''
      ? payload.exception_message
      : (typeof payload.exception_type === 'string' && payload.exception_type !== '' ? payload.exception_type : '执行失败');
    return {
      message: flatten(text, 500),
      nodeId: payload.node_id === undefined || payload.node_id === null ? null : String(payload.node_id),
      nodeType: typeof payload.node_type === 'string' ? payload.node_type : null,
    };
  }
  return { message: 'ComfyUI 报告执行失败（没有给出原因）', nodeId: null, nodeType: null };
}

/**
 * 把 /history/<promptId> 合并进记录：status / outputs / executed / finishedAt / durationSec / error。
 *
 * 幂等：已经是 done/error 的记录再合并同一份历史，finishedAt 与 durationSec 原样保留，
 * 否则轮询与 waitForPrompt 各合一次就会把耗时越改越大。
 * 畸形输入一律不抛（只做能认出来的那部分合并）。
 */
export function recordHistory(stateDir, promptId, historyEntry) {
  try {
    const id = safeId(promptId);
    if (id === '') return undefined;
    const existing = readRun(stateDir, id);
    const entry = historyEntry !== null && typeof historyEntry === 'object' ? historyEntry : undefined;
    // 本地没有记录（别的客户端提交的 / 记录被删了）：造一条最小壳，靠 key 与产物把 UI 撑起来。
    let base = existing;
    if (base === undefined) {
      if (entry === undefined) return undefined;
      const at = new Date().toISOString();
      base = {
        promptId: id, at, source: 'unknown', kind: 'unknown', recipe: null, params: null,
        workflow: {}, nodeCount: 0, nodes: [], clientId: null, status: 'queued',
        startedAt: at, finishedAt: null, durationSec: null, executed: [], outputs: {}, error: null, updatedAt: at,
      };
    }
    const status = statusOf(entry);
    const outputs = outputsOf(entry);
    const patch = {
      status,
      outputs,
      executed: executedOf(entry, outputs),
      error: status === 'error' ? errorOf(entry) : null,
    };
    if (status === 'done' || status === 'error') {
      const alreadyTerminal = existing !== undefined && (existing.status === 'done' || existing.status === 'error');
      const finishedAt = alreadyTerminal && typeof base.finishedAt === 'string' && base.finishedAt !== ''
        ? base.finishedAt
        : new Date().toISOString();
      patch.finishedAt = finishedAt;
      const startMs = Date.parse(base.startedAt ?? base.at);
      const endMs = Date.parse(finishedAt);
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        patch.durationSec = Number(Math.max(0, (endMs - startMs) / 1000).toFixed(1));
      }
    }
    const next = { ...base, ...patch, updatedAt: new Date().toISOString() };
    try {
      writeRun(stateDir, next);
    } catch {
      return undefined;
    }
    return next;
  } catch {
    // 需求里写死的：合并历史永不抛。
    return undefined;
  }
}

/* ------------------------------------------------------------------ *
 * 列表与剪枝
 * ------------------------------------------------------------------ */

function readAll(stateDir) {
  const dir = runsDir(stateDir);
  if (!existsSync(dir)) return [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const record = readJsonFile(join(dir, name));
    if (record !== undefined && typeof record.promptId === 'string') records.push(record);
  }
  return records;
}

function stampOf(record) {
  const ms = Date.parse(record?.at);
  return Number.isFinite(ms) ? ms : 0;
}

/** 列表用的轻量记录：去掉 workflow / outputs（单条 H3 图 40-80KB，500 条就没法列表了）。 */
function light(record) {
  const { workflow, outputs, ...rest } = record;
  return rest;
}

function matchesQuery(record, needle) {
  const haystack = [
    record.promptId,
    record.recipe,
    record.source,
    record.kind,
    record.error?.message,
    ...(Array.isArray(record.nodes) ? record.nodes.flatMap((node) => [node?.id, node?.classType, node?.summary]) : []),
  ]
    .filter((value) => typeof value === 'string')
    .join('\n')
    .toLowerCase();
  return haystack.includes(needle);
}

/**
 * 轻量列表：按 at 倒序（最新在前），可按 status / source / q 过滤。
 * total 是**过滤后**的命中总数，items 是截断到 limit 的那一段。
 */
export function listRuns(stateDir, options = {}) {
  const limitRaw = Number(options?.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw >= 0 ? Math.floor(limitRaw) : 100;
  const status = typeof options?.status === 'string' ? options.status.trim() : '';
  const source = typeof options?.source === 'string' ? options.source.trim() : '';
  const needle = typeof options?.q === 'string' ? options.q.trim().toLowerCase() : '';

  let records = readAll(stateDir);
  if (status !== '') records = records.filter((record) => record.status === status);
  if (source !== '') records = records.filter((record) => record.source === source);
  if (needle !== '') records = records.filter((record) => matchesQuery(record, needle));
  records.sort((left, right) => stampOf(right) - stampOf(left));
  return { items: records.slice(0, limit).map(light), total: records.length };
}

/** 只留 at 最新的 keep 条；返回删了多少、留了多少。 */
export function pruneRuns(stateDir, options = {}) {
  const keepRaw = Number(options?.keep);
  const keep = Number.isFinite(keepRaw) && keepRaw >= 0 ? Math.floor(keepRaw) : 500;
  const records = readAll(stateDir);
  if (records.length <= keep) return { removed: 0, kept: records.length };
  records.sort((left, right) => stampOf(right) - stampOf(left));
  const doomed = records.slice(keep);
  let removed = 0;
  for (const record of doomed) {
    try {
      unlinkSync(runPath(stateDir, record.promptId));
      removed += 1;
    } catch {
      /* 已经不在就别较劲 */
    }
  }
  return { removed, kept: records.length - removed };
}
