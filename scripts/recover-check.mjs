/**
 * 产物反查自检：不连 ComfyUI，也不碰真实的 ~/.dsh/comfy-studio。
 * 覆盖 PNG tEXt/iTXt 解析、非 PNG 容错、runs 反查（uuid 直读 / 画布产物文件名索引）、
 * recoverWorkflow 的三级优先级，以及「什么都没有」时的诚实态。
 *
 *   node scripts/recover-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-recover-check-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
console.log('临时目录：' + ROOT);

const { parsePngText, findEmbeddedPrompt, findRunForOutput, recoverWorkflow, clearRecoverCache } = await import('../recover.js');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

// ── 夹具 ────────────────────────────────────────────────────────────────────
const STATE = join(ROOT, 'state');          // ~/.dsh/comfy-studio 的替身
const RUNS = join(STATE, 'runs');
const META = join(STATE, 'outputs', '.meta');
const IMAGES = join(ROOT, 'canvas');
for (const dir of [RUNS, META, IMAGES]) mkdirSync(dir, { recursive: true });

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 拼一张最小 PNG：签名 + 若干 (type, data) 块 + IEND。CRC 填 0——解析器不校验它。 */
function pngWith(chunks) {
  const parts = [SIGNATURE];
  for (const [type, data] of chunks) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    parts.push(len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4));
  }
  parts.push(Buffer.alloc(4), Buffer.from('IEND', 'latin1'), Buffer.alloc(4));
  return Buffer.concat(parts);
}

function textChunk(key, value) {
  return Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(value, 'utf8')]);
}

const GRAPH = { '1': { class_type: 'UNETLoader', inputs: { unet_name: 'krea2_turbo_fp8_scaled.safetensors' } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'a red cube' } } };
const UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CANVAS_NAME = 'pic_00001_.png';

// 有侧车的 PNG（配方任务）
const pngWithText = join(IMAGES, UUID + '.png');
writeFileSync(pngWithText, pngWith([['tEXt', textChunk('prompt', JSON.stringify(GRAPH))]]));

// 画布产物：文件名不是 promptId，只能靠 runs 的 outputs 反查
const canvasPng = join(IMAGES, CANVAS_NAME);
writeFileSync(canvasPng, pngWith([['tEXt', textChunk('prompt', JSON.stringify(GRAPH))]]));

// 内嵌 prompt 是坏 JSON
const brokenPng = join(IMAGES, 'broken_00001_.png');
writeFileSync(brokenPng, pngWith([['tEXt', textChunk('prompt', '{"1": {"class_type": ')]]));

// 非 PNG
const notPng = join(IMAGES, 'notes.png');
writeFileSync(notPng, 'this is not a png');

// runs 记录：一条 uuid 任务（有配方），一条画布任务（文件名反查）
writeFileSync(join(RUNS, UUID + '.json'), JSON.stringify({
  promptId: UUID,
  source: 'recipe',
  recipe: 'qwen-turbo',
  params: { prompt: 'a red cube', width: 1024 },
  workflow: GRAPH,
  outputs: { '9': { images: [{ filename: UUID + '.png', subfolder: '', type: 'output' }] } },
}));
writeFileSync(join(RUNS, 'ffffffff-0000-4000-8000-000000000000.json'), JSON.stringify({
  promptId: 'ffffffff-0000-4000-8000-000000000000',
  source: 'canvas',
  recipe: null,
  params: null,
  workflow: { '1': { class_type: 'CheckpointLoaderSimple', inputs: {} } },
  outputs: { '92': { images: [{ filename: CANVAS_NAME, subfolder: 'dsh-h3-video', type: 'output' }] } },
}));

// 同名不同 subfolder 的两条记录：反查不能把它们串号（reviewer I1）
const SAME_A = join(IMAGES, 'alpha', 'same.png');
const SAME_B = join(IMAGES, 'beta', 'same.png');
for (const dir of [join(IMAGES, 'alpha'), join(IMAGES, 'beta')]) mkdirSync(dir, { recursive: true });
writeFileSync(SAME_A, pngWith([]));
writeFileSync(SAME_B, pngWith([]));
const SUB_A = '99999999-1111-4111-8111-111111111111';
const SUB_B = '99999999-2222-4222-8222-222222222222';
writeFileSync(join(RUNS, SUB_A + '.json'), JSON.stringify({
  promptId: SUB_A, source: 'canvas', recipe: null, params: null,
  workflow: { '1': { class_type: 'AlphaOnlyNode', inputs: {} } },
  outputs: { '9': { images: [{ filename: 'same.png', subfolder: 'alpha', type: 'output' }] } },
}));
writeFileSync(join(RUNS, SUB_B + '.json'), JSON.stringify({
  promptId: SUB_B, source: 'canvas', recipe: null, params: null,
  workflow: { '1': { class_type: 'BetaOnlyNode', inputs: {} } },
  outputs: { '9': { images: [{ filename: 'same.png', subfolder: 'beta', type: 'output' }] } },
}));

// 侧车：只有配方与参数，没有节点图
writeFileSync(join(META, UUID + '.json'), JSON.stringify({
  taskId: UUID, recipe: 'qwen-turbo', kind: 'image', params: { prompt: 'a red cube', seed: 7 },
}));

clearRecoverCache();

// ── 用例 ────────────────────────────────────────────────────────────────────
check('parsePngText 读出 tEXt 里的 prompt', () => {
  const chunks = parsePngText(pngWithText);
  assert.ok(chunks !== null, '应解析出文本块');
  assert.ok(typeof chunks.prompt === 'string' && chunks.prompt.includes('UNETLoader'));
});

check('parsePngText 对非 PNG 返回 null', () => {
  assert.equal(parsePngText(notPng), null);
});

check('parsePngText 对不存在的文件返回 null', () => {
  assert.equal(parsePngText(join(ROOT, 'nope.png')), null);
});

check('findRunForOutput：uuid 当 promptId 直读', () => {
  const record = findRunForOutput(STATE, { taskId: UUID, filename: UUID + '.png' });
  assert.ok(record !== undefined, '应命中记录');
  assert.equal(record.source, 'recipe');
});

check('findRunForOutput：画布产物按文件名反查', () => {
  const record = findRunForOutput(STATE, { taskId: 'pic_00001_', filename: CANVAS_NAME, subfolder: 'dsh-h3-video' });
  assert.ok(record !== undefined, '应命中画布记录');
  assert.equal(record.source, 'canvas');
});

check('findRunForOutput：没记录时返回 undefined', () => {
  assert.equal(findRunForOutput(STATE, { taskId: 'nothing', filename: 'nope.png' }), undefined);
});

check('recoverWorkflow：runs 命中，带节点图与配方', () => {
  const out = recoverWorkflow({ file: pngWithText, taskId: UUID, metaDir: META, stateDir: STATE });
  assert.ok(out !== null);
  assert.equal(out.source, 'runs');
  assert.equal(out.promptId, UUID);
  assert.ok(Object.keys(out.workflow).length > 0);
  assert.equal(out.recipe, 'qwen-turbo');
  assert.equal(out.params.seed, 7, '侧车的参数应优先于记录里合并进来的那份');
});

check('recoverWorkflow：画布产物靠 runs 反查，无配方', () => {
  const out = recoverWorkflow({ file: canvasPng, taskId: 'pic_00001_', metaDir: META, stateDir: STATE });
  assert.ok(out !== null);
  assert.equal(out.source, 'runs');
  assert.equal(out.recipe, null);
  assert.ok(out.note.includes('画布任务'));
});

check('recoverWorkflow：没有 runs 时退到 PNG 内嵌 prompt', () => {
  const lonely = join(IMAGES, 'lonely_00001_.png');
  writeFileSync(lonely, pngWith([['tEXt', textChunk('prompt', JSON.stringify(GRAPH))]]));
  const out = recoverWorkflow({ file: lonely, taskId: 'lonely_00001_', metaDir: META, stateDir: STATE });
  assert.ok(out !== null);
  assert.equal(out.source, 'embed');
  assert.equal(out.promptId, null);
  assert.ok(Object.keys(out.workflow).length === 2);
});

check('findRunForOutput：同名不同 subfolder 且没传 subfolder 时宁可不命中，也不串号', () => {
  assert.equal(findRunForOutput(STATE, { filename: 'same.png' }), undefined,
    '两条同名记录时按文件名猜就是赌，必须返回 undefined');
});

check('findRunForOutput：传对 subfolder 时精确命中那一条', () => {
  const beta = findRunForOutput(STATE, { filename: 'same.png', subfolder: 'beta' });
  assert.ok(beta !== undefined);
  assert.equal(beta.promptId, SUB_B);
});

check('recoverWorkflow：按产物所在子目录（生产路径，从 canvasDir 推出）取对工作流', () => {
  const a = recoverWorkflow({ file: SAME_A, metaDir: META, stateDir: STATE, canvasDir: IMAGES });
  assert.ok(a !== null, 'alpha 那份应能反查到');
  assert.ok(Object.keys(a.workflow).includes('1'));
  assert.equal(a.workflow['1'].class_type, 'AlphaOnlyNode', '取到的必须是 alpha 自己的图，不能是 beta 的');

  const b = recoverWorkflow({ file: SAME_B, metaDir: META, stateDir: STATE, canvasDir: IMAGES });
  assert.ok(b !== null);
  assert.equal(b.workflow['1'].class_type, 'BetaOnlyNode');
});

check('recoverWorkflow：没有 subfolder 线索时，同名产物如实返回 null（不猜）', () => {
  // 不传 canvasDir，且 taskId 不是 uuid → 推不出 subfolder → 两条同名 → 不命中
  const out = recoverWorkflow({ file: SAME_A, taskId: 'same', metaDir: META, stateDir: STATE });
  assert.equal(out, null);
});

check('parsePngText：iTXt 块也能读出 prompt', () => {
  // keyword\0 压缩标志(0) 压缩方法(0) 语言(\0) 译名(\0) UTF-8 文本
  const itxt = Buffer.concat([
    Buffer.from('prompt', 'latin1'), Buffer.from([0]),
    Buffer.from([0]), Buffer.from([0]),
    Buffer.from([0]), Buffer.from([0]),
    Buffer.from(JSON.stringify(GRAPH), 'utf8'),
  ]);
  const file = join(IMAGES, 'itxt_00001_.png');
  writeFileSync(file, pngWith([['iTXt', itxt]]));
  const chunks = parsePngText(file);
  assert.ok(chunks !== null);
  assert.ok(typeof chunks.prompt === 'string' && chunks.prompt.includes('UNETLoader'));
});

check('recoverWorkflow：内嵌 prompt 坏 JSON 时降级为 null（不抛）', () => {
  const out = recoverWorkflow({ file: brokenPng, taskId: 'broken_00001_', metaDir: META, stateDir: STATE });
  assert.equal(out, null);
});

check('recoverWorkflow：只有侧车（无节点图、无记录）→ source meta', () => {
  const metaOnly = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';
  writeFileSync(join(META, metaOnly + '.json'), JSON.stringify({ taskId: metaOnly, recipe: 'h3-turbo480', params: { prompt: 'pan' } }));
  const out = recoverWorkflow({ file: join(IMAGES, metaOnly + '.mp4'), taskId: metaOnly, metaDir: META, stateDir: STATE });
  assert.ok(out !== null);
  assert.equal(out.source, 'meta');
  assert.equal(out.workflow, null);
  assert.equal(out.recipe, 'h3-turbo480');
});

check('findEmbeddedPrompt：mp4 容器 udta 里的 prompt 也能读回', () => {
  // ffmpeg 把 metadata 写成裸文本块：这里按真实布局造一个最小 mp4（moov/udta + 长度前缀 + 文本）。
  const payload = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x20]),
    Buffer.from('moov', 'latin1'),
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('udta', 'latin1'),
    Buffer.from([0x00, 0x00, 0x00, 0x0f]),
    Buffer.from('prompt\0', 'latin1'),
    Buffer.from(JSON.stringify(GRAPH), 'utf8'),
  ]);
  const mp4 = join(IMAGES, 'clip_00001_.mp4');
  writeFileSync(mp4, payload);
  const graph = findEmbeddedPrompt(mp4);
  assert.ok(graph !== null, '应从 mp4 里扫出 API 图');
  assert.equal(Object.keys(graph).length, 2);
  const out = recoverWorkflow({ file: mp4, taskId: 'clip_00001_', metaDir: META, stateDir: STATE });
  assert.ok(out !== null);
  assert.equal(out.source, 'embed');
  assert.ok(out.note.includes('内嵌元数据'));
});

check('findEmbeddedPrompt：纯二进制垃圾返回 null', () => {
  const junk = join(IMAGES, 'junk.mp4');
  writeFileSync(junk, Buffer.from([0x00, 0xff, 0x10, 0x42, 0x00, 0x01]));
  assert.equal(findEmbeddedPrompt(junk), null);
});

check('recoverWorkflow：什么都没有 → null', () => {
  const out = recoverWorkflow({ file: join(ROOT, 'ghost.mp4'), taskId: 'ghost', metaDir: META, stateDir: STATE });
  assert.equal(out, null);
});

check('recoverWorkflow：缺 stateDir 也不抛', () => {
  const out = recoverWorkflow({ file: pngWithText, taskId: UUID, metaDir: META });
  assert.ok(out !== null);
  assert.equal(out.source, 'embed', '没有 runs 目录时只能读内嵌 prompt');
});

rmSync(ROOT, { recursive: true, force: true });
console.log('');
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项');
  process.exit(0);
}
console.log('失败 ' + failures.length + ' 项 / 共 ' + (passed + failures.length) + ' 项');
for (const f of failures) console.log('  - ' + f.name + '：' + f.error.message);
process.exit(1);
