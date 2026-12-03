/**
 * M4-B5 entry 契约：新 bundle（dist/client.js）真的接管面板之前必须逐条对上的四件事。
 *
 *   1. __internals 键集合 = 旧 143 + 注入 35 = 178，少一个都是运行期 TypeError；
 *   2. 组件记忆化在装配层补回：旧 client.js 全文只有 GalleryCell(4433) 一处 memo，
 *      B1/B2/B3 约定组件文件顶层不施加 memo，所以这里断言「恰好一次、且就是它」；
 *   3. apply 的 slot 注册顺序与 options 逐字（7602-7607）：main 先、sidebar.panellist 后；
 *   4. 首屏 class 多重集与旧实现一致（30 种）—— 这是「面板长得还是那个面板」的唯一证据。
 *
 * dist 不存在时（还没跑 node build.mjs）跳过运行时部分；静态部分永远跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LEGACY_INTERNALS, LEGACY_INJECTED, createHostMock, createReactStub, loadLegacyClient } from '../../scripts/client-parity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');
const DIST = resolve(PLUGIN_ROOT, 'dist/client.js');
const LEGACY = resolve(PLUGIN_ROOT, 'client.js');
const STYLES_DIR = resolve(PLUGIN_ROOT, 'src/client/styles');
const ENTRY_SOURCE = readFileSync(resolve(PLUGIN_ROOT, 'src/client/entry.ts'), 'utf8');
const DIST_READY = existsSync(DIST);

const EXPECTED_SYMBOLS = [...LEGACY_INTERNALS, ...LEGACY_INJECTED];

/** __internals 里的组件（首字母大写 + 可渲染）。JOB_PAGE_SIZE 这类常量不在其中。 */
const COMPONENTS = [
  'MediaChip', 'NodeCard', 'GalleryCell', 'Widget', 'CreatorField', 'CreatorControl',
  'JsonTree', 'JsonTextTree', 'JsonTreeRow', 'LoraField', 'ImagesField', 'LoraRefresh',
  'GalleryPanel', 'GraphBar', 'Page', 'PanelBoundary', 'GraphPreview', 'Palette',
  'Inspector', 'NumberField', 'JsonKeyName', 'CreatorPane',
];

/* --------------------------- 静态：源码里就守得住的部分 --------------------------- */

/** 从 entry.ts 的 INTERNALS 字面量里取键名（不构建也能查到漏符号）。 */
function internalsKeys() {
  const start = ENTRY_SOURCE.indexOf('const INTERNALS = {');
  const end = ENTRY_SOURCE.indexOf('} as const;', start);
  assert.ok(start >= 0 && end > start, 'entry.ts 里找不到 INTERNALS 字面量');
  const body = ENTRY_SOURCE.slice(start, end);
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((match) => match[1]);
}

test('entry.ts 的 __internals 字面量恰好 178 个键，与裁判清单逐名一致', () => {
  const keys = internalsKeys();
  assert.equal(keys.length, 178, '字面量里的键数不是 178');
  assert.deepEqual([...new Set(keys)].length, keys.length, '字面量里有重复键');
  assert.deepEqual([...keys].sort(), [...EXPECTED_SYMBOLS].sort());
});

test('entry.ts 先绑宿主 React 再装配 __internals（否则 memo/组件取不到宿主实例）', () => {
  const bindAt = ENTRY_SOURCE.indexOf("bindReact(hostRequire('react'))");
  const tableAt = ENTRY_SOURCE.indexOf('const INTERNALS = {');
  assert.ok(bindAt >= 0, 'entry.ts 里没有 bindReact(hostRequire(\'react\'))');
  assert.ok(bindAt < tableAt, 'bindReact 必须早于 INTERNALS 的装配');
  assert.ok(!/from\s+['"]react/.test(ENTRY_SOURCE), 'entry.ts 不许直接 import react');
});

test('slot 注册顺序与 options 逐字照抄 client.js 7602-7607', () => {
  const mainAt = ENTRY_SOURCE.indexOf("['main', {key: 'comfy-studio', inject: () => ({})}, app.PageSafe],");
  const sideAt = ENTRY_SOURCE.indexOf("['sidebar.panellist', {id: 'comfy-studio', order: 12, label: 'ComfyUI'}, app.Icon],");
  assert.ok(mainAt >= 0, 'main 槽位的注册行与旧实现不同形');
  assert.ok(sideAt >= 0, 'sidebar.panellist 槽位的注册行与旧实现不同形');
  assert.ok(mainAt < sideAt, '注册顺序反了：main 必须在前');
});

/* --------------------------- 运行时：dist 产物 --------------------------- */

const skip = DIST_READY ? false : 'dist/client.js 不存在，先跑 node build.mjs';

/** 与 scripts/client-parity.mjs 的 collectFirstScreen 同口径，但装载指定的产物。 */
function firstScreen(file, reactApi) {
  const host = createHostMock();
  const loaded = loadLegacyClient({ file, react: reactApi.React, host });
  const slots = [];
  const ctx = {
    effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
    slots: { inject(_name, factory) { factory(); }, register(options, view) { slots.push({options, view}); return () => {}; } },
  };
  loaded.mod.apply(ctx);
  const main = slots.find((item) => item.options && item.options.name === 'main');
  assert.ok(main, 'apply 没有注册 main 槽位');
  const html = reactApi.server.renderToStaticMarkup(reactApi.React.createElement(main.view));
  const counts = {};
  for (const match of html.matchAll(/class="([^"]*)"/g)) {
    for (const name of match[1].split(/\s+/).filter(Boolean)) counts[name] = (counts[name] || 0) + 1;
  }
  return {host, slots, counts: Object.fromEntries(Object.entries(counts).sort((a, b) => (a[0] < b[0] ? -1 : 1)))};
}

/** 样式期望值：按 styles/index.ts 的段顺序把 12 个文件拼起来（与 CSS_TEXT 同构）。 */
function expectedCssText() {
  const source = readFileSync(resolve(STYLES_DIR, 'index.ts'), 'utf8');
  const tail = source.slice(source.indexOf('CSS_SEGMENTS'));
  const order = [...tail.matchAll(/\{file: '([^']+)'/g)].map((match) => match[1]);
  // 12 段是 client.js 旧模板串的归属；M4 之后允许在末尾追加扩展段（不含旧行区间）。
  const EXTRA = ['field-editors.css', 'gallery-pager.css'];
  assert.equal(order.filter((name) => !EXTRA.includes(name)).length, 12, '旧的 12 段必须还在');
  return '\n' + order.map((name) => readFileSync(resolve(STYLES_DIR, name), 'utf8')).join('') + '\n';
}

test('dist：factory 返回 {inject, __internals, apply}，键集合 178/178（多出 0、缺失 0）', {skip}, () => {
  const calls = [];
  const stub = createReactStub({memo(component) { calls.push(component); return component; }});
  const loaded = loadLegacyClient({ file: DIST, react: stub, host: createHostMock() });
  assert.equal(loaded.spec.id, 'dsh-comfy-studio');
  const mod = loaded.mod;
  assert.deepEqual(mod.inject, ['slots']);
  assert.equal(typeof mod.apply, 'function');
  const keys = Object.keys(mod.__internals);
  assert.equal(keys.length, 178, '新侧 __internals 不是 178 个符号');
  assert.deepEqual(keys.filter((name) => !EXPECTED_SYMBOLS.includes(name)), [], '新侧多出符号');
  assert.deepEqual(EXPECTED_SYMBOLS.filter((name) => !keys.includes(name)), [], '新侧缺符号');
  assert.deepEqual(keys.filter((name) => mod.__internals[name] === undefined), [], '有符号是 undefined');
  for (const name of COMPONENTS) {
    assert.equal(typeof mod.__internals[name], 'function', name + ' 不是可渲染组件');
  }
  assert.equal(calls.length, 1, '装配层应恰好施加一次 memo（旧 client.js 只有 GalleryCell 一处）');
  assert.equal(mod.__internals.GalleryCell, calls[0], 'memo 应施加在 GalleryCell 上');
});

test('dist：apply 只注入一次样式，内容与 12 个 .css 的拼接逐字节相等', {skip}, () => {
  const loaded = loadLegacyClient({ file: DIST, react: createReactStub(), host: createHostMock() });
  const {host, slots} = firstScreenWith(loaded);
  assert.equal(host.styles.length, 1, 'apply 应注入且只注入一个 <style>');
  assert.equal(host.styles[0].textContent, expectedCssText(), '注入的 CSS 与 styles/ 的拼接不一致');
  assert.equal(slots.length, 2, 'apply 应注册两个 slot');
  const [main, sidebar] = slots;
  assert.equal(main.options.name, 'main');
  assert.equal(main.options.key, 'comfy-studio');
  assert.equal(typeof main.options.inject, 'function');
  assert.deepEqual(main.options.inject(), {});
  assert.equal(sidebar.options.name, 'sidebar.panellist');
  assert.equal(sidebar.options.id, 'comfy-studio');
  assert.equal(sidebar.options.order, 12);
  assert.equal(sidebar.options.label, 'ComfyUI');
});

function firstScreenWith(loaded) {
  const host = loaded.host;
  const slots = [];
  const ctx = {
    effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
    slots: { inject(_name, factory) { factory(); }, register(options, view) { slots.push({options, view, name: options.name}); return () => {}; } },
  };
  loaded.mod.apply(ctx);
  return {host, slots};
}

test('dist：首屏 class 多重集与旧 client.js 一致（30 种）', {skip}, () => {
  const require = createRequire(import.meta.url);
  const paths = [resolve(PLUGIN_ROOT, 'node_modules')];
  const load = (id) => require(require.resolve(id, {paths}));
  const reactApi = {React: load('react'), server: load('react-dom/server')};
  const legacyScreen = firstScreen(LEGACY, reactApi);
  const distScreen = firstScreen(DIST, reactApi);
  assert.equal(Object.keys(legacyScreen.counts).length, 30, '旧侧首屏 class 种类不是 30');
  assert.deepEqual(distScreen.counts, legacyScreen.counts, '首屏 class 多重集与旧实现不同');
});

