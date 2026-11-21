/**
 * M4-B3 recipes 域：新旧同输入对照（红/绿判据）。
 *
 * 为什么不是只跑 client-parity：parity 的 SAMPLE_TABLE 还没覆盖 recipes（那是 task-7），
 * 现在它只对我这批符号比 typeof。所以这里用 vm 装载旧 client.js 的 __internals，
 * 与 src/client/features/recipes/*.ts 同名导出逐个喂同一批输入、断言 deepStrictEqual。
 *
 * 覆盖：normalizeFieldValue / recipeFormValues / lora* 五件套 / reference* 三件套 /
 * editModeAdjust / resolveSeed / referenceUrl / pickDefaultRecipeId / fallbackRecipeFor /
 * readStoredRecipe+rememberRecipe（副作用）/ generateStatusText。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as recipeModel from '../../src/client/features/recipes/model.ts';
import * as recipeForm from '../../src/client/features/recipes/form.ts';
import * as recipeDefaults from '../../src/client/features/recipes/defaults.ts';
import * as recipeStatus from '../../src/client/features/recipes/status.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');

/* ---------------- 装载旧实现（与 scripts/json-tree-ui-check.mjs 同一手法） ---------------- */

function createElement(type, props, ...children) {
  const merged = Object.assign({}, props);
  const kid = children.length === 0 ? undefined : children.length === 1 ? children[0] : children;
  if (kid !== undefined) merged.children = kid;
  if (typeof type === 'function') {
    if (type.prototype && type.prototype.render) return new type(merged).render();
    return type(merged);
  }
  return { type: String(type), props: merged };
}

class Component {
  constructor(props) { this.props = props; this.state = {}; }
  setState() {}
}

const reactStub = {
  createElement,
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  memo: (fn) => fn,
  Component,
  Fragment: 'Fragment',
};

const code = readFileSync(resolve(PLUGIN_ROOT, 'client.js'), 'utf8');
const registered = [];
const windowMock = { __ModuleLoader__: { load(spec) { registered.push(spec); } } };
new Function('window', 'document', 'require', code + '\n//# sourceURL=client.js')(
  windowMock,
  { createElement() { return { textContent: '', remove() {} }; }, head: { append() {} } },
  () => reactStub,
);
const old = registered[0].factory(() => reactStub).__internals;

/* ---------------- localStorage 假宿主（副作用对照） ---------------- */

/**
 * 旧实现的 `window` 是 factory 的形参（宿主注入），新实现走 globalThis.window。
 * 所以假宿主必须同时挂到 windowMock 与 globalThis —— 只挂一处会让「旧侧读不到 localStorage」
 * 看起来像实现差异（实测踩过：readStoredRecipe 旧侧恒返回 ''）。
 */
function mountStore(initial) {
  const data = new Map(Object.entries(initial || {}));
  const storage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
  windowMock.localStorage = storage;
  globalThis.window = windowMock;
  return {
    snapshot: () => Object.fromEntries([...data.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    raw: data,
  };
}

function unmountStore() {
  delete windowMock.localStorage;
  delete globalThis.window;
}

/** 同一批输入喂两边：返回值与 localStorage 快照都必须一致。 */
function same(name, oldFn, newFn, argsList, store) {
  test(name, () => {
    for (const args of argsList) {
      if (store) mountStore(store);
      let oldOut, oldThrows, newOut, newThrows;
      try { oldOut = oldFn(...structuredClone(args)); } catch (error) { oldThrows = String(error.message); }
      const oldStore = store ? mountStore(store).snapshot() : null;
      if (store) mountStore(store);
      try { newOut = newFn(...structuredClone(args)); } catch (error) { newThrows = String(error.message); }
      const newStore = store ? mountStore(store).snapshot() : null;
      unmountStore();
      if (oldThrows !== undefined || newThrows !== undefined) {
        assert.equal(newThrows, oldThrows, name + '：抛错文案不一致');
        continue;
      }
      assert.deepStrictEqual(newOut, oldOut, name + '：输出不一致（输入 ' + JSON.stringify(args) + '）');
      if (store) assert.deepStrictEqual(newStore, oldStore, name + '：localStorage 副作用不一致');
    }
  });
}

/* ---------------- normalizeFieldValue ---------------- */

const FIELDS = [
  { key: 'extra', type: 'json', rootKind: 'object' },
  { key: 'arr', type: 'json', rootKind: 'array' },
  { key: 'n', type: 'int', min: 2 },
  { key: 'f', type: 'float' },
  { key: 's', type: 'seed', min: 0 },
  { key: 'b', type: 'bool' },
  { key: 'sel', type: 'select', options: ['a', 'b'] },
  { key: 'empty', type: 'select', options: [] },
  { key: 'txt', type: 'text' },
];
const RAW_VALUES = [undefined, null, 0, -0, 1, 5.5, '5.5', ' 7 ', 'abc', true, 1, 'true', 'TRUE', 'b', 'z', '', [], {}, { a: 1 }, [1, 2], NaN, Infinity, -3];

test('normalizeFieldValue：9 种字段 × 23 种原始值，逐一对齐旧实现', () => {
  for (const field of FIELDS) {
    for (const raw of RAW_VALUES) {
      const expected = old.normalizeFieldValue(field, raw);
      const actual = recipeForm.normalizeFieldValue(field, raw);
      assert.deepStrictEqual(actual, expected, field.type + ' / ' + JSON.stringify(raw));
    }
  }
});

test('normalizeFieldValue：json 字段原样返回对象（json-tree-ui-check 311-316 的三条断言）', () => {
  assert.deepEqual(recipeForm.normalizeFieldValue({ key: 'extra', type: 'json', rootKind: 'object' }, { a: 1 }), { a: 1 });
  assert.deepEqual(recipeForm.normalizeFieldValue({ key: 'x', type: 'json', rootKind: 'array' }, undefined), []);
  assert.deepEqual(recipeForm.normalizeFieldValue({ key: 'x', type: 'json' }, null), {});
});

/* ---------------- recipeFormValues ---------------- */

const UI_FIELDS = [
  { key: 'prompt', type: 'text', default: 'a cat' },
  { key: 'steps', type: 'int', min: 4, default: 20 },
  { key: 'denoise', type: 'float', default: 0.6 },
  { key: 'seed', type: 'seed', default: -1 },
  { key: 'upscale', type: 'bool', default: true },
  { key: 'scheduler', type: 'select', options: ['linear', 'karras'], default: 'karras' },
  { key: 'extra', type: 'json', rootKind: 'object' },
  { key: 'loras', type: 'loras' },
  { key: 'images', type: 'images' },
];
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const RECIPES = [
  undefined,
  { id: 'r1' },
  { id: 'r1', params: null },
  { id: 'r1', params: { prompt: 'dog', steps: '12', upsell: 1, extra: { x: 1 }, loras: [{ sha: SHA_A, scale: 0.5 }], source_sha: SHA_B } },
  { id: 'r1', params: { loras: [{ name: 'dsh/x.safetensors', scale: 2 }], source_shas: [SHA_A, 'nope', SHA_B] } },
  { id: 'r1', params: { images: 1, source_sha: 'x' } },
];

test('recipeFormValues：配方 params / 字段 default / 类型兜底 三层，与旧实现逐值对齐', () => {
  for (const recipe of RECIPES) {
    assert.deepStrictEqual(recipeForm.recipeFormValues(recipe, UI_FIELDS), old.recipeFormValues(recipe, UI_FIELDS),
      'recipe=' + JSON.stringify(recipe));
  }
});

test('recipeFormValues 只收 ui.fields 声明的键（不把 params 里多余的键带进表单）', () => {
  const values = recipeForm.recipeFormValues({ id: 'r', params: { prompt: 'x', undeclared: 9 } }, UI_FIELDS);
  assert.equal(Object.hasOwn(values, 'undeclared'), false);
  assert.deepEqual(Object.keys(values).sort(), UI_FIELDS.map((field) => field.key).sort());
});

/* ---------------- LoRA 五件套 ---------------- */

same('loraNamesFromNodes：原始 /object_info 与 compactTypeSpec 两种形状', old.loraNamesFromNodes, recipeModel.loraNamesFromNodes, [
  [undefined], [null], [{}], [{ LoraLoader: {} }],
  [{ LoraLoader: { input: { required: { lora_name: [[ 'a.safetensors', 'b.safetensors' ], { }] } } } }],
  [{ LoraLoader: { input: { required: { lora_name: [['a', 'b'], {}] } } } }],
  [{ LoraLoader: { input: { required: { lora_name: { kind: 'combo', options: ['c', 'd'] } } } } }],
  [{ LoraLoader: { input: { required: { lora_name: 'plain' } } } }],
]);

same('loraRefable：目录穿越 / 绝对路径一律拒', old.loraRefable, recipeModel.loraRefable, [
  [undefined], [null], [''], ['  '], ['dsh/' + SHA_A + '.safetensors'], ['dsh\\x.safetensors'],
  ['../etc/passwd'], ['a/../b'], ['/abs.safetensors'], ['\\unc'], ['C:/x.safetensors'], ['cnface/a.safetensors'],
]);

same('loraRefOf：64hex 名字取 sha，其余退回 name，scale 夹 0–1 并保留两位', old.loraRefOf, recipeModel.loraRefOf, [
  ['dsh/' + SHA_A + '.safetensors', 0.5],
  ['dsh\\' + SHA_A.toUpperCase() + '.safetensors', '0.333'],
  ['cnface/a.safetensors', 2],
  ['plain', -1],
  ['plain', 'x'],
  ['plain', undefined],
  [undefined, 0.8],
]);

same('serializeLoras：去重 + 保持首现顺序 + 过滤非法行', old.serializeLoras, recipeModel.serializeLoras, [
  [undefined], [[]], [[{ name: 'a', scale: 0.5 }, { name: 'a', scale: 0.9 }]],
  [[{ name: '', scale: 1 }, null, 0, 'x']],
  [[{ name: 'dsh/' + SHA_A + '.safetensors', scale: 1 }, { name: 'b', scale: 0.25 }]],
]);

same('loraRowsFromParams：sha 反推文件名、scale 夹取、坏行跳过', old.loraRowsFromParams, recipeModel.loraRowsFromParams, [
  [undefined], [[]], [[{ sha: SHA_A, scale: 0.5 }]], [[{ name: 'x', scale: 2 }]],
  [[null, 3, { sha: '' , name: '' }]], [[{ sha: SHA_B }]],
]);

/* ---------------- 参考图三件套 ---------------- */

same('referenceShasFromParams：单张 / 多张 / 非法值', old.referenceShasFromParams, recipeModel.referenceShasFromParams, [
  [undefined], [{}], [{ source_sha: SHA_A }], [{ source_sha: 'zz' }],
  [{ source_shas: [SHA_A, 'no', SHA_B] }], [{ source_shas: [] }],
  [{ source_sha: SHA_A, source_shas: [SHA_B] }],
]);

same('appendReference：去重、夹上限、非法 sha 不入列', old.appendReference, recipeModel.appendReference, [
  [[], SHA_A], [[], SHA_A, 1], [[SHA_A], SHA_A], [[SHA_A], SHA_B, 1],
  [[SHA_A], SHA_B, 2], [['bad'], SHA_B], [[], 'zz'], [undefined, SHA_A], [[SHA_A], undefined, 0],
]);

test('appendReference：默认上限是 8 —— 第 8 张能进、第 9 张进不去', () => {
  const seven = Array.from({ length: 7 }, (_, index) => String(index).repeat(64).slice(0, 64));
  assert.equal(new Set(seven).size, 7, '夹具应有 7 个互不相同的 sha');
  const eighth = 'e'.repeat(64);
  const ninth = 'f'.repeat(64);
  assert.deepStrictEqual(recipeModel.appendReference(seven, eighth), [...seven, eighth], '第 8 张应当能进');
  assert.equal(recipeModel.appendReference(seven, eighth).length, 8);
  assert.equal(recipeModel.appendReference([...seven, eighth], ninth).length, 8, '第 9 张不该进');
  // 与旧实现逐值一致（失败时能直接看出是哪一边偏了）
  assert.deepStrictEqual(recipeModel.appendReference(seven, eighth), old.appendReference(seven, eighth));
  assert.deepStrictEqual(recipeModel.appendReference([...seven, eighth], ninth), old.appendReference([...seven, eighth], ninth));
});

same('serializeReferences：0/1/2+ 三种提交形状', old.serializeReferences, recipeModel.serializeReferences, [
  [undefined], [[]], [['bad']], [[SHA_A]], [[SHA_A, SHA_B]], [[SHA_A, 'no', SHA_B]],
]);

/* ---------------- editModeAdjust（原地改 params，返回值是提示） ---------------- */

const EDIT_CASES = [
  { source_shas: [SHA_A] },
  { source_shas: [SHA_A, SHA_B], scheduler: 'karras', width: 1000, height: 3072 },
  { source_shas: [SHA_A, SHA_B], width: 33, height: 500 },
  { source_shas: [SHA_A, SHA_B], width: 'abc', height: null },
  { source_shas: [SHA_A, SHA_B], scheduler: 'linear', width: 1024, height: 1024 },
  {},
];

test('editModeAdjust：收敛结果与提示文案逐字一致（含 32 吸附 / 512–2048 夹取）', () => {
  for (const input of EDIT_CASES) {
    const a = structuredClone(input);
    const b = structuredClone(input);
    const expected = old.editModeAdjust(a);
    const actual = recipeModel.editModeAdjust(b);
    assert.deepStrictEqual(actual, expected, JSON.stringify(input));
    assert.deepStrictEqual(b, a, '被就地改写的 params 必须一致：' + JSON.stringify(input));
  }
});

/* ---------------- resolveSeed ---------------- */

test('resolveSeed：非负整数原样截断，其余换随机 [0, MAX_SEED]', () => {
  for (const value of [0, 7, '12', ' 9 ', 3.9, -1, '-5', 'abc', undefined, null, NaN]) {
    const actual = recipeModel.resolveSeed(value);
    const expected = old.resolveSeed(value);
    if (Number.isFinite(Number(value)) && Number(value) >= 0) assert.equal(actual, expected, String(value));
    else {
      assert.equal(Number.isInteger(actual), true);
      assert.ok(actual >= 0 && actual <= 2147483647, '随机种子越界：' + actual);
      assert.equal(Number.isInteger(expected), true);
    }
  }
});

/* ---------------- referenceUrl ---------------- */

same('referenceUrl：缩略图地址与旧实现同串', old.referenceUrl, recipeForm.referenceUrl, [
  [SHA_A], ['a b'], [''], [undefined], [123],
]);

/* ---------------- 默认配方选择 ---------------- */

const ITEMS = [
  { id: 'qwen-quality', kind: 'image' },
  { id: 'qwen-turbo', kind: 'image' },
  { id: 'h3-turbo480', kind: 'video' },
  { id: 'both', kind: 'video' },
];
const STORED = ['', undefined, null, 'qwen-quality', 'h3-turbo480', 'gone', 0];

test('pickDefaultRecipeId：记住的优先、否则钉 qwen-turbo、否则同 kind 第一份', () => {
  for (const items of [undefined, [], ITEMS, [{ id: 'v', kind: 'video' }]]) {
    for (const stored of STORED) {
      assert.equal(recipeDefaults.pickDefaultRecipeId(items, stored), old.pickDefaultRecipeId(items, stored),
        'items=' + JSON.stringify(items) + ' stored=' + String(stored));
    }
  }
});

test('fallbackRecipeFor：kind 过滤 + remembered 只对 image 生效', () => {
  for (const kind of ['image', 'video', 'audio', undefined]) {
    for (const items of [[], ITEMS, [{ id: 'v', kind: 'video' }]]) {
      for (const remembered of STORED) {
        assert.equal(recipeDefaults.fallbackRecipeFor(kind, items, remembered), old.fallbackRecipeFor(kind, items, remembered),
          kind + ' / ' + JSON.stringify(items) + ' / ' + String(remembered));
      }
    }
  }
});

/* ---------------- localStorage 副作用 ---------------- */

test('readStoredRecipe：无 localStorage 时返回空串（不抛错），有值时原样返回', () => {
  unmountStore();
  assert.equal(recipeDefaults.readStoredRecipe(), old.readStoredRecipe());
  mountStore({ 'dsh-comfy-studio:last-recipe': 'qwen-turbo' });
  assert.equal(recipeDefaults.readStoredRecipe(), 'qwen-turbo');
  assert.equal(recipeDefaults.readStoredRecipe(), old.readStoredRecipe());
  unmountStore();
});

test('rememberRecipe：空 / 非字符串不写，合法 id 写进同一个键', () => {
  const store = mountStore({});
  old.rememberRecipe('');
  old.rememberRecipe(null);
  assert.deepEqual(store.snapshot(), {}, '旧实现不该写空值');
  recipeDefaults.rememberRecipe('');
  recipeDefaults.rememberRecipe(null);
  assert.deepEqual(store.snapshot(), {}, '空值被写进去了');
  old.rememberRecipe('qwen-turbo');
  const expected = store.snapshot();
  store.raw.clear();
  recipeDefaults.rememberRecipe('qwen-turbo');
  assert.deepEqual(store.snapshot(), expected, '写入的键 / 值不一致');
  assert.equal(expected['dsh-comfy-studio:last-recipe'], 'qwen-turbo');
  unmountStore();
});

/* ---------------- generateStatusText ---------------- */

same('generateStatusText：排队 / 运行 / 都没动 三种文案', old.generateStatusText, recipeStatus.generateStatusText, [
  [0, undefined], [5, { running: [], pending: [] }], [5, { running: [1], pending: [] }],
  [5, { running: [], pending: [1, 2] }], [0, { running: [], pending: [1] }],
  ['abc', {}], [-3, { running: [1] }], [12.7, { running: [1] }],
]);
