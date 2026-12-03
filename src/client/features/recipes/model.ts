// 配方域的提交形状与节奏常数（M4-B3）。逐字迁自 client.js 2240-2468。
// 判据：scripts/client-parity.mjs（同名导出逐个对照）+ test/client/m4b3-*.test.mjs（新旧同输入）。
// 这里的每一个函数都决定「点生成之后服务端收到什么」——改口径等于改配方协议，
// 所以注释保留原文：它们是「为什么必须这么收敛」的唯一记录。
import {
  EDIT_DIMENSION_STEP, EDIT_MAX_DIMENSION, EDIT_MIN_DIMENSION, EDIT_SCHEDULER, MAX_SEED,
} from '../../shared/constants.ts';
import { api, panelTicket } from '../../shared/api.ts';
import type { RecipeBind, RecipeUi } from '../../shared/api.ts';

/* ------------------------------------------------------------------ */
/* 参数束的数据形状（DTO）                                              */
/* ------------------------------------------------------------------ */

/**
 * GET recipes 的一条 = 参数束（旧名「配方」）。
 *
 * 与旧形状的三处关键差别，都是重构的判据：
 *   1) 束**不再携带 workflow**：图属于工作流，束只是这张图的一组参数值；
 *   2) `bind` 是工作流级映射（参数名 → "节点id.输入名"），列表项就带上它，
 *      前端派生表单不必再 POST recipe 取全量；
 *   3) `pinned` 决定 30 天不跑会不会被归档到 _trash，界面必须显示出来
 *      （否则束会「自己消失」，用户找不到原因）。
 * `stale` = 束引用的工作流已不存在（或签名对不上）：能看不能跑，要显式告诉用户。
 */
export interface RecipeListItem {
  id: string;
  kind: string;
  name: string;
  label?: string;
  /** 撞键时用户给过的新名字：模糊查要能命中。后端为空时**省略该键**，所以是可选的。 */
  aliases?: string[];
  /** bind 指向的节点在当前工作流里不存在时由后端标出（工具侧），HTTP 列表可能没有。 */
  bindMissing?: Array<{ param?: string; target?: string }>;
  workflowId: string;
  workflowSig: string;
  params: Record<string, any>;
  bind: RecipeBind;
  output: { type?: string } | null;
  pinned: boolean;
  stale: boolean;
  updatedAt: string;
}

/**
 * POST recipe/save 的 payload。
 *
 * 传 `workflowId` 表示「挂到这张已有工作流上」；传 `workflow` 表示「先把图存成工作流
 * （同 id 不允许改拓扑，改结构必须新建），再挂参数」；两个都不传由服务端按签名复用或新建。
 * `bind` 只在调用方明确知道映射时才带 —— 不带就走服务端推导。
 */
export interface RecipeSavePayload {
  kind: string;
  name: string;
  params: Record<string, any>;
  workflowId?: string;
  workflow?: Record<string, any>;
  bind?: RecipeBind;
  output?: { type?: string } | null;
  pinned?: boolean;
  ui?: RecipeUi | null;
  label?: string;
}

/** 配方目录 kind → 中文标签（产物标签与筛选共用）。 */
export const RECIPE_KIND_LABEL: Record<string, string> = { image: '图像', video: '视频', audio: '音频' };

/**
 * 两个形状正则：
 * - LORA_SHA：dsh[\\/]<64 hex>.safetensors（能换成 {sha, scale} 的那种名字）
 * - REFERENCE_SHA：裸 64 hex（参考图的文件名，服务端已按内容寻址）
 */
export const LORA_SHA = /^dsh[\\/]([0-9a-f]{64})\.safetensors$/i;
export const REFERENCE_SHA = /^[0-9a-f]{64}$/i;

/**
 * Fix2 的四个节奏/基准常数：
 * - LoRA 选项缓存 60 秒（原来 4 分钟：用户搬进一个新 LoRA 要等 4 分钟才看得见）；
 * - 打开面板时 ComfyUI 还没起来 → 8 秒后自动重试一次；
 * - 生成中每 2 秒看一次队列，按钮上给「已排队 / 生成中 · N 秒」；
 * - 默认配方钉 qwen-turbo：recipes.js 按 updatedAt 倒序，第一行是最慢的 qwen-quality。
 */
export const LORA_CACHE_TTL_MS = 60_000;
export const LORA_RETRY_MS = 8_000;
export const GENERATE_POLL_MS = 2_000;
export const DEFAULT_RECIPE_BY_KIND: Record<string, string> = { image: 'qwen-turbo', video: 'h3-turbo480' };
export const RECIPE_STORE_KEY = 'dsh-comfy-studio:last-recipe';

/**
 * GET nodes 的 lora_name 有两种形状：ComfyUI 原始 /object_info 是 [options, meta]，
 * 而 /api/comfy-studio/nodes 过了一层 compactTypeSpec，变成 {kind:'combo', options}。
 * 两种都认，免得换个端点就哑掉。
 */
export function loraNamesFromNodes(nodes: any) {
  const def = nodes && nodes.LoraLoader;
  const spec = def && def.input && def.input.required ? def.input.required.lora_name : undefined;
  if (spec === undefined || spec === null) return [];
  if (Array.isArray(spec)) {
    return Array.isArray(spec[0]) ? spec[0].map(String) : spec.map(String);
  }
  if (Array.isArray(spec.options)) return spec.options.map(String);
  return [];
}

/**
 * 名字能不能被勾选。服务端两种形状都收（recipe-qwen.js 的 loras 校验）：
 * dsh/<64hex>.safetensors 走 {sha, scale}，其余合法文件名走 {name, scale}。
 * 只有目录穿越与绝对路径会被服务端拒（Invalid LoRA name），控件也照样拒。
 */
export function loraRefable(name: any) {
  const text = String(name ?? '').trim();
  if (text === '') return false;
  if (text.includes('..')) return false;
  return !/^(?:[\\/]|[a-zA-Z]:)/.test(text);
}

/** 只取文件名部分（显示用：dsh/xxx.safetensors 在行里只留 xxx）。 */
export function loraBaseName(name: any) {
  const parts = String(name ?? '').split(/[\\/]/);
  return parts[parts.length - 1] || String(name ?? '');
}

/** 单条 LoRA → params.loras 的一项：能取到 sha 用 {sha,scale}，否则退回 {name,scale}。 */
export function loraRefOf(name: any, scale: any) {
  const weight = Number(scale);
  const bounded = Number.isFinite(weight) ? Math.round(Math.min(1, Math.max(0, weight)) * 100) / 100 : 0.8;
  const match = LORA_SHA.exec(String(name ?? ''));
  return match ? { sha: match[1].toLowerCase(), scale: bounded } : { name: String(name ?? ''), scale: bounded };
}

/** 控件里的行 [{name, scale}] → 提交用的 [{sha|name, scale}]，去重并夹 0–1。 */
export function serializeLoras(rows: any) {
  const list = Array.isArray(rows) ? rows : [];
  const out: any[] = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const name = String(row.name ?? '');
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    out.push(loraRefOf(name, row.scale));
  }
  return out;
}

/** params.loras（{sha|name, scale}）→ 控件的行；sha 反推回 ComfyUI 的文件名。 */
export function loraRowsFromParams(raw: any) {
  const list = Array.isArray(raw) ? raw : [];
  const rows: any[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    let name = '';
    if (typeof item.name === 'string' && item.name !== '') name = item.name;
    else if (typeof item.sha === 'string' && item.sha !== '') name = 'dsh\\' + item.sha + '.safetensors';
    if (name === '') continue;
    const scale = Number(item.scale);
    rows.push({ name, scale: Number.isFinite(scale) ? Math.round(Math.min(1, Math.max(0, scale)) * 100) / 100 : 0.8 });
  }
  return rows;
}

/**
 * 某个 images 字段自己的值 → 列表。
 *
 * 为什么必须有这一层：旧实现只读 `source_sha` / `source_shas`（Qwen 系配方上传后的 sha 约定），
 * 完全不看字段自己的 key。于是 `ref_image: "cnface\\ID-01_full_front.png"` 这种「ComfyUI input 里的
 * 文件名 / 本地路径」在表单里恒为空 —— 用户看到的就是「参数填了、界面是空的」。
 *
 * 这里也不再拿 REFERENCE_SHA 正则过滤：那条正则只认 64 位 sha 文件名，会把本地文件名与
 * 子目录名（cnface\\xxx.png）全丢掉。sha 的规范化留给提交路径（appendReference）。
 */
export function pickReferenceValues(value: any) {
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' ? [] : [text];
  }
  if (Array.isArray(value)) return value.map((item: any) => String(item ?? '').trim()).filter((item: string) => item !== '');
  return [];
}

/** 侧车里的 params → 参考图 sha 列表。单张（source_sha）与多张（source_shas）都认。 */
export function referenceShasFromParams(params: any) {
  const data = params && typeof params === 'object' ? params : {};
  if (Array.isArray(data.source_shas)) return data.source_shas.filter((sha: any) => REFERENCE_SHA.test(String(sha)));
  if (typeof data.source_sha === 'string' && REFERENCE_SHA.test(data.source_sha)) return [data.source_sha];
  return [];
}

/** 追加一张参考图：去重、夹上限；返回新数组，不原地改。 */
export function appendReference(shas: any, sha: any, max: any) {
  const cap = Number.isInteger(max) && max > 0 ? max : 8;
  const list = (Array.isArray(shas) ? shas : []).filter((item: any) => REFERENCE_SHA.test(String(item)));
  const add = String(sha ?? '');
  if (!REFERENCE_SHA.test(add) || list.includes(add) || list.length >= cap) return list;
  return list.concat([add]);
}

/**
 * sha 列表 → 提交参数。服务端 qwenNormalize 的规则（recipe-qwen.js 161–193 行）：
 * 1 张写 source_sha（单图参考，走 change_strength）；2–8 张写 source_shas
 * 并且必须带 reference_mode:'edit'，否则 400「Multiple source images require
 * reference_mode=edit」——这正是「选了 2 张图点生成永远失败」的原因。
 */
export function serializeReferences(shas: any) {
  const list = (Array.isArray(shas) ? shas : []).filter((sha: any) => REFERENCE_SHA.test(String(sha)));
  if (list.length === 0) return {};
  if (list.length === 1) return { source_sha: list[0] };
  return { source_shas: list.slice(), reference_mode: 'edit' };
}

/**
 * 多图 / 原生参考编辑（reference_mode='edit'）的硬约束，逐条对应
 * recipe-qwen.js:188：宽高必须是 32 的倍数、scheduler 必须是 linear。
 * 不满足就直接 400「Native reference edit requires source, linear and multiples of32」，
 * 所以提交前先收敛，并把收敛过的事告诉用户（不静默改参数）。
 */
export function editModeAdjust(params: any) {
  const notes: any[] = [];
  const shas = Array.isArray(params.source_shas) ? params.source_shas : [];
  if (shas.length < 2) return notes;
  if (params.scheduler !== undefined && params.scheduler !== EDIT_SCHEDULER) {
    notes.push('采样器改为 ' + EDIT_SCHEDULER + '（原有 ' + String(params.scheduler) + '）');
    params.scheduler = EDIT_SCHEDULER;
  }
  for (const key of ['width', 'height']) {
    const value = Number(params[key]);
    if (!Number.isFinite(value)) continue;
    // 先吸附到 32 的倍数，再夹进 [512, 2048]：只吸附不夹上限时，图库重跑带来的
    // 3072 这类越界值会原样送到服务端，拿到 Invalid width。
    let snapped = Math.floor(value / EDIT_DIMENSION_STEP) * EDIT_DIMENSION_STEP;
    if (snapped > EDIT_MAX_DIMENSION) snapped = EDIT_MAX_DIMENSION;
    if (snapped < EDIT_MIN_DIMENSION) snapped = EDIT_MIN_DIMENSION;
    if (snapped === value) continue;
    notes.push((key === 'width' ? '宽' : '高') + ' ' + value + ' → ' + snapped + '（32 的倍数，512-2048）');
    params[key] = snapped;
  }
  return notes;
}

/**
 * seed 提交前收敛：-1 / 负数 / 非数字一律换成 [0, MAX_SEED] 的随机整数，
 * 服务端 params 永远拿不到 -1 被当成字面种子。
 */
export function resolveSeed(value: any) {
  const seed = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (Number.isFinite(seed) && seed >= 0) return Math.trunc(seed);
  return Math.floor(Math.random() * MAX_SEED);
}

export function toHex(buffer: any) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** 参考图的 sha256：上传前先算，文件名就用它，服务端 graph 按 dsh/<sha>.png 引用。 */
export async function sha256Hex(buffer: any) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('当前页面不是安全上下文，浏览器不给 SHA-256（请用 127.0.0.1 打开）');
  }
  return toHex(await crypto.subtle.digest('SHA-256', buffer));
}

/**
 * 上传参考图到 ComfyUI 的 input/dsh/，文件名直接是 <sha>.png：handleUpload 只是把
 * multipart 原样转发给 /upload/image，所以 filename / subfolder 字段照样生效。
 * 返回 sha，写进 params.source_sha / source_shas。
 */
export async function uploadReference(file: any) {
  const bytes = await file.arrayBuffer();
  const sha = await sha256Hex(bytes);
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: file.type || 'image/png' }), sha + '.png');
  form.append('subfolder', 'dsh');
  form.append('type', 'input');
  form.append('overwrite', 'true');
  const uploadTicket = await panelTicket();
  const response = await fetch('/api/comfy-studio/upload', {
    method: 'POST',
    body: form,
    headers: uploadTicket === '' ? {} : { 'x-cfs-ticket': uploadTicket },
  });
  const text = await response.text();
  if (!response.ok) {
    let message = 'HTTP ' + response.status;
    try {
      const data = JSON.parse(text);
      if (data && typeof data.error === 'string' && data.error !== '') message = data.error;
    } catch { /* 非 JSON 就保留状态码 */ }
    throw new Error(message);
  }
  return sha;
}

/**
 * LoRA 选项（进程内缓存 60 秒）。force=true 绕过缓存，并且让服务端也重取一次
 * （GET nodes?refresh=1 是 index.js 本来就认的参数，服务端不用改）。
 */
let loraListCache: any = null;
export async function loadLoraList(force: any) {
  if (!force && loraListCache !== null && Date.now() - loraListCache.at < LORA_CACHE_TTL_MS) return loraListCache;
  try {
    const data: any = await api('GET', 'nodes' + (force ? '?refresh=1' : ''));
    const names = loraNamesFromNodes(data && data.nodes);
    loraListCache = { at: Date.now(), names, online: Boolean(data && data.online !== false), error: '' };
    return loraListCache;
  } catch (error) {
    // 失败不留脏缓存：下一次（或用户点「刷新」）要能真的重试。
    loraListCache = null;
    throw error;
  }
}
