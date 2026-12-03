/**
 * M4-B4 app 壳层：Page / PageSafe / PanelBoundary / Icon / Layout / Tabs / Toast。
 *
 * 这条测试守的是施工图 §6 里最容易「静默错」的三件事：
 *   R1 · Page 内 122 个 hooks 的调用顺序（React 只按序号配对状态，tsc 抓不到）
 *   R2 · 25 个 useRef 的 Ref 桥还留在 Page 体内、读写点没被搬到 props
 *   R4 · slot 注册顺序与 options 形状（这里锚定旧文件的注册段，B5 切换时不许改）
 * 再加一条端到端：同一份真 React 下，新旧 PageSafe 的 SSR 首屏 html 必须逐字节相同。
 *
 * 为什么不用 client-parity 的 SAMPLE_TABLE：Page 是 2918 行的组件，采样器只会比 typeof；
 * 而「渲染树」这一层，新侧在 return 处换成了 workspaceLayout(...)（普通函数，返回同一棵树），
 * 用 SAMPLE_TABLE 的编码比会把「函数调用」和「内联表达式」看成两个形状。
 * 所以这里比 SSR 出来的真实 html（含 class 多重集）—— 那是唯一能覆盖组件边界等价的口径。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHostMock, createReactStub, encodeValue, loadLegacyClient } from '../../scripts/client-parity.mjs';
import * as app from '../../src/client/app/index.ts';
import { bindReact } from '../../src/client/shared/react.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

/* react / react-dom 与 scripts/client-smoke.mjs 同一套取法：本包 devDependency 优先。 */
const PATHS = [
  resolve(PLUGIN_ROOT, 'node_modules'),
  (process.env.COMFY_STUDIO_PROFILE || 'C:/Users/xuping/.dsh/profiles/desktop') + '/node_modules',
];
const load = (id) => require(require.resolve(id, { paths: PATHS }));
const React = load('react');
const { renderToStaticMarkup } = load('react-dom/server');

const LEGACY_SOURCE = readFileSync(resolve(PLUGIN_ROOT, 'client.js'), 'utf8');
const PAGE_SOURCE = readFileSync(resolve(PLUGIN_ROOT, 'src/client/app/Page.ts'), 'utf8');

/* ---------------- 静态：hook 调用序列 ---------------- */

/**
 * 取一个函数体内所有 use* 调用（顺序即执行顺序）。
 * 用 TS 的 AST 而不是正则：注释里有 '122 个 hooks（useState 72…）' 这类文字，
 * 正则会把它们算成调用点，钩子序号的判据立刻失真。
 */
function hookCallsOf(source, fileKind, functionName) {
  const sf = ts.createSourceFile('x' + (fileKind === 'ts' ? '.ts' : '.js'), source, ts.ScriptTarget.Latest, true, fileKind === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  let target = null;
  const seek = (node) => {
    if (!target && ts.isFunctionDeclaration(node) && node.name && node.name.text === functionName) { target = node; return; }
    ts.forEachChild(node, seek);
  };
  seek(sf);
  if (!target) throw new Error('找不到函数：' + functionName);
  const calls = [];
  const walk = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text)) {
      calls.push({ name: node.expression.text, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, walk);
  };
  walk(target.body);
  return calls;
}

const OLD_HOOKS = hookCallsOf(LEGACY_SOURCE, 'js', 'Page');
const NEW_HOOKS = hookCallsOf(PAGE_SOURCE, 'ts', 'Page');

/**
 * M4 之后新增的 hook：只允许这几处白名单按序插入，其余顺序仍必须与旧实现逐项相同。
 * 四个 useState 对应 jsonText 浮层编辑器 / 图库选图浮层 / 上传目标字段 / 画布当前配方。
 * 最后一个是「保存回原配方」需要的：保存浮层要知道画布是从哪份配方载入的，才能默认写回。
 */
const NEW_HOOK_INSERTIONS = ['useState', 'useState', 'useState', 'useState', 'useState'];

/** 从左到右对齐：允许在白名单里的 hook 处跳过新实现多出来的项。 */
function alignHooks(oldNames, newNames, insertions) {
  const pending = insertions.slice();
  const skippedAt = [];
  let i = 0;
  let j = 0;
  while (i < newNames.length) {
    if (j < oldNames.length && newNames[i] === oldNames[j]) { i += 1; j += 1; continue; }
    if (pending.length > 0 && newNames[i] === pending[0]) { pending.shift(); skippedAt.push(i); i += 1; continue; }
    return {ok: false, at: i, expected: oldNames[j], got: newNames[i], skippedAt};
  }
  return {ok: j === oldNames.length && pending.length === 0, at: i, expected: undefined, got: undefined, skippedAt};
}

test('R1 · Page 的 hooks 顺序与旧实现逐项相同（仅放行白名单插入）', () => {
  assert.equal(OLD_HOOKS.length, 123, '旧实现的 hooks 调用数（含 1 个 useTheme）');
  assert.equal(NEW_HOOKS.length, OLD_HOOKS.length + NEW_HOOK_INSERTIONS.length,
    'hook 数量与白名单不符：' + NEW_HOOKS.length);
  const aligned = alignHooks(OLD_HOOKS.map((h) => h.name), NEW_HOOKS.map((h) => h.name), NEW_HOOK_INSERTIONS);
  assert.ok(aligned.ok, 'hook 顺序错位：第 ' + aligned.at + ' 项期望 '
    + aligned.expected + '，实际 ' + aligned.got);
  assert.deepEqual(aligned.skippedAt.map((index) => NEW_HOOKS[index].name), NEW_HOOK_INSERTIONS,
    '被跳过的项必须正好是白名单里的 useState');
});

test('R1 · hook 构成与施工图一致：useState 72 / useRef 26 / useEffect 16 / useMemo 5 / useCallback 3 / useTheme 1', () => {
  const count = (list) => list.reduce((acc, item) => { acc[item.name] = (acc[item.name] || 0) + 1; return acc; }, {});
  assert.deepEqual(count(OLD_HOOKS), {
    useTheme: 1, useState: 72, useRef: 26, useEffect: 16, useMemo: 5, useCallback: 3,
  });
  // 只放行白名单里的三个 useState，其余构成必须与旧实现完全一致。
  const expectedNew = {...count(OLD_HOOKS)};
  expectedNew.useState += NEW_HOOK_INSERTIONS.length;
  assert.deepEqual(count(NEW_HOOKS), expectedNew);
});

test('R1 · 子组件（Layout/Tabs/Toast/Icon）里一个 hook 都没有', () => {
  for (const name of ['Layout', 'Tabs', 'Toast', 'Icon']) {
    const source = readFileSync(resolve(PLUGIN_ROOT, 'src/client/app/' + name + '.ts'), 'utf8');
    const sf = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const found = [];
    const walk = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text)) found.push(node.expression.text);
      ts.forEachChild(node, walk);
    };
    walk(sf);
    assert.deepEqual(found, [], name + '.ts 里出现了 hook：' + found.join(','));
  }
});

/* ---------------- 静态：Ref 桥 ---------------- */

/** 按 AST 数一个标识符在 Page 体内被引用的次数（注释与字符串不参与，否则文档会污染判据）。 */
function refUseCount(source, fileKind, name) {
  const sf = ts.createSourceFile('x' + (fileKind === 'ts' ? '.ts' : '.js'), source, ts.ScriptTarget.Latest, true, fileKind === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  let target = null;
  const seek = (node) => {
    if (!target && ts.isFunctionDeclaration(node) && node.name && node.name.text === 'Page') { target = node; return; }
    ts.forEachChild(node, seek);
  };
  seek(sf);
  let count = 0;
  const walk = (node) => {
    if (ts.isIdentifier(node) && node.text === name) {
      const parent = node.parent;
      const isPropertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
        || (ts.isPropertyAssignment(parent) && parent.name === node);
      if (!isPropertyName) count += 1;
    }
    ts.forEachChild(node, walk);
  };
  walk(target.body);
  return count;
}

test('R2 · 25 个 useRef 仍在 Page 体内，且 key ref 的读写点没被搬走', () => {
  assert.equal(OLD_HOOKS.filter((h) => h.name === 'useRef').length, 26);
  const bridges = ['wfRef', 'viewRef', 'selectedRef', 'nodesRef', 'undoRef', 'redoRef', 'dragRef',
    'saveRef', 'nameRef', 'libIdRef', 'modeRef', 'toastRef', 'galleryReqSeq'];
  // 白名单只放行「修复 bug 时新增的读取点」，其余 ref 仍要求与旧实现逐字相等：
  // wfRef +1 来自 validate() 的空画布守卫（读当前工作流判空），是 D2 修复的必要读取。
  // wfRef +1：D1 的空图守卫要读当前画布；
// nodesRef +1：载入外部图后按节点真实尺寸适配视野（fitViewToGraph）。
// wfRef +7：D1 空图守卫 1 处；保存浮层与「存为工作流 / 存为配方」共 6 处（读当前画布做剥离与提交）。
// nodesRef +1：载入外部图后按节点真实尺寸适配视野（fitViewToGraph）。
// wfRef +2：保存回原配方（saveRecipeBack 读画布做 workflow 替换）1 处；「保存为新的配方」
//   在签名冲突后重建工作流的重试路径多一次读画布 1 处。
// wfRef -2（2026-11-22）：saveAsRecipe 不再自己 POST library 造容器工作流 —— 归属交给
//   服务端 ensureRecipeWorkflow，重试分支也去掉了，那 2 处读画布的代码随之删除。
const allowedExtra = {wfRef: 6, nodesRef: 1, nameRef: 2, libIdRef: 1};
  for (const name of bridges) {
    const oldCount = refUseCount(LEGACY_SOURCE, 'js', name);
    const newCount = refUseCount(PAGE_SOURCE, 'ts', name);
    assert.equal(newCount, oldCount + (allowedExtra[name] || 0),
      name + ' 的引用次数变了（旧 ' + oldCount + ' / 新 ' + newCount + '）');
  }
  // 拖拽相关回调仍在 Page 体内（它们读 ref 拿最新值；挪到子组件就会变成上一帧快照）
  for (const fn of ['applyDrag', 'endDrag', 'onPortDown', 'nearestPort', 'onCanvasDown', 'onNodeDragStart']) {
    assert.ok(new RegExp('function ' + fn + '\\(').test(PAGE_SOURCE), 'Page 体内找不到 ' + fn);
  }
});

/* ---------------- SSR：首屏等价 ---------------- */

function bootLegacyPage(reactApi, env) {
  const { mod } = loadLegacyClient({ react: reactApi, host: env });
  const slots = [];
  mod.apply({
    effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
    slots: {
      inject(_name, factory) { factory(); },
      register(options, view) { slots.push({ options, view }); return () => {}; },
    },
  });
  return { mod, slots, pageView: slots.find((s) => s.options.name === 'main').view, iconView: slots.find((s) => s.options.name === 'sidebar.panellist').view };
}

function withHostEnv(env, fn) {
  const prevWindow = globalThis.window;
  globalThis.window = env.window;
  try { return fn(); } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
}

test('首屏：新旧 PageSafe 的 SSR html 逐字节相同（class 多重集 = 30 种）', () => {
  const env = createHostMock();
  const legacy = bootLegacyPage(React, env);
  bindReact(React);
  const oldHtml = withHostEnv(env, () => renderToStaticMarkup(React.createElement(legacy.pageView)));
  const newHtml = withHostEnv(env, () => renderToStaticMarkup(React.createElement(app.PageSafe)));
  assert.equal(newHtml.length > 2000, true, '新侧首屏过短：' + newHtml.length);
  const classes = (html) => {
    const list = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean);
    return list.sort();
  };
  assert.deepEqual(classes(newHtml), classes(oldHtml), '首屏 class 多重集不一致');
  assert.equal(new Set(classes(oldHtml)).size, 30, '基线 class 种数变了');
  assert.equal(newHtml, oldHtml, '首屏 html 不一致');
});

test('首屏：B4 承诺的 class 全部在（cfs-top / cfs-canvas / cfs-hint / cfs-name / cfs-bottom / 模板 / 库 / 自动排列）', () => {
  const env = createHostMock();
  bindReact(React);
  const html = withHostEnv(env, () => renderToStaticMarkup(React.createElement(app.PageSafe)));
  for (const needle of ['cfs-top', 'cfs-canvas', 'cfs-hint', 'cfs-name', 'cfs-bottom', '模板/库', '自动排列', 'cfs-main', 'cfs-world', 'cfs-links']) {
    assert.ok(html.includes(needle), '首屏缺少：' + needle);
  }
  const MODIFIERS = new Set(['p', 'd', 'on', 'closed', 'panning']);
  const stray = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)
    .filter((name) => !name.startsWith('cfs') && !MODIFIERS.has(name));
  assert.deepEqual(stray, []);
});

test('组件形态：Page / PageSafe / PanelBoundary / Icon 都是函数且 arity 与旧实现一致', () => {
  const env = createHostMock();
  const legacy = bootLegacyPage(React, env);
  assert.equal(typeof app.Page, 'function');
  assert.equal(typeof app.PageSafe, 'function');
  assert.equal(typeof app.PanelBoundary, 'function');
  assert.equal(typeof app.Icon, 'function');
  const oldPage = legacy.mod.__internals.Page;
  assert.equal(app.Page.length, oldPage.length, 'Page 的 arity 变了');
  assert.equal(app.PanelBoundary.length, legacy.mod.__internals.PanelBoundary.length);
});

test('Icon 的 SSR 与旧实现相同（侧栏面板图标）', () => {
  const env = createHostMock();
  const legacy = bootLegacyPage(React, env);
  bindReact(React);
  const oldHtml = withHostEnv(env, () => renderToStaticMarkup(React.createElement(legacy.iconView, { size: 16 })));
  const newHtml = withHostEnv(env, () => renderToStaticMarkup(React.createElement(app.Icon, { size: 16 })));
  assert.equal(newHtml, oldHtml);
  assert.ok(newHtml.includes('<svg'));
});

/* ---------------- 子组件：h 树形状 ---------------- */

test('Layout/Tabs/Toast 返回的树与旧实现的节点形状一致（type/props/children 顺序）', () => {
  bindReact(React);
  const shim = (value) => value && value.type;
  const layoutTree = app.workspaceLayout({ theme: 'dark', header: 'H', main: 'M', bottom: 'B', overlays: ['P', 'G', 'T'] });
  assert.equal(shim(layoutTree), 'div');
  assert.equal(layoutTree.props.className, 'cfs');
  assert.equal(layoutTree.props['data-theme'], 'dark');
  assert.deepEqual(layoutTree.props.children, ['H', 'M', 'B', 'P', 'G', 'T']);
  const strip = app.tabStrip({ active: 'jobs', collapsed: false,
    labels: { queue: '队列 1', jobs: '任务记录', library: '工作流 2 · 配方 3', gallery: '图库 4' },
    onPick() {}, onToggle() {} });
  assert.equal(strip.props.className, 'cfs-tabs');
  assert.equal(strip.props.children.length, 6);
  assert.deepEqual(strip.props.children.map((child) => child.props.className),
    ['cfs-tab', 'cfs-tab on', 'cfs-tab', 'cfs-tab', 'cfs-sp', 'cfs-btn']);
  assert.equal(strip.props.children[5].props.children, '收起');
  assert.equal(app.toastNode({ toast: null, onAction() {} }), null);
  const toast = app.toastNode({ toast: { kind: 'err', message: '坏了', action: { label: '重试', onClick() {} } }, onAction() {} });
  assert.equal(toast.props.className, 'cfs-toast err');
  assert.equal(toast.props.role, 'alert');
  assert.equal(toast.props['aria-live'], 'assertive');
  assert.deepEqual(toast.props.children.map((c) => c && c.type), ['span', 'button']);
});

test('dragNodes / trackPointer：app 层的两个 legacy 符号与旧实现同行为', () => {
  const env = createHostMock();
  const legacy = bootLegacyPage(React, env);
  const wf = { 1: { class_type: 'A', inputs: {}, __ui: { x: 10, y: 20, w: 100 } } };
  const base = { 1: { x: 0, y: 0 } };
  assert.deepEqual(app.dragNodes(wf, base, 5, -3), legacy.mod.__internals.dragNodes(wf, base, 5, -3));
  assert.deepEqual(app.dragNodes(wf, null, 5, 5), legacy.mod.__internals.dragNodes(wf, null, 5, 5));
  assert.equal(app.trackPointer.length, legacy.mod.__internals.trackPointer.length);
});

/* ---------------- R4：slot 注册顺序与 options 形状 ---------------- */

test('R4 · 旧文件的 slot 注册顺序（main 在前、sidebar.panellist 在后）与 options 字段没被本批动过', () => {
  const env = createHostMock();
  const legacy = bootLegacyPage(React, env);
  assert.deepEqual(legacy.slots.map((s) => s.options.name), ['main', 'sidebar.panellist']);
  assert.equal(legacy.slots[0].options.key, 'comfy-studio');
  assert.equal(typeof legacy.slots[0].options.inject, 'function');
  assert.deepEqual(legacy.slots[1].options, { name: 'sidebar.panellist', id: 'comfy-studio', order: 12, label: 'ComfyUI' });
  // 本批只迁 app 层：注册段仍必须逐字留在 client.js 里（B5 才切换）
  assert.ok(LEGACY_SOURCE.includes("for (const [slot, options, view] of [\n        ['main', {key: 'comfy-studio', inject: () => ({})}, PageSafe],"));
});
/* ---------------- 渲染树：Page 的 h 树逐节点对照 ---------------- */

/**
 * 这一条抵掉「Page 在 SAMPLE_TABLE 里没有样本」的缺口：
 * 旧 side 的 Page() 与新 side 的 Page() 在同一份 React 桩下各自返回一棵 h 树，
 * 用 parity 的 encodeValue（保真 undefined/NaN/-0、按键排序对象、保留数组顺序）逐节点比。
 * Page 之所以能这么比，是因为根节点仍是 h('div', {className:'cfs', …}) ——
 * workspaceLayout(…) 是普通函数而不是组件，不会在树里留下多出来的一层。
 */
test('Page 的渲染树与旧实现逐节点相同（Page 因此有了真实渲染树样本，不再只是 typeof）', () => {
  const env = createHostMock();
  const stub = createReactStub();
  bindReact(stub);
  const legacy = bootLegacyPage(stub, env);
  const oldTree = withHostEnv(env, () => legacy.mod.__internals.Page());
  const newTree = withHostEnv(env, () => app.Page());
  // M4 之后给画布节点 / 参数面板新增的三个回调（JSON 浮层编辑器、图库选图、本机上传）。
  // 它们只决定子组件的内部行为，不改首屏渲染，所以比较前从两侧剥掉；
  // 其余每一个 prop 仍然逐项比对（不是放宽成「只看 type」）。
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
  assert.deepEqual(encodeValue(stripExtraProps(newTree)), encodeValue(stripExtraProps(oldTree)));
  // 再钉一次根节点的形状：少一层/多一层都会被上面那条抓到，这里给一条读得懂的断言
  assert.equal(newTree.type, 'div');
  assert.equal(newTree.props.className, 'cfs');
  assert.equal(newTree.props.children.length, 6);
  assert.deepEqual(newTree.props.children.map((child) => (child === null ? null : child.type)),
    ['div', 'div', 'div', null, null, null]);
});
/* ---------------- PanelBoundary：错误边界语义 ---------------- */

test('PanelBoundary：正常透传 / 出错兜底 与旧 class 逐节点相同', () => {
  const env = createHostMock();
  const stub = createReactStub();
  bindReact(stub);
  const legacy = bootLegacyPage(stub, env);
  const OldClass = legacy.mod.__internals.PanelBoundary;

  // 正常路径：直接透传 children
  assert.equal(new OldClass({ children: 'kid' }).render(), 'kid');
  const newTree = app.PanelBoundary({ children: 'kid' });
  assert.equal(typeof newTree.type, 'function', 'PanelBoundary 应返回错误边界元素');
  assert.equal(new newTree.type(newTree.props).render(), 'kid');

  // 出错路径：getDerivedStateFromError -> cfs-crash 兜底页
  const boom = new Error('kaboom');
  const oldErr = new OldClass({ children: 'kid' });
  oldErr.state = OldClass.getDerivedStateFromError(boom);
  const newErr = new newTree.type({ children: 'kid' });
  newErr.state = newTree.type.getDerivedStateFromError(boom);
  assert.deepEqual(encodeValue(newErr.render()), encodeValue(oldErr.render()));
  assert.ok(renderToStaticMarkup(React.createElement(() => null)) === '');

  // 重试：state 复位后回到 children
  newErr.state = { error: null };
  assert.equal(newErr.render(), 'kid');
});
