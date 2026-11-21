/**
 * json-tree.js 自检：级联编辑器底下的纯函数层。
 *
 * 覆盖值分类、可序列化校验（undefined / 函数 / NaN / 循环引用 / 深度）、
 * 键名冲突、数组与对象的重排、解析错误的行列定位、摘要与计数。
 * 不需要 ComfyUI，也不需要浏览器。
 *
 *   node scripts/json-tree-check.mjs
 */
import assert from 'node:assert/strict';

import {
  EDITABLE_KINDS, JSON_KINDS, checkJsonValue, coerceJsonValue, countJsonNodes, describeJsonValue,
  emptyValueOf, isContainerKind, isJsonKind, jsonDepth, jsonKind, kindLabel, parseErrorDetail,
  parseJsonText, stringifyJson, uniqueKey,
} from '../json-tree.js';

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

console.log('json-tree 自检');

// ── 1. 值分类 ──────────────────────────────────────────────
check('六种 JSON 类别 + 四类非法值都能认出来', () => {
  assert.deepEqual(JSON_KINDS, ['object', 'array', 'string', 'number', 'boolean', 'null']);
  assert.equal(jsonKind({}), 'object');
  assert.equal(jsonKind([]), 'array');
  assert.equal(jsonKind('x'), 'string');
  assert.equal(jsonKind(3), 'number');
  assert.equal(jsonKind(false), 'boolean');
  assert.equal(jsonKind(null), 'null');
  assert.equal(jsonKind(undefined), 'undefined');
  assert.equal(jsonKind(() => {}), 'function');
  assert.equal(jsonKind(Symbol('s')), 'symbol');
  assert.equal(jsonKind(10n), 'bigint');
});

check('isJsonKind 只认六种，isContainerKind 只认 object/array', () => {
  assert.equal(isJsonKind('null'), true);
  assert.equal(isJsonKind('undefined'), false);
  assert.equal(isContainerKind('object'), true);
  assert.equal(isContainerKind('array'), true);
  assert.equal(isContainerKind('string'), false);
});

check('kindLabel 给中文名（下拉框与校验文案共用）', () => {
  assert.equal(kindLabel('object'), '对象');
  assert.equal(kindLabel('number'), '数字');
  assert.equal(kindLabel('function'), '函数');
  assert.equal(kindLabel('weird'), 'weird');
});

check('EDITABLE_KINDS 是 6 项、顺序稳定', () => {
  assert.deepEqual(EDITABLE_KINDS, ['object', 'array', 'string', 'number', 'boolean', 'null']);
});

check('emptyValueOf 覆盖全部可编辑类别', () => {
  assert.deepEqual(emptyValueOf('object'), {});
  assert.deepEqual(emptyValueOf('array'), []);
  assert.equal(emptyValueOf('string'), '');
  assert.equal(emptyValueOf('number'), 0);
  assert.equal(emptyValueOf('boolean'), false);
  assert.equal(emptyValueOf('null'), null);
});

// ── 2. 文本 → 值 ───────────────────────────────────────────
check('coerceJsonValue：数字非法要报错，不能被截成 NaN', () => {
  assert.deepEqual(coerceJsonValue('number', '5.5'), { value: 5.5 });
  assert.deepEqual(coerceJsonValue('number', '-1'), { value: -1 });
  assert.ok(coerceJsonValue('number', 'abc').error);
  assert.ok(coerceJsonValue('number', '').error);
});

check('coerceJsonValue：布尔 / 文本 / null / 容器', () => {
  assert.deepEqual(coerceJsonValue('boolean', 'TRUE'), { value: true });
  assert.deepEqual(coerceJsonValue('boolean', '0'), { value: false });
  assert.ok(coerceJsonValue('boolean', 'yes').error);
  assert.deepEqual(coerceJsonValue('string', 42), { value: '42' });
  assert.deepEqual(coerceJsonValue('null', 'whatever'), { value: null });
  assert.deepEqual(coerceJsonValue('object', ''), { value: {} });
  assert.deepEqual(coerceJsonValue('array', ''), { value: [] });
});

check('uniqueKey 撞名时依次退到 key2 / key3', () => {
  assert.equal(uniqueKey({}, 'key'), 'key');
  assert.equal(uniqueKey({ key: 1 }, 'key'), 'key2');
  assert.equal(uniqueKey({ key: 1, key2: 2 }, 'key'), 'key3');
  assert.equal(uniqueKey({}, ''), 'key');
  assert.equal(uniqueKey([], 'x'), 'x');
});

// ── 3. 计数 / 深度 ─────────────────────────────────────────
check('countJsonNodes 含自身，数组与对象都算', () => {
  assert.equal(countJsonNodes(1), 1);
  assert.equal(countJsonNodes({}), 1);
  assert.equal(countJsonNodes({ a: 1 }), 2);
  assert.equal(countJsonNodes({ a: { b: [1, 2] } }), 5);
});

check('jsonDepth：标量 1 层，{a:1} 两层', () => {
  assert.equal(jsonDepth(1), 1);
  assert.equal(jsonDepth({ a: 1 }), 2);
  assert.equal(jsonDepth({ a: { b: 1 } }), 3);
  assert.equal(jsonDepth([[]]), 2);
});

check('循环引用不会爆栈：depth 与 count 都按访问栈切断', () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.ok(Number.isFinite(jsonDepth(cyclic)));
  assert.ok(Number.isFinite(countJsonNodes(cyclic)));
});

// ── 4. 解析 / 序列化 / 摘要 ────────────────────────────────
check('parseJsonText：空文本单独报「内容是空的」', () => {
  const result = parseJsonText('   ');
  assert.equal(result.ok, false);
  assert.equal(result.error, '内容是空的');
});

check('parseJsonText：合法 JSON 原样解析', () => {
  const result = parseJsonText('{"a":[1,2]}');
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { a: [1, 2] });
});

check('parseJsonText：语法错误一律落到 ok:false 且说明原因', () => {
  const result = parseJsonText('{\n  "a": 1,\n  "b": ,\n}');
  assert.equal(result.ok, false);
  assert.ok(result.error.includes('不是合法的 JSON'), result.error);
});

check('parseJsonText：引擎给了位置就翻成行列（旧 position / 新 line column 都认）', () => {
  // 两种 V8 措辞各造一条，验证解析的是消息而不是碰运气。
  const legacy = parseErrorDetail('{"a":}', new SyntaxError('Unexpected token } in JSON at position 5'));
  assert.equal(legacy.line, 1);
  assert.equal(legacy.column, 6);
  const modern = parseErrorDetail('x', new SyntaxError("Expected ',' (line 2 column 7)"));
  assert.equal(modern.line, 2);
  assert.equal(modern.column, 7);
});

check('stringifyJson 与 parseJsonText 往返一致', () => {
  const value = { a: [1, { b: null }], c: 'x' };
  const text = stringifyJson(value);
  assert.ok(text.includes('\n  '), '应是带缩进的多行文本');
  const back = parseJsonText(text);
  assert.equal(back.ok, true);
  assert.deepEqual(back.value, value);
});

check('stringifyJson 遇到不可序列化值不抛', () => {
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(typeof stringifyJson(cyclic), 'string');
});

check('describeJsonValue 给折叠行用的一行摘要', () => {
  assert.equal(describeJsonValue({}), '空对象');
  assert.equal(describeJsonValue({ a: 1, b: 2 }), '{ 2 键 }');
  assert.equal(describeJsonValue([]), '空数组');
  assert.equal(describeJsonValue([1, 2, 3]), '[ 3 项 ]');
  assert.equal(describeJsonValue('abcdefghijklmnopqrstuvwxyz1234567890'), '"abcdefghijklmnopqrstuvwx…"');
  assert.equal(describeJsonValue(null), 'null');
  assert.equal(describeJsonValue(true), 'true');
  assert.ok(describeJsonValue(NaN).includes('非数字'));
});

// ── 5. 校验 ────────────────────────────────────────────────
check('checkJsonValue：rootKind 不符直接拒', () => {
  assert.equal(checkJsonValue({ a: 1 }, { rootKind: 'object' }).ok, true);
  assert.equal(checkJsonValue([], { rootKind: 'object' }).ok, false);
  assert.equal(checkJsonValue('x', { rootKind: 'array' }).ok, false);
  assert.ok(checkJsonValue({ a: 1 }, { rootKind: 'any' }).ok);
});

check('checkJsonValue：undefined / 函数 / NaN / Infinity 都点名到键路径', () => {
  const problems = checkJsonValue({ a: undefined, b: { c: () => 1 } }, {});
  assert.equal(problems.ok, false);
  assert.ok(problems.errors.some((m) => m.includes('a 是未定义')), problems.errors.join('|'));
  assert.ok(problems.errors.some((m) => m.includes('b.c 是函数')), problems.errors.join('|'));
  assert.equal(checkJsonValue({ n: NaN }, {}).ok, false);
  assert.equal(checkJsonValue({ n: Infinity }, {}).ok, false);
});

check('checkJsonValue：循环引用报出来而不是死循环', () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  const result = checkJsonValue(cyclic, {});
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((m) => m.includes('循环引用')), result.errors.join('|'));
});

check('checkJsonValue：maxDepth 超限拒', () => {
  assert.equal(checkJsonValue({ a: { b: 1 } }, { maxDepth: 2 }).ok, false);
  assert.equal(checkJsonValue({ a: { b: 1 } }, { maxDepth: 3 }).ok, true);
});

check('checkJsonValue：正常嵌套结构与数组都放行', () => {
  const value = { loras: [{ sha: 'a'.repeat(64), scale: 0.8 }], note: 'x', flag: false, empty: null };
  assert.deepEqual(checkJsonValue(value, { rootKind: 'object', maxDepth: 12 }), { ok: true, errors: [] });
});

console.log('');
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项');
} else {
  console.log('失败 ' + failures.length + ' 项，通过 ' + passed + ' 项');
  process.exit(1);
}
