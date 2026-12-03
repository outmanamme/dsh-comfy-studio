/**
 * 产物注册表（Task 2）：把"一个产物属于哪个任务、什么状态、指纹"落成 <outputs>/.meta/<stem>.json。
 *
 * 为什么单独一个文件：runs.js 管任务记录，这里管产物；两者是 1:N 关系，各自只做一件事。
 * 所有写都是 tmp+rename（原子），所有读都不抛（坏侧车跳过，图库少一条能看，整页 500 不行）。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const SUBDIR = { image: 'images', video: 'videos' };
const META_SUBDIR = '.meta';
/** 侧车名就是产物 stem：只允许这些字符，免得拼出目录穿越。 */
const SAFE_STEM = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * 产物根目录：默认 <stateDir>/outputs；config.json 写了 outputDir 就以它为准。
 *
 * 图库、侧车、级联删除、提交落盘全走这一个函数，改一处就整体搬走。
 * 每次调用都读盘会让图库扫描变成磁盘风暴，所以按 config.json 的 mtime 缓存。
 */
const OUTPUT_ROOT_CACHE = new Map();

function configuredOutputRoot(stateDir) {
  const base = String(stateDir ?? '');
  const configPath = join(base, 'config.json');
  let stamp;
  try { stamp = statSync(configPath).mtimeMs; } catch { return undefined; }
  const hit = OUTPUT_ROOT_CACHE.get(base);
  if (hit !== undefined && hit.stamp === stamp) return hit.root;
  let root;
  try {
    // 记事本/PowerShell 5.1 写出来的 UTF-8 带 BOM，JSON.parse 会直接抛，必须剥掉。
    const own = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    const custom = own !== null && typeof own === 'object' && typeof own.outputDir === 'string' ? own.outputDir.trim() : '';
    if (custom !== '') root = resolve(custom);
  } catch { /* 坏配置按默认走，不能因为一行 JSON 让图库起不来 */ }
  OUTPUT_ROOT_CACHE.set(base, { stamp, root });
  return root;
}

export function outputsDir(stateDir) {
  return configuredOutputRoot(stateDir) ?? join(String(stateDir), 'outputs');
}

export function metaDir(stateDir) {
  return join(outputsDir(stateDir), META_SUBDIR);
}

/** kind 只认 image / video，其它值按 image 处理（与图库的白名单口径一致）。 */
export function mediaDir(stateDir, kind) {
  return join(outputsDir(stateDir), SUBDIR[kind === 'video' ? 'video' : 'image']);
}

/** 产物绝对路径：outputs/{images|videos}/<promptId>__s<node>-<index>[.mid].<ext> */
export function outputFilePath(stateDir, promptId, nodeId, index, ext, mid = false) {
  const raw = String(ext ?? '').trim().replace(/^\./, '').toLowerCase();
  // 扩展名白名单：节点输出任意后缀都落进 images/ 的话，图库扫不到也删不掉，等于制造孤儿。
  const suffix = /^(png|jpe?g|webp|mp4|webm)$/.test(raw) ? raw : 'png';
  const slot = Number.isFinite(index) ? Math.max(0, Math.trunc(index)) : 0;
  const node = String(nodeId ?? '').trim() || 's0';
  const kind = suffix === 'mp4' || suffix === 'webm' ? 'video' : 'image';
  return join(mediaDir(stateDir, kind), String(promptId) + '__s' + node + '-' + slot + (mid === true ? '.mid' : '') + '.' + suffix);
}

export function outputMetaPath(stateDir, stem) {
  return join(metaDir(stateDir), String(stem) + '.json');
}

/** 读侧车：缺失、坏 JSON、非对象都回 undefined。 */
export function readOutputMeta(stateDir, stem) {
  const key = String(stem ?? '');
  if (!SAFE_STEM.test(key)) return undefined;
  try {
    const text = readFileSync(outputMetaPath(stateDir, key), 'utf8');
    if (text === '') return undefined;
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 原子写侧车：key 优先取 meta.id（v2），回退 meta.taskId（v1 兼容）。 */
export function writeOutputMeta(stateDir, meta) {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('writeOutputMeta 需要一个对象');
  const key = String(meta.id ?? meta.taskId ?? '').trim();
  if (key === '') throw new Error('writeOutputMeta 需要 id（产物 stem）');
  if (!SAFE_STEM.test(key)) throw new Error('侧车名含非法字符：' + key);
  const dir = metaDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const file = outputMetaPath(stateDir, key);
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* tmp 已经不在 */ }
    throw error;
  }
  return file;
}

/**
 * 提交那一刻就把预期产物登记成 planned（含还没有文件的 batch 槽位）。
 * ready 的槽位不退回 planned：同一条记录重跑时不能把已有产物的状态弄脏。
 * @returns {object[]} 该 promptId 的槽位侧车（与 plan 一一对应）
 */
export function planOutputs(stateDir, promptId, plan, extra = {}) {
  const id = String(promptId ?? '').trim();
  if (id === '') throw new Error('planOutputs 需要 promptId');
  const list = Array.isArray(plan) ? plan : [];
  const now = new Date().toISOString();
  const out = [];
  for (const raw of list) {
    const item = raw !== null && typeof raw === 'object' ? raw : {};
    const nodeId = String(item.nodeId ?? '').trim() || 's0';
    const index = Number.isFinite(item.index) ? Math.max(0, Math.trunc(item.index)) : 0;
    const mid = item.mid === true;
    const stem = id + '__s' + nodeId + '-' + index + (mid ? '.mid' : '');
    const before = readOutputMeta(stateDir, stem);
    if (before !== undefined && before.state === 'ready') {
      out.push(before);
      continue;
    }
    const meta = {
      v: 2,
      id: stem,
      promptId: id,
      nodeId,
      nodeType: typeof item.nodeType === 'string' ? item.nodeType : '',
      slot: { index, mid },
      kind: item.kind === 'video' ? 'video' : 'image',
      file: '',
      ext: '',
      bytes: 0,
      sha256: '',
      state: 'planned',
      source: typeof extra.source === 'string' ? extra.source : 'recipe',
      origin: typeof extra.origin === 'string' ? extra.origin : 'tool',
      recipe: typeof extra.recipe === 'string' ? extra.recipe : '',
      params: extra.params !== null && typeof extra.params === 'object' ? extra.params : {},
      createdAt: before !== undefined && typeof before.createdAt === 'string' ? before.createdAt : now,
      completedAt: null,
    };
    writeOutputMeta(stateDir, meta);
    out.push(meta);
  }
  return out;
}

/**
 * 把一个槽位收成 ready：写真实 file/ext/bytes/sha256。
 * 未 plan 过的槽位也能直接建（网关回调、恢复流程会走到这条）。
 */
export function finalizeOutput(stateDir, promptId, slot, info = {}) {
  const id = String(promptId ?? '').trim();
  if (id === '') throw new Error('finalizeOutput 需要 promptId');
  const spec = slot !== null && typeof slot === 'object' ? slot : {};
  const nodeId = String(spec.nodeId ?? '').trim() || 's0';
  const index = Number.isFinite(spec.index) ? Math.max(0, Math.trunc(spec.index)) : 0;
  const mid = spec.mid === true;
  const stem = id + '__s' + nodeId + '-' + index + (mid ? '.mid' : '');
  const file = String(info.file ?? '');
  const ext = extname(file).slice(1).toLowerCase();
  let bytes = 0;
  let sha256 = '';
  try {
    const stat = statSync(file);
    if (stat.isFile()) {
      bytes = stat.size;
      sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
    }
  } catch {
    /* 文件还没落盘：状态照样收成 ready，bytes/sha 留空，图库靠 file 字段判断 */
  }
  const before = readOutputMeta(stateDir, stem) ?? {
    v: 2,
    id: stem,
    promptId: id,
    nodeId,
    slot: { index, mid },
    kind: spec.kind === 'video' ? 'video' : 'image',
    source: typeof info.source === 'string' ? info.source : 'recipe',
    origin: typeof info.origin === 'string' ? info.origin : 'tool',
    createdAt: new Date().toISOString(),
  };
  const meta = {
    ...before,
    id: stem,
    promptId: id,
    nodeId,
    slot: { index, mid },
    kind: before.kind === 'video' || spec.kind === 'video' ? 'video' : 'image',
    file,
    ext,
    bytes,
    sha256,
    state: 'ready',
    completedAt: new Date().toISOString(),
  };
  writeOutputMeta(stateDir, meta);
  return meta;
}

/** 列出某条任务名下的全部产物侧车，按 nodeId/index 排序。坏侧车跳过，不抛。 */
export function listOutputs(stateDir, promptId) {
  const id = String(promptId ?? '').trim();
  if (id === '') return [];
  const dir = metaDir(stateDir);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const stem = name.slice(0, -5);
    if (!stem.startsWith(id + '__s')) continue;
    const meta = readOutputMeta(stateDir, stem);
    if (meta === undefined || String(meta.promptId ?? '') !== id) continue;
    out.push(meta);
  }
  out.sort((left, right) => {
    const a = String(left.nodeId ?? '');
    const b = String(right.nodeId ?? '');
    if (a !== b) return a < b ? -1 : 1;
    const ai = Number(left.slot && left.slot.index);
    const bi = Number(right.slot && right.slot.index);
    return (Number.isFinite(ai) ? ai : 0) - (Number.isFinite(bi) ? bi : 0);
  });
  return out;
}

/** 有产物侧车的 promptId 集合：剪枝靠它保护「还有图在盘上」的记录（I8）。 */
export function promptIdsWithOutputs(stateDir) {
  const out = new Set();
  let names;
  try {
    names = readdirSync(metaDir(stateDir));
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const meta = readOutputMeta(stateDir, name.slice(0, -5));
    if (meta !== undefined && typeof meta.promptId === 'string' && meta.promptId !== '') out.add(meta.promptId);
  }
  return out;
}

/** 删侧车（幂等）：返回真删掉的与本来就不在的。产物回滚/级联删除都走它。 */
export function dropOutputs(stateDir, promptId, ids) {
  const list = Array.isArray(ids) ? ids : [];
  const removed = [];
  const missing = [];
  for (const raw of list) {
    const stem = String(raw ?? '').trim();
    if (stem === '') continue;
    if (!SAFE_STEM.test(stem)) {
      missing.push(stem);
      continue;
    }
    const file = outputMetaPath(stateDir, stem);
    if (!existsSync(file)) {
      missing.push(stem);
      continue;
    }
    try {
      unlinkSync(file);
      removed.push(stem);
    } catch {
      missing.push(stem);
    }
  }
  return { removed, missing };
}