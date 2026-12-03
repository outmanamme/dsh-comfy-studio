/**
 * 参考媒体摄入（recipe_run / recipe/run 共用）。
 *
 * 问题：runRecipe 里 applyBind 只按配方 bind 的键名原样写值——既不认
 * `ref_images.ref_image_0` 这种带槽位前缀的键，也不会把 `C:\\x\\a.png` 变成 ComfyUI
 * 能读的 `subfolder/name`。没命中的参数被静默 skip，节点保留上一次的图，
 * 于是「传了新图却跑了旧图」，看起来像缓存或回退。
 *
 * 这里做三件事：
 *   1. 认本地图片路径（绝对路径、相对路径；文件不存在就报错，绝不静默）；
 *   2. 上传到 ComfyUI input 的 dsh-ref/，文件名取内容 sha256 前 16 位——图变了名字就变，
 *      节点缓存必然失效；图没变就复用同名文件，这是幂等而不是回退；
 *   3. 把结果写进真正的 LoadImage 节点：优先 bind 命中的目标，其次「某个节点输入名正好
 *      等于该参数名且指向 LoadImage」（H3 的 ref_images.ref_image_0 就是这种接线），
 *      最后按槽位顺序分配。三条路都没落地就抛错点名，不许退回旧图。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';

import { ComfyError } from './comfy.js';

/** 上传子目录：和手工上传的 dsh/ 分开，扫 input 时一眼能认出来源。 */
export const REF_SUBFOLDER = 'dsh-ref';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv']);
const CONTENT_TYPE = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
};

/** 魔数 → 扩展名。识别不出来就交给扩展名，两边都不像就不当媒体。 */
function sniffExt(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) return 'gif';
  if (bytes.length >= 2 && bytes.toString('ascii', 0, 2) === 'BM') return 'bmp';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return undefined;
}

/**
 * 这个字符串是不是一个「本地媒体路径」。
 * 纯文件名（不含分隔符、磁盘上也不存在）不算——那是 ComfyUI input 里已有的名字。
 */
export function isLocalMediaPath(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text === '' || text.length > 4096) return false;
  const hasSep = /[\\/]/.test(text);
  if (!hasSep && !isAbsolute(text)) return false;
  try {
    if (!existsSync(text)) return false;
    if (!statSync(text).isFile()) return false;
  } catch {
    return false;
  }
  const ext = extname(text).toLowerCase();
  if (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)) return true;
  // 扩展名不认识时看内容：宁可多认一次，也不要把一张真图当普通字符串丢掉。
  try {
    return sniffExt(readFileSync(text).subarray(0, 32)) !== undefined;
  } catch {
    return false;
  }
}

/** 路径写法像媒体、但磁盘上没有这个文件：这种情况必须报错，绝不回退。 */
function missingLocalMedia(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text === '') return false;
  if (!isAbsolute(text) && !/[\\/]/.test(text)) return false;
  const ext = extname(text).toLowerCase();
  if (!IMAGE_EXT.has(ext) && !VIDEO_EXT.has(ext)) return false;
  try {
    return !existsSync(text);
  } catch {
    return true;
  }
}

/** 归一化参数名：ref_images.ref_image_0 / ref_images[0] / Ref-Image-0 都落到同一个词干。 */
function normalizeKey(key) {
  return String(key)
    .trim()
    .toLowerCase()
    .replace(/\[(\d+)\]/g, '_$1')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** 参数名与 bind 键的匹配分：3 = 同一个键，2 = 槽位后缀吻合，0 = 无关。 */
function keyScore(paramKey, bindKey) {
  if (paramKey === bindKey) return 3;
  const a = normalizeKey(paramKey);
  const b = normalizeKey(bindKey);
  if (a === b) return 3;
  if (a.endsWith('_' + b) || b.endsWith('_' + a)) return 2;
  return 0;
}

/** 工作流里的 LoadImage 节点，按「被别的节点引用」的顺序排，没被引用的按 id 补在后面。 */
function loadImageOrder(workflow) {
  const isLoadImage = (id) => /^LoadImage/i.test(String(workflow?.[id]?.class_type ?? ''));
  const wired = [];
  for (const node of Object.values(workflow ?? {})) {
    const inputs = node?.inputs ?? {};
    for (const value of Object.values(inputs)) {
      if (!Array.isArray(value) || value.length !== 2) continue;
      const id = String(value[0]);
      if (isLoadImage(id) && !wired.includes(id)) wired.push(id);
    }
  }
  const rest = Object.keys(workflow ?? {})
    .filter((id) => isLoadImage(id) && !wired.includes(id))
    .sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return String(a).localeCompare(String(b));
    });
  return [...wired, ...rest];
}

/** 「某个节点的输入名正好等于参数名，且值是 [LoadImageId, 0]」——H3 的 ref_images.* 就是这种接线。 */
function wiredLoadImage(workflow, paramKey) {
  const hits = [];
  for (const [nodeId, node] of Object.entries(workflow ?? {})) {
    for (const [inputName, value] of Object.entries(node?.inputs ?? {})) {
      if (inputName !== paramKey && normalizeKey(inputName) !== normalizeKey(paramKey)) continue;
      if (!Array.isArray(value) || value.length !== 2) continue;
      const target = String(value[0]);
      if (/^LoadImage/i.test(String(workflow?.[target]?.class_type ?? ''))) hits.push(target);
    }
  }
  return hits.length > 0 ? hits[0] : undefined;
}

/** bind 里与这个参数最贴的那条：{ nodeId, inputName }。 */
function bindTarget(workflow, bind, paramKey) {
  let best;
  for (const [param, target] of Object.entries(bind ?? {})) {
    const score = keyScore(paramKey, param);
    if (score === 0) continue;
    const spec = String(target);
    const dot = spec.indexOf('.');
    if (dot <= 0) continue;
    const nodeId = spec.slice(0, dot);
    const inputName = spec.slice(dot + 1);
    if (!Object.hasOwn(workflow ?? {}, nodeId)) continue;
    if (best === undefined || score > best.score) best = { nodeId, inputName, score, param };
  }
  return best;
}

/** 上传：内容 sha256 前 16 位做文件名，图片一变名字就变，ComfyUI 节点缓存没有命中的机会。 */
async function uploadToInput(client, bytes, ext) {
  const kind = ext === 'jpeg' ? 'jpeg' : ext;
  const contentType = CONTENT_TYPE[kind] ?? 'application/octet-stream';
  const sha = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const filename = `dsh-ref-${sha}.${ext}`;
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: contentType }), filename);
  form.append('overwrite', 'true');
  form.append('subfolder', REF_SUBFOLDER);
  form.append('type', 'input');
  const response = await client.raw('/upload/image', { method: 'POST', body: form, timeoutMs: 120_000 });
  const text = await response.text();
  if (!response.ok) {
    throw new ComfyError(`参考图上传失败：HTTP ${response.status}${text ? `：${text.slice(0, 200)}` : ''}`, response.status);
  }
  let uploaded = {};
  if (text !== '') {
    try {
      uploaded = JSON.parse(text);
    } catch {
      throw new ComfyError(`参考图上传返回了非 JSON：${text.slice(0, 200)}`, 502);
    }
  }
  const name = typeof uploaded.name === 'string' && uploaded.name !== '' ? uploaded.name : filename;
  const subfolder = typeof uploaded.subfolder === 'string' ? uploaded.subfolder : REF_SUBFOLDER;
  return subfolder === '' ? name : `${subfolder}/${name}`;
}

/**
 * 把新上传的文件名登记进 schema 的 COMBO 可选值。
 * LoadImage.image 是下拉框，object_info 里列的是「上传那一刻 input 目录里已有的文件」；
 * 刚传上去的名字不在列表里，validateWorkflow 就会推一条「不在可选项内」的 warning——
 * 执行没问题，但调用方会以为没生效。这里就地补进去，两种 spec 形态都认。
 */
function rememberComboOption(nodes, className, inputName, value) {
  const def = nodes?.[className];
  if (!def) return;
  const spec = def.input?.required?.[inputName] ?? def.input?.optional?.[inputName];
  if (spec === undefined || spec === null) return;
  if (Array.isArray(spec)) {
    const head = spec[0];
    if (Array.isArray(head) && !head.includes(value)) head.push(value);
    return;
  }
  if (typeof spec === 'object' && Array.isArray(spec.options) && !spec.options.includes(value)) spec.options.push(value);
}

/** 报错时点名：调用方要能看懂该改哪个参数或哪张图。 */
function slotsHint(workflow) {
  const ids = loadImageOrder(workflow);
  return ids.length === 0 ? '（工作流里没有 LoadImage 节点）' : ids.map((id) => `${id}(${workflow[id].class_type})`).join(', ');
}

/**
 * 把 params 里的本地媒体路径上传并写进工作流。
 *
 * @param {object} context
 * @param {object} context.recipe  配方（读 bind 与 h3.reference）
 * @param {object} context.workflow 已 applyBind 过的工作流（就地改）
 * @param {object} context.params  调用方原始参数
 * @param {object} context.client  ComfyUI 客户端（需要 raw）
 * @param {string[]} [context.reserved] 交给别的钩子处理的参数名（H3 的 reference_image）
 * @returns {Promise<{uploaded: Array<{param:string, source:string, image:string, nodeId:string, inputName:string}>}>}
 */
export async function ingestMediaParams(context = {}) {
  const { recipe, workflow, params = {}, client, nodes } = context;
  const reserved = new Set(context.reserved ?? []);
  if (recipe?.h3?.reference === true) reserved.add('reference_image');

  // 路径写错要立刻炸：静默跳过是「跑了旧图」的起点。
  for (const [key, value] of Object.entries(params)) {
    if (reserved.has(key)) continue;
    if (missingLocalMedia(value)) {
      throw new ComfyError(`参考图不存在：${String(value).trim()}（参数 ${key}）`, 400);
    }
  }

  const entries = Object.entries(params).filter(([key, value]) => !reserved.has(key) && isLocalMediaPath(value));
  if (entries.length === 0) return { uploaded: [] };
  if (workflow === null || typeof workflow !== 'object') throw new ComfyError('ingestMediaParams 需要工作流', 500);
  if (typeof client?.raw !== 'function') throw new ComfyError('当前客户端不支持上传参考图（缺 raw）', 500);

  const bind = recipe?.bind ?? {};
  const freeSlots = loadImageOrder(workflow);
  const taken = new Set();
  const uploaded = [];

  for (const [param, rawValue] of entries) {
    const source = String(rawValue).trim();
    const bytes = readFileSync(source);
    const ext = sniffExt(bytes) ?? extname(source).slice(1).toLowerCase() ?? 'png';
    const imagePath = await uploadToInput(client, bytes, ext === 'jpg' ? 'jpeg' : ext);

    // 1) bind 命中的目标。它是 LoadImage 就改 image；别的输入名也写同一个文件名
    //    （H3 的变体模板把文件名当字符串输入，就是这条路）。
    const bound = bindTarget(workflow, bind, param);
    if (bound !== undefined) {
      const node = workflow[bound.nodeId];
      const target = bound.inputName;
      if (/^LoadImage/i.test(String(node?.class_type ?? '')) || target === 'image') {
        node.inputs = { ...(node.inputs ?? {}), image: imagePath };
        rememberComboOption(nodes, node?.class_type, 'image', imagePath);
        uploaded.push({ param, source, image: imagePath, nodeId: bound.nodeId, inputName: 'image' });
        taken.add(bound.nodeId);
        continue;
      }
      node.inputs = { ...(node.inputs ?? {}), [target]: imagePath };
      uploaded.push({ param, source, image: imagePath, nodeId: bound.nodeId, inputName: target });
      continue;
    }

    // 2) 某个节点的输入名就是这个参数名，且连着 LoadImage（H3 ref_images.ref_image_0）。
    const wired = wiredLoadImage(workflow, param);
    if (wired !== undefined) {
      workflow[wired] = { ...workflow[wired], inputs: { ...(workflow[wired]?.inputs ?? {}), image: imagePath } };
      rememberComboOption(nodes, workflow[wired]?.class_type, 'image', imagePath);
      uploaded.push({ param, source, image: imagePath, nodeId: wired, inputName: 'image' });
      taken.add(wired);
      continue;
    }

    // 3) 还剩空槽就按顺序落位。参数名里的序号优先（ref_image_2 认第 3 个空槽）。
    const index = Number(/(\d+)\s*$/.exec(normalizeKey(param))?.[1] ?? NaN);
    const free = freeSlots.filter((id) => !taken.has(id));
    const slot = Number.isInteger(index) && index >= 0 && index < free.length ? free[index] : free[0];
    if (slot === undefined) {
      throw new ComfyError(
        `参数 ${param} 是本地图片 ${source}，但工作流里没有可用的 LoadImage 槽位（现有：${slotsHint(workflow)}）。`
        + '要么给配方补一条 bind，要么在工作流里加一个 LoadImage，别让它退回旧图。',
        400,
      );
    }
    workflow[slot] = { ...workflow[slot], inputs: { ...(workflow[slot]?.inputs ?? {}), image: imagePath } };
    rememberComboOption(nodes, workflow[slot]?.class_type, 'image', imagePath);
    uploaded.push({ param, source, image: imagePath, nodeId: slot, inputName: 'image' });
    taken.add(slot);
  }

  return { uploaded };
}
