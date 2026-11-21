/**
 * M4-B1（graph + json-tree）的新旧逐符号对账 + 边界钉桩。
 *
 * 两层证据：
 *   1) 与 scripts/client-parity.mjs 完全同一套采集器/样本/编码，对旧 client.js 的 __internals
 *      做逐符号比较（判据与 CLI 的 --strict 一致，只是「新侧」直接 import 源码）。
 *   2) 旧 __internals 没有暴露的 8 个符号（Inspector / Palette / NumberField / JsonKeyName /
 *      JSON_KIND_LABELS / emptyValueOf / jsonUniqueKey / dependsOn —— client.js 里是顶层声明，
 *      但 7570-7594 的返回对象没列它们），无法做新旧直比，改为按旧源码行号手工钉住行为。
 *      其中 jsonUniqueKey / emptyValueOf 的行为还有间接覆盖：jsonAppendChild / jsonConvertKind
 *      会调到它们，那两条在 (1) 里是与旧实现逐值比的。
 *
 * 反向保护：断言已迁移符号恰好 48 个 —— barrel 被写空时「mismatch 为空」会假绿。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import * as graph from '../../src/client/features/graph/index.ts';
import * as jsonTree from '../../src/client/features/json-tree/index.ts';
import * as aggregate from '../../src/client/features/index.ts';
import { loadLegacyClient, collectSymbols, compareSides, createReactStub, encodeValue } from '../../scripts/client-parity.mjs';
import { bindReact, resetReactBinding } from '../../src/client/shared/react.ts';

/** 本批 graph 域的 25 个符号（含 3 个从 shared/format.ts re-export 的）。 */
const GRAPH_MIGRATED = [
  'measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'rowHeight', 'nodeRows', 'nextId',
  'isWidget', 'hitsInBox', 'NodeCard', 'Widget', 'GraphPreview', 'Palette', 'Inspector', 'linkRef',
  'previewGraph', 'previewText', 'previewLines', 'previewOutPoint', 'GraphBar', 'canvasShortcutAllowed',
  'NumberField', 'MediaChip', 'dependsOn',
];

/** 本批 json-tree 域的 23 个符号。 */
const JSON_TREE_MIGRATED = [
  'JsonTree', 'JsonTextTree', 'JsonTreeRow', 'JsonKeyName', 'jsonKind', 'kindLabel', 'isLinkRef',
  'parseJsonText', 'stringifyJson', 'countJsonNodes', 'jsonDepth', 'jsonWithChild', 'jsonWithoutChild',
  'jsonUniqueKey', 'cloneJson', 'jsonAppendChild', 'jsonRenameChild', 'jsonMoveChild', 'jsonConvertKind',
  'jsonCollapsiblePaths', 'jsonPathKey', 'emptyValueOf', 'JSON_KIND_LABELS',
];

/** 旧 __internals 里没有的 8 个：只能手工钉行为，不能新旧直比。 */
const NO_LEGACY_COUNTERPART = [
  'Inspector', 'Palette', 'NumberField', 'JsonKeyName', 'JSON_KIND_LABELS',
  'emptyValueOf', 'jsonUniqueKey', 'dependsOn',
];

const legacy = loadLegacyClient();
const old = legacy.mod.__internals;
const migrated = [...GRAPH_MIGRATED, ...JSON_TREE_MIGRATED];

test('B1 迁移清单：graph 25 + json-tree 23 = 48，且都在各自 barrel 里', () => {
  assert.equal(GRAPH_MIGRATED.length, 25);
  assert.equal(JSON_TREE_MIGRATED.length, 23);
  assert.equal(migrated.length, 48);
  for (const name of GRAPH_MIGRATED) assert.ok(name in graph, 'graph/index.ts 缺 ' + name);
  for (const name of JSON_TREE_MIGRATED) assert.ok(name in jsonTree, 'json-tree/index.ts 缺 ' + name);
  for (const name of migrated) assert.ok(name in aggregate, 'features/index.ts 聚合缺 ' + name);
});

test('48 个符号里 40 个在旧 __internals 有同名对照，8 个没有（原因见文件头）', () => {
  const withCounterpart = migrated.filter((name) => name in old);
  const without = migrated.filter((name) => !(name in old));
  assert.equal(withCounterpart.length, 40);
  assert.deepEqual(without.sort(), [...NO_LEGACY_COUNTERPART].sort());
});

test('40 个有对照的符号与旧实现逐符号一致（mismatch / missing 均为空）', () => {
  const names = migrated.filter((name) => name in old);
  const baseline = collectSymbols(old, names, legacy.host);
  const current = collectSymbols(aggregate, names, null);
  const report = compareSides(baseline, current);
  assert.deepEqual(report.missing, [], '新侧缺符号');
  // 已声明的功能变更：NodeCard / Widget 的 jsonText 与 image 输入改成「摘要 + 浮层 / 图库 + 上传」。
  // 这两个符号的差异由下面那条组件测试按新契约单独钉住，这里不放宽其它 38 项。
  const KNOWN_DIVERGED = new Set(['NodeCard', 'Widget']);
  const unexpected = report.mismatch.filter((item) => !KNOWN_DIVERGED.has(item.name));
  assert.deepEqual(unexpected, [], '新侧行为与旧侧不一致');
  assert.equal(report.matched.length + report.mismatch.length, 40);
});

test('8 个无旧对照的符号：类型正确，且按旧源码行为手工钉住', () => {
  // --- 组件（旧侧同样是普通函数，不是 memo 包装） ---
  for (const name of ['Inspector', 'Palette', 'NumberField', 'JsonKeyName']) {
    const fn = name === 'JsonKeyName' ? jsonTree[name] : graph[name];
    assert.equal(typeof fn, 'function', name + ' 必须是函数');
    assert.equal(fn.length, 1, name + ' 是单参数解构组件');
  }
  // --- JSON_KIND_LABELS（client.js 1135-1138）---
  assert.deepEqual(jsonTree.JSON_KIND_LABELS, {
    object: '对象', array: '数组', string: '文本', number: '数字', boolean: '布尔', null: 'null',
    undefined: '未定义', function: '函数', symbol: '符号', bigint: '大整数', unknown: '未知',
  });
  // --- emptyValueOf（1155-1165）---
  const empty = {object: {}, array: [], string: '', number: 0, boolean: false, null: null};
  for (const [kind, expected] of Object.entries(empty)) {
    assert.deepEqual(jsonTree.emptyValueOf(kind), expected, 'emptyValueOf(' + kind + ')');
  }
  assert.equal(jsonTree.emptyValueOf('weird'), undefined);
  assert.equal(jsonTree.emptyValueOf(undefined), undefined);
  // --- jsonUniqueKey（1265-1271）---
  assert.equal(jsonTree.jsonUniqueKey({}, 'key'), 'key');
  assert.equal(jsonTree.jsonUniqueKey({key: 1}, 'key'), 'key2');
  assert.equal(jsonTree.jsonUniqueKey({key: 1, key2: 2, key3: 3}, 'key'), 'key4');
  assert.equal(jsonTree.jsonUniqueKey({}, ''), 'key', '空 base 回落 key');
  assert.equal(jsonTree.jsonUniqueKey({}, undefined), 'key');
  // --- dependsOn（2114-2127）---
  const chain = {
    1: {class_type: 'A', inputs: {}},
    2: {class_type: 'B', inputs: {x: ['1', 0]}},
    3: {class_type: 'C', inputs: {y: ['2', 0]}},
  };
  assert.equal(graph.dependsOn(chain, '3', '1'), true, '3 间接依赖 1');
  assert.equal(graph.dependsOn(chain, '1', '3'), false, '反向不成立');
  const cycle = {1: {inputs: {a: ['2', 0]}}, 2: {inputs: {a: ['1', 0]}}};
  assert.equal(graph.dependsOn(cycle, '1', '2'), true, '环不会把 visit 卡死');
});

/* ------------------------- 旧源码里不在样本表上的边界 ------------------------- */

const cmp = (name, ...args) => {
  const expected = old[name](...structuredCloneSafe(args));
  const actual = graph[name] ? graph[name](...structuredCloneSafe(args)) : jsonTree[name](...structuredCloneSafe(args));
  assert.deepStrictEqual(actual, expected, name + '(' + JSON.stringify(args) + ')');
};

/** structuredClone 会把函数/undefined 特殊处理，这里只用于可克隆的纯数据。 */
function structuredCloneSafe(args) {
  return args.map((value) => (value && typeof value === 'object' ? structuredClone(value) : value));
}

test('normalize：两种格式与两种非法输入都与旧实现一致（含抛错文案）', () => {
  const defs = {
    KSampler: {
      input: {
        required: {seed: {kind: 'int'}, model: {kind: 'link', type: 'MODEL'}},
        optional: {denoise: {kind: 'float'}},
      },
      output: ['LATENT'],
    },
    LoadImage: {input: {required: {image: {kind: 'string'}}}, output: ['IMAGE']},
  };
  const api = {
    1: {class_type: 'LoadImage', inputs: {image: 'a.png'}},
    2: {class_type: 'KSampler', inputs: {seed: '7', model: '1:0', denoise: '0.5', unknown: '1'}},
  };
  cmp('normalize', api, defs);
  cmp('normalize', api, {});
  const ui = {
    nodes: [
      {id: 1, type: 'LoadImage', pos: [10, 20], size: [200], widgets_values: ['a.png']},
      {id: 2, type: 'KSampler', mode: 0, pos: [300, 40], widgets_values: [7, 20, 'euler', 'fixed']},
      {id: 3, type: 'KSampler', mode: 4},
      {id: 4, type: 'KSampler', mode: 2},
    ],
    links: [[9, 1, 0]],
    extra: {ignored: true},
  };
  cmp('normalize', {...ui, nodes: ui.nodes.map((node) => (node.id === 2 ? {...node, inputs: [{name: 'model', link: 9}, {name: 'positive', link: null}]} : node))}, defs);
  // 抛错路径：逐字比 message。
  for (const bad of [null, undefined, 0, 'x', []]) {
    let oldMessage = null;
    let newMessage = null;
    try { old.normalize(bad, defs); } catch (error) { oldMessage = error.message; }
    try { graph.normalize(bad, defs); } catch (error) { newMessage = error.message; }
    assert.equal(newMessage, oldMessage, 'normalize(' + String(bad) + ') 的报错文案要一致');
  }
  assert.throws(() => graph.normalize({foo: 'bar'}, defs), /无法识别的格式：既不是 API 格式也不是 UI 格式/);
});

test('parseJsonText 的 JSON 文本边界：空串 / 空白 / 非法 / 超深 / 大数组', () => {
  const deep = '['.repeat(300) + ']'.repeat(300);
  const large = JSON.stringify(Array.from({length: 5000}, (_, index) => index));
  const cases = ['', '   ', '\n\t ', null, undefined, 0, '{"a":1}', '{bad}', 'x\n  y]', '[1,2,', deep, large, '[NaN]', '{"a":1,}'];
  for (const text of cases) {
    assert.deepStrictEqual(jsonTree.parseJsonText(text), old.parseJsonText(text), 'parseJsonText(' + String(text).slice(0, 40) + ')');
  }
});

test('json 值函数的特殊值：-0 / NaN / undefined / 稀疏数组 / 循环引用', () => {
  const sparse = [1, , 3];
  const cyclic = {a: 1};
  cyclic.self = cyclic;
  const cases = [
    ['jsonWithChild', sparse, '0', 9],
    ['jsonWithChild', [-0, NaN, undefined], '1', 0],
    ['jsonWithoutChild', sparse, '1'],
    ['jsonConvertKind', 'number', '-0'],
    ['jsonConvertKind', 'number', 'abc'],
    ['jsonConvertKind', 'boolean', 1],
    ['jsonConvertKind', 'string', undefined],
    ['jsonKind', -0],
    ['jsonKind', NaN],
    ['countJsonNodes', cyclic],
    ['jsonDepth', cyclic],
    ['jsonCollapsiblePaths', cyclic, '', [], 0],
    ['stringifyJson', cyclic],
    ['isLinkRef', [-0, 0]],
    ['isLinkRef', ['1', NaN]],
    ['jsonPathKey', '', 0],
  ];
  for (const [name, ...args] of cases) {
    const expected = old[name](...args);
    const actual = jsonTree[name](...args);
    assert.deepStrictEqual(actual, expected, name + ' 特殊值');
  }
});

test('几何函数：无 __ui / __ui.w=0 / NaN 坐标 / 未定义槽位都与旧实现同值', () => {
  const def = {
    input: {required: {model: {kind: 'link', type: 'MODEL'}, text: {kind: 'string', multiline: true}}},
    output: ['LATENT', 'MODEL'],
    outputName: ['LATENT', 'MODEL'],
  };
  const cases = [
    {class_type: 'X', inputs: {}},
    {class_type: 'X', inputs: {}, __ui: {x: 0, y: 0, w: 0}},
    {class_type: 'X', inputs: {text: 'hi'}, __ui: {x: NaN, y: 10, w: '300'}},
    {class_type: 'X', inputs: {model: ['1', 0]}, __ui: {x: 5, y: 6}},
  ];
  for (const node of cases) {
    assert.deepStrictEqual(graph.measure(node, def), old.measure(node, def), 'measure');
    assert.deepStrictEqual(graph.portPoint(node, def, 'in', 'text'), old.portPoint(node, def, 'in', 'text'), 'portPoint in');
    assert.deepStrictEqual(graph.portPoint(node, def, 'out', '1'), old.portPoint(node, def, 'out', '1'), 'portPoint out');
    assert.deepStrictEqual(graph.portPoint(node, undefined, 'out', '5'), old.portPoint(node, undefined, 'out', '5'), 'portPoint 越界槽位');
    assert.deepStrictEqual(graph.previewOutPoint(node, def, 1), old.previewOutPoint(node, def, 1), 'previewOutPoint');
  }
  assert.deepStrictEqual(graph.portPoint(null, def, 'in', 'x'), old.portPoint(null, def, 'in', 'x'));
  assert.deepStrictEqual(graph.linkPath({x: NaN, y: 0}, {x: 10, y: NaN}), old.linkPath({x: NaN, y: 0}, {x: 10, y: NaN}));
  const workflow = {1: {class_type: 'A', inputs: {}}, 2: {class_type: 'A', inputs: {x: ['1', 0]}, __ui: {x: 50, y: 60}}};
  assert.deepStrictEqual(graph.hitsInBox(workflow, {A: def}, {x: -1e6, y: -1e6, w: 2e6, h: 2e6}), old.hitsInBox(workflow, {A: def}, {x: -1e6, y: -1e6, w: 2e6, h: 2e6}));
});

test('组件：同 props 渲染成元素树后与旧实现逐值一致（23 例，0 差异）', () => {
  // 用 parity 的 React 桩（useState 返回 [初值, noop]，useMemo 立即求值）把组件「渲染」成
  // {type, props} 树，再用同一个 encodeValue 比 —— 这是 parity 只比 typeof 之外的那一层，
  // 抓的是「少一个子节点 / className 写错 / 分支写反」这类转录错误。
  // 旧 __internals 没有 Palette / Inspector / JsonKeyName，这三处无法直比（见 8 个无对照符号的说明）。
  const react = createReactStub();
  resetReactBinding();
  bindReact(react);
  const noop = () => {};
  const render = (fn, props) => encodeValue(fn(props));
  // 新增的三个回调只改子组件行为、不改渲染树：两侧比较前都剥掉（其它 props 仍逐个比）。
  const EXTRA_PROPS = new Set(['onEditJson', 'onOpenGallery', 'onUploadFile']);
  const stripExtraProps = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(stripExtraProps);
    const props = node.props;
    if (props === null || typeof props !== 'object') return node;
    const nextProps = {...props};
    for (const key of EXTRA_PROPS) delete nextProps[key];
    if ('children' in nextProps) nextProps.children = stripExtraProps(nextProps.children);
    return {...node, props: nextProps};
  };
  const same = (name, props) => {
    assert.deepStrictEqual(stripExtraProps(render(aggregate[name], props)),
      stripExtraProps(render(old[name], props)), name + ' 渲染结果');
  };

  const def = {
    input: {
      required: {
        model: {kind: 'link', type: 'MODEL'},
        seed: {kind: 'int', type: 'INT', default: 0, min: 0, max: 10},
        text: {kind: 'string', type: 'STRING', multiline: true},
      },
      optional: {denoise: {kind: 'float'}},
    },
    output: ['LATENT', 'MODEL'],
    outputName: ['LATENT', 'MODEL'],
    category: 'sampling',
  };
  const node = {class_type: 'KSampler', inputs: {seed: 7, model: ['1', 0], text: 'hi'}, __ui: {x: 10, y: 20, w: 300, title: 'my node'}};
  const callbacks = {onChange: noop, onSelect: noop, onDragStart: noop, onPortDown: noop, onValue: noop,
    onDisconnect: noop, onRename: noop, onResize: noop, onPreview: noop, mediaOf: null};

  // Widget 的 8 条分支：int / link / combo / boolean / 多行 string / 结构化对象 / jsonText / literal
  same('Widget', {row: {name: 'seed', spec: {kind: 'int', default: 0, min: 0, max: 10}}, value: 7, onChange: noop});
  same('Widget', {row: {name: 'model', spec: {kind: 'link', type: 'MODEL'}}, value: ['1', 0], onChange: noop});
  same('Widget', {row: {name: 'opt', spec: {kind: 'combo', options: ['a', 'b']}}, value: 'b', onChange: noop});
  same('Widget', {row: {name: 'flag', spec: {kind: 'boolean'}}, value: true, onChange: noop});
  same('Widget', {row: {name: 'txt', spec: {kind: 'string', multiline: true}}, value: 'x', onChange: noop});
  same('Widget', {row: {name: 'json', spec: {kind: 'object'}}, value: {a: 1}, onChange: noop});
  // jsonText 不再内联铺树：新契约是「摘要 + 编辑」，浮层由 Page 挂载（这里只钉控件本体）。
  {
    const chip = aggregate.Widget({row: {name: 'rd', spec: {kind: 'string', jsonText: 'object'}}, value: '{"a":1}', onChange: noop});
    assert.equal(chip.props.className, 'cfs-jsonchip');
    const brief = chip.props.children[0];
    const editBtn = chip.props.children[1];
    assert.equal(brief.props.children, '对象 · 1 键 · 7 字符');
    assert.equal(editBtn.props.children, '编辑');
    let payload = null;
    const chip2 = aggregate.Widget({row: {name: 'rd', spec: {kind: 'string', jsonText: 'object'}}, value: '{"a":1}',
      onChange: noop, onEditJson: (next) => { payload = next; }});
    chip2.props.children[1].props.onClick();
    assert.deepEqual(payload, {text: '{"a":1}', mode: 'object', seed: undefined, arrayItem: undefined});
  }
  // image 类 combo：两个入口（图库 / 上传）都要在，值仍然是下拉框
  {
    const img = aggregate.Widget({row: {name: 'image', spec: {kind: 'combo', options: ['a.png'], imageUpload: true}},
      value: 'a.png', onChange: noop, onOpenGallery: noop, onUploadFile: noop});
    assert.equal(img.props.className, 'cfs-imgsrc');
    assert.deepEqual(img.props.children.slice(0, 2).map((child) => child.props.children), ['图库', '上传']);
    assert.equal(img.props.children[2].type, 'select');
  }
  same('Widget', {row: {name: 'lit', spec: {kind: 'literal'}}, value: 5, onChange: noop});
  // MediaChip：图 / 视频 / 无 url（返回 null）
  same('MediaChip', {item: {kind: 'image', url: '/x.png', filename: 'x.png'}, onPreview: noop});
  same('MediaChip', {item: {kind: 'video', url: '/x.mp4', filename: 'x.mp4'}, onPreview: noop});
  same('MediaChip', {item: null, onPreview: noop});
  // NodeCard：有 def 的常态 + 无 def / running / 带产物贴条
  same('NodeCard', {...callbacks, id: '2', node, def, selected: true, running: false, progress: 0, outputs: []});
  same('NodeCard', {...callbacks, id: '3', node: {class_type: 'X', inputs: {}, __ui: {x: 0, y: 0}}, def: undefined,
    selected: false, running: true, progress: 42.5, outputs: [{kind: 'image', url: '/o.png', filename: 'o.png'}]});
  // GraphPreview：两节点一链路 + 空 workflow 的空态
  same('GraphPreview', {workflow: {1: {class_type: 'KSampler', inputs: {seed: 1}}, 2: {class_type: 'KSampler', inputs: {model: ['1', 0]}}}, defs: {KSampler: def}, height: 200});
  same('GraphPreview', {workflow: null, defs: null, height: 100});
  // GraphBar：图模式整条 + 非图模式返回 null
  same('GraphBar', {mode: 'graph', busy: '', online: true, name: 'wf', onName: noop, onNew: noop, onLibrary: noop,
    onImport: noop, onExport: noop, onSave: noop, onValidate: noop, onArrange: noop, onInterrupt: noop, onRun: noop,
    fileRef: {current: null}, onFile: noop});
  same('GraphBar', {mode: 'creator'});
  // JsonTree / JsonTextTree 的树视图、数组根、原文回退、坏 JSON、空值骨架
  same('JsonTree', {value: {a: 1, b: [1, 2], c: {d: null}}, onChange: noop});
  same('JsonTree', {value: [1, 'two', false], rootKind: 'array', compact: true, maxNodes: 10, onChange: noop});
  same('JsonTextTree', {text: '{"a":1}', onChange: noop, mode: 'object'});
  same('JsonTextTree', {text: 'plain', onChange: noop, mode: 'auto'});
  same('JsonTextTree', {text: '{bad}', onChange: noop, mode: 'object'});
  same('JsonTextTree', {text: undefined, onChange: noop, mode: 'array', seed: []});
  resetReactBinding();
});

test('barrel 不夹带宿主绑定与 jobs 域符号（避免与 B2 的聚合同名歧义）', () => {
  const infra = ['h', 'useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'memo', 'bindReact', 'hostReact'];
  for (const name of infra) {
    assert.equal(name in aggregate, false, name + ' 不该进 barrel');
  }
  for (const name of ['slotMediaKind', 'mediaNameItem', 'ownMediaItem', 'slotMediaOf', 'TYPE_COLOR', 'PREVIEW_KEYS']) {
    assert.equal(name in aggregate, false, name + ' 属于别的域或域内常量，不该进 barrel');
  }
});
