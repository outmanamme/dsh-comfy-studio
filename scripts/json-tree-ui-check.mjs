/**
 * 级联 JSON 编辑器（client.js 里的 JsonTree）行为自检。
 *
 * 本机的 react 实体不全（profile 里只有一个空目录），所以这里不跑 React SSR，
 * 而是用一组最小桩把 client.js 的 factory 跑起来：
 *   - createElement 直接把函数组件执行掉，得到一棵 { type, props } 的普通对象树；
 *   - hooks 给固定值（useState 的可写性不参与断言，交互一律通过渲染出来的
 *     按钮 props.onClick 触发，断言的是「回调契约」——这正是我改的东西）。
 * 这样能在没有浏览器的情况下钉住：删父节点连带子树、加子节点不撞键、
 * 重名拒改、连线值不被当数组编辑、节点卡片走紧凑树。
 *
 *   node scripts/json-tree-ui-check.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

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

/* ---------------- 最小 React 桩 ---------------- */

function createElement(type, props, ...children) {
  const merged = Object.assign({}, props);
  const kid = children.length === 0 ? undefined : children.length === 1 ? children[0] : children;
  if (kid !== undefined) merged.children = kid;
  if (typeof type === 'function') {
    // class 组件要用 new，函数组件直接调用 —— 否则会踩「Class constructor cannot be invoked」。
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

function boot() {
  const registered = [];
  const styles = [];
  const windowMock = { __ModuleLoader__: { load(spec) { registered.push(spec); } } };
  const documentMock = {
    createElement() { return { textContent: '', remove() {} }; },
    head: { append(node) { styles.push(node); } },
  };
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'require', code + '\n//# sourceURL=client.js')(
    windowMock, documentMock, () => reactStub,
  );
  return { registered, styles };
}

const booted = boot();
const mod = booted.registered[0].factory(() => reactStub);
const ctxMock = { effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
  slots: { inject(_n, f) { f(); }, register() { return () => {}; } } };
mod.apply(ctxMock);
const I = mod.__internals;

/* ---------------- 遍历渲染树 ---------------- */

function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return; }
  if (typeof node !== 'object') return;
  visit(node);
  if (node.props) walk(node.props.children, visit);
}

function findAll(tree, predicate) {
  const out = [];
  walk(tree, (node) => { if (node.props && predicate(node)) out.push(node); });
  return out;
}

const className = (node) => (node.props && typeof node.props.className === 'string' ? node.props.className : '');
const buttons = (tree) => findAll(tree, (node) => className(node).startsWith('cfs-jtbtn'));
/** 编辑器根：cfs-jt（节点卡片里的紧凑形态是 "cfs-jt compact"）。 */
const isTreeRoot = (node) => className(node).split(' ')[0] === 'cfs-jt';

console.log('级联 JSON 编辑器行为自检');

// ── 1. 树操作（client 内联那一份） ─────────────────────────
check('jsonWithChild 不可变：原容器不动，新容器换掉指定槽位', () => {
  const value = { a: 1, b: 2 };
  const next = I.jsonWithChild(value, 'a', 9);
  assert.equal(value.a, 1, '原值被改了');
  assert.deepEqual(next, { a: 9, b: 2 });
  const arr = I.jsonWithChild([1, 2, 3], '1', 'x');
  assert.deepEqual(arr, [1, 'x', 3]);
  assert.deepEqual([1, 2, 3], [1, 2, 3]);
});

check('删父节点连带整棵子树（这是需求的核心）', () => {
  const value = { keep: 1, drop: { inner: { deep: [1, 2] } } };
  const before = I.countJsonNodes(value);
  const next = I.jsonWithoutChild(value, 'drop');
  assert.deepEqual(next, { keep: 1 });
  assert.equal(Object.hasOwn(next, 'drop'), false);
  // 少掉的节点数必须正好等于被删子树的节点数：没有漏删，也没有误删兄弟。
  assert.equal(before - I.countJsonNodes(next), I.countJsonNodes(value.drop), '子树少算/多算了');
});

check('数组删一项：下标重排，其余值不动', () => {
  assert.deepEqual(I.jsonWithoutChild(['a', 'b', 'c'], '1'), ['a', 'c']);
});

check('jsonAppendChild 连加两次不撞键（key → key2）', () => {
  let value = {};
  const first = I.jsonAppendChild(value);
  value = first.container;
  assert.equal(first.key, 'key');
  const second = I.jsonAppendChild(value);
  assert.equal(second.key, 'key2');
  assert.deepEqual(Object.keys(second.container), ['key', 'key2']);
});

check('数组加子节点追加在末尾，键就是新下标', () => {
  const result = I.jsonAppendChild(['a']);
  assert.equal(result.key, '1');
  assert.deepEqual(result.container, ['a', '']);
});

check('jsonRenameChild：重名拒、空名拒、正常改名保留顺序', () => {
  assert.equal(I.jsonRenameChild({ a: 1, b: 2 }, 'a', 'b').error, '已经有「b」了');
  assert.equal(I.jsonRenameChild({ a: 1 }, 'a', '  ').error, '键名不能为空');
  const ok = I.jsonRenameChild({ a: 1, b: 2, c: 3 }, 'b', 'z');
  assert.equal(ok.error, '');
  assert.deepEqual(Object.keys(ok.container), ['a', 'z', 'c']);
  assert.deepEqual(ok.container, { a: 1, z: 2, c: 3 });
});

check('jsonMoveChild：数组重排、对象保序，越界不动', () => {
  assert.deepEqual(I.jsonMoveChild(['a', 'b', 'c'], '0', 1), ['b', 'a', 'c']);
  assert.deepEqual(I.jsonMoveChild(['a', 'b', 'c'], '0', -1), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(I.jsonMoveChild({ a: 1, b: 2, c: 3 }, 'c', -1)), ['a', 'c', 'b']);
  assert.deepEqual(Object.keys(I.jsonMoveChild({ a: 1 }, 'a', 1)), ['a']);
});

check('jsonConvertKind：切类型尽量保住值', () => {
  assert.deepEqual(I.jsonConvertKind('array', { a: 1, b: 2 }), [1, 2]);
  assert.deepEqual(I.jsonConvertKind('object', [1, 2]), { 0: 1, 1: 2 });
  assert.equal(I.jsonConvertKind('string', { a: 1 }), '{\n  "a": 1\n}');
  assert.equal(I.jsonConvertKind('number', '5.5'), 5.5);
  assert.equal(I.jsonConvertKind('number', 'abc'), 0);
  assert.equal(I.jsonConvertKind('boolean', 'true'), true);
  assert.equal(I.jsonConvertKind('null', { a: 1 }), null);
  assert.deepEqual(I.jsonConvertKind('object', 'scalar'), {});
});

// ── 2. 连线值保护 ──────────────────────────────────────────
check('isLinkRef 认得出连线引用，不会被当数组编辑', () => {
  assert.equal(I.isLinkRef(['6', 0]), true);
  assert.equal(I.isLinkRef([6, 1]), true);
  assert.equal(I.isLinkRef(['a', 'b']), false);
  assert.equal(I.isLinkRef([]), false);
  assert.equal(I.isLinkRef({ 0: '6', 1: 0 }), false);
});

// ── 3. 渲染：树结构、按钮、交互契约 ────────────────────────
const sample = { keep: 1, drop: { inner: { deep: [1, 2] } }, list: ['a', 'b'] };

check('树能渲染出来：根是 cfs-jt，头上有视图切换', () => {
  const tree = createElement(I.JsonTree, { value: sample, onChange: () => {} });
  assert.ok(className(tree).startsWith('cfs-jt'), className(tree));
  // 两个坑：容器类名是 cfs-jtmodes（前缀会多算一个），选中的按钮是 "cfs-jtmode on"
  // （全等会少算一个）。所以按「第一个空格前的词」比。
  const modes = findAll(tree, (node) => className(node).split(' ')[0] === 'cfs-jtmode');
  // 树 / 原始 / 展开 / 收起
  assert.equal(modes.length, 4, '视图按钮数不对：' + modes.length);
});

check('每个非根节点都有删除按钮，每个容器（含根）都有加号', () => {
  const tree = createElement(I.JsonTree, { value: sample, onChange: () => {} });
  const btns = buttons(tree);
  const dels = btns.filter((node) => node.props.children === '\u00d7');
  const adds = btns.filter((node) => node.props.children === '+');
  assert.equal(dels.length, I.countJsonNodes(sample) - 1, '删除按钮数应等于非根节点数');
  // 容器：根 + drop + inner + deep + list
  assert.equal(adds.length, 5, '加号数应等于容器数（含根）：' + adds.length);
});

/** 按键名找到那一行，再取它自己的删除按钮（不靠渲染顺序猜）。 */
function delButtonOf(tree, keyName) {
  const rows = findAll(tree, (node) => className(node) === 'cfs-jtrow');
  for (const row of rows) {
    const kids = Array.isArray(row.props.children) ? row.props.children : [row.props.children];
    const keyInput = kids.find((kid) => kid && kid.props && kid.props.className === 'cfs-jtkey'
      && kid.props.value === keyName);
    if (!keyInput) continue;
    const actions = kids.find((kid) => kid && kid.props && className(kid) === 'cfs-jtact');
    const del = findAll(actions, (node) => className(node) === 'cfs-jtbtn del')[0];
    if (del) return del;
  }
  return undefined;
}

check('点「drop」的删除按钮：回调里那一整棵子树全没了，兄弟节点保留', () => {
  const calls = [];
  const tree = createElement(I.JsonTree, { value: sample, onChange: (next) => calls.push(next) });
  const del = delButtonOf(tree, 'drop');
  assert.ok(del, '找不到 drop 行的删除按钮');
  del.props.onClick();
  assert.equal(calls.length, 1, '删除没触发 onChange');
  const next = calls[0];
  assert.deepEqual(Object.keys(next), ['keep', 'list'], '剩下的键不对：' + Object.keys(next).join(','));
  assert.equal(next.keep, 1);
  assert.deepEqual(next.list, ['a', 'b']);
  assert.equal(I.countJsonNodes(sample) - I.countJsonNodes(next), I.countJsonNodes(sample.drop),
    '被删掉的节点数应正好等于 drop 子树');
});

check('点加号：回调收到的值多一个键，且不覆盖已有键', () => {
  const calls = [];
  const tree = createElement(I.JsonTree, { value: { a: 1 }, onChange: (next) => calls.push(next) });
  const adds = buttons(tree).filter((node) => node.props.children === '+');
  adds[0].props.onClick();
  assert.equal(calls.length, 1);
  const keys = Object.keys(calls[0]);
  assert.equal(keys.length, 2, '应新增一个键：' + keys.join(','));
  assert.ok(keys.includes('a'));
  assert.ok(keys.includes('key'));
});

check('折叠按钮带 aria-expanded，删除按钮带 aria-label（无障碍）', () => {
  const tree = createElement(I.JsonTree, { value: { a: { b: 1 } }, onChange: () => {} });
  const carets = findAll(tree, (node) => className(node) === 'cfs-jtcaret');
  assert.ok(carets.length >= 2, '容器都该有折叠按钮');
  assert.ok(carets.every((node) => node.props['aria-expanded'] !== undefined));
  for (const node of buttons(tree)) {
    assert.ok(typeof node.props['aria-label'] === 'string' && node.props['aria-label'] !== '',
      '按钮缺 aria-label：' + node.props.children);
  }
});

check('类型下拉覆盖 6 种，值类型跟着数据走', () => {
  const tree = createElement(I.JsonTree, { value: { n: 1, s: 'x', b: false, z: null, o: {}, a: [] }, onChange: () => {} });
  const selects = findAll(tree, (node) => className(node) === 'cfs-jttype');
  assert.equal(selects.length, 7, '根 + 6 个键');
  const kinds = selects.map((node) => node.props.value);
  assert.deepEqual(kinds.slice(0, 7), ['object', 'number', 'string', 'boolean', 'null', 'object', 'array']);
  const options = selects[0].props.children;
  assert.equal(options.length, 6);
});

check('原始视图：切过去给出可编辑 textarea 与解析提示', () => {
  // mode 是组件内部 state，桩里恒为 'tree'；这里直接验证解析函数与切换按钮的 onClick 存在。
  const tree = createElement(I.JsonTree, { value: { a: 1 }, onChange: () => {} });
  const modes = findAll(tree, (node) => className(node).startsWith('cfs-jtmode'));
  const raw = modes.find((node) => node.props.children === '原始');
  assert.ok(raw, '缺少「原始」切换按钮');
  assert.equal(typeof raw.props.onClick, 'function');
  assert.deepEqual(I.parseJsonText('{"a":1}'), { ok: true, value: { a: 1 } });
  assert.equal(I.parseJsonText('{a:1}').ok, false);
});

check('大结构给出「结构偏大」提示（maxNodes 阈值）', () => {
  const big = {};
  for (let index = 0; index < 40; index += 1) big['k' + index] = { v: index };
  const tree = createElement(I.JsonTree, { value: big, onChange: () => {}, maxNodes: 10 });
  const warn = findAll(tree, (node) => className(node) === 'cfs-warn');
  assert.equal(warn.length, 1);
});

// ── 4. 接进两处渲染点 ──────────────────────────────────────
check('配方表单：json 字段渲染成级联树（不是文本框）', () => {
  const tree = I.CreatorControl({
    field: { key: 'extra', label: '扩展参数', type: 'json', rootKind: 'object' },
    value: { a: 1 }, onChange: () => {},
  });
  assert.ok(isTreeRoot(tree), 'json 字段没走 JsonTree：' + className(tree));
});

check('节点卡片：对象值渲染成紧凑级联树，不再显示 [object Object]', () => {
  const tree = I.Widget({ row: { name: 'extra_cfg', spec: { kind: 'string' } }, value: { a: 1 }, onChange: () => {} });
  const holders = findAll(tree, isTreeRoot);
  assert.equal(holders.length, 1, '对象值应该走 JsonTree（找到 ' + holders.length + ' 个树根）');
  assert.ok(className(holders[0]).includes('compact'), '节点里应该是紧凑形态：' + className(holders[0]));
});

check('节点卡片：连线值 [id, slot] 仍按原逻辑处理，不进树编辑器', () => {
  const tree = I.Widget({ row: { name: 'image', spec: { kind: 'link' } }, value: ['6', 0], onChange: () => {} });
  assert.equal(findAll(tree, isTreeRoot).length, 0, '连线值被当数据编辑了');
});

check('配方表单：json 字段的默认值原样保留（不会被 String 成 [object Object]）', () => {
  const field = { key: 'extra', type: 'json', rootKind: 'object' };
  assert.deepEqual(I.normalizeFieldValue(field, { a: 1 }), { a: 1 });
  assert.deepEqual(I.normalizeFieldValue({ key: 'x', type: 'json', rootKind: 'array' }, undefined), []);
  assert.deepEqual(I.normalizeFieldValue({ key: 'x', type: 'json' }, null), {});
});

// ── 5. JSON 文本白名单（regions_data / caption_json 这类 STRING 装 JSON） ──
check('精确档：空值也渲染成树，并带 seed 骨架', () => {
  const tree = I.JsonTextTree({text: '', onChange: () => {}, mode: 'object', seed: {regions: []}});
  assert.ok(isTreeRoot(tree), '空值没有出树：' + className(tree));
  const keys = findAll(tree, (node) => className(node) === 'cfs-jtkey').map((node) => node.props.value);
  assert.deepEqual(keys, ['regions']);
});

check('精确档：编辑后回写的是字符串（节点定义是 STRING）', () => {
  const calls = [];
  const tree = I.JsonTextTree({text: '{"regions":[]}', onChange: (next) => calls.push(next), mode: 'object'});
  const add = buttons(tree).filter((node) => node.props.children === '+');
  add[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0], 'string', '回写必须是字符串，不能塞对象');
  assert.ok(Object.hasOwn(JSON.parse(calls[0]), 'key'), '根上没有新增键：' + calls[0]);
});

check('数组元素用白名单模板，且每个新元素是独立副本', () => {
  const seed = {shape: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.3, rtype: 'obj', text: '', loras: []};
  const once = I.jsonAppendChild([], seed);
  const twice = I.jsonAppendChild(once.container, seed);
  assert.deepEqual(once.container[0], seed);
  assert.equal(twice.container.length, 2);
  assert.notEqual(twice.container[0], twice.container[1], '两个元素共享了同一个引用');
  twice.container[0].x = 9;
  assert.equal(twice.container[1].x, 0.1, '改一个元素影响到了另一个');
  assert.equal(seed.x, 0.1, '模板本身被改了');
});

check('兜底档：普通文本保持文本框，不被劫持', () => {
  const tree = I.JsonTextTree({text: 'a photo of a cat', onChange: () => {}, mode: 'auto'});
  assert.equal(tree.type, 'input');
});

check('兜底档：值能解析成对象就上树', () => {
  const tree = I.JsonTextTree({text: '{"a":1}', onChange: () => {}, mode: 'auto'});
  assert.ok(isTreeRoot(tree));
});

check('坏 JSON：给错误 + 清空重建，不静默吞掉原文', () => {
  const calls = [];
  const tree = I.JsonTextTree({text: '{oops', onChange: (next) => calls.push(next), mode: 'object', seed: {regions: []}});
  const areas = findAll(tree, (node) => node.type === 'textarea');
  assert.equal(areas.length, 1, '坏 JSON 应该留在可编辑的 textarea 里');
  assert.equal(areas[0].props.value, '{oops', '原文被改了');
  assert.equal(findAll(tree, (node) => className(node) === 'cfs-jterr').length, 1);
  const rebuild = findAll(tree, (node) => className(node) === 'cfs-jtmode')
    .find((node) => node.props.children === '清空重建');
  assert.ok(rebuild, '缺少「清空重建」');
  rebuild.props.onClick();
  assert.equal(calls[0], JSON.stringify({regions: []}));
});

check('节点卡片：白名单输入（regions_data）走树', () => {
  const tree = I.Widget({
    row: {
      name: 'regions_data',
      spec: {kind: 'string', jsonText: 'object', jsonSeed: {regions: []}, jsonArrayItem: {shape: 'rect'}},
    },
    value: '', onChange: () => {},
  });
  assert.equal(findAll(tree, isTreeRoot).length, 1, '白名单输入没上树');
});

check('节点卡片：非白名单 STRING 仍是普通输入框', () => {
  const tree = I.Widget({row: {name: 'base_prompt', spec: {kind: 'string'}}, value: 'a photo', onChange: () => {}});
  assert.equal(findAll(tree, isTreeRoot).length, 0);
});

check('配方表单：jsonText 字段走字符串树', () => {
  const tree = I.CreatorControl({
    field: {key: 'regions_data', label: '区域数据', type: 'json', rootKind: 'object', jsonText: 'object'},
    value: '{"regions":[]}', onChange: () => {},
  });
  assert.ok(isTreeRoot(tree), 'jsonText 字段没走字符串树');
});

// ── 6. 样式 ────────────────────────────────────────────────
check('样式里带上了级联树的类（否则界面会裸奔）', () => {
  const css = booted.styles[0].textContent;
  for (const token of ['.cfs-jt{', '.cfs-jtrow', '.cfs-jtbtn', '.cfs-jtkey', '.cfs-jttype', '.cfs-jtraw', '.cfs-jterr']) {
    assert.ok(css.includes(token), '样式缺 ' + token);
  }
});

console.log('');
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项');
} else {
  console.log('失败 ' + failures.length + ' 项，通过 ' + passed + ' 项');
  process.exit(1);
}
