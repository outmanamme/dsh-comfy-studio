/**
 * 配方表单 schema 自检：纯函数，不需要运行的 ComfyUI。
 *
 * 覆盖 deriveUi 对三种真实配方形状的推导（qwen-turbo 有 11 个 params、
 * 迁移配方有 params 但 bind 里没有 prompt、h3 没有 params 只有 bind），
 * 以及字符串数字的 coerce、未知键的 typeof 回退、normalizeUi 的拒绝分支、
 * validateAgainstUi 的越界与必填。
 *
 * 真实配方从 ~/.dsh/comfy-studio/recipes 读（DSH_HOME 可覆盖），本脚本只读不写。
 *
 *   node scripts/ui-check.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { FIELD_TYPES, deriveUi, normalizeUi, validateAgainstUi } from '../recipe-ui.js';
import { QWEN_SPEC } from '../recipe-qwen.js';
import { readdirSync } from 'node:fs';

const DATA_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const RECIPES_DIR = join(DATA_HOME, 'comfy-studio', 'recipes');
const QWEN_FILE = join(RECIPES_DIR, 'image', 'qwen-turbo.json');
const MIGRATED_FILE = join(RECIPES_DIR, 'image', '07a2fb2a61f2b35e89b5a18f942f0959.json');
const H3_FILE = join(RECIPES_DIR, 'video', 'h3-turbo480.json');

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

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** key → field 的查找表。 */
function fieldMap(ui) {
  return Object.fromEntries(ui.fields.map((field) => [field.key, field]));
}

console.log('配方目录：' + RECIPES_DIR);

const qwen = readJson(QWEN_FILE);
const migrated = readJson(MIGRATED_FILE);
const h3 = readJson(H3_FILE);

const qwenUi = deriveUi(qwen);
const qwenFields = fieldMap(qwenUi);
const migratedUi = deriveUi(migrated);
const migratedFields = fieldMap(migratedUi);
const h3Ui = deriveUi(h3);
const h3Fields = fieldMap(h3Ui);

// ── 1. 类型集合 ────────────────────────────────────────────────
check('FIELD_TYPES 是规格里的 10 个 token（json = 级联树）', () => {
  assert.deepEqual(FIELD_TYPES, ['textarea', 'text', 'int', 'float', 'bool', 'select', 'seed', 'loras', 'images', 'json']);
});

// ── 2. qwen-turbo：有 params 的常规配方 ────────────────────────
check('qwen-turbo 推出 11 个字段', () => {
  assert.equal(qwenUi.version, 1);
  assert.equal(qwenUi.fields.length, 11);
  assert.deepEqual(qwenUi.fields.map((field) => field.key).sort(), Object.keys(qwen.params).sort());
});

check('qwen-turbo prompt 是 textarea（rows 8、必填、中文标签）', () => {
  const field = qwenFields.prompt;
  assert.equal(field.type, 'textarea');
  assert.equal(field.rows, 8);
  assert.equal(field.required, true);
  assert.equal(field.label, '画面描述');
});

check('qwen-turbo negative_prompt 是 textarea（rows 4、非必填）', () => {
  const field = qwenFields.negative_prompt;
  assert.equal(field.type, 'textarea');
  assert.equal(field.rows, 4);
  assert.notEqual(field.required, true);
});

check('qwen-turbo width 是 int 512–2048 step 16（服务端 qwenNormalize 的真值）', () => {
  const field = qwenFields.width;
  assert.equal(field.type, 'int');
  assert.equal(field.min, QWEN_SPEC.width.min);
  assert.equal(field.max, QWEN_SPEC.width.max);
  assert.equal(field.step, QWEN_SPEC.width.step);
  assert.equal(field.default, 1024);
  assert.equal(field.label, '宽');
});

check('qwen-turbo height 是 int 512–2048 step 16', () => {
  const field = qwenFields.height;
  assert.equal(field.type, 'int');
  assert.equal(field.min, QWEN_SPEC.height.min);
  assert.equal(field.max, QWEN_SPEC.height.max);
  assert.equal(field.step, QWEN_SPEC.height.step);
  assert.equal(field.default, 1024);
  assert.equal(field.label, '高');
});

check('qwen-turbo steps 是 int 1–60', () => {
  const field = qwenFields.steps;
  assert.equal(field.type, 'int');
  assert.equal(field.min, QWEN_SPEC.steps.min);
  assert.equal(field.max, QWEN_SPEC.steps.max);
  assert.equal(field.default, 8);
  assert.equal(field.label, '步数');
});

check('qwen-turbo guidance 是 float 1–10 step 0.05', () => {
  const field = qwenFields.guidance;
  assert.equal(field.type, 'float');
  assert.equal(field.min, QWEN_SPEC.guidance.min);
  assert.equal(field.max, QWEN_SPEC.guidance.max);
  assert.equal(field.step, QWEN_SPEC.guidance.step);
  assert.equal(field.default, 1);
  assert.equal(field.label, '引导强度');
});

check('qwen-turbo seed 是 seed 类型，默认 -1（随机）', () => {
  const field = qwenFields.seed;
  assert.equal(field.type, 'seed');
  assert.equal(field.default, -1);
  assert.equal(field.label, '种子');
});

check('qwen-turbo scheduler 只给 QWEN_SCHEDULERS 的 3 个（不再给服务端必拒的通用 10 项）', () => {
  const field = qwenFields.scheduler;
  assert.equal(field.type, 'select');
  assert.deepEqual(field.options, QWEN_SPEC.schedulers);
  assert.equal(field.options.length, 3);
  assert.deepEqual(field.options, ['linear', 'flow_match_euler_discrete', 'seedvr2_euler']);
  assert.ok(!field.options.includes('normal'), 'normal 会被服务端 Unsupported scheduler 拒掉');
  assert.ok(!field.options.includes('kl_optimal'));
  assert.equal(field.label, '采样器');
});

check('qwen-turbo image_mode 是 select [turbo, quality]', () => {
  const field = qwenFields.image_mode;
  assert.equal(field.type, 'select');
  assert.deepEqual(field.options, ['turbo', 'quality']);
  assert.equal(field.default, 'turbo');
  assert.equal(field.label, '模式');
});

check('qwen-turbo loras 是 loras 类型且最多 4 个', () => {
  const field = qwenFields.loras;
  assert.equal(field.type, 'loras');
  assert.equal(field.max, 4);
  assert.equal(field.label, 'LoRA');
});

check('qwen-turbo source_shas 是 images 类型且最多 8 张', () => {
  const field = qwenFields.source_shas;
  assert.equal(field.type, 'images');
  assert.equal(field.max, 8);
  assert.equal(field.label, '参考图');
});

check('qwen-turbo 字段带配方级 bind', () => {
  assert.equal(qwenFields.prompt.bind, '4.prompt');
  assert.equal(qwenFields.width.bind, '5.width');
  assert.equal(qwenFields.seed.bind, '21.noise_seed');
});

// ── 3. 迁移配方：Task 5 已补上 bind.prompt 覆盖口 ──────────────
check('迁移配方推出 11 个字段（bind.prompt 与 params.prompt 同键，不重复计）', () => {
  assert.equal(migrated.bind.prompt, '4.prompt', '前提：Task 5 迁移给这条配方补了 bind.prompt');
  assert.equal(migratedUi.fields.length, 11);
});

check('迁移配方的 prompt 字段 type=textarea 且带字段级 bind 覆盖（用户改动才生效）', () => {
  const field = migratedFields.prompt;
  assert.ok(field, 'params.prompt 必须能推出字段');
  assert.equal(field.type, 'textarea');
  assert.equal(field.required, true);
  assert.equal(field.default, migrated.params.prompt);
  assert.equal(field.bind, migrated.bind.prompt, 'prompt 字段必须继承 bind.prompt，否则创作台改了也不生效');
});

check('合成配方：prompt 只在 params 里（bind 无 prompt）时仍推出 textarea 且不带 bind', () => {
  const synthetic = {
    params: { prompt: '某段画面描述' },
    bind: { width: '5.width' },
    workflow: { '5': { class_type: 'EmptyLatentImage', inputs: { width: 1024 } } },
  };
  const fields = fieldMap(deriveUi(synthetic));
  assert.equal(fields.prompt.type, 'textarea');
  assert.equal(fields.prompt.required, true);
  assert.equal(fields.prompt.default, '某段画面描述');
  assert.equal(fields.prompt.bind, undefined, '没有字段级 bind 时不该编一条出来');
});

check('迁移配方的 loras 默认值原样保留 [{sha, scale}]', () => {
  const field = migratedFields.loras;
  assert.equal(field.type, 'loras');
  assert.equal(Array.isArray(field.default), true);
  assert.equal(field.default.length, 2);
  assert.deepEqual(Object.keys(field.default[0]).sort(), ['scale', 'sha']);
});

check('迁移配方的 width/height/guidance 取自己的值', () => {
  assert.equal(migratedFields.width.default, 1344);
  assert.equal(migratedFields.height.default, 768);
  assert.equal(migratedFields.guidance.type, 'float');
  assert.equal(migratedFields.guidance.default, 2.5);
});

// ── 4. h3：没有 params，只有 bind ────────────────────────────
check('h3 配方（无 params）仍然推出 duration_seconds/prompt/seed 三个字段', () => {
  assert.equal(h3.params, undefined, '前提：这份配方确实没有 params');
  assert.deepEqual(h3Ui.fields.map((field) => field.key).sort(), ['duration_seconds', 'prompt', 'seed']);
});

check('h3 duration_seconds 是 int 1–15，默认从 bind 指向的 length 换算', () => {
  const field = h3Fields.duration_seconds;
  assert.equal(field.type, 'int');
  assert.equal(field.min, 1);
  assert.equal(field.max, 15);
  assert.equal(field.default, 5, 'workflow 5.length=124 帧 = 5 秒');
  assert.equal(field.bind, '5.length');
  assert.equal(field.label, '时长');
});

check('h3 prompt 是 textarea 必填，bind 指向 5.prompt', () => {
  const field = h3Fields.prompt;
  assert.equal(field.type, 'textarea');
  assert.equal(field.required, true);
  assert.equal(field.bind, '5.prompt');
  assert.equal(field.default, '');
});

check('h3 seed 是 seed 类型', () => {
  assert.equal(h3Fields.seed.type, 'seed');
  assert.equal(h3Fields.seed.bind, '7.noise_seed');
});

check('h3 不会凭空造出 width/height 字段', () => {
  assert.equal(h3Fields.width, undefined);
  assert.equal(h3Fields.height, undefined);
});

// ── 5. 字符串数字 coerce 与未知键回退 ────────────────────────
check('guidance "5.5" 被 coerce 成 float 并标记 coerced', () => {
  const ui = deriveUi({ params: { guidance: '5.5' } });
  const field = fieldMap(ui).guidance;
  assert.equal(field.type, 'float');
  assert.equal(field.default, 5.5);
  assert.equal(field.coerced, true);
});

check('steps "8" 被 coerce 成 int 并标记 coerced', () => {
  const field = fieldMap(deriveUi({ params: { steps: '8' } })).steps;
  assert.equal(field.type, 'int');
  assert.equal(field.default, 8);
  assert.equal(field.coerced, true);
});

check('width "1024" 按 int 处理并继承 256–2048 约束', () => {
  const field = fieldMap(deriveUi({ params: { width: '1024' } })).width;
  assert.equal(field.type, 'int');
  assert.equal(field.default, 1024);
  assert.equal(field.coerced, true);
  assert.equal(field.min, 256);
  assert.equal(field.max, 2048);
});

check('未知键的 number 回退成无约束 float', () => {
  const field = fieldMap(deriveUi({ params: { denoise: 0.75 } })).denoise;
  assert.equal(field.type, 'float');
  assert.equal(field.label, 'denoise');
  assert.equal(field.min, undefined);
  assert.equal(field.max, undefined);
  assert.equal(field.coerced, undefined);
});

check('未知键的 boolean 回退成 bool', () => {
  const field = fieldMap(deriveUi({ params: { tiled_vae: true } })).tiled_vae;
  assert.equal(field.type, 'bool');
  assert.equal(field.default, true);
});

check('未知键的 string 回退成 text', () => {
  const field = fieldMap(deriveUi({ params: { sampler_name: 'euler' } })).sampler_name;
  assert.equal(field.type, 'text');
  assert.equal(field.default, 'euler');
});

check('未知键的字符串数字 "5.5" 回退成 float 且 coerced', () => {
  const field = fieldMap(deriveUi({ params: { strength: '5.5' } })).strength;
  assert.equal(field.type, 'float');
  assert.equal(field.default, 5.5);
  assert.equal(field.coerced, true);
});

check('只出现在 bind 里的键也会成为字段（按 text 回退）', () => {
  const ui = deriveUi({ bind: { audio_gain: '9.gain' }, params: {} });
  const field = fieldMap(ui).audio_gain;
  assert.ok(field, 'bind 里的键必须出现在表单里');
  assert.equal(field.type, 'text');
  assert.equal(field.bind, '9.gain');
});

// ── 6. scheduler 选项来源 ───────────────────────────────────
check('objectInfo 提供 BasicScheduler.scheduler 时用它的选项', () => {
  const objectInfo = { BasicScheduler: { input: { required: { scheduler: [['alpha', 'beta', 'gamma'], {}] } } } };
  const field = fieldMap(deriveUi({ params: { scheduler: 'alpha' } }, objectInfo)).scheduler;
  assert.equal(field.type, 'select');
  assert.deepEqual(field.options, ['alpha', 'beta', 'gamma']);
});

check('没有 objectInfo 时退回固定选项表（且仍是 select）', () => {
  const field = fieldMap(deriveUi({ params: { scheduler: 'karras' } })).scheduler;
  assert.equal(field.type, 'select');
  assert.ok(field.options.includes('karras'));
  assert.ok(field.options.includes('simple'));
});

check('当前值不在选项里时补进去，避免自己的配方被判非法', () => {
  const objectInfo = { BasicScheduler: { input: { required: { scheduler: [['alpha', 'beta'], {}] } } } };
  const field = fieldMap(deriveUi({ params: { scheduler: 'legacy' } }, objectInfo)).scheduler;
  assert.deepEqual(field.options, ['alpha', 'beta', 'legacy']);
  assert.deepEqual(validateAgainstUi({ version: 1, fields: [field] }, { scheduler: 'legacy' }), { ok: true });
});

// ── 7. normalizeUi：合法输入补默认 ───────────────────────────
check('normalizeUi 通过合法 ui 并补齐 version/label', () => {
  const ui = normalizeUi({ fields: [{ key: 'width', type: 'int', min: 256, max: 2048 }] });
  assert.equal(ui.version, 1);
  assert.equal(ui.fields.length, 1);
  assert.equal(ui.fields[0].label, '宽');
  assert.equal(ui.fields[0].min, 256);
});

check('normalizeUi 补齐 seed 的默认 -1', () => {
  const ui = normalizeUi({ version: 1, fields: [{ key: 'seed', type: 'seed' }] });
  assert.equal(ui.fields[0].default, -1);
});

check('normalizeUi 原样通过 deriveUi 的输出（幂等）', () => {
  const ui = normalizeUi(qwenUi);
  assert.deepEqual(ui, qwenUi);
});

// ── 8. normalizeUi：拒绝非法 ───────────────────────────────
check('normalizeUi 拒绝未知 type', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'x', type: 'color' }] }), /type/);
});

check('normalizeUi 拒绝缺 key', () => {
  assert.throws(() => normalizeUi({ fields: [{ type: 'text' }] }), /key/);
});

check('normalizeUi 拒绝 min > max', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'width', type: 'int', min: 2048, max: 256 }] }), /min|max/i);
});

check('normalizeUi 拒绝 fields 不是数组', () => {
  assert.throws(() => normalizeUi({ fields: 'nope' }), /fields/);
});

check('normalizeUi 拒绝 select 缺 options', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'image_mode', type: 'select' }] }), /options/);
});

check('normalizeUi 拒绝不支持的 version', () => {
  assert.throws(() => normalizeUi({ version: 2, fields: [] }), /version/);
});

// ── 9. validateAgainstUi ───────────────────────────────────
check('真实 qwen-turbo 参数集校验通过', () => {
  assert.deepEqual(validateAgainstUi(qwenUi, qwen.params), { ok: true });
});

check('h3 参数集（无 params 的配方自己填）校验通过', () => {
  assert.deepEqual(validateAgainstUi(h3Ui, { prompt: 'a cat surfing', duration_seconds: 5, seed: 42 }), { ok: true });
});

check('validateAgainstUi 拒绝越界 int（width 4096）', () => {
  const result = validateAgainstUi(qwenUi, { ...qwen.params, width: 4096 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('宽') && line.includes('4096')), result.errors.join(' | '));
});

check('validateAgainstUi 拒绝低于下限的 int（steps 0）', () => {
  const result = validateAgainstUi(qwenUi, { ...qwen.params, steps: 0 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('步数')), result.errors.join(' | '));
});

check('validateAgainstUi 拒绝缺必填 prompt（含空串）', () => {
  const missing = validateAgainstUi(qwenUi, { ...qwen.params, prompt: undefined });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((line) => line.includes('画面描述')), missing.errors.join(' | '));
  const blank = validateAgainstUi(qwenUi, { ...qwen.params, prompt: '   ' });
  assert.equal(blank.ok, false);
});

check('validateAgainstUi 拒绝 int 字段收到非数字', () => {
  const result = validateAgainstUi(qwenUi, { ...qwen.params, steps: 'abc' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('步数')), result.errors.join(' | '));
});

check('validateAgainstUi 拒绝 select 越界值', () => {
  const result = validateAgainstUi(qwenUi, { ...qwen.params, image_mode: 'ultra' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('模式') && line.includes('ultra')), result.errors.join(' | '));
});

check('validateAgainstUi 检查 loras 上限 4', () => {
  const tooMany = { ...qwen.params, loras: [1, 2, 3, 4, 5].map((index) => ({ sha: 'a' + index, scale: 0.5 })) };
  const result = validateAgainstUi(qwenUi, tooMany);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('LoRA')), result.errors.join(' | '));
});

check('validateAgainstUi 检查 images 上限 8', () => {
  const result = validateAgainstUi(qwenUi, { ...qwen.params, source_shas: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('参考图')), result.errors.join(' | '));
});

check('validateAgainstUi 对非法 ui 返回 ok=false 而不抛', () => {
  const result = validateAgainstUi({ version: 1, fields: [{ key: 'x', type: 'color' }] }, { x: 'y' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 0);
});

check('validateAgainstUi 允许 -1 种子（随机）', () => {
  assert.deepEqual(validateAgainstUi(qwenUi, { ...qwen.params, seed: -1 }), { ok: true });
});

// ── 10. 全量配方：磁盘上的 ui 必须与 provider 推导一致 ──────────
/** 磁盘上的全部配方（image + video）。 */
function recipeRows() {
  const rows = [];
  for (const kind of ['image', 'video']) {
    const dir = join(RECIPES_DIR, kind);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      rows.push({ rel: kind + '/' + name, data: readJson(join(dir, name)) });
    }
  }
  return rows;
}

check('落了 ui 的配方，其磁盘 ui 与 deriveUi 推导逐字段一致（--refresh 之后应恒真）', () => {
  // 不能对配方总数做硬断言：用户和工具随时可以新存配方，且按 recipes.js 的契约
  // 「没写 ui 就在内存里推导」是合法状态。这里只校验已经落了 ui 的那些。
  const rows = recipeRows();
  const withUi = rows.filter((row) => row.data && row.data.ui !== undefined);
  assert.ok(withUi.length >= 52, '带 ui 的配方少于 52 份：' + withUi.length);
  for (const row of withUi) {
    assert.deepEqual(normalizeUi(row.data.ui), normalizeUi(deriveUi(row.data)), row.rel + ' 的 ui 与推导不一致');
  }
  // 没带 ui 的配方也必须能推导出合法 schema（内存补齐路径）
  for (const row of rows.filter((item) => item.data && item.data.ui === undefined)) {
    const derived = normalizeUi(deriveUi(row.data));
    assert.ok(Array.isArray(derived.fields) && derived.fields.length >= 3, row.rel + ' 无法推导出合法 ui');
  }
});

check('qwen 配方的 scheduler 选项全在 QWEN_SCHEDULERS 内，数值区间等于 QWEN_SPEC', () => {
  let qwenCount = 0;
  for (const row of recipeRows()) {
    const isQwen = Boolean(row.data.qwen) || row.data.params?.image_mode !== undefined;
    if (!isQwen) continue;
    qwenCount += 1;
    const fields = fieldMap(row.data.ui ?? deriveUi(row.data));
    assert.deepEqual(fields.scheduler.options, QWEN_SPEC.schedulers, row.rel + ' 的 scheduler 选项越界');
    for (const key of ['width', 'height', 'steps', 'guidance']) {
      if (!fields[key]) continue;
      assert.equal(fields[key].min, QWEN_SPEC[key].min, row.rel + ' 的 ' + key + ' 下限与服务端不一致');
      assert.equal(fields[key].max, QWEN_SPEC[key].max, row.rel + ' 的 ' + key + ' 上限与服务端不一致');
    }
  }
  assert.ok(qwenCount >= 52, 'qwen 配方数不对：' + qwenCount);
});

check('每份配方的 params 都能过自己的 ui 校验（表单不再放出必被 400 的值）', () => {
  for (const row of recipeRows()) {
    const params = row.data.params ?? {};
    if (Object.keys(params).length === 0) continue;
    const result = validateAgainstUi(row.data.ui ?? deriveUi(row.data), params);
    assert.deepEqual(result, { ok: true }, row.rel + '：' + JSON.stringify(result.errors));
  }
});

// ── 收尾 ──────────────────────────────────────────────────
const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
process.exitCode = failures.length;
