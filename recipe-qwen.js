/**
 * Qwen-Image 2.1 生图配方层：把旧 qwen-studio 的 Python 工作流图（
 * backend/qwen_workflow.py 的 normalize / sigmas / graph）原样搬到 JS，
 * 再把 ~/.dsh/qwen-studio/state/presets.json 的 52 条预设迁成配方。
 *
 * 为什么是「原样搬」而不是「照着搭」：同一个种子、同一串 sigmas、同一个
 * 节点 id 才可能给出与旧面板逐像素一致的结果。ManualSigmas 收的是字符串，
 * Python 用 format(v,'.10g') 生成，所以这里也必须复刻 .10g，否则尾部数字
 * 一变，采样轨迹就变了。参考 fixture 由 comfy-unify/gen-qwen-fixture.py 实跑
 * Python 原件生成，scripts/qwen-recipe-check.mjs 逐键深比较。
 *
 * 路径形态：Python 用 os.path.join('dsh', sha+'.png')，在 Windows 上得到
 * 反斜杠。这里同样按平台分隔符拼，保持与旧面板提交的字符串一致。
 *
 * 迁移的两条硬规则：prompt 只进 params 与节点 4 的 prompt 输入（Task 5 起 bind 里
 * 有一条 prompt → 4.prompt 的覆盖口，除此之外任何地方都不许出现 prompt）；
 * 映射不了的东西一律写进 errors[]（信息性降级写 notes[]），不静默丢。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { ComfyError, STATE_DIR, writeJson } from './comfy.js';

/** 图像配方目录（52 条迁移 + 2 条内置）。 */
export const QWEN_RECIPES_DIR = join(STATE_DIR, 'recipes', 'image');
/** 迁移留档目录：原件拷贝、raw 副本、引用索引。 */
export const QWEN_MIGRATION_DIR = join(STATE_DIR, 'migration');
/** 旧预设的状态目录（迁移来源）。 */
export const QWEN_PRESETS_SRC = 'C:/Users/xuping/.dsh/qwen-studio/state/presets.json';
/** 允许的调度器，与 Python SCHEDULERS 一致。 */
export const QWEN_SCHEDULERS = ['linear', 'flow_match_euler_discrete', 'seedvr2_euler'];
/** 允许的 image_mode，与 Python normalize 的 ('turbo','quality') 一致。 */
export const QWEN_IMAGE_MODES = ['turbo', 'quality'];
/**
 * qwenNormalize 的数值约束，同时也是创作台表单的约束来源（recipe-ui.js 直接引用）。
 *
 * 为什么必须共用一份：以前 recipe-ui.js 自己写死 256/100/0–20 那套通用范围，
 * 表单放行的值服务端全部 400（scheduler=normal、width=256、steps=100、guidance=0），
 * 用户点了「生成」拿到的是一句 Invalid。约束的真相只能有一个。
 */
export const QWEN_SPEC = {
  width: { min: 512, max: 2048, step: 16 },
  height: { min: 512, max: 2048, step: 16 },
  steps: { min: 1, max: 60 },
  /** number('guidance', 1.0, 1, 10) 的上下限。 */
  guidance: { min: 1, max: 10, step: 0.05 },
  schedulers: QWEN_SCHEDULERS,
  imageModes: QWEN_IMAGE_MODES,
  /** 多图 / 原生参考编辑（reference_mode='edit'）的硬约束，见 normalize 第 188 行。 */
  referenceEdit: { dimensionStep: 32, scheduler: 'linear', maxImages: 8 },
};
/** UNET 权重：turbo 档与默认档。文件名取自 E: 树的 diffusion_models。 */
export const QWEN_UNET = {
  default: 'qwen_image_2.1_int8_convrot.safetensors',
  turbo: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
};
export const QWEN_CLIP = 'qwen3vl_8b_int8_convrot.safetensors';
export const QWEN_VAE = 'qwen_image_2.1_vae_bf16.safetensors';
export const QWEN_MODEL_PATCH = 'qwen_image_2.1_fun_controlnet_union_int8_convrot.safetensors';
/**
 * LoRA 的三个挂载树，来自 D:/AI/h3-video/ComfyUI/extra_model_paths.yaml：
 *   qwen_comfy        → E:/AI/qwen-comfy/ComfyUI/models/loras
 *   dsh_qwen_uploads  → C:/Users/xuping/.dsh/qwen-studio/ComfyUI/models/loras
 * 加上基座自己的 models/loras。同一个相对名可能在两棵树里各有一份，
 * ComfyUI 只会呈现一个键、谁胜出不透明；这里把每份都列出来并核对字节。
 */
export const QWEN_LORA_ROOTS = String(process.env.DSH_QWEN_LORA_ROOTS ?? '')
  .split(';')
  .map((line) => line.trim())
  .filter((line) => line !== '').length > 0
  ? String(process.env.DSH_QWEN_LORA_ROOTS)
      .split(';')
      .map((line) => line.trim())
      .filter((line) => line !== '')
  : [
      'D:/AI/h3-video/ComfyUI/models/loras',
      'E:/AI/qwen-comfy/ComfyUI/models/loras',
      'C:/Users/xuping/.dsh/qwen-studio/ComfyUI/models/loras',
    ];

/** 内置两档（Step 6 的 comfy_recipe_run 用它）。 */
export const QWEN_PRESETS = ['turbo', 'quality'];

const SHA32 = /^[a-f0-9]{32}$/;
const SHA64 = /^[a-f0-9]{64}$/;
/** 目录穿越与绝对路径的封堵：LoRA 名字直接进 ComfyUI 的 LoraLoader.lora_name。 */
const TRAVERSAL = /\.\./;
const ABSOLUTE_NAME = /^(?:[\\/]|[a-zA-Z]:)/;
/** normalize 的字段白名单，与 Python allowed 一字不差。 */
const ALLOWED = new Set([
  'id', 'model', 'image_mode', 'prompt', 'width', 'height', 'steps', 'seed', 'source_sha', 'source_shas',
  'mask_sha', 'control_sha', 'change_strength', 'reference_mode', 'controlnet_strength', 'loras',
  'negative_prompt', 'guidance', 'scheduler',
]);
const MODEL_NAMES = ['qwen-image-2.1-int8', 'qwen-image'];

function fail(message) {
  throw new ComfyError(message, 400);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * LoRA 的名字形态（{name, scale} 分支）。它会被原样写进 LoraLoader.lora_name，
 * 所以只挡两类会让 ComfyUI 读到模型树外面的写法：目录穿越与绝对路径。
 * 裸文件名、cnface\xxx.safetensors 这类子目录名都是合法选项值。
 */
function validLoraName(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text === '' || text.length > 260) return false;
  if (TRAVERSAL.test(text) || ABSOLUTE_NAME.test(text)) return false;
  // 控制字符与 NUL 会打乱 lora_name 的比对，直接判死。
  return !/[\u0000-\u001f]/.test(text);
}

/** params.loras 的一项 → ComfyUI 的 lora_name：有 name 用 name，否则拼 dsh/<sha>.safetensors。 */
function loraNameOf(lora) {
  return typeof lora.name === 'string' ? lora.name : joinRef('dsh', lora.sha + '.safetensors');
}

/**
 * Python 的 os.path.join 在 Windows 上给反斜杠；这里按平台拼，保持提交串一致。
 * 用字符串拼而不是 path.join，是为了不受 posix-only 测试环境干扰。
 */
function joinRef(dir, file) {
  const separator = process.platform === 'win32' ? '\\' : '/';
  return dir + separator + file;
}

/**
 * Python format(value, '.10g')：10 位有效数字，指数范围外切换科学计数法，
 * 去掉尾随零。sigmas 字符串就是由它生成的，差一位就换一条采样轨迹。
 */
export function qwenFormatG(value) {
  if (Number.isNaN(value)) return 'nan';
  if (value === 0) return '0';
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const exponent = Math.floor(Math.log10(abs));
  const trim = (text) => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
  if (exponent < -4 || exponent >= 10) {
    const [mantissaRaw, exponentRaw] = abs.toExponential(9).split('e');
    const exponentNumber = Number(exponentRaw);
    const exponentSign = exponentNumber < 0 ? '-' : '+';
    const exponentDigits = String(Math.abs(exponentNumber)).padStart(2, '0');
    return sign + trim(mantissaRaw) + 'e' + exponentSign + exponentDigits;
  }
  const decimals = Math.max(0, 9 - exponent);
  return sign + trim(abs.toFixed(decimals));
}

/**
 * 参数归一化 + 校验，逐条对应 Python normalize()（第 9-66 行）。
 * 抛 ComfyError(400)，错误文本与 Python 的 ValueError 对齐，测试按这些文本断言。
 */
export function qwenNormalize(data = {}) {
  if (!isPlainObject(data)) fail('参数必须是对象');
  const unknown = Object.keys(data).filter((key) => !ALLOWED.has(key)).sort();
  if (unknown.length > 0) fail('Unknown generation fields: ' + unknown.join(', '));
  const p = { ...data };

  if (!SHA32.test(String(p.id ?? ''))) fail('Invalid job id');
  if (!MODEL_NAMES.includes(p.model ?? 'qwen-image-2.1-int8')) fail('Unknown model');
  if (typeof p.prompt !== 'string' || p.prompt.trim() === '' || p.prompt.length > 16000) {
    fail('Prompt required, maximum 16000 characters');
  }

  for (const [key, fallback, low, high] of [
    ['width', 1024, QWEN_SPEC.width.min, QWEN_SPEC.width.max],
    ['height', 1024, QWEN_SPEC.height.min, QWEN_SPEC.height.max],
    ['steps', 40, QWEN_SPEC.steps.min, QWEN_SPEC.steps.max],
    ['seed', 0, 0, 2 ** 32 - 1],
  ]) {
    if (p[key] === undefined) p[key] = fallback;
    if (!Number.isInteger(p[key]) || p[key] < low || p[key] > high) fail('Invalid ' + key);
  }
  if (p.width % QWEN_SPEC.width.step !== 0 || p.height % QWEN_SPEC.height.step !== 0) fail('Dimensions must be multiples of 16');

  if (p.negative_prompt === undefined) p.negative_prompt = '';
  if (p.guidance === undefined) p.guidance = 1.0;
  if (p.scheduler === undefined) p.scheduler = 'linear';
  if (typeof p.negative_prompt !== 'string' || p.negative_prompt.length > 8000) fail('Invalid negative prompt');
  if (!QWEN_SCHEDULERS.includes(p.scheduler)) fail('Unsupported scheduler');

  const number = (key, fallback, low, high) => {
    if (p[key] === undefined) p[key] = fallback;
    const value = p[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) fail('Invalid ' + key);
  };
  number('guidance', 1.0, QWEN_SPEC.guidance.min, QWEN_SPEC.guidance.max);

  for (const key of ['source_sha', 'mask_sha', 'control_sha']) {
    if (key in p && !SHA64.test(String(p[key]))) fail('Invalid ' + key);
  }

  let shas;
  if ('source_shas' in p) {
    if (p.source_sha) fail('source_sha and source_shas cannot both be set');
    shas = p.source_shas;
    if (!Array.isArray(shas) || shas.length < 2 || shas.length > 8 || shas.some((sha) => !SHA64.test(String(sha)))) {
      fail('source_shas must contain 2-8 image hashes');
    }
  } else {
    shas = p.source_sha ? [p.source_sha] : [];
  }
  p.source_shas = shas.slice();
  if (shas.length > 0) p.source_sha = shas[0];

  if (p.mask_sha && !p.source_sha) fail('Mask requires source image');
  if ('change_strength' in p && (!p.source_sha || p.mask_sha)) fail('change_strength requires an unmasked source');
  if ('controlnet_strength' in p && !p.control_sha) fail('Control strength requires control image');
  if (p.control_sha) number('controlnet_strength', 1.0, 0, 1);

  const mode = p.reference_mode ?? 'variation';
  if (mode !== 'variation' && mode !== 'edit') fail('Invalid reference mode');
  if (shas.length > 1) {
    if (mode !== 'edit') fail('Multiple source images require reference_mode=edit');
    if (p.mask_sha || p.control_sha || 'change_strength' in p) {
      fail('Multiple source images cannot use mask, ControlNet or change_strength');
    }
  }
  if (mode === 'edit') {
    if (!p.source_sha || p.mask_sha || p.control_sha || 'change_strength' in p || p.scheduler !== 'linear' || p.width % 32 !== 0 || p.height % 32 !== 0) {
      fail('Native reference edit requires source, linear and multiples of32; no strength, mask or control');
    }
  } else if (p.source_sha && !p.mask_sha && p.reference_mode !== 'edit') {
    number('change_strength', 0.45, 0.05, 0.95);
  }
  if ((p.control_sha || p.mask_sha) && p.scheduler !== 'linear') fail('ControlNet and masks require linear scheduler');

  if (p.loras === undefined) p.loras = [];
  if (!Array.isArray(p.loras) || p.loras.length > 8) fail('At most 8 LoRAs');
  for (const item of p.loras) {
    // 两种引用形状二选一：{sha, scale} 走 dsh/<sha>.safetensors（迁移配方与内置档用它），
    // {name, scale} 直接用 ComfyUI 已经列出来的 LoraLoader 文件名（裸名 / cnface\ 子目录）。
    // 以前只认 sha，44 个文件里 20 个在表单里根本勾不上，用户专门迁进来的具名 LoRA 用不了。
    if (!isPlainObject(item)) fail('Invalid LoRA reference');
    const keys = Object.keys(item);
    if (keys.length !== 2 || !keys.includes('scale')) fail('Invalid LoRA reference');
    const bySha = keys.includes('sha');
    const byName = keys.includes('name');
    if (!bySha && !byName) fail('Invalid LoRA reference');
    if (bySha && !SHA64.test(String(item.sha))) fail('Invalid LoRA reference');
    if (byName && !validLoraName(item.name)) fail('Invalid LoRA name');
    if (typeof item.scale !== 'number' || !Number.isFinite(item.scale) || item.scale < 0 || item.scale > 2) {
      fail('Invalid LoRA strength');
    }
  }

  const imageMode = p.image_mode ?? 'quality';
  if (!QWEN_IMAGE_MODES.includes(imageMode)) fail('Unknown image mode');
  if (imageMode === 'turbo') {
    if (shas.length > 0 || p.control_sha || p.mask_sha || p.loras.length > 0 || p.negative_prompt.trim() !== '' || p.guidance !== 1 || p.scheduler !== 'linear') {
      fail('Turbo preset supports plain text-to-image only');
    }
    p.steps = 8;
  }
  if (p.negative_prompt.trim() !== '' && p.guidance <= 1) {
    p.guidance = 2.5;
    p.guidance_auto_raised = true;
  }
  return p;
}

/** turbo 档的固定 sigmas（Python sigmas() 第一分支）。 */
const TURBO_SIGMAS = [1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0];

/** sigmas 序列，逐条对应 Python sigmas()（第 68-85 行）。 */
export function qwenSigmas(p) {
  if (p.image_mode === 'turbo') return TURBO_SIGMAS.slice();
  const n = p.steps;
  let values;
  if (n === 1) {
    values = [1.0, 0.0];
  } else if (p.scheduler === 'seedvr2_euler') {
    values = Array.from({ length: n + 1 }, (unused, index) => 1 - index / n);
  } else {
    let raw;
    let mu;
    if (p.scheduler === 'linear') {
      raw = Array.from({ length: n }, (unused, index) => 1 - (index * (1 - 1 / n)) / (n - 1));
      mu = ((0.9 - 0.5) / (8192 - 256)) * ((p.width * p.height) / 256 - 256) + 0.5;
    } else {
      raw = Array.from({ length: n }, (unused, index) => 1 - (index * 0.999) / (n - 1));
      mu = 1.0;
    }
    const expMu = Math.exp(mu);
    const shifted = raw.map((t) => expMu / (expMu + (1 / t - 1)));
    const scale = (1 - shifted[shifted.length - 1]) / 0.98;
    values = shifted.map((value) => 1 - (1 - value) / scale).concat([0.0]);
  }
  if (p.source_sha && !p.mask_sha && p.reference_mode !== 'edit') {
    values = values.slice(-Math.max(1, Math.ceil(n * p.change_strength)) - 1);
  }
  return values;
}

/**
 * 生成 ComfyUI 的 API 格式图，节点 id / class_type / 连线与 Python graph()
 * （第 87-135 行）完全一致。
 */
export function qwenWorkflow(p) {
  const graph = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: QWEN_UNET.default, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: QWEN_CLIP, type: 'qwen_image', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: QWEN_VAE } },
    4: {
      class_type: 'TextEncodeQwenImage21',
      inputs: { clip: ['2', 0], prompt: p.prompt, negative_prompt: p.negative_prompt, resolution: 1024 },
    },
    5: { class_type: 'EmptyLatentImage', inputs: { width: p.width, height: p.height, batch_size: 1 } },
  };
  if (p.image_mode === 'turbo') graph[1].inputs.unet_name = QWEN_UNET.turbo;
  let model = ['1', 0];
  p.loras.forEach((lora, index) => {
    const key = String(100 + index);
    graph[key] = {
      class_type: 'DSHQwenLoraLoader',
      inputs: { model, lora_name: loraNameOf(lora), strength_model: lora.scale },
    };
    model = [key, 0];
  });
  if (p.source_sha) {
    graph[10] = { class_type: 'LoadImage', inputs: { image: joinRef('dsh', p.source_sha + '.png') } };
    graph[11] = {
      class_type: 'ImageScale',
      inputs: { image: ['10', 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'center' },
    };
  }
  (p.source_shas ?? []).slice(1).forEach((sha, index) => {
    const load = String(30 + index + 1);
    const scale = String(40 + index + 1);
    graph[load] = { class_type: 'LoadImage', inputs: { image: joinRef('dsh', sha + '.png') } };
    graph[scale] = {
      class_type: 'ImageScale',
      inputs: { image: [load, 0], upscale_method: 'lanczos', width: p.width, height: p.height, crop: 'center' },
    };
  });
  if (p.control_sha) {
    graph[12] = { class_type: 'LoadImage', inputs: { image: joinRef('dsh', p.control_sha + '.png') } };
  }
  if (p.mask_sha) {
    graph[13] = { class_type: 'LoadImageMask', inputs: { image: joinRef('dsh', p.mask_sha + '.png'), channel: 'red' } };
  }
  if (p.control_sha || p.mask_sha) {
    graph[14] = { class_type: 'ModelPatchLoader', inputs: { name: QWEN_MODEL_PATCH } };
    const inputs = { model, model_patch: ['14', 0], vae: ['3', 0], strength: p.controlnet_strength ?? 1.0 };
    if (p.control_sha) inputs.image = ['12', 0];
    if (p.mask_sha) {
      inputs.inpaint_image = ['11', 0];
      inputs.mask = ['13', 0];
    }
    graph[15] = { class_type: 'ZImageFunControlnet', inputs };
    model = ['15', 0];
  }
  graph[6] = { class_type: 'QwenImage21Cache', inputs: { model, device: 'auto', dtype: 'default' } };
  let latent = ['5', 0];
  if (p.source_sha && !p.mask_sha && p.reference_mode !== 'edit') {
    graph[16] = { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['3', 0] } };
    latent = ['16', 0];
  }
  if (p.reference_mode === 'edit') {
    Object.assign(graph[4].inputs, { vae: ['3', 0], resolution: 0 });
    (p.source_shas ?? []).forEach((sha, index) => {
      graph[4].inputs['images.image_' + (index + 1)] = index === 0 ? ['11', 0] : [String(40 + index), 0];
    });
    latent = ['4', 2];
  }
  const cfg = p.negative_prompt.trim() !== '' || p.control_sha || p.mask_sha ? p.guidance : 1.0;
  graph[20] = { class_type: 'CFGGuider', inputs: { model: ['6', 0], positive: ['4', 0], negative: ['4', 1], cfg } };
  graph[21] = { class_type: 'RandomNoise', inputs: { noise_seed: p.seed } };
  graph[22] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } };
  graph[23] = { class_type: 'ManualSigmas', inputs: { sigmas: qwenSigmas(p).map(qwenFormatG).join(', ') } };
  graph[7] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: { noise: ['21', 0], guider: ['20', 0], sampler: ['22', 0], sigmas: ['23', 0], latent_image: latent },
  };
  graph[8] = { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } };
  graph[9] = { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'dsh/' + p.id } };
  return graph;
}

/** 配方 id → 32 位十六进制 job id（SaveImage 的 filename_prefix 用它）。 */
export function qwenJobId(recipeId) {
  if (SHA32.test(String(recipeId))) return String(recipeId);
  return createHash('sha256').update(String(recipeId)).digest('hex').slice(0, 32);
}

/** 运行期参数：recipe.params 打底，调用方白名单字段覆盖。 */
function mergeQwenParams(recipe, params = {}) {
  const merged = {};
  for (const [key, value] of Object.entries(recipe?.params ?? {})) {
    if (ALLOWED.has(key) && key !== 'id' && value !== undefined) merged[key] = value;
  }
  for (const [key, value] of Object.entries(params ?? {})) {
    if (!ALLOWED.has(key) || key === 'id' || key === 'prompt') continue;
    if (value === undefined) continue;
    merged[key] = value;
  }
  if (typeof params?.prompt === 'string' && params.prompt !== '') merged.prompt = params.prompt;
  // 调用方明确给了 source_shas 就按 Python 的口径校验：1 个不是「单图」，是坏参数。
  // 这里必须与下面「还原成原输入形态」的兼容分支分开判：recipe.params 是我们自己 normalize
  // 出来的规范形（0 / 1 / ≥2 张），调用方的 params 才是外部输入，静默丢掉它等于把
  // 「你以为在跑双图编辑」悄悄降级成纯文生图。
  if (Array.isArray(params?.source_shas) && params.source_shas.length < 2) {
    fail('source_shas must contain 2-8 image hashes');
  }
  // normalize 的输出不是「可再 normalize」的：它总会写出 source_shas，并且在有参考图时
  // 把 source_sha 也设成第一张。原样喂回去会撞两条互斥规则（空/单元素 source_shas 要 2-8 个；
  // source_sha 与 source_shas 不能并存）。这里按「原输入形态」还原：
  //   0 张 → 删掉 source_shas；1 张 → 删掉 source_shas，留 source_sha；≥2 张 → 删掉 source_sha。
  if (Array.isArray(merged.source_shas)) {
    if (merged.source_shas.length <= 1) delete merged.source_shas;
    else delete merged.source_sha;
  }
  merged.id = qwenJobId(recipe?.id ?? 'qwen');
  return merged;
}

/** 建连之前的纯参数校验（runRecipe 的 validate 钩子）。非 qwen 配方放行。 */
export function qwenValidate(context = {}) {
  const { recipe, params } = context;
  if (!recipe?.qwen) return undefined;
  qwenNormalize(mergeQwenParams(recipe, params));
  return undefined;
}

/**
 * 提交前重建整张图（runRecipe 的 prepare 钩子）。非 qwen 配方放行。
 * 必须重建而不是逐格打补丁：steps / scheduler / change_strength 只影响
 * ManualSigmas 的那串字符串，没有哪个节点输入能「绑定」它。
 */
export async function qwenPrepare(context = {}) {
  const { recipe, workflow, params } = context;
  if (!recipe?.qwen) return undefined;
  if (!workflow || typeof workflow !== 'object') fail('配方 ' + recipe.id + ' 没有工作流');
  const graph = qwenWorkflow(qwenNormalize(mergeQwenParams(recipe, params)));
  for (const key of Object.keys(workflow)) delete workflow[key];
  Object.assign(workflow, graph);
  return undefined;
}

/** 内置档位的标签与默认参数。 */
const PRESET_SPEC = {
  turbo: {
    id: 'qwen-turbo',
    label: 'Qwen Image 2.1 Turbo（8 步，1024×1024）',
    image_mode: 'turbo',
    steps: 8,
    prompt: 'a photo of a red cube on a wooden table, soft daylight',
  },
  quality: {
    id: 'qwen-quality',
    label: 'Qwen Image 2.1 基础档（40 步，1024×1024）',
    image_mode: 'quality',
    steps: 40,
    prompt: 'a photo of a red cube on a wooden table, soft daylight',
  },
};

function presetSpec(preset) {
  const clean = String(preset ?? '').trim();
  if (!Object.hasOwn(PRESET_SPEC, clean)) {
    throw new ComfyError('未知的 Qwen preset「' + String(preset) + '」：可选值 ' + QWEN_PRESETS.join(' / '), 400);
  }
  return PRESET_SPEC[clean];
}

/**
 * 生成一份内置配方（不落盘）：turbo 档 8 步、其余 40 步。
 * bind 里带 prompt，因为 Step 6 要能传 prompt 覆盖；迁移来的预设不放 prompt，
 * 因为它们的 prompt 就是预设本身的内容。
 */
export function qwenRecipeFor(preset) {
  const spec = presetSpec(preset);
  const normalized = qwenNormalize({
    id: qwenJobId(spec.id),
    prompt: spec.prompt,
    image_mode: spec.image_mode,
    steps: spec.steps,
    width: 1024,
    height: 1024,
    seed: 0,
    guidance: 1,
    scheduler: 'linear',
    negative_prompt: '',
  });
  return {
    id: spec.id,
    kind: 'image',
    name: spec.id,
    label: spec.label,
    workflow: qwenWorkflow(normalized),
    bind: {
      prompt: '4.prompt',
      negative_prompt: '4.negative_prompt',
      width: '5.width',
      height: '5.height',
      seed: '21.noise_seed',
      guidance: '20.cfg',
    },
    params: (({ id, ...rest }) => rest)(normalized),
    output: { type: 'image' },
    qwen: { preset, imageMode: spec.image_mode, unetName: spec.image_mode === 'turbo' ? QWEN_UNET.turbo : QWEN_UNET.default, loras: [], notes: [] },
  };
}

/** 把两条内置配方写进 ~/.dsh/comfy-studio/recipes/image/。 */
export function installQwenRecipes(options = {}) {
  const dir = options.dir ?? QWEN_RECIPES_DIR;
  const stamp = new Date().toISOString();
  const written = [];
  for (const preset of QWEN_PRESETS) {
    const recipe = qwenRecipeFor(preset);
    const file = join(dir, recipe.id + '.json');
    writeJson(file, {
      id: recipe.id,
      kind: 'image',
      name: recipe.name,
      label: recipe.label,
      workflow: recipe.workflow,
      bind: recipe.bind,
      params: recipe.params,
      output: recipe.output,
      qwen: recipe.qwen,
      updatedAt: stamp,
    });
    written.push({ id: recipe.id, preset, path: file });
  }
  return written;
}

/**
 * 把一个 LoRA 引用解析成 ComfyUI 侧的名字。
 * 解析键是 fingerprint（= 文件内容的 sha256），不是路径、也不是显示名：
 * 旧面板的显示名（qwen2_1-femaledVaginus-…）在三个挂载树里都找不到同名文件，
 * 而 <sha>.safetensors 恰好就是落盘名。返回 {name, sha, roots, sizes} 或
 * {error}。同一个相对名出现在多棵树时把每棵都列出来，并核对字节是否一致。
 */
export function resolveQwenLora(lora = {}, resource = undefined, options = {}) {
  const roots = options.roots ?? QWEN_LORA_ROOTS;
  const display = String(lora.name ?? (lora.path ? basename(String(lora.path)) : ''));
  const fingerprint = String(resource?.fingerprint ?? '').toLowerCase();
  if (SHA64.test(fingerprint)) {
    const relative = joinRef('dsh', fingerprint + '.safetensors');
    const found = [];
    for (const root of roots) {
      const file = join(root, 'dsh', fingerprint + '.safetensors');
      if (existsSync(file)) found.push({ root, file, size: statSync(file).size });
    }
    if (found.length === 0) {
      return {
        error:
          'LoRA「' + display + '」(sha ' + fingerprint.slice(0, 12) + '…) 在三个挂载树里都找不到 dsh/<sha>.safetensors，已跳过',
        display,
        sha: fingerprint,
      };
    }
    // fingerprint 就是 sha256(content)，文件名与字节自证同一份；
    // 但 resources 里记的字节数仍要核对，两者不符说明档案被替换过。
    const expected = Number(resource?.bytes);
    const mismatched = Number.isFinite(expected) && expected > 0 && found.every((item) => item.size !== expected);
    return {
      name: relative,
      sha: fingerprint,
      display,
      roots: found.map((item) => item.root),
      size: found[0].size,
      copies: found.length,
      byteMismatch: mismatched,
      expectedBytes: Number.isFinite(expected) ? expected : undefined,
    };
  }
  // 没有指纹时退回「显示名 ↔ 相对名」唯一匹配（例如 cnface/cnface_qwen21_lora_v11.safetensors）。
  const wanted = display !== '' ? display : basename(String(lora.path ?? ''));
  const matches = [];
  for (const root of roots) {
    for (const relative of walkLoras(root)) {
      if (basename(relative) === wanted || relative === wanted) matches.push({ root, relative });
    }
  }
  const unique = [...new Set(matches.map((item) => item.relative))];
  if (unique.length === 1) {
    return { name: unique[0], sha: undefined, display, roots: matches.map((item) => item.root), copies: matches.length };
  }
  if (unique.length > 1) {
    return {
      error:
        'LoRA「' + display + '」在挂载树里匹配到多条相对名（' + unique.join(', ') + '），无法确定用哪一条，已跳过',
      display,
      ambiguous: unique,
    };
  }
  return { error: 'LoRA「' + display + '」既没有 fingerprint，也匹配不到任何相对名，已跳过', display };
}

/** 枚举一棵挂载树下的相对名（含子目录，正斜杠分隔后统一成反斜杠）。 */
function walkLoras(root, prefix = '') {
  const out = [];
  let entries = [];
  try {
    entries = readdirSync(join(root, prefix), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const relative = prefix === '' ? entry.name : prefix + '\\' + entry.name;
    if (entry.isDirectory()) out.push(...walkLoras(root, relative));
    else if (/\.safetensors$/i.test(entry.name)) out.push(relative);
  }
  return out;
}

/** '1344x768' → {width, height}；非法返回 {error}。 */
function parseSize(raw) {
  const text = String(raw ?? '').trim();
  const match = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(text);
  if (!match) return { error: 'size「' + text + '」不是 WxH 形式' };
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height)) return { error: 'size「' + text + '」含非整数' };
  if (width % 16 !== 0 || height % 16 !== 0) return { error: 'size「' + text + '」不是 16 的倍数', width, height };
  if (width < 512 || width > 2048 || height < 512 || height > 2048) return { error: 'size「' + text + '」超出 512-2048', width, height };
  return { width, height };
}

/** '778301' → 778301；非法返回 {error}。 */
function parseSeed(raw) {
  const value = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim() === '' ? NaN : String(raw).trim());
  if (!Number.isInteger(value) || value < 0 || value > 2 ** 32 - 1) return { error: 'seed「' + String(raw) + '」不是 0..2^32-1 的整数' };
  return { value };
}

function parseNumber(raw, low, high) {
  const value = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(value) || value < low || value > high) return { error: String(raw) + ' 不在 ' + low + '~' + high };
  return { value };
}

/** 复制一个可能不存在的文件；返回目标路径或 null。 */
function copyIfExists(source, destDir) {
  if (!existsSync(source)) return null;
  const dest = join(destDir, basename(source));
  writeFileSync(dest, readFileSync(source));
  return dest;
}

/**
 * 把 presets.json 迁成 52 份配方。
 * @returns {{migrated:number, droppedPrompt:number, errors:string[], notes:string[], outDir:string, migrationDir:string}}
 */
export function migratePresets(srcPath, outDir, options = {}) {
  const source = srcPath ?? QWEN_PRESETS_SRC;
  const target = outDir ?? QWEN_RECIPES_DIR;
  const migrationDir = options.migrationDir ?? QWEN_MIGRATION_DIR;
  const stamp = options.updatedAt ?? new Date().toISOString();
  const roots = options.loraRoots ?? QWEN_LORA_ROOTS;
  const stateDir = source.replace(/[\\/][^\\/]+$/, '');

  const raw = readFileSync(source, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new ComfyError('预设文件不是合法 JSON：' + source + '（' + (error instanceof Error ? error.message : String(error)) + '）', 500);
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  if (items.length === 0) throw new ComfyError('预设文件里没有 items：' + source, 500);

  mkdirSync(target, { recursive: true });
  mkdirSync(migrationDir, { recursive: true });
  // 留档：原文件逐字节副本 + 旧面板自己留的两份旁证。
  writeFileSync(join(migrationDir, 'presets-raw.json'), raw);
  for (const name of ['presets.json', 'presets.backup.json', 'dropped-preset-prompts.json']) {
    copyIfExists(join(stateDir, name), migrationDir);
  }

  const errors = [];
  const notes = [];
  const refsIndex = {};
  let migrated = 0;
  let droppedPrompt = 0;

  for (const item of items) {
    const id = String(item?.id ?? '');
    const label = String(item?.name ?? id);
    const values = isPlainObject(item?.values) ? item.values : {};
    const resources = isPlainObject(item?.resources) ? item.resources : {};
    const recipeNotes = [];
    if (!SHA32.test(id)) {
      errors.push('预设 ' + label + '：id「' + id + '」不是 32 位十六进制，无法作为配方文件名，已跳过');
      continue;
    }

    // —— prompt：只进 params / 节点 4，不进 values / bind ——
    let prompt = typeof values.prompt === 'string' ? values.prompt : '';
    if (typeof values.prompt === 'string') droppedPrompt += 1;
    if (prompt.trim() === '') {
      errors.push('预设 ' + label + '（' + id + '）：prompt 为空，迁移后不可运行');
    } else if (prompt.length > 16000) {
      errors.push('预设 ' + label + '（' + id + '）：prompt 有 ' + prompt.length + ' 字，超过 16000，已截断');
      prompt = prompt.slice(0, 16000);
    }

    // —— imageMode：turbo → turbo UNET + 8 步；其余按基础 UNET ——
    const imageMode = String(values.imageMode ?? 'default');
    if (imageMode !== 'default' && imageMode !== 'turbo' && imageMode !== 'quality') {
      recipeNotes.push('imageMode「' + imageMode + '」不在 default/turbo 里，按基础档（quality）处理');
    } else if (imageMode === 'quality') {
      recipeNotes.push('imageMode「quality」按基础 UNET 处理（turbo 只认 8 步且不许 LoRA，这条预设带 LoRA）');
    }
    const mode = imageMode === 'turbo' ? 'turbo' : 'quality';

    // —— size ——
    const size = parseSize(values.size);
    let width = size.width ?? 1024;
    let height = size.height ?? 1024;
    if (size.error) {
      errors.push('预设 ' + label + '（' + id + '）：' + size.error + '，已用 1024x1024');
      width = 1024;
      height = 1024;
    }

    // —— seed / steps / guidance / negativePrompt / scheduler ——
    const seed = parseSeed(values.seed);
    let seedValue = seed.value ?? 0;
    if (seed.error) {
      errors.push('预设 ' + label + '（' + id + '）：' + seed.error + '，已用 seed 0');
      seedValue = 0;
    }
    const steps = parseNumber(values.steps, 1, 60);
    let stepsValue = steps.value ?? 40;
    if (steps.error) {
      errors.push('预设 ' + label + '（' + id + '）：steps ' + steps.error + '，已用 40');
      stepsValue = 40;
    }
    const guidance = parseNumber(values.guidance, 1, 10);
    let guidanceValue = guidance.value ?? 1;
    if (guidance.error) {
      errors.push('预设 ' + label + '（' + id + '）：guidance ' + guidance.error + '，已用 1');
      guidanceValue = 1;
    }
    let negative = typeof values.negativePrompt === 'string' ? values.negativePrompt : '';
    if (negative.length > 8000) {
      errors.push('预设 ' + label + '（' + id + '）：negativePrompt 有 ' + negative.length + ' 字，超过 8000，已截断');
      negative = negative.slice(0, 8000);
    }
    let scheduler = String(values.scheduler ?? 'linear');
    if (!QWEN_SCHEDULERS.includes(scheduler)) {
      errors.push('预设 ' + label + '（' + id + '）：scheduler「' + scheduler + '」不在 ' + QWEN_SCHEDULERS.join('/') + ' 里，已用 linear');
      scheduler = 'linear';
    }

    // —— LoRA：fingerprint → dsh/<sha>.safetensors ——
    const loras = [];
    const loraMeta = [];
    const rawLoras = Array.isArray(values.loras) ? values.loras : [];
    rawLoras.forEach((lora, index) => {
      if (!isPlainObject(lora)) {
        errors.push('预设 ' + label + '（' + id + '）：loras[' + index + '] 不是对象，已跳过');
        return;
      }
      const display = String(lora.name ?? (lora.path ? basename(String(lora.path)) : 'loras[' + index + ']'));
      if (lora.enabled === false) {
        recipeNotes.push('LoRA「' + display + '」在预设里是停用状态，未迁移');
        return;
      }
      const resource = resources['lora:' + index] ?? {
        fingerprint: String(lora.fingerprint ?? ''),
        name: display,
      };
      const resolved = resolveQwenLora(lora, resource, { roots });
      if (resolved.error) {
        errors.push('预设 ' + label + '（' + id + '）：' + resolved.error);
        recipeNotes.push('跳过 LoRA「' + display + '」：' + resolved.error);
        return;
      }
      const rawScale = lora.scale ?? lora.strength ?? 1;
      const scale = Number(rawScale);
      if (!Number.isFinite(scale) || scale < 0 || scale > 2) {
        errors.push('预设 ' + label + '（' + id + '）：LoRA「' + display + '」强度「' + String(rawScale) + '」不在 0~2，已用 1');
      }
      const strength = Number.isFinite(scale) && scale >= 0 && scale <= 2 ? scale : 1;
      if (resolved.copies > 1) {
        recipeNotes.push(
          'LoRA「' + display + '」同名 ' + resolved.copies + ' 份（' + resolved.roots.join(', ') + '），文件名即 sha256、' +
            '各份按字节数核对一致（只比了大小，没有逐字节比对）；ComfyUI 只呈现一个键，统一解析为 ' + resolved.name,
        );
      }
      if (resolved.byteMismatch) {
        errors.push(
          '预设 ' + label + '（' + id + '）：LoRA「' + display + '」档案记 ' + resolved.expectedBytes + ' 字节，磁盘上是 ' + resolved.size + ' 字节，按磁盘为准',
        );
      }
      if (resolved.sha) {
        loras.push({ sha: resolved.sha, scale: strength });
        loraMeta.push({ index, nodeId: String(100 + loras.length - 1), name: display, sha: resolved.sha, scale: strength, resolvedName: resolved.name, roots: resolved.roots });
      } else {
        errors.push('预设 ' + label + '（' + id + '）：LoRA「' + display + '」没有 sha256 指纹，无法写成 dsh/<sha>，已跳过');
      }
    });
    if (loras.length > 8) {
      errors.push('预设 ' + label + '（' + id + '）：LoRA 有 ' + loras.length + ' 个，超过 8 个上限，只保留前 8 个');
      loras.length = 8;
      loraMeta.length = 8;
    }

    // —— 参考图 / 掩码 / ControlNet：本任务只记录引用，不造 sha ——
    const additionalIds = Array.isArray(values.additionalSourceIds) ? values.additionalSourceIds.filter(Boolean) : [];
    const sourceId = String(values.sourceId ?? '');
    if (sourceId !== '' || additionalIds.length > 0) {
      recipeNotes.push(
        '参考图来源未上传（sourceId「' + sourceId + '」' + (additionalIds.length > 0 ? '，外加 ' + additionalIds.length + ' 张附加图' : '') +
          '），配方按纯文生图迁移；上传后把 sha 补进 params.source_sha / source_shas 再跑',
      );
    }
    if (typeof values.referenceMode === 'string' && values.referenceMode === 'edit' && sourceId === '') {
      recipeNotes.push('referenceMode「edit」需要参考图，该预设没有参考图，配方按 variation 迁移');
    }
    if (Number.isFinite(Number(values.changeStrength)) && sourceId === '' && additionalIds.length === 0) {
      recipeNotes.push(
        'changeStrength ' + String(values.changeStrength) + ' 未迁移：该预设没有参考图，配方里不能写 change_strength（normalize 会拒）',
      );
    }
    const controlId = String(values.controlId ?? '');
    const maskId = String(values.maskId ?? '');
    if (values.controlEnabled === true && controlId !== '') {
      recipeNotes.push('controlId「' + controlId + '」待上传后才能落 control_sha；本任务只把引用记进 refs-index.json');
    }
    if (values.maskEnabled === true && maskId !== '') {
      recipeNotes.push('maskId「' + maskId + '」待上传后才能落 mask_sha；本任务只把引用记进 refs-index.json');
    }
    refsIndex[id] = {
      sourceId,
      sourceName: String(values.sourceName ?? ''),
      maskId,
    };
    if (controlId !== '') refsIndex[id].controlId = controlId;
    if (String(values.maskSourceId ?? '') !== '') refsIndex[id].maskSourceId = String(values.maskSourceId);

    // —— 组参数 + 建图 ——
    const params = {
      prompt,
      negative_prompt: negative,
      width,
      height,
      steps: mode === 'turbo' ? 8 : stepsValue,
      seed: seedValue,
      guidance: guidanceValue,
      scheduler,
      image_mode: mode,
      loras: loras.map((lora) => ({ sha: lora.sha, scale: lora.scale })),
    };
    let workflow;
    let normalized;
    try {
      normalized = qwenNormalize({ id, ...params });
      workflow = qwenWorkflow(normalized);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      errors.push('预设 ' + label + '（' + id + '）：归一化失败（' + reason + '），已退化为不带 LoRA 的纯文生图');
      recipeNotes.push('归一化失败后降级：' + reason);
      normalized = qwenNormalize({
        id,
        prompt: prompt.trim() === '' ? '（空 prompt 占位）' : prompt,
        width: 1024,
        height: 1024,
        steps: 40,
        seed: seedValue,
        guidance: 1,
        scheduler: 'linear',
        image_mode: 'quality',
      });
      workflow = qwenWorkflow(normalized);
      loras.length = 0;
      loraMeta.length = 0;
    }

    const recipe = {
      id,
      kind: 'image',
      name: label,
      label,
      workflow,
      // bind 只放「一个节点输入就能表达」的参数；steps/scheduler 走 prepare 重算 sigmas。
      bind: {
        width: '5.width',
        height: '5.height',
        seed: '21.noise_seed',
        guidance: '20.cfg',
        negative_prompt: '4.negative_prompt',
      },
      params: (({ id: unused, ...rest }) => rest)(normalized),
      output: { type: 'image' },
      source: {
        presetId: id,
        presetName: label,
        presetRevision: Number(data.revision ?? 0),
        imageMode,
        migratedFrom: 'qwen-studio/state/presets.json',
      },
      qwen: {
        imageMode: mode,
        unetName: mode === 'turbo' ? QWEN_UNET.turbo : QWEN_UNET.default,
        loras: loraMeta,
        notes: recipeNotes,
      },
      updatedAt: stamp,
    };
    writeJson(join(target, id + '.json'), recipe);
    migrated += 1;
    for (const note of recipeNotes) notes.push(id + '：' + note);
  }

  // 引用索引单独落盘：键是原预设 id，值是 {sourceId, sourceName, maskId}（另加非空的 controlId/maskSourceId）。
  writeJson(join(migrationDir, 'refs-index.json'), refsIndex);

  return { migrated, droppedPrompt, errors, notes, outDir: target, migrationDir, items: items.length };
}
