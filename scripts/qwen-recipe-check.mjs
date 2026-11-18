/**
 * Qwen 生图配方自检：不需要运行的 ComfyUI。
 *
 * 覆盖：
 *   1. qwenNormalize + qwenSigmas + qwenWorkflow 与 Python 原件
 *      （backend/qwen_workflow.py 的 normalize/sigmas/graph，Python 3.12 实跑）
 *      在 12 组参数上**逐键全等**——包括 ManualSigmas 的 .10g 字符串与
 *      LoRA / 图片路径的 Windows 反斜杠形态；
 *   2. turbo / default 的 UNET 开关与 8 步强制；
 *   3. normalize 的拒绝矩阵（越界、互斥、编辑模式约束）与 LoRA 的两种引用形态
 *      （{sha, scale} 拼 dsh/<sha>.safetensors；{name, scale} 直接用文件名）；
 *   4. 52 条预设迁移：migrated / droppedPrompt / errors，且每条落地 JSON 的
 *      bind 键集合里都没有 prompt；
 *   5. 真实配方目录可被 loadRecipes 读出且无 prompt 键；内置 qwen-turbo /
 *      qwen-quality 存在。
 *
 * 参考图 fixture 由 comfy-unify/gen-qwen-fixture.py 生成，测试只读。
 *
 *   node scripts/qwen-recipe-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const STATE = join(HOME, 'comfy-studio');
const IMAGE_DIR = join(STATE, 'recipes', 'image');
const PRESETS_SRC = 'C:/Users/xuping/.dsh/qwen-studio/state/presets.json';
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/qwen-graph-expected.json', import.meta.url), 'utf8'));

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const qwen = await import('../recipe-qwen.js');
const { loadRecipes } = await import('../recipes.js');
const comfyApi = await import('../comfy.js');
const { qwenNormalize, qwenSigmas, qwenWorkflow, qwenRecipeFor, qwenValidate, migratePresets, QWEN_UNET } = qwen;

console.log('参考 fixture：scripts/fixtures/qwen-graph-expected.json（Python 原件实跑生成）');

console.log('\n[1] 与 Python graph() 逐键全等（12 组参数）');
for (const name of Object.keys(FIXTURE)) {
  await check(name + '：normalize / sigmas / graph 全等', () => {
    const expected = FIXTURE[name];
    const params = qwenNormalize(expected.input);
    assert.deepEqual(params, expected.params, 'normalize 结果与 Python 不一致');
    assert.deepEqual(qwenSigmas(params), expected.sigmas, 'sigmas 数值与 Python 不一致');
    assert.deepEqual(qwenWorkflow(params), expected.graph, 'graph 与 Python 不一致');
    assert.deepEqual(Object.keys(qwenWorkflow(params)).sort(), Object.keys(expected.graph).sort(), '节点键集合不一致');
  });
}

console.log('\n[2] turbo / default 的 UNET 开关');
await check('turbo → turbo UNET 且 steps 强制 8', () => {
  const params = qwenNormalize({ id: 'a'.repeat(32), prompt: 'x', image_mode: 'turbo', steps: 40 });
  const graph = qwenWorkflow(params);
  assert.equal(graph['1'].inputs.unet_name, QWEN_UNET.turbo);
  assert.equal(params.steps, 8);
  assert.equal(graph['23'].inputs.sigmas, FIXTURE.turbo.graph['23'].inputs.sigmas);
});
await check('quality → 基础 UNET，steps 保留', () => {
  // 注意：image_mode 只有 turbo / quality 两个值。旧预设里的 imageMode「default」
  // 是面板层的写法，落到配方一律是 quality（迁移里就是这么映射的）。
  const params = qwenNormalize({ id: 'a'.repeat(32), prompt: 'x', image_mode: 'quality', steps: 43 });
  assert.equal(qwenWorkflow(params)['1'].inputs.unet_name, QWEN_UNET.default, 'quality 用错了 UNET');
  assert.equal(params.steps, 43, 'quality 的 steps 被改写');
  assert.notEqual(QWEN_UNET.turbo, QWEN_UNET.default);
});
await check("image_mode『default』不是合法值（旧面板的 default 映射成 quality）", () => {
  assert.throws(() => qwenNormalize({ id: 'a'.repeat(32), prompt: 'x', image_mode: 'default' }), /Unknown image mode/i);
});
await check('turbo UNET 文件名与 E: 树里的权重一致', () => {
  assert.equal(QWEN_UNET.turbo, 'qwen_image_2.1_turbo_int8_convrot.safetensors');
  assert.equal(QWEN_UNET.default, 'qwen_image_2.1_int8_convrot.safetensors');
});

console.log('\n[3] normalize 拒绝矩阵');
const base = { id: 'a'.repeat(32), prompt: 'x' };
const rejects = [
  ['未知字段', { ...base, nope: 1 }, /Unknown generation fields/i],
  ['job id 非 32 位十六进制', { ...base, id: 'XYZ' }, /Invalid job id/i],
  ['缺 prompt', { id: 'a'.repeat(32) }, /Prompt required/i],
  ['空 prompt', { ...base, prompt: '   ' }, /Prompt required/i],
  ['width < 512', { ...base, width: 500 }, /Invalid width/i],
  ['width 非 16 倍数', { ...base, width: 1030 }, /multiples of 16/i],
  ['steps 61', { ...base, steps: 61 }, /Invalid steps/i],
  ['steps 0', { ...base, steps: 0 }, /Invalid steps/i],
  ['seed 越界', { ...base, seed: 2 ** 32 }, /Invalid seed/i],
  ['guidance 11', { ...base, guidance: 11 }, /Invalid guidance/i],
  ['scheduler 未知', { ...base, scheduler: 'ddim' }, /Unsupported scheduler/i],
  ['source_shas 只给 1 张', { ...base, source_shas: ['c'.repeat(64)], reference_mode: 'edit' }, /2-8 image hashes/i],
  ['source_sha 与 source_shas 并存', { ...base, source_sha: 'c'.repeat(64), source_shas: ['c'.repeat(64), 'd'.repeat(64)] }, /cannot both be set/i],
  ['mask 无 source', { ...base, mask_sha: 'f'.repeat(64) }, /Mask requires source/i],
  ['change_strength 无 source', { ...base, change_strength: 0.5 }, /change_strength requires an unmasked source/i],
  ['change_strength 带 mask', { ...base, source_sha: 'c'.repeat(64), mask_sha: 'f'.repeat(64), change_strength: 0.5 }, /unmasked source/i],
  ['controlnet_strength 无 control', { ...base, controlnet_strength: 0.5 }, /Control strength requires control image/i],
  ['edit 无 source', { ...base, reference_mode: 'edit' }, /Native reference edit requires source/i],
  ['edit 带 mask', { ...base, source_sha: 'c'.repeat(64), mask_sha: 'f'.repeat(64), reference_mode: 'edit' }, /Native reference edit requires source/i],
  ['edit 用非线性 scheduler', { ...base, source_sha: 'c'.repeat(64), reference_mode: 'edit', scheduler: 'seedvr2_euler' }, /Native reference edit requires source/i],
  ['edit 尺寸非 32 倍数', { ...base, source_sha: 'c'.repeat(64), reference_mode: 'edit', width: 1040, height: 1024 }, /Native reference edit requires source/i],
  ['control 用非线性 scheduler', { ...base, control_sha: 'e'.repeat(64), controlnet_strength: 1, scheduler: 'seedvr2_euler' }, /require linear scheduler/i],
  ['turbo 带 LoRA', { ...base, image_mode: 'turbo', loras: [{ sha: 'a'.repeat(64), scale: 0.5 }] }, /Turbo preset supports plain text-to-image only/i],
  ['turbo 带负向词', { ...base, image_mode: 'turbo', negative_prompt: 'bad' }, /Turbo preset supports plain text-to-image only/i],
  ['turbo 带参考图', { ...base, image_mode: 'turbo', source_sha: 'c'.repeat(64) }, /Turbo preset supports plain text-to-image only/i],
  ['LoRA 超过 8 个', { ...base, loras: Array.from({ length: 9 }, () => ({ sha: 'a'.repeat(64), scale: 0.5 })) }, /At most 8 LoRAs/i],
  ['LoRA sha 非法', { ...base, loras: [{ sha: 'short', scale: 0.5 }] }, /Invalid LoRA reference/i],
  ['LoRA 强度越界', { ...base, loras: [{ sha: 'a'.repeat(64), scale: 3 }] }, /Invalid LoRA strength/i],
  ['未知 image_mode', { ...base, image_mode: 'fast' }, /Unknown image mode/i],
  ['多图但非 edit', { ...base, source_shas: ['c'.repeat(64), 'd'.repeat(64)] }, /require reference_mode=edit/i],
];
for (const [label, input, pattern] of rejects) {
  await check('拒绝：' + label, () => {
    assert.throws(() => qwenNormalize(input), pattern);
  });
}

console.log('\n[3b] LoRA 引用两种形态（{sha} 与 {name}）');
const loraNodeOf = (params) => Object.values(qwenWorkflow(params)).find((node) => node.class_type === 'DSHQwenLoraLoader');
await check('{sha, scale} 仍拼成 dsh/<sha>.safetensors（迁移配方不用改）', () => {
  const params = qwenNormalize({ ...base, loras: [{ sha: 'a'.repeat(64), scale: 0.5 }] });
  const lora = loraNodeOf(params);
  assert.ok(lora, '没有生成 LoRA 节点');
  const separator = process.platform === 'win32' ? '\\' : '/';
  assert.equal(lora.inputs.lora_name, 'dsh' + separator + 'a'.repeat(64) + '.safetensors');
  assert.equal(lora.inputs.strength_model, 0.5);
});
await check('{name, scale} 直接把文件名当 lora_name（裸名 / cnface\\ 子目录名都行）', () => {
  for (const name of [
    'Eros_beta6mix_Lora.safetensors',
    'cnface\\cnface_qwen21_lora_v11.safetensors',
    'Qwen-Image-2.1 NSFW Image Edit.safetensors',
  ]) {
    const params = qwenNormalize({ ...base, loras: [{ name, scale: 0.7 }] });
    const lora = loraNodeOf(params);
    assert.ok(lora, '没有生成 LoRA 节点：' + name);
    assert.equal(lora.inputs.lora_name, name, '名字被改写：' + name);
    assert.equal(lora.inputs.strength_model, 0.7);
  }
});
await check('名字带 .. 一律 Invalid LoRA name', () => {
  for (const name of ['../models/evil.safetensors', 'a/../../b.safetensors', 'a\\..\\b.safetensors']) {
    assert.throws(() => qwenNormalize({ ...base, loras: [{ name, scale: 0.5 }] }), /Invalid LoRA name/i, '没拒：' + name);
  }
});
await check('绝对路径的名字一律 Invalid LoRA name', () => {
  for (const name of ['C:/models/x.safetensors', 'c:\\models\\x.safetensors', '/models/x.safetensors', '\\\\server\\share\\x.safetensors']) {
    assert.throws(() => qwenNormalize({ ...base, loras: [{ name, scale: 0.5 }] }), /Invalid LoRA name/i, '没拒：' + name);
  }
});
await check('sha 与 name 同时给、或键名不是这两种，都算 Invalid LoRA reference', () => {
  assert.throws(() => qwenNormalize({ ...base, loras: [{ sha: 'a'.repeat(64), name: 'x.safetensors', scale: 0.5 }] }), /Invalid LoRA reference/i);
  assert.throws(() => qwenNormalize({ ...base, loras: [{ path: 'x.safetensors', scale: 0.5 }] }), /Invalid LoRA reference/i);
  assert.throws(() => qwenNormalize({ ...base, loras: [{ name: 'x.safetensors', scale: 0.5, extra: 1 }] }), /Invalid LoRA reference/i);
});

console.log('\n[4] 52 条预设迁移（临时目录）');
const source = JSON.parse(readFileSync(PRESETS_SRC, 'utf8'));
const tempRoot = mkdtempSync(join(tmpdir(), 'qwen-migrate-'));
const tempOut = join(tempRoot, 'recipes');
const tempMigration = join(tempRoot, 'migration');
let report;
await check('migrated === 52 且 droppedPrompt === 52', () => {
  report = migratePresets(PRESETS_SRC, tempOut, { migrationDir: tempMigration });
  assert.equal(report.migrated, 52);
  assert.equal(report.droppedPrompt, 52);
});
await check('errors 点名两处真实缺陷：空 seed 与缺失的 LoRA 文件', () => {
  // 实测数据里正好两处，不是「预期 0」：
  //   1) 865c03e6…（裸体三视图-面部锁定）的 seed 是空字符串 "";
  //   2) 8dec81f4…（NSFW-L3_undress_edit）引用的 Qwen-Image-2.1 NSFW Image Edit.safetensors
  //      （sha 9c143cbf…，83943552 字节）在三个挂载树里都没有落盘。
  // 两处都按规矩记进 errors[] 并降级，不静默丢。
  assert.equal(report.errors.length, 2, 'errors 条数不对：' + JSON.stringify(report.errors));
  assert.ok(report.errors.some((line) => line.includes('Qwen-Image-2.1 NSFW Image Edit.safetensors')), 'errors 没点名缺失的 LoRA');
  assert.ok(report.errors.some((line) => line.includes('865c03e62bdb430dafef1ee4f8994ff8') && /seed/.test(line)), 'errors 没点名空 seed');
});
await check('落地 52 个 JSON，id 与文件名一致', () => {
  const files = readdirSync(tempOut).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 52);
  for (const item of source.items) {
    const file = join(tempOut, item.id + '.json');
    assert.ok(existsSync(file), '缺文件 ' + file);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(data.id, item.id, data.id + ' 与文件名不一致');
    assert.equal(data.kind, 'image');
    assert.equal(data.output.type, 'image');
    assert.equal(data.name, item.name, '预设名丢了');
  }
});
await check('每条 bind 键集合无 prompt，values 也不存在 prompt', () => {
  for (const item of source.items) {
    const data = JSON.parse(readFileSync(join(tempOut, item.id + '.json'), 'utf8'));
    assert.equal(Object.hasOwn(data.bind, 'prompt'), false, item.id + ' 的 bind 里有 prompt');
    if (data.values !== undefined) {
      assert.equal(Object.hasOwn(data.values, 'prompt'), false, item.id + ' 的 values 里有 prompt');
    }
    assert.equal(Object.hasOwn(data.params, 'prompt'), true, item.id + ' 的 params 里没有 prompt');
    assert.equal(typeof data.params.prompt, 'string', item.id + ' 的 params.prompt 不是字符串');
  }
});
await check('prompt 只落在 params 与节点 4，且逐条与原预设一致', () => {
  for (const item of source.items) {
    const data = JSON.parse(readFileSync(join(tempOut, item.id + '.json'), 'utf8'));
    assert.equal(data.params.prompt, item.values.prompt, item.id + ' 的 prompt 被改写');
    assert.equal(data.workflow['4'].inputs.prompt, item.values.prompt, item.id + ' 的节点 4 prompt 不一致');
    assert.equal(data.workflow['4'].class_type, 'TextEncodeQwenImage21');
  }
});
await check('LoRA 按指纹解析成 dsh/<sha>.safetensors', () => {
  for (const item of source.items) {
    const data = JSON.parse(readFileSync(join(tempOut, item.id + '.json'), 'utf8'));
    const resolved = data.qwen.loras;
    assert.ok(Array.isArray(resolved), item.id + ' 缺 qwen.loras');
    for (const lora of resolved) {
      const node = data.workflow[lora.nodeId];
      assert.equal(node.class_type, 'DSHQwenLoraLoader');
      assert.equal(node.inputs.lora_name, 'dsh\\' + lora.sha + '.safetensors', item.id + ' 的 LoRA 路径不是 dsh/<sha>');
      assert.equal(node.inputs.strength_model, lora.scale);
      assert.equal(lora.sha.length, 64);
    }
  }
});
await check('缺 LoRA 的预设少一个 LoRA 节点，且记录在 notes/errors', () => {
  const broken = source.items.find((item) => item.id === '8dec81f499cb4af6a68e0b250e9c2268');
  assert.ok(broken, '样本预设不在了');
  const data = JSON.parse(readFileSync(join(tempOut, broken.id + '.json'), 'utf8'));
  assert.equal(data.qwen.loras.length, broken.values.loras.length - 1, '缺失的 LoRA 没有被跳过');
  assert.ok(data.qwen.notes.some((line) => /NSFW Image Edit/.test(line)), 'notes 没记缺失的 LoRA');
  assert.equal(data.params.loras.length, broken.values.loras.length - 1);
});
await check('size 拆成 width/height 且都是 16 的倍数', () => {
  for (const item of source.items) {
    const data = JSON.parse(readFileSync(join(tempOut, item.id + '.json'), 'utf8'));
    const [w, h] = item.values.size.split('x').map(Number);
    assert.equal(data.params.width, w);
    assert.equal(data.params.height, h);
    assert.equal(w % 16, 0);
    assert.equal(h % 16, 0);
    assert.equal(data.workflow['5'].inputs.width, w);
    assert.equal(data.workflow['5'].inputs.height, h);
  }
});
await check('seed 字符串转数字、guidance 落 cfg、负向词落节点 4', () => {
  for (const item of source.items) {
    const data = JSON.parse(readFileSync(join(tempOut, item.id + '.json'), 'utf8'));
    assert.equal(typeof data.params.seed, 'number');
    assert.equal(data.params.seed, Number(item.values.seed));
    assert.equal(data.workflow['21'].inputs.noise_seed, Number(item.values.seed));
    assert.equal(data.params.guidance, item.values.guidance);
    assert.equal(data.workflow['20'].inputs.cfg, item.values.guidance);
    assert.equal(data.workflow['4'].inputs.negative_prompt, item.values.negativePrompt);
  }
});
await check('refs-index.json 与 presets-raw.json 落盘', () => {
  const refs = JSON.parse(readFileSync(join(tempMigration, 'refs-index.json'), 'utf8'));
  assert.equal(Object.keys(refs).length, 52);
  for (const item of source.items) {
    const entry = refs[item.id];
    assert.ok(entry, 'refs-index 缺 ' + item.id);
    assert.equal(Object.hasOwn(entry, 'sourceId'), true);
    assert.equal(Object.hasOwn(entry, 'sourceName'), true);
    assert.equal(Object.hasOwn(entry, 'maskId'), true);
  }
  const raw = JSON.parse(readFileSync(join(tempMigration, 'presets-raw.json'), 'utf8'));
  assert.deepEqual(raw, source, 'presets-raw.json 不是原文件逐字节副本');
});
await check('changeStrength 无参考图时不写进配方，但记进 notes', () => {
  const sample = source.items.find((item) => !item.values.sourceId);
  const data = JSON.parse(readFileSync(join(tempOut, sample.id + '.json'), 'utf8'));
  assert.equal(Object.hasOwn(data.params, 'change_strength'), false, '无参考图却写了 change_strength');
  assert.ok(data.qwen.notes.some((line) => /changeStrength/i.test(line)), 'notes 没记 changeStrength');
});
rmSync(tempRoot, { recursive: true, force: true });

console.log('\n[5] 真实配方目录（只读）');
await check('52 条迁移配方都在 ~/.dsh/comfy-studio/recipes/image 里', () => {
  for (const item of source.items) {
    assert.ok(existsSync(join(IMAGE_DIR, item.id + '.json')), '缺 ' + item.id + '.json');
  }
});
await check('loadRecipes("image") 能读出全部 52 条且无解析错误', () => {
  const items = loadRecipes('image');
  const ids = new Set(items.map((entry) => entry.id));
  for (const item of source.items) assert.ok(ids.has(item.id), 'loadRecipes 读不到 ' + item.id);
  const relevant = (items.errors ?? []).filter((line) => !line.includes('selfcheck'));
  assert.deepEqual(relevant, [], 'loadRecipes 报了错：' + relevant.join(' | '));
});
await check('52 条迁移配方的 prompt 只落在节点 4，bind.prompt 恰好指向同一处', () => {
  // 迁移不变量「现在为真」的形态：prompt 只允许出现在文本编码节点的 prompt 输入上，
  // 而 bind.prompt 是创作台写它的唯一通道；两者必须指向同一处，任何一侧漂移都是静默失效。
  const presetIds = new Set(source.items.map((item) => item.id));
  const items = loadRecipes('image');
  let checked = 0;
  for (const entry of items) {
    if (!presetIds.has(entry.id)) continue;
    checked += 1;
    const carriers = Object.entries(entry.workflow ?? {})
      .filter(([, node]) => node && node.inputs && Object.hasOwn(node.inputs, 'prompt'))
      .map(([id]) => id);
    assert.deepEqual(carriers, ['4'], entry.id + ' 的 prompt 出现在节点 ' + carriers.join(',') + '，应只有 4');
    assert.equal(entry.workflow['4'].inputs.prompt, entry.params.prompt, entry.id + ' 的节点 4 prompt 与 params 不一致');
    assert.equal(entry.bind?.prompt, '4.prompt', entry.id + ' 的 bind.prompt 必须指向节点 4 的 prompt 输入');
    assert.equal(Object.hasOwn(entry, 'values'), false, entry.id + ' 多出了 values（prompt 的旁路存放）');
    assert.equal(typeof entry.params?.prompt, 'string', entry.id + ' 的 params.prompt 不是字符串');
  }
  assert.equal(checked, 52, '实际查到的迁移配方不是 52 条：' + checked);
});
await check('调用方传的 prompt 会穿过 qwenPrepare 落到文本编码节点的 prompt 输入', async () => {
  const { qwenPrepare } = qwen;
  const item = source.items[0];
  const recipe = JSON.parse(readFileSync(join(IMAGE_DIR, item.id + '.json'), 'utf8'));
  const callerPrompt = '调用方 prompt · ' + item.id + ' · 只该出现在这条断言里';
  assert.notEqual(callerPrompt, recipe.params.prompt, '样本 prompt 与默认值相同，这条断言没有区分度');
  // 断言对象是重建出来的图，不是配方文件：配方文件里当然还是默认 prompt。
  const workflow = { 1: { class_type: 'placeholder', inputs: {} } };
  await qwenPrepare({ recipe, workflow, params: { prompt: callerPrompt } });
  assert.equal(workflow['4'].class_type, 'TextEncodeQwenImage21');
  assert.equal(workflow['4'].inputs.prompt, callerPrompt, '调用方 prompt 没落到节点 4 的 prompt 输入');
  // 反向：不传 prompt 时必须落回配方自己的 params.prompt（覆盖口不许吃掉默认值）。
  const fallback = { 1: { class_type: 'placeholder', inputs: {} } };
  await qwenPrepare({ recipe, workflow: fallback, params: {} });
  assert.equal(fallback['4'].inputs.prompt, recipe.params.prompt);
});
await check('内置 qwen-turbo / qwen-quality 存在且 prompt 可覆盖', () => {
  const turbo = qwenRecipeFor('turbo');
  assert.equal(turbo.kind, 'image');
  assert.equal(turbo.output.type, 'image');
  assert.equal(typeof turbo.bind.prompt, 'string', '内置 turbo 必须能覆盖 prompt（Step 6 要传 prompt）');
  assert.equal(turbo.workflow['1'].inputs.unet_name, QWEN_UNET.turbo);
  assert.ok(existsSync(join(IMAGE_DIR, turbo.id + '.json')), '内置 turbo 配方没落盘');
  assert.ok(existsSync(join(IMAGE_DIR, qwenRecipeFor('quality').id + '.json')), '内置 quality 配方没落盘');
});
await check("qwenRecipeFor('bad') 抛错并列出允许值", () => {
  assert.throws(() => qwenRecipeFor('bad'), (error) => /turbo/.test(error.message) && /quality/.test(error.message));
});

console.log('\n[7] prepare / validate 钩子（不联网）');
await check('prepare 用 seedvr2 重算 sigmas，结果与 Python fixture 逐字相同', async () => {
  const { qwenPrepare } = qwen;
  const item = source.items[0];
  const recipe = JSON.parse(readFileSync(join(IMAGE_DIR, item.id + '.json'), 'utf8'));
  const workflow = JSON.parse(JSON.stringify(recipe.workflow));
  // fixture 里 seedvr2 那组是 768x1344 / 30 步：把这三个参数一起换掉才有可比性。
  await qwenPrepare({ recipe, workflow, params: { width: 768, height: 1344, steps: 30, scheduler: 'seedvr2_euler' } });
  assert.equal(workflow['23'].inputs.sigmas, FIXTURE.seedvr2.graph['23'].inputs.sigmas, 'prepare 重算的 sigmas 与 Python 不一致');
  assert.equal(workflow['5'].inputs.width, 768);
  assert.equal(workflow['5'].inputs.height, 1344);
  assert.deepEqual(Object.keys(workflow).sort(), Object.keys(recipe.workflow).sort(), 'prepare 不该增删节点');
});
await check('有参考图的配方能被再次 normalize（单图 / 多图都不撞互斥）', () => {
  const { qwenValidate, qwenPrepare } = qwen;
  const single = qwenValidate({ recipe: { id: 'r-single', qwen: {}, params: { prompt: 'x', source_sha: 'c'.repeat(64) } }, params: {} });
  assert.equal(single, undefined);
  const multi = qwenValidate({ recipe: { id: 'r-multi', qwen: {}, params: { prompt: 'x', source_shas: ['c'.repeat(64), 'd'.repeat(64)], reference_mode: 'edit' } }, params: {} });
  assert.equal(multi, undefined);
  const prepared = { 1: { class_type: 'X', inputs: {} } };
  return qwenPrepare({ recipe: { id: 'r-multi', qwen: {}, params: { prompt: 'x', source_shas: ['c'.repeat(64), 'd'.repeat(64)], reference_mode: 'edit' } }, workflow: prepared, params: {} }).then(() => {
    assert.ok(prepared['4'].inputs['images.image_1'], 'edit 模式没有把两张参考图接上');
    assert.ok(prepared['4'].inputs['images.image_2'], 'edit 模式没有把第二张参考图接上');
  });
});
await check('prepare 用 fixture 的 edit 参数重建出与 Python 完全一致的图', async () => {
  const { qwenPrepare } = qwen;
  const workflow = { 1: { class_type: 'placeholder', inputs: {} } };
  // 配方 id 决定 SaveImage.filename_prefix：用 fixture 自己的 id，否则 prefix 不同、图不全等。
  await qwenPrepare({ recipe: { id: FIXTURE.reference_edit_2.input.id, qwen: {}, params: {} }, workflow, params: { ...FIXTURE.reference_edit_2.input } });
  assert.deepEqual(workflow, FIXTURE.reference_edit_2.graph, 'edit 模式重建的图与 Python 不一致');
});
await check('prepare 是幂等的：同参数跑两次结果相同', async () => {
  const { qwenPrepare } = qwen;
  const item = source.items[1];
  const recipe = JSON.parse(readFileSync(join(IMAGE_DIR, item.id + '.json'), 'utf8'));
  const workflow = JSON.parse(JSON.stringify(recipe.workflow));
  await qwenPrepare({ recipe, workflow, params: { steps: 12 } });
  const once = workflow['23'].inputs.sigmas;
  await qwenPrepare({ recipe, workflow, params: { steps: 12 } });
  assert.equal(workflow['23'].inputs.sigmas, once);
});
await check('validate 对越界 steps 抛错，对合法参数放行', () => {
  const { qwenValidate } = qwen;
  const recipe = JSON.parse(readFileSync(join(IMAGE_DIR, source.items[0].id + '.json'), 'utf8'));
  assert.throws(() => qwenValidate({ recipe, params: { steps: 61 } }), /Invalid steps/i);
  assert.equal(qwenValidate({ recipe, params: { steps: 30 } }), undefined);
});
await check('非 qwen 配方两个钩子都原样放行（不影响 h3）', async () => {
  const { qwenValidate, qwenPrepare } = qwen;
  const workflow = { 1: { class_type: 'KSampler', inputs: { seed: 1 } } };
  const snapshot = JSON.stringify(workflow);
  qwenValidate({ recipe: { id: 'h3-turbo480', h3: { preset: 'turbo480' } }, params: { steps: 999 } });
  await qwenPrepare({ recipe: { id: 'h3-turbo480', h3: {} }, workflow, params: {} });
  assert.equal(JSON.stringify(workflow), snapshot, 'qwen 钩子动了非 qwen 配方的工作流');
});

console.log('\n[8] 校验器认自动增长组（COMFY_AUTOGROW）');
const AUTOGROW_SCHEMA = {
  TextEncodeQwenImage21: {
    input: {
      required: {
        clip: ['CLIP', {}],
        prompt: ['STRING', {}],
        negative_prompt: ['STRING', {}],
        resolution: ['INT', { default: 1024, min: 0, max: 4096, step: 32 }],
        images: ['COMFY_AUTOGROW_V3', {
          template: { input: { required: { image: ['IMAGE', {}] } }, names: ['image_1', 'image_2', 'image_3'], min: 0 },
        }],
      },
      optional: { vae: ['VAE', {}] },
    },
    output: ['CONDITIONING', 'CONDITIONING', 'LATENT'],
  },
  CLIPLoader: { input: { required: { clip_name: [['a.safetensors'], {}], type: ['STRING', {}] } }, output: ['CLIP'] },
};
// 真实链路里 schema 先过 compactObjectInfo，template 会被压成 autogrow 元数据；
// 只测裸 tuple 会漏掉这一层（本任务第一次修就漏在这）。两种形态都测。
const COMPACT_SCHEMA = comfyApi.compactObjectInfo(AUTOGROW_SCHEMA);
await check('compactObjectInfo 把 autogrow 的 names / min 带过来了', () => {
  const spec = COMPACT_SCHEMA.TextEncodeQwenImage21.input.required.images;
  assert.equal(spec.type, 'COMFY_AUTOGROW_V3');
  assert.deepEqual(spec.autogrow.names, ['image_1', 'image_2', 'image_3']);
  assert.equal(spec.autogrow.min, 0);
});
await check('真实链路（压缩后的 schema）也不再误报缺 images', () => {
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 1024 } },
  };
  const report = comfyApi.validateWorkflow(workflow, COMPACT_SCHEMA);
  assert.deepEqual(report.errors, [], '压缩后的 schema 仍误报：' + report.errors.join(' | '));
});
await check('template.min = 0 时整组省略不报错（Python graph() 就是不写）', () => {
  const { validateWorkflow } = comfyApi;
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 1024 } },
  };
  const report = validateWorkflow(workflow, AUTOGROW_SCHEMA);
  assert.deepEqual(report.errors, [], '整组省略被判成缺必填：' + report.errors.join(' | '));
});
await check('images.image_1 这类槽位名不再当成「不在 schema 中」', () => {
  const { validateWorkflow } = comfyApi;
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 0, 'images.image_1': ['1', 0] } },
  };
  const report = validateWorkflow(workflow, AUTOGROW_SCHEMA);
  assert.deepEqual(report.errors, []);
  assert.equal(report.warnings.some((line) => line.includes('不在 schema 中')), false, '槽位名被误报：' + report.warnings.join(' | '));
});
await check('template.min = 1 时仍然要求至少一项', () => {
  const { validateWorkflow } = comfyApi;
  const schema = JSON.parse(JSON.stringify(AUTOGROW_SCHEMA));
  schema.TextEncodeQwenImage21.input.required.images[1].template.min = 1;
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 1024 } },
  };
  const report = validateWorkflow(workflow, schema);
  assert.ok(report.errors.some((line) => line.includes('images')), 'min=1 的组没报错：' + report.errors.join(' | '));
});
await check('真正缺必填（clip）照样报错', () => {
  const { validateWorkflow } = comfyApi;
  const workflow = { 4: { class_type: 'TextEncodeQwenImage21', inputs: { prompt: 'x', negative_prompt: '', resolution: 1024 } } };
  const report = validateWorkflow(workflow, AUTOGROW_SCHEMA);
  assert.ok(report.errors.some((line) => line.includes('缺少必填输入 clip')), '真缺 clip 没报：' + report.errors.join(' | '));
});

console.log('\n[5b] Task 9 的 Minor 回归');
await check('run 路径上单元素 source_shas 被拒（Python 同样 raise），不再静默丢成纯文生图', () => {
  assert.throws(
    () => qwenValidate({ recipe: { id: 'r-1sha', qwen: {}, params: {} }, params: { prompt: 'x', source_shas: ['c'.repeat(64)], reference_mode: 'edit' } }),
    /2-8 image hashes/i,
  );
});
await check('driver 的 buildRunParams 对缺省 flag 不产生 NaN（NaN 曾冒充 seed 报假错）', async () => {
  const driver = await import('../scripts/swap-driver.mjs');
  const params = driver.buildRunParams(['--recipe', 'qwen-turbo', '--width', '512']);
  assert.equal(params.width, 512);
  assert.equal('seed' in params, false, 'seed 没给却出现在 params 里：' + JSON.stringify(params));
  assert.equal(
    Object.values(params).some((value) => typeof value === 'number' && Number.isNaN(value)),
    false,
    'params 里混进了 NaN：' + JSON.stringify(params),
  );
  assert.deepEqual(driver.buildRunParams(['--recipe', 'x', '--seed', '7', '--steps', '8']), { seed: 7, steps: 8 });
});
await check('NaN 参数必须响亮失败（不能悄悄变成 0 继续跑）', () => {
  assert.throws(() => qwenNormalize({ id: 'a'.repeat(32), prompt: 'x', seed: Number.NaN }), /Invalid seed/i);
  assert.throws(() => qwenNormalize({ id: 'a'.repeat(32), prompt: 'x', width: Number.NaN }), /Invalid width/i);
});
await check('内置配方的 bind 不再带 steps（steps 只属于 params，由 prepare 重算 sigmas）', () => {
  const recipe = qwenRecipeFor('turbo');
  assert.equal('steps' in recipe.bind, false, 'bind 里还有 steps：' + JSON.stringify(recipe.bind));
  assert.equal(typeof recipe.params.steps, 'number');
  assert.equal('steps' in qwenRecipeFor('quality').bind, false);
});
await check('同名多份 LoRA 的 note 只声明「按字节数核对」，不再声称比过 sha256', () => {
  const source = readFileSync(new URL('../recipe-qwen.js', import.meta.url), 'utf8');
  assert.equal(/字节相同/.test(source), false, 'note 仍声称字节相同（代码只比了大小）');
  assert.ok(/按字节数核对/.test(source), 'note 没写清到底核对了什么');
});
await check('自动增长组的槽位值也要按连线校验：指向不存在的节点要报错', () => {
  const { validateWorkflow } = comfyApi;
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 1024, 'images.image_1': ['999', 0] } },
  };
  const report = validateWorkflow(workflow, AUTOGROW_SCHEMA);
  assert.ok(report.errors.some((line) => line.includes('999')), '自动增长组的坏连线被放过：' + report.errors.join(' | '));
});
await check('自动增长组的槽位值合法连线时不误报', () => {
  const { validateWorkflow } = comfyApi;
  const workflow = {
    1: { class_type: 'CLIPLoader', inputs: { clip_name: 'a.safetensors', type: 'qwen_image' } },
    4: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['1', 0], prompt: 'x', negative_prompt: '', resolution: 1024, 'images.image_1': ['1', 0] } },
  };
  const report = validateWorkflow(workflow, AUTOGROW_SCHEMA);
  assert.deepEqual(report.errors, [], '合法连线被误报：' + report.errors.join(' | '));
});

console.log('\n[6] 静态接线');
await check('package.json files 含 recipe-qwen.js', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('recipe-qwen.js'), 'package.json files 缺 recipe-qwen.js');
});
await check('index.js 把 qwen 的 validate / prepare 接进 comfy_recipe_run', () => {
  const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.ok(/from '\.\/recipe-qwen\.js'/.test(index), 'index.js 没 import recipe-qwen.js');
  assert.ok(/qwenPrepare/.test(index), 'index.js 没引 qwenPrepare');
  assert.ok(/qwenValidate/.test(index), 'index.js 没引 qwenValidate');
});
await check('migratePresets 幂等：两次迁移到不同临时目录，产物逐字节相同', () => {
  const rootA = mkdtempSync(join(tmpdir(), 'qwen-idem-a-'));
  const rootB = mkdtempSync(join(tmpdir(), 'qwen-idem-b-'));
  try {
    const a = migratePresets(PRESETS_SRC, join(rootA, 'recipes'), { migrationDir: join(rootA, 'migration') });
    const b = migratePresets(PRESETS_SRC, join(rootB, 'recipes'), { migrationDir: join(rootB, 'migration') });
    assert.equal(a.migrated, b.migrated);
    assert.deepEqual(a.errors, b.errors);
    for (const item of source.items) {
      const left = readFileSync(join(rootA, 'recipes', item.id + '.json'), 'utf8').replace(/"updatedAt": "[^"]+"/, '"updatedAt": "-"');
      const right = readFileSync(join(rootB, 'recipes', item.id + '.json'), 'utf8').replace(/"updatedAt": "[^"]+"/, '"updatedAt": "-"');
      assert.equal(left, right, item.id + ' 两次迁移产物不同');
    }
  } finally {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootB, { recursive: true, force: true });
  }
});

console.log('');
if (failures.length > 0) {
  console.log(failures.length + ' 项失败，' + passed + ' 项通过');
  process.exitCode = 1;
} else {
  console.log(passed + ' 项全部通过');
}
