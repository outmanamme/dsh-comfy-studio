/**
 * H3 视频配方层：MiniMax H3 的 4 档（turbo/quality × 480p/768p）+ 参考图档，
 * 以及把「秒」换算成模型要求的 17k+5 帧网格。
 *
 * 模板来源：dsh-h3-video 的 5 个出厂工作流，已迁移到
 * ~/.dsh/comfy-studio/workflows/h3/；同名的 <模板名>-override.json 优先
 * （~/.dsh/h3-video/workflows 的两份覆盖版就是靠这个机制生效的）。
 *
 * 帧上限的依据（不是提交试探出来的）：object_info 里
 * MiniMaxH3ImageToVideo / MiniMaxH3ReferenceToVideo 的 length 是
 * {min:5, max:3600, step:17, default:124}，tooltip 写明
 * 「Frame count at 24 fps, snapped up to the model's 17k+5 grid
 *  (124 = ~5s; trained range is ~124-362, longer is untested)」。
 * 官方训练范围上限是 362 帧 = 15 秒；服务端硬上限 3600 帧只是校验通过。
 * 本机按需求放宽到 413 帧（17 秒按 17k+5 取整，实际 17.2 秒），落在官方标注的
 * 未验证区间：能跑，但结尾重复/运动崩坏没有保证，验收时按「实测过」的标准看。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { ComfyError, STATE_DIR, writeJson } from './comfy.js';

/** 迁移后的 H3 模板目录。 */
export const H3_TEMPLATES_DIR = join(STATE_DIR, 'workflows', 'h3');
/** 帧网格：5 + 17k。 */
export const H3_FPS = 24;
export const H3_GRID_BASE = 5;
export const H3_GRID_STEP = 17;
/** 帧数上限：413 帧（17 秒按 17k+5 取整 = 17.2 秒 @24fps；官方训练范围只保证到 362）。 */
export const H3_MAX_FRAMES = 413;
/**
 * 没有「帧数下限」常量：训练范围的一段说法是 124 帧起，但网格只管往上吸附，
 * 1 秒 = 39 帧（低于 124）也照收，真正的下界是 H3_MIN_SECONDS。留着 124 当常量
 * 只会让读者以为短时长会被拒。
 */
/** 允许的最长时长：17 秒 → 413 帧（栅格向上吸附，成片 17.2 秒）。 */
export const H3_MAX_SECONDS = 17;
/** 允许的最短时长。 */
export const H3_MIN_SECONDS = 1;
/** 参考图上传到 ComfyUI input 下的子目录。 */
export const H3_UPLOAD_SUBFOLDER = 'dsh';

/** preset → 出厂模板名（不含 .json）。 */
export const H3_PRESETS = ['turbo480', 'turbo768', 'quality480', 'quality768', 'reference'];

const PRESET_TEMPLATE = {
  turbo480: 'H3-Turbo-480p-8steps',
  turbo768: 'H3-Turbo-768p-8steps',
  quality480: 'H3-Quality-480p-20steps',
  quality768: 'H3-Quality-768p-20steps',
  reference: 'H3-Reference-Quality',
};

const PRESET_LABEL = {
  turbo480: 'H3 Turbo 480p（8 步，864×480）',
  turbo768: 'H3 Turbo 768p（8 步，1344×768）',
  quality480: 'H3 Quality 480p（20 步，864×480）',
  quality768: 'H3 Quality 768p（20 步，1344×768）',
  reference: 'H3 参考图质量档（20 步，864×480）',
};

function presetOf(preset) {
  const clean = String(preset ?? '').trim();
  if (!Object.hasOwn(PRESET_TEMPLATE, clean)) {
    throw new ComfyError(
      `未知的 H3 preset「${String(preset)}」：可选值 ${H3_PRESETS.join(' / ')}`,
      400,
    );
  }
  return clean;
}

/**
 * 秒 → 模型帧数：5 + 17 * ceil((seconds * 24 - 5) / 17)。
 * 5 秒 → 124，10 秒 → 243，15 秒 → 362。
 */
export function framesFor(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) {
    throw new ComfyError(`duration_seconds 必须是数字秒，收到「${String(seconds)}」`, 400);
  }
  return H3_GRID_BASE + H3_GRID_STEP * Math.ceil((value * H3_FPS - H3_GRID_BASE) / H3_GRID_STEP);
}

/**
 * 校验时长并给出帧数；越界时抛出的错误同时点名三项：
 * 上限帧数 362、本次换算出的帧数、允许的最大秒数 15。
 * @returns {{seconds: number, frames: number}}
 */
export function assertDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) {
    throw new ComfyError(`duration_seconds 必须是数字秒，收到「${String(seconds)}」`, 400);
  }
  if (value < H3_MIN_SECONDS) {
    throw new ComfyError(
      `duration_seconds=${value} 太短：H3 最短 ${H3_MIN_SECONDS} 秒（${framesFor(H3_MIN_SECONDS)} 帧），最长 ${H3_MAX_SECONDS} 秒（${H3_MAX_FRAMES} 帧）`,
      400,
    );
  }
  const frames = framesFor(value);
  if (frames > H3_MAX_FRAMES || value > H3_MAX_SECONDS) {
    throw new ComfyError(
      `duration_seconds=${value} 换算成 ${frames} 帧，超过本机上限 ${H3_MAX_FRAMES} 帧` +
        `（24 fps 按 17k+5 网格取整；官方训练范围 124–362 帧，362 以上属未验证区间，本机放到 ${H3_MAX_SECONDS} 秒）；` +
        `请把 duration_seconds 改到 ${H3_MAX_SECONDS} 秒以内，或按镜头拆分`,
      400,
    );
  }
  return { seconds: value, frames };
}

/** 模板文件：<模板名>.json；同目录的 <模板名>-override.json 优先。 */
export function h3TemplateFiles(preset) {
  const name = PRESET_TEMPLATE[presetOf(preset)];
  return {
    shipped: join(H3_TEMPLATES_DIR, `${name}.json`),
    override: join(H3_TEMPLATES_DIR, `${name}-override.json`),
  };
}

/** 读模板（覆盖版优先），顺带记下用的是哪一份。 */
export function readH3Template(preset) {
  const files = h3TemplateFiles(preset);
  const file = existsSync(files.override) ? files.override : files.shipped;
  if (!existsSync(file)) {
    throw new ComfyError(
      `H3 模板未迁移：缺少 ${file}；把 dsh-h3-video/workflows 的 5 个模板（以及 2 个 -override.json）` +
        `拷进 ${H3_TEMPLATES_DIR}`,
      500,
    );
  }
  let workflow;
  try {
    workflow = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ComfyError(`H3 模板 ${basename(file)} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`, 500);
  }
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || Object.keys(workflow).length === 0) {
    throw new ComfyError(`H3 模板 ${basename(file)} 不是 API 格式工作流`, 500);
  }
  return { workflow, file, used: file === files.override ? 'override' : 'shipped' };
}

/** 按 class_type 前缀找节点 id（覆盖版与出厂版的节点编号不一定相同，不能写死）。 */
function findNodeId(workflow, predicate, what) {
  for (const [id, node] of Object.entries(workflow)) {
    if (predicate(String(node?.class_type ?? ''))) return id;
  }
  throw new ComfyError(`H3 模板里找不到 ${what} 节点`, 500);
}

/**
 * 生成一份 H3 配方对象（不落盘）。
 * bind：duration_seconds → MiniMaxH3*.length，prompt → 同一个节点的 prompt，
 * seed → RandomNoise.noise_seed；秒转帧由 h3Prepare 在提交前完成。
 */
export function h3RecipeFor(preset) {
  const clean = presetOf(preset);
  const { workflow, file, used } = readH3Template(clean);
  const nodeId = findNodeId(workflow, (type) => type.startsWith('MiniMaxH3'), 'MiniMaxH3*');
  const noiseId = findNodeId(workflow, (type) => type === 'RandomNoise', 'RandomNoise');
  const bind = {
    duration_seconds: `${nodeId}.length`,
    prompt: `${nodeId}.prompt`,
    seed: `${noiseId}.noise_seed`,
  };
  const id = `h3-${clean}`;
  return {
    id,
    kind: 'video',
    name: id,
    label: PRESET_LABEL[clean],
    workflow,
    bind,
    output: { type: 'video' },
    h3: {
      preset: clean,
      nodeId,
      noiseNodeId: noiseId,
      template: basename(file),
      templateSource: used,
      reference: clean === 'reference',
      referenceParam: clean === 'reference' ? 'reference_image' : undefined,
      maxFrames: H3_MAX_FRAMES,
      maxSeconds: H3_MAX_SECONDS,
      fps: H3_FPS,
    },
  };
}

/** 图片魔数 → 扩展名；不支持的类型直接拒。 */
function imageKind(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new ComfyError('reference_image 只支持 PNG / JPEG / WebP', 400);
}

/** 把参考图 POST /upload/image 到 dsh/，再把名字写进 LoadImage 节点。 */
async function attachReference({ recipe, workflow, params = {}, client, nodeId }) {
  const source = params.reference_image;
  if (typeof source !== 'string' || source.trim() === '') {
    throw new ComfyError(
      `配方 ${recipe.id} 是参考图档：params.reference_image 需要一张 PNG / JPEG / WebP 的绝对路径`,
      400,
    );
  }
  const file = source.trim();
  if (!existsSync(file)) throw new ComfyError(`参考图不存在：${file}`, 400);
  const bytes = await readFile(file);
  const ext = imageKind(bytes);
  const contentType = ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
  // 内容哈希命名：换图必然换名，ComfyUI 的节点缓存没有命中的机会；同一张图重跑复用同一个
  // input 文件，不会每提交一次就在 dsh/ 里多堆一份。旧的时间戳命名只做到「不撞名」，
  // 代价是同一张图也被当成新文件反复上传。
  const sha = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const filename = `h3-ref-${sha}.${ext}`;
  if (typeof client?.raw !== 'function') throw new ComfyError('当前客户端不支持上传参考图（缺 raw）', 500);

  const form = new FormData();
  form.append('image', new Blob([bytes], { type: contentType }), filename);
  form.append('overwrite', 'true');
  form.append('subfolder', H3_UPLOAD_SUBFOLDER);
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
  const subfolder = typeof uploaded.subfolder === 'string' ? uploaded.subfolder : H3_UPLOAD_SUBFOLDER;
  const imagePath = subfolder === '' ? name : `${subfolder}/${name}`;

  const node = workflow[nodeId];
  const inputs = { ...(node.inputs ?? {}) };
  const slot = inputs['ref_images.ref_image_0'];
  const wired = Array.isArray(slot) ? workflow[String(slot[0])] : undefined;
  if (wired && String(wired.class_type) === 'LoadImage') {
    // 模板默认就是 136 ← 137(LoadImage)：改文件名，别破坏链接。
    workflow[String(slot[0])] = { ...wired, inputs: { ...(wired.inputs ?? {}), image: imagePath } };
  } else if (typeof slot === 'string') {
    // 变体模板把文件名直接当字符串输入：原样写。
    inputs['ref_images.ref_image_0'] = imagePath;
    workflow[nodeId] = { ...node, inputs };
  } else {
    // 既没链接也没字符串：建一个 LoadImage 节点再连上。
    let spare = 200;
    while (Object.hasOwn(workflow, String(spare))) spare += 1;
    const imageId = String(spare);
    workflow[imageId] = { class_type: 'LoadImage', inputs: { image: imagePath } };
    inputs['ref_images.ref_image_0'] = [imageId, 0];
    workflow[nodeId] = { ...node, inputs };
  }
  return imagePath;
}

/**
 * 建连之前的纯参数校验（runRecipe 的 validate 钩子）。非 H3 配方原样放行。
 * 只读参数、不碰网络：越界时长在 ComfyUI 没起来时也要报越界。
 */
export function h3Validate(context = {}) {
  const { recipe, params = {} } = context;
  const meta = recipe?.h3;
  if (!meta || typeof meta !== 'object') return undefined;
  const raw = params.duration_seconds;
  if (raw !== undefined && raw !== null && raw !== '') assertDuration(raw);
  if (meta.reference) {
    const source = params.reference_image;
    if (typeof source !== 'string' || source.trim() === '') {
      throw new ComfyError(
        `配方 ${recipe.id} 是参考图档：params.reference_image 需要一张 PNG / JPEG / WebP 的绝对路径`,
        400,
      );
    }
    if (!existsSync(source.trim())) throw new ComfyError(`参考图不存在：${source.trim()}`, 400);
  }
  return undefined;
}

/**
 * 提交前处理（runRecipe 的 prepare 钩子）。非 H3 配方原样放行。
 * 1) duration_seconds → length 帧数（越界即在联网提交前抛错）；
 * 2) reference 档上传参考图并接线。
 */
export async function h3Prepare(context = {}) {
  const { recipe, workflow, params = {}, client } = context;
  const meta = recipe?.h3;
  if (!meta || typeof meta !== 'object') return undefined;
  const nodeId = String(meta.nodeId ?? '');
  const node = workflow?.[nodeId];
  if (!node) throw new ComfyError(`配方 ${recipe.id} 的 h3.nodeId「${nodeId}」在工作流里不存在`, 400);

  if (params.duration_seconds !== undefined && params.duration_seconds !== null && params.duration_seconds !== '') {
    const { frames } = assertDuration(params.duration_seconds);
    node.inputs = { ...(node.inputs ?? {}), length: frames };
  }

  if (meta.reference) await attachReference({ recipe, workflow, params, client, nodeId });
  return undefined;
}

/** 把 5 份配方写进 ~/.dsh/comfy-studio/recipes/video/（id 与文件名一致）。 */
export function installH3Recipes(options = {}) {
  const dir = options.dir ?? join(STATE_DIR, 'recipes', 'video');
  const stamp = new Date().toISOString();
  const written = [];
  for (const preset of H3_PRESETS) {
    const recipe = h3RecipeFor(preset);
    const payload = {
      id: recipe.id,
      kind: 'video',
      name: recipe.name,
      label: recipe.label,
      workflow: recipe.workflow,
      bind: recipe.bind,
      output: recipe.output,
      h3: recipe.h3,
      updatedAt: stamp,
    };
    const file = join(dir, `${recipe.id}.json`);
    writeJson(file, payload);
    written.push({ id: recipe.id, preset, path: file });
  }
  return written;
}
