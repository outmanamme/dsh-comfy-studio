/**
 * M4-B3 creator 域：草稿三件套 / 帧网格提示 / 创作台组件形态。
 *
 * 重点不是「函数能跑」，而是三件容易被改坏的事：
 *   1) draftStore / draftOf / dropDraft 的不可变性（改了原 store 就等于把别的配方的草稿一起写脏）；
 *   2) durationHint 的三种分支文案（越界必须标红并说明「不会自动截断」）；
 *   3) CreatorControl 的 props 形状 —— scripts/json-tree-ui-check.mjs 292/300 以对象字面量
 *      直接调用它（不经过 React），所以这里用同一套假 React 桩复现那两条断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bindReact, resetReactBinding } from '../../src/client/shared/react.ts';
import { CreatorControl } from '../../src/client/features/recipes/CreatorControl.ts';
import { CreatorField } from '../../src/client/features/recipes/CreatorField.ts';
import { CreatorPane } from '../../src/client/features/creator/CreatorPane.ts';
import { durationHint, framesForSeconds } from '../../src/client/features/creator/duration.ts';
import { draftOf, draftStore, dropDraft } from '../../src/client/features/creator/drafts.ts';
import { readText, writeText } from '../../src/client/features/creator/text.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');

/* ---------------- 与 json-tree-ui-check 同款假 React（组件被就地展开） ---------------- */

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

bindReact(reactStub);

/* ---------------- 旧实现装载 ---------------- */

const code = readFileSync(resolve(PLUGIN_ROOT, 'client.js'), 'utf8');
const registered = [];
const windowMock = { __ModuleLoader__: { load(spec) { registered.push(spec); } } };
new Function('window', 'document', 'require', code + '\n//# sourceURL=client.js')(
  windowMock,
  { createElement() { return { textContent: '', remove() {} }; }, head: { append() {} } },
  () => reactStub,
);
const old = registered[0].factory(() => reactStub).__internals;

/* ---------------- 渲染树遍历 ---------------- */

function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return; }
  if (typeof node !== 'object') return;
  visit(node);
  if (node.props) walk(node.props.children, visit);
}

function findAll(tree, predicate) {
  const found = [];
  walk(tree, (node) => { if (node.props && predicate(node)) found.push(node); });
  return found;
}

const className = (node) => (node.props && typeof node.props.className === 'string' ? node.props.className : '');

/**
 * 结构投影：把函数值折叠成 '[fn]'，其余（className / 文案 / 数值 / style / children 顺序）原样保留。
 * 为什么不能直接 deepStrictEqual 两棵树：每次调用都会新建闭包，assert 按引用比函数，
 * 于是「结构完全相同」也会被判不等（实测：9 种字段全部假红）。
 */
function project(node) {
  if (typeof node === 'function') return '[fn]';
  if (node === null || node === undefined) return node;
  if (Array.isArray(node)) return node.map(project);
  if (typeof node !== 'object') return node;
  const out = {};
  for (const key of Object.keys(node)) out[key] = project(node[key]);
  return out;
}
/** 编辑器根：cfs-jt（节点卡片里的紧凑形态是 "cfs-jt compact"）—— 与 json-tree-ui-check:104 同一判据。 */
const isTreeRoot = (node) => className(node).split(' ')[0] === 'cfs-jt';

/* ---------------- CreatorControl：json 字段必须走树 ---------------- */

test('CreatorControl：json 字段渲染成级联树（json-tree-ui-check 291-297 的同一断言）', () => {
  const tree = CreatorControl({
    field: { key: 'extra', label: '扩展参数', type: 'json', rootKind: 'object' },
    value: { a: 1 }, onChange: () => {},
  });
  assert.ok(isTreeRoot(tree), 'json 字段没走 JsonTree：' + className(tree));
});

test('CreatorControl：json + jsonText 走文本树（提交形状仍是字符串）', () => {
  const tree = CreatorControl({
    field: { key: 'regions', type: 'json', jsonText: 'object' },
    value: '{"a":1}', onChange: () => {},
  });
  assert.ok(isTreeRoot(tree), 'jsonText 字段没走 JsonTextTree：' + className(tree));
  // 传字符串时不能把它当对象树渲染（会得到空对象而不是原文）
  assert.equal(findAll(tree, isTreeRoot).length, 1);
});

test('CreatorControl：只传 {field, value, onChange} 也能跑（其余 props 都不传）', () => {
  const fields = [
    { key: 'p', type: 'textarea' },
    { key: 't', type: 'text' },
    { key: 'n', type: 'int', min: 0, max: 10 },
    { key: 'f', type: 'float' },
    { key: 's', type: 'seed' },
    { key: 'b', type: 'bool' },
    { key: 'sel', type: 'select', options: ['a', 'b'] },
    { key: 'l', type: 'loras' },
    { key: 'i', type: 'images' },
    { key: 'j', type: 'json', rootKind: 'array' },
    { key: 'unknown', type: 'nope' },
  ];
  for (const field of fields) {
    const tree = CreatorControl({ field, value: field.type === 'json' ? [] : '', onChange: () => {} });
    if (field.key === 'unknown') assert.equal(tree, null);
    else assert.ok(tree, field.type + ' 没有渲染出任何东西');
  }
});

test('CreatorControl：9 种字段与旧实现渲染结构一致（同一套假 React，函数值折叠后比较）', () => {
  const cases = [
    [{ field: { key: 'p', type: 'textarea', rows: 6 }, value: 'hi' }],
    [{ field: { key: 'p', type: 'textarea' }, value: 5 }],
    [{ field: { key: 't', type: 'text' }, value: 'x' }],
    [{ field: { key: 'n', type: 'int', min: 1, max: 9 }, value: 3 }],
    [{ field: { key: 'f', type: 'float', step: 0.5 }, value: 1.5 }],
    [{ field: { key: 's', type: 'seed' }, value: -1 }],
    [{ field: { key: 's', type: 'seed' }, value: 42 }],
    [{ field: { key: 'b', type: 'bool' }, value: true }],
    [{ field: { key: 'b', type: 'bool' }, value: undefined }],
    [{ field: { key: 'sel', type: 'select', options: ['a', 'b'] }, value: 'b' }],
    [{ field: { key: 'sel', type: 'select', options: [] }, value: 'b' }],
    [{ field: { key: 'j', type: 'json', rootKind: 'object' }, value: { a: 1 } }],
    [{ field: { key: 'j2', type: 'json', jsonText: 'object' }, value: '{"a":1}' }],
    [{ field: { key: 'i', type: 'images', max: 2 }, value: [] }],
    [{ field: { key: 'l', type: 'loras', max: 2 }, value: [], loraNames: ['dsh/x.safetensors'], loraError: 'err' }],
    [{ field: { key: 'z', type: 'nope' }, value: 1 }],
  ];
  for (const [props] of cases) {
    const base = { ...props, onChange: () => {} };
    const expected = project(old.CreatorControl(base));
    const actual = project(CreatorControl(base));
    assert.deepStrictEqual(actual, expected, JSON.stringify(props.field));
  }
});

/* ---------------- CreatorField：时长提示接线 ---------------- */

test('CreatorField：duration_seconds 挂帧网格提示，其它字段不挂', () => {
  const tree = CreatorField({ field: { key: 'duration_seconds', type: 'float', label: '时长' }, value: 20, onChange: () => {} });
  const warn = findAll(tree, (node) => className(node).includes('cfs-warn'));
  assert.equal(warn.length, 1, '越界值没标红');
  assert.match(warn[0].props.children, /不会自动截断/);
  const ok = CreatorField({ field: { key: 'duration_seconds', type: 'float' }, value: 5, onChange: () => {} });
  assert.equal(findAll(ok, (node) => className(node).includes('cfs-warn')).length, 0);
  assert.match(findAll(ok, (node) => className(node) === 'cfs-rhint')[0].props.children, /124 帧/);
  const other = CreatorField({ field: { key: 'prompt', type: 'text' }, value: 5, onChange: () => {} });
  assert.equal(findAll(other, (node) => className(node) === 'cfs-rhint').length, 0, '普通字段不该有提示');
});

/* ---------------- durationHint / framesForSeconds ---------------- */

test('durationHint：三种分支与旧实现同串（含 NaN / 越界 / 正常）', () => {
  for (const value of [undefined, 'abc', 0, 0.5, 1, 2.5, 5, 10, 15, 15.1, -3, '5']) {
    assert.deepStrictEqual(durationHint(value), old.durationHint(value), 'value=' + String(value));
  }
});

test('framesForSeconds：唯一实现来自 shared/constants.ts（与旧实现逐值一致）', () => {
  for (const value of [0, 1, 2.5, 5, 10, 15, 15.1, -3, NaN, Infinity, '5', null, undefined]) {
    assert.equal(framesForSeconds(value), old.framesForSeconds(value), 'value=' + String(value));
  }
});

/* ---------------- 草稿三件套 ---------------- */

test('draftStore：写某份配方不改别的草稿、不改入参', () => {
  const store = { a: { x: 1 } };
  const next = draftStore(store, 'b', { y: 2 });
  assert.deepStrictEqual(next, { a: { x: 1 }, b: { y: 2 } });
  assert.deepStrictEqual(store, { a: { x: 1 } }, '原 store 被改了');
  assert.equal(next.a, store.a, '未改动的草稿应与入参共享同一引用（旧实现就是浅拷贝）');
});

test('draftStore：空 id / 非对象 values / null store 都有确定行为', () => {
  for (const [store, id, values] of [[null, 'a', { x: 1 }], [{}, '', { x: 1 }], [{}, 5, { x: 1 }], [{ a: 1 }, 'b', null], [{ a: 1 }, 'b', 'str']]) {
    assert.deepStrictEqual(draftStore(store, id, values), old.draftStore(store, id, values), JSON.stringify([store, id, values]));
  }
});

test('draftOf：没改过返回 undefined（= 用配方默认值），改过返回副本', () => {
  const store = { a: { x: 1 } };
  assert.equal(draftOf(store, 'b'), undefined);
  assert.deepStrictEqual(draftOf(store, 'a'), { x: 1 });
  const copy = draftOf(store, 'a');
  copy.x = 9;
  assert.equal(store.a.x, 1, '返回的副本被改动影响到了 store');
  for (const [s, id] of [[null, 'a'], [{}, ''], [{}, 5], [{ a: 1 }, 'zz']]) {
    assert.deepStrictEqual(draftOf(s, id), old.draftOf(s, id), JSON.stringify([s, id]));
  }
});

test('dropDraft：删掉指定配方、其余保留、不改入参', () => {
  const store = { a: { x: 1 }, b: { y: 2 } };
  assert.deepStrictEqual(dropDraft(store, 'a'), { b: { y: 2 } });
  assert.deepStrictEqual(store, { a: { x: 1 }, b: { y: 2 } }, '原 store 被改了');
  assert.deepStrictEqual(dropDraft(null, 'a'), {});
  assert.deepStrictEqual(dropDraft({ a: 1 }, ''), { a: 1 });
});

test('草稿三件套：与旧实现同输入同输出（含边界）', () => {
  const stores = [undefined, null, {}, { a: { x: 1 } }, { a: 1, b: 'str' }];
  const ids = ['', 'a', 'b', 5, undefined];
  for (const store of stores) {
    for (const id of ids) {
      assert.deepStrictEqual(draftStore(store, id, { v: 1 }), old.draftStore(store, id, { v: 1 }));
      assert.deepStrictEqual(draftOf(store, id), old.draftOf(store, id));
      assert.deepStrictEqual(dropDraft(store, id), old.dropDraft(store, id));
    }
  }
});

/* ---------------- 字符串型 localStorage（readText / writeText） ---------------- */

test('readText / writeText：坏值退回 fallback，键值原样读写', () => {
  const data = new Map();
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
  windowMock.localStorage = storage;
  globalThis.window = windowMock;
  try {
    assert.equal(readText('missing', 'all'), 'all');
    writeText('k', 'sizeDesc');
    assert.equal(readText('k', 'all'), 'sizeDesc');
    writeText('empty', '');
    assert.equal(readText('empty', 'fallback'), 'fallback', '空串应退回 fallback');
    // readText / writeText 不在旧 __internals 的 143 个符号里（Page 的私有工具），
    // 所以只断言语义：坏值 / 空串一律退回 fallback，合法值原样返回。
    assert.equal(readText('k', 'all'), 'sizeDesc');
    assert.equal(readText('missing', 'all'), 'all');
  } finally {
    delete windowMock.localStorage;
    delete globalThis.window;
  }
});

/* ---------------- CreatorPane 形态 ---------------- */

test('CreatorPane 是可被宿主当组件用的函数（不依赖 .tsx / 不被 memo 包）', () => {
  assert.equal(typeof CreatorPane, 'function');
  assert.equal(CreatorPane.length, 1, 'props 应是一个对象参数');
  assert.equal(typeof CreatorPane({ mode: 'graph', onNotify: () => {}, onGenerated: () => {}, prefill: null,
    defaultsReq: null, sidebarWidth: 220, onSidebarDrag: () => {}, onSidebarReset: () => {} }), 'object');
});

test('CreatorPane 在创作模式渲染出列表 / 表单 / 生成按钮的骨架', () => {
  const tree = CreatorPane({ mode: 'creator', onNotify: () => {}, onGenerated: () => {}, prefill: null,
    defaultsReq: null, sidebarWidth: 220, onSidebarDrag: () => {}, onSidebarReset: () => {} });
  const classes = [];
  walk(tree, (node) => { for (const name of className(node).split(' ').filter(Boolean)) classes.push(name); });
  for (const needed of ['cfs-creator', 'cfs-rlist', 'cfs-rform', 'cfs-rbody', 'cfs-rfoot', 'cfs-search', 'cfs-kfilter']) {
    assert.ok(classes.includes(needed), '缺 ' + needed + '（实际：' + [...new Set(classes)].join(' ') + '）');
  }
});

test('CreatorPane 在工作流模式整块 display:none（表单状态不丢的前提）', () => {
  const tree = CreatorPane({ mode: 'graph', onNotify: () => {}, onGenerated: () => {}, prefill: null,
    defaultsReq: null, sidebarWidth: 220, onSidebarDrag: () => {}, onSidebarReset: () => {} });
  assert.deepEqual(tree.props.style, { display: 'none' });
});

// 绑定的清理放在进程结束时（node:test 的模块顶层代码先于用例执行，写在这里会提前解绑）。
process.on('exit', () => resetReactBinding());
