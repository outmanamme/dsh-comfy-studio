/**
 * Swap-test driver: the plugin's own modules, driven from a PowerShell harness.
 *
 *   node scripts/swap-driver.mjs probe
 *   node scripts/swap-driver.mjs stats
 *   node scripts/swap-driver.mjs free --floor 512 --wait 120
 *   node scripts/swap-driver.mjs run --recipe qwen-turbo --prompt x --width 512 --height 512 --steps 8 --seed 7 --wait 900
 *
 * stdout is ONE line of JSON (the harness parses it); diagnostics go to stderr.
 * probe boots index.js against a mock context so a missing comfy_free is caught
 * before the harness spends GPU time.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { discoverBase, freeModels, freeSettings, makeClient, requireBase, waitForPrompt } from '../comfy.js';
import { RECIPE_PREPARE, RECIPE_VALIDATE, apply } from '../index.js';
import { qwenNormalize, qwenWorkflow } from '../recipe-qwen.js';
import { framesFor, h3RecipeFor } from '../recipe-h3.js';
import { runRecipe } from '../recipes.js';
import { readFile } from 'node:fs/promises';

const [, , command, ...rest] = process.argv;

/**
 * run 子命令的参数装配，单独导出以便单测：曾经因为把 flag() 的 undefined 当成「给了」，
 * 让 Number(undefined)=NaN 混进 params，qwen 侧报 Invalid seed —— 这类回归靠断言挡住，
 * 不靠「下次注意」。
 */
export function buildRunParams(argv) {
  const pick = (name, fallback) => {
    const index = argv.indexOf('--' + name);
    return index >= 0 && index + 1 < argv.length ? argv[index + 1] : fallback;
  };
  const params = {};
  const prompt = pick('prompt');
  if (prompt !== undefined) params.prompt = prompt;
  for (const key of ['width', 'height', 'steps', 'seed', 'duration_seconds']) {
    const value = pick(key);
    if (value === undefined || value === null) continue;
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error('--' + key + ' 不是数字：' + String(value));
    params[key] = number;
  }
  for (const key of ['source_sha', 'reference_mode', 'reference_image']) {
    const value = pick(key);
    if (value !== undefined) params[key] = value;
  }
  const loraSha = pick('lora_sha');
  if (loraSha !== undefined) params.loras = [{ sha: String(loraSha), scale: Number(pick('lora_scale', 1)) }];
  return params;
}

function flag(name, fallback) {
  const index = rest.indexOf('--' + name);
  return index >= 0 && index + 1 < rest.length ? rest[index + 1] : fallback;
}

const quiet = { warn: (m) => process.stderr.write(String(m) + '\n'), info: () => {}, error: () => {} };

async function client() {
  const { base, config } = await discoverBase(false);
  return makeClient(requireBase(base), config.apiKey);
}

async function vram() {
  const stats = await (await client()).systemStats();
  const device = (stats.devices ?? [])[0] ?? {};
  const total = Math.floor(Number(device.vram_total ?? 0) / 1048576);
  const free = Math.floor(Number(device.vram_free ?? 0) / 1048576);
  return { vram_total: total, vram_used: Math.max(0, total - free), vram_free: free };
}

function registeredTools() {
  const tools = [];
  const owner = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {}; },
    get: (name) => services[name],
  };
  const services = {
    webServer: { getOrigin: () => 'http://127.0.0.1:1', register: () => () => {} },
    skills: { register: () => () => {} },
  };
  apply({
    inject: (_names, factory) => factory(owner),
    tools: { register: (definition) => { tools.push(definition); return () => {}; } },
  });
  return tools;
}

function probe() {
  const tools = registeredTools();
  const free = tools.find((tool) => tool.name === 'comfy_free');
  return {
    freeModels: typeof freeModels === 'function',
    tool: free !== undefined,
    toolCount: tools.length,
    description: free?.description ?? '',
  };
}

async function main() {
  if (command === 'probe') return probe();
  if (command === 'stats') return await vram();
  if (command === 'tool') {
    const free = registeredTools().find((item) => item.name === 'comfy_free');
    if (!free) throw new Error('comfy_free 未注册');
    const args = {};
    const floor = flag('floor');
    const wait = flag('wait');
    if (floor !== null) args.floor_mib = Number(floor);
    if (wait !== null) args.wait_seconds = Number(wait);
    const started = Date.now();
    const result = await free.execute(args);
    return { duration_ms: Date.now() - started, args, result };
  }
  if (command === 'free') {
    const settings = freeSettings();
    const floor = Number(flag('floor', settings.floorMiB));
    const wait = Number(flag('wait', settings.waitSeconds));
    const before = await vram();
    const started = Date.now();
    const result = await freeModels(await client(), { floorMiB: floor, timeoutMs: wait * 1000, intervalMs: settings.pollSeconds * 1000, logger: quiet });
    const after = await vram();
    return { ...result, floor_mib: floor, waited_ms: Date.now() - started, before, after, released_mib: before.vram_used - after.vram_used };
  }
  if (command === 'run') {
    const recipe = flag('recipe');
    if (!recipe) throw new Error('缺少 --recipe');
    const params = buildRunParams(rest);
    const waitSeconds = Number(flag('wait', 900));
    const heartbeatSeconds = Number(flag('heartbeat', 20));
    const started = Date.now();
    // H3 首次加载要几分钟，30 秒的默认轮询窗口等不到 /history 落地；
    // 这里把 timeoutMs 原样交给 waitForPrompt，并每 N 秒往 stderr 打一行进度，
    // 让 PowerShell 侧能看见「还在等」而不是一片沉默（C1）。
    const tick = (promptId) => setInterval(() => {
      const seconds = Math.round((Date.now() - started) / 1000);
      process.stderr.write('等待中：' + recipe + ' 任务 ' + promptId + ' 已 ' + seconds + ' 秒（上限 ' + waitSeconds + ' 秒）\n');
    }, Math.max(5, heartbeatSeconds) * 1000);
    const tickingWait = async (client, promptId, options = {}) => {
      const timer = tick(promptId);
      try {
        return await waitForPrompt(client, promptId, options);
      } finally {
        clearInterval(timer);
      }
    };
    try {
      const result = await runRecipe(
        { recipe, ...params, wait_seconds: waitSeconds },
        { validate: RECIPE_VALIDATE, prepare: RECIPE_PREPARE, waitForPrompt: tickingWait },
      );
      const seconds = Math.round((Date.now() - started) / 1000);
      return { status: 'done', recipe, waited_ms: Date.now() - started, waited_s: seconds, wait_limit_s: waitSeconds, ...result };
    } catch (error) {
      return { status: 'error', recipe, waited_ms: Date.now() - started, waited_s: Math.round((Date.now() - started) / 1000), wait_limit_s: waitSeconds, error: String(error?.message ?? error), errors: [String(error?.message ?? error)] };
    }
  }
  if (command === 'frames') {
    // 纯 JS 数 MP4 帧：读 stsz（sample size box）的 sample_count，不依赖 ffprobe（本机 PATH 里没有）。
    const file = flag('file');
    if (!file) throw new Error('缺少 --file');
    const bytes = await readFile(file);
    const at = bytes.indexOf(Buffer.from('stsz', 'latin1'));
    if (at < 0) throw new Error('不是可解析的 MP4：没找到 stsz box');
    const count = bytes.readUInt32BE(at + 12);
    const sampleSize = bytes.readUInt32BE(at + 8);
    return { status: 'ok', file, frames: count, uniform_sample_size: sampleSize, bytes: bytes.length };
  }
  if (command === 'upload') {
    // 把本机图片按 sha256 命名上传到 ComfyUI 的 input/dsh/：LoadImage 的契约是
    // dsh/<sha256(content)>.png，qwen 的 source_sha 与 h3 的参考图都靠这条规则。
    const file = flag('file');
    if (!file) throw new Error('缺少 --file');
    const bytes = await readFile(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const ext = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png'
      : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'jpg' : 'bin';
    const name = sha256 + '.' + ext;
    const form = new FormData();
    form.append('image', new Blob([bytes], { type: ext === 'png' ? 'image/png' : 'image/jpeg' }), name);
    form.append('overwrite', 'true');
    form.append('subfolder', 'dsh');
    form.append('type', 'input');
    const response = await (await client()).raw('/upload/image', { method: 'POST', body: form, timeoutMs: 120000 });
    const text = await response.text();
    if (!response.ok) throw new Error('上传失败 HTTP ' + response.status + '：' + text.slice(0, 200));
    return { status: 'ok', sha256, name, subfolder: 'dsh', bytes: bytes.length, response: text.slice(0, 300) };
  }
  if (command === 'media') {
    // 一个产物文件的客观读数：帧数（MP4 stsz）、时长（ffprobe 优先，缺失时退回 mvhd）、sha256。
    const file = flag('file');
    if (!file) throw new Error('缺少 --file');
    const bytes = await readFile(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let frames;
    const at = bytes.indexOf(Buffer.from('stsz', 'latin1'));
    if (at >= 0) frames = bytes.readUInt32BE(at + 12);
    const out = { status: 'ok', file, sha256, bytes: bytes.length, frames };
    const ffprobe = flag('ffprobe');
    if (ffprobe) {
      const { execFile } = await import('node:child_process');
      const probe = (args) => new Promise((resolve) => {
        execFile(ffprobe, args, { timeout: 60000 }, (error, stdout) => resolve({ error, stdout: String(stdout ?? '') }));
      });
      const duration = await probe(['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
      out.ffprobe_duration_raw = duration.stdout.trim();
      out.duration_s = Number(duration.stdout.trim());
      const count = await probe(['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,r_frame_rate', '-of', 'default=nw=1:nk=1', file]);
      out.ffprobe_frames_raw = count.stdout.trim();
      const parts = count.stdout.trim().split(/\s+/).filter(Boolean);
      out.ffprobe_frames = Number(parts[parts.length - 1]);
      out.r_frame_rate = parts.length > 1 ? parts[0] : undefined;
      if (duration.error) out.ffprobe_error = String(duration.error.message).slice(0, 300);
    } else if (at >= 0) {
      // 退回容器头：mvhd 的 timescale/duration。够判「5 秒 ± 0.5」，但不是 ffprobe。
      const mvhd = bytes.indexOf(Buffer.from('mvhd', 'latin1'));
      if (mvhd >= 0) {
        const version = bytes[mvhd + 4];
        const base = mvhd + 8;
        const timescale = version === 1 ? bytes.readUInt32BE(base + 16) : bytes.readUInt32BE(base + 8);
        const duration = version === 1 ? Number(bytes.readBigUInt64BE(base + 20)) : bytes.readUInt32BE(base + 12);
        out.container_duration_s = timescale > 0 ? duration / timescale : undefined;
      }
    }
    return out;
  }
  if (command === 'view') {
    // 设计 §7-2 的「链路可 /view 打开」：按 promptId 取 /history 里的产物名，
    // 再真去 GET 一次 /view，返回 HTTP 状态与前 8 字节魔数。
    const promptId = flag('prompt');
    if (!promptId) throw new Error('缺少 --prompt');
    const c = await client();
    const history = await (await c.raw('/history/' + encodeURIComponent(promptId), { method: 'GET' })).json();
    const entry = history?.[promptId];
    const outputs = entry?.outputs ?? {};
    const first = Object.values(outputs).flatMap((node) => Object.values(node ?? {})).flat().find((item) => item && item.filename);
    if (!first) return { status: 'missing', promptId, keys: Object.keys(outputs) };
    const query = new URLSearchParams({ filename: first.filename, subfolder: first.subfolder ?? '', type: first.type ?? 'output' });
    const response = await c.raw('/view?' + query.toString(), { method: 'GET' });
    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      status: response.ok ? 'ok' : 'http_error',
      http: response.status,
      filename: first.filename,
      subfolder: first.subfolder ?? '',
      bytes: buffer.length,
      magic: buffer.subarray(0, 8).toString('hex'),
    };
  }
  if (command === 'lora-guard') {
    // 设计 §7-5：喂一个真实存在、但不是 Qwen Image 2.1 适配器的 LoRA，
    // DSHQwenLoraLoader 必须在采样之前抛「did not match any base-model layers」。
    // 不走配方：配方只会把 loras 拼成 dsh/<sha>.safetensors，表达不了任意已有文件名。
    const lora = flag('lora');
    if (!lora) throw new Error('缺少 --lora');
    const strength = Number(flag('strength', 1));
    const waitSeconds = Number(flag('wait', 300));
    const norm = qwenNormalize({
      id: 'a'.repeat(32),
      prompt: 'lora guard probe',
      image_mode: 'turbo',
      steps: 8,
      width: 512,
      height: 512,
      seed: 1,
      guidance: 1,
      scheduler: 'linear',
      negative_prompt: '',
    });
    const graph = qwenWorkflow(norm);
    graph[100] = { class_type: 'DSHQwenLoraLoader', inputs: { model: ['1', 0], lora_name: lora, strength_model: strength } };
    graph[6].inputs.model = ['100', 0];
    const c = await client();
    const queued = await c.submit(graph, {});
    const result = await waitForPrompt(c, queued.promptId, { timeoutMs: waitSeconds * 1000 });
    return {
      status: result.status,
      error: result.error,
      promptId: queued.promptId,
      nodeId: 100,
      lora,
      strength,
      produced: (result.files ?? []).length,
      files: (result.files ?? []).map((f) => f.filename),
    };
  }
  if (command === 'lora-h3') {
    // lora-guard 的反证：同一个 LoRA 接在 H3 的 UNET 上必须真的能跑。
    // 只证明「Qwen 侧会拒」不够 —— 守卫也可能是无差别拒绝，那就不是守卫而是坏节点。
    // H3 模板里本来就有 LoraLoaderModelOnly（15 号），换掉名字、把 length 设成 1 秒即可。
    const lora = flag('lora');
    if (!lora) throw new Error('缺少 --lora');
    const seconds = Number(flag('seconds', 1));
    const strength = Number(flag('strength', 1));
    const waitSeconds = Number(flag('wait', 900));
    const recipe = h3RecipeFor('turbo480');
    const graph = JSON.parse(JSON.stringify(recipe.workflow));
    const loraId = Object.keys(graph).find((key) => graph[key].class_type === 'LoraLoaderModelOnly');
    if (loraId === undefined) throw new Error('H3 模板里没有 LoraLoaderModelOnly 节点');
    graph[loraId].inputs.lora_name = lora;
    graph[loraId].inputs.strength_model = strength;
    graph[recipe.h3.nodeId].inputs.length = framesFor(seconds);
    const c = await client();
    const queued = await c.submit(graph, {});
    const result = await waitForPrompt(c, queued.promptId, { timeoutMs: waitSeconds * 1000 });
    return {
      status: result.status,
      error: result.error,
      promptId: queued.promptId,
      lora,
      frames: framesFor(seconds),
      produced: (result.files ?? []).length,
      files: (result.files ?? []).map((f) => f.filename),
    };
  }
  if (command === 'state') {
    // 网关 /v1/qwen/state：vram_used 是不是在换载后降到阈值内，以它为准（设计 §7-4）。
    const gateway = flag('gateway', 'http://127.0.0.1:19488');
    const key = flag('key', '');
    const response = await fetch(gateway.replace(/\/+$/, '') + '/v1/qwen/state', { headers: key ? { Authorization: 'Bearer ' + key } : {} });
    const body = await response.json().catch(() => ({}));
    return { status: response.ok ? 'ok' : 'http_error', http: response.status, ...body };
  }
  throw new Error('未知命令：' + String(command));
}

// 只有被直接执行时才跑 CLI；被单测 import 时不执行（否则一 import 就跑 main）。
const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main()
    .then((result) => { process.stdout.write(JSON.stringify(result) + '\n'); })
    .catch((error) => {
      process.stderr.write(String(error?.stack ?? error) + '\n');
      process.stdout.write(JSON.stringify({ status: 'error', error: String(error?.message ?? error) }) + '\n');
      process.exitCode = 1;
    });
}