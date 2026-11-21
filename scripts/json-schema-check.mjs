/**
 * 配方 schema 的 json 字段自检（不依赖磁盘上的配方文件）。
 *
 * 与 scripts/ui-check.mjs 的分工：那份钉历史命名夹具（qwen-turbo / h3-turbo480），
 * 夹具改名就整体跑不动；这份用内置夹具，专门钉「结构化参数怎么推、怎么校验」。
 *
 *   node scripts/json-schema-check.mjs
 */
import assert from 'node:assert/strict';

import { FIELD_TYPES, deriveUi, normalizeUi, validateAgainstUi } from '../recipe-ui.js';
import { checkJsonValue } from '../json-tree.js';
import { JSON_TEXT_INPUTS, jsonTextRule } from '../comfy.js';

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

function fieldsOf(recipe) {
  return Object.fromEntries(deriveUi(recipe).fields.map((field) => [field.key, field]));
}

console.log('json 字段 schema 自检');

// ── 1. 类型集合 ────────────────────────────────────────────
check('FIELD_TYPES 是 10 个 token，json 在末尾', () => {
  assert.deepEqual(FIELD_TYPES, ['textarea', 'text', 'int', 'float', 'bool', 'select', 'seed', 'loras', 'images', 'json']);
});

// ── 2. 推导：对象 / 数组参数以前是 text，现在是 json ────────
check('params 里的对象参数推成 json，rootKind=object', () => {
  const fields = fieldsOf({ params: { extra: { a: 1 } } });
  assert.equal(fields.extra.type, 'json');
  assert.equal(fields.extra.rootKind, 'object');
  assert.deepEqual(fields.extra.default, { a: 1 });
});

check('params 里的数组参数推成 json，rootKind=array', () => {
  const fields = fieldsOf({ params: { frames: [1, 2, 3] } });
  assert.equal(fields.frames.type, 'json');
  assert.equal(fields.frames.rootKind, 'array');
  assert.deepEqual(fields.frames.default, [1, 2, 3]);
});

check('已知键仍走专属控件：loras / source_shas 不被 json 抢走', () => {
  const fields = fieldsOf({ params: { loras: [{ sha: 'a', scale: 1 }], source_shas: ['x'] } });
  assert.equal(fields.loras.type, 'loras');
  assert.equal(fields.source_shas.type, 'images');
});

check('bind 指向对象型节点输入时也能推成 json', () => {
  const recipe = {
    bind: { node_overrides: '7.node_overrides' },
    workflow: { 7: { class_type: 'X', inputs: { node_overrides: { nested: true } } } },
  };
  const fields = fieldsOf(recipe);
  assert.equal(fields.node_overrides.type, 'json');
  assert.equal(fields.node_overrides.bind, '7.node_overrides');
  assert.deepEqual(fields.node_overrides.default, { nested: true });
});

check('json 字段没有默认值时给空容器（按 rootKind）', () => {
  const objectField = deriveUi({ bind: { a: '1.x' }, workflow: {} }).fields[0];
  assert.equal(objectField.type, 'text', '读不到 bind 值时不该瞎猜成 json');
});

// ── 3. normalizeUi：接受合法形状，拒绝自相矛盾的字段 ───────
check('normalizeUi 接受 json + rootKind + maxDepth', () => {
  const ui = normalizeUi({ version: 1, fields: [
    { key: 'extra', type: 'json', rootKind: 'array', maxDepth: 6, label: '扩展' },
  ] });
  assert.equal(ui.fields[0].type, 'json');
  assert.equal(ui.fields[0].rootKind, 'array');
  assert.equal(ui.fields[0].maxDepth, 6);
  assert.equal(ui.fields[0].label, '扩展');
});

check('rootKind 默认写成 object（约束要落到字段上，不能只活在注释里）', () => {
  const ui = normalizeUi({ version: 1, fields: [{ key: 'extra', type: 'json' }] });
  assert.equal(ui.fields[0].rootKind, 'object');
  const any = normalizeUi({ version: 1, fields: [{ key: 'e', type: 'json', rootKind: 'any' }] });
  assert.equal(any.fields[0].rootKind, 'any');
});

check('normalizeUi 拒非法 rootKind', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', rootKind: 'map' }] }),
    /rootKind 只能是 object \/ array \/ any/);
});

check('normalizeUi 拒 json 字段带 min / max / step', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', min: 1 }] }), /不该带 min/);
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', max: 2 }] }), /不该带 max/);
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', step: 0.5 }] }), /不该带 step/);
});

check('非 json 字段带 rootKind / maxDepth 会被拒（防写错字段）', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'text', rootKind: 'object' }] }),
    /不该带 rootKind/);
});

check('maxDepth 超 32 拒，非正整数拒', () => {
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', maxDepth: 40 }] }), /最大 32/);
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', maxDepth: 0 }] }), /正整数/);
});

// ── 4. validateAgainstUi：值本身要干净 ─────────────────────
const uiExtra = { version: 1, fields: [{ key: 'extra', type: 'json', label: '扩展参数', rootKind: 'object' }] };

check('合法对象值通过', () => {
  assert.deepEqual(validateAgainstUi(uiExtra, { extra: { a: 1, b: [true, null] } }), { ok: true });
});

check('rootKind=object 时传字符串被拒，错误带字段名', () => {
  const verdict = validateAgainstUi(uiExtra, { extra: 'not-an-object' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors[0].includes('扩展参数'), verdict.errors.join('|'));
  assert.ok(verdict.errors[0].includes('对象'), verdict.errors.join('|'));
});

check('值里混了 undefined / 函数：错误定位到键路径', () => {
  const verdict = validateAgainstUi(uiExtra, { extra: { a: undefined, b: { c: () => 1 } } });
  assert.equal(verdict.ok, false);
  const text = verdict.errors.join('\n');
  assert.ok(text.includes('a 是未定义'), text);
  assert.ok(text.includes('b.c 是函数'), text);
});

check('循环引用被拦（不是把它当合法值存进配方）', () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  const verdict = validateAgainstUi(uiExtra, { extra: cyclic });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors.some((line) => line.includes('循环引用')), verdict.errors.join('|'));
});

check('maxDepth 起作用', () => {
  const ui = { fields: [{ key: 'extra', type: 'json', maxDepth: 2 }] };
  assert.equal(validateAgainstUi(ui, { extra: { a: 1 } }).ok, true);
  assert.equal(validateAgainstUi(ui, { extra: { a: { b: 1 } } }).ok, false);
});

check('必填的 json 字段缺失要报必填（空对象不算缺失）', () => {
  const ui = { fields: [{ key: 'extra', type: 'json', label: '扩展参数', required: true }] };
  assert.equal(validateAgainstUi(ui, {}).ok, false);
  assert.equal(validateAgainstUi(ui, { extra: {} }).ok, true);
});

check('与 json-tree.js 的口径一致：同一份值两边判定相同', () => {
  const value = { loras: [{ sha: 'a'.repeat(64), scale: 0.8 }], note: 'ok' };
  assert.equal(checkJsonValue(value, { rootKind: 'object' }).ok, true);
  assert.equal(validateAgainstUi(uiExtra, { extra: value }).ok, true);

  const bad = { n: Number.POSITIVE_INFINITY };
  assert.equal(checkJsonValue(bad, {}).ok, false);
  assert.equal(validateAgainstUi(uiExtra, { extra: bad }).ok, false);
});


// ── 5. JSON 文本白名单：节点把整份结构塞进一个 STRING ────────
check('白名单精确命中：Krea2RegionalBuilder.regions_data', () => {
  const rule = jsonTextRule('Krea2RegionalBuilder', 'regions_data');
  assert.equal(rule.matched, 'exact');
  assert.equal(rule.mode, 'object');
  assert.deepEqual(rule.seed, { regions: [] });
  assert.equal(rule.arrayItem.shape, 'rect');
  assert.deepEqual(Object.keys(rule.arrayItem).sort(),
    ['h', 'loras', 'rtype', 'shape', 'text', 'w', 'x', 'y']);
});

check('白名单精确命中：Krea2RegionsFromIdeogram.caption_json', () => {
  const rule = jsonTextRule('Krea2RegionsFromIdeogram', 'caption_json');
  assert.equal(rule.matched, 'exact');
  assert.equal(rule.mode, 'object');
});

check('名字兜底档：同名的其它节点按 auto 处理（能解析才接管）', () => {
  const rule = jsonTextRule('SomeThirdPartyNode', 'config_json');
  assert.equal(rule.matched, 'name');
  assert.equal(rule.mode, 'auto');
});

check('普通输入不命中：base_prompt / prompt 仍是文本', () => {
  assert.equal(jsonTextRule('Krea2RegionalBuilder', 'base_prompt'), undefined);
  assert.equal(jsonTextRule('Krea2RegionalBuilder', 'prompt'), undefined);
});

check('白名单条目本身形状合法（classType/input 都在，rootKind 只认 object|array）', () => {
  for (const rule of JSON_TEXT_INPUTS) {
    assert.ok(typeof rule.classType === 'string' && rule.classType !== '', '缺 classType');
    assert.ok(typeof rule.input === 'string' && rule.input !== '', '缺 input');
    assert.ok(rule.rootKind === undefined || rule.rootKind === 'object' || rule.rootKind === 'array',
      'rootKind 不合法：' + rule.rootKind);
  }
});

check('deriveUi：bind 指向白名单输入 → json + jsonText，值仍是字符串', () => {
  const recipe = {
    params: { regions_data: JSON.stringify({ regions: [] }) },
    bind: { regions_data: '3.regions_data' },
    workflow: { 3: { class_type: 'Krea2RegionalBuilder', inputs: { regions_data: '' } } },
  };
  const field = fieldsOf(recipe).regions_data;
  assert.equal(field.type, 'json');
  assert.equal(field.jsonText, 'object');
  assert.equal(field.rootKind, 'object');
  assert.equal(field.default, JSON.stringify({ regions: [] }), '字符串被改造了');
  assert.equal(field.label, '区域数据');
});

check('deriveUi：同一节点的普通 STRING 输入不受影响', () => {
  const recipe = {
    params: { base_prompt: 'a photo' },
    bind: { base_prompt: '3.base_prompt' },
    workflow: { 3: { class_type: 'Krea2RegionalBuilder', inputs: {} } },
  };
  const field = fieldsOf(recipe).base_prompt;
  assert.equal(field.type, 'text');
  assert.equal(field.jsonText, undefined);
});

check('normalizeUi 接受 jsonText，拒非法值与错类型', () => {
  const ui = normalizeUi({ fields: [{ key: 'regions_data', type: 'json', jsonText: 'object' }] });
  assert.equal(ui.fields[0].jsonText, 'object');
  assert.equal(ui.fields[0].rootKind, 'object');
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'json', jsonText: 'tree' }] }),
    /jsonText 只能是 object \/ array \/ auto/);
  assert.throws(() => normalizeUi({ fields: [{ key: 'e', type: 'text', jsonText: 'object' }] }),
    /不该带 rootKind \/ maxDepth \/ jsonText/);
});

const uiText = { fields: [{ key: 'regions_data', type: 'json', label: '区域数据', rootKind: 'object', jsonText: 'object' }] };

check('jsonText 校验：合法 JSON 文本通过', () => {
  assert.equal(validateAgainstUi(uiText, { regions_data: JSON.stringify({ regions: [] }) }).ok, true);
});

check('jsonText 校验：空字符串合法（节点自己当空处理）', () => {
  assert.equal(validateAgainstUi(uiText, { regions_data: '' }).ok, true);
});

check('jsonText 校验：坏 JSON 报错并带字段名', () => {
  const verdict = validateAgainstUi(uiText, { regions_data: '{oops' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors[0].includes('区域数据'), verdict.errors.join('|'));
  assert.ok(verdict.errors[0].includes('不是合法的 JSON'), verdict.errors.join('|'));
});

check('jsonText 校验：塞对象而不是字符串要被拒', () => {
  const verdict = validateAgainstUi(uiText, { regions_data: { regions: [] } });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors[0].includes('必须是 JSON 文本'), verdict.errors.join('|'));
});

check('jsonText 校验：结构不符（数组 vs 对象）仍按 rootKind 拦', () => {
  const verdict = validateAgainstUi(uiText, { regions_data: '[1,2]' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors[0].includes('需要是对象'), verdict.errors.join('|'));
});

console.log('');
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项');
} else {
  console.log('失败 ' + failures.length + ' 项，通过 ' + passed + ' 项');
  process.exit(1);
}
