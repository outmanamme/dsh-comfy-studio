/**
 * gallery 域（M4-B2）与旧实现（client.js 2694-2851 / 4433-4565）的逐输入等价性。
 *
 * 两条对照口径，分得很清：
 *   1) __internals 里的符号（filterGalleryItems / galleryHaystack / GalleryCell / GalleryPanel /
 *      GALLERY_CANVAS_KEY）——直接用 parity 的 loader，与正式基线同一个装载面。
 *   2) 施工图归 features/gallery/model.ts、但不在 __internals 的纯函数（sortGalleryItems /
 *      galleryRangeFilter / groupGalleryByTime …）——用「注入式装载」：读 client.js 源码，
 *      只在内存里把名字补进 __internals 对象字面量再造一个临时文件装载。
 *      不改 client.js（B5 前它是唯一真源），也不改 parity 脚本。
 *
 * 时间桶口径依赖时钟：固定到本地 2026-11-21 10:00:00，否则「跨零点」会让对照假红。
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadLegacyClient, encodeValue, createReactStub } from '../../scripts/client-parity.mjs';
import { bindReact } from '../../src/client/shared/react.ts';
import * as gallery from '../../src/client/features/gallery/index.ts';
import * as galleryModel from '../../src/client/features/gallery/model.ts';

bindReact(createReactStub());

const LEGACY_FILE = fileURLToPath(new URL('../../client.js', import.meta.url));

/** 正式装载面：与 parity 基线同一份 __internals。 */
const legacy = loadLegacyClient().mod.__internals;

/**
 * 注入式装载：只在内存里把名字补进 __internals，再写临时文件交给同一个 loader。
 * 临时目录用完即删（factory 已经把函数闭包捕获住了，删文件不影响已装载的实现）。
 */
function loadLegacyWithInternals(extraNames) {
  const source = readFileSync(LEGACY_FILE, 'utf8');
  const anchor = '    __internals: {';
  if (!source.includes(anchor)) throw new Error('client.js 的 __internals 锚点变了，注入式对照需要更新：' + anchor);
  const injected = source.replace(anchor, anchor + ' ' + extraNames.join(', ') + ',');
  const dir = mkdtempSync(join(tmpdir(), 'm4b2-legacy-'));
  const file = join(dir, 'client-with-internals.js');
  writeFileSync(file, injected, 'utf8');
  try {
    return loadLegacyClient({ file }).mod.__internals;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const EXTRA = ['galleryMs', 'gallerySizeOf', 'sortGalleryItems', 'galleryRangeFilter', 'startOfTodayMs',
  'galleryRangeBucket', 'rangeInRange', 'gallerySourceFilter', 'groupGalleryByTime', 'formatBytes',
  'GALLERY_PAGE_SIZE', 'GALLERY_SORT_KEY', 'GALLERY_RANGE_KEY', 'GALLERY_SOURCE_KEY', 'GALLERY_LINK_KEY',
  'GALLERY_LINKS', 'GALLERY_LINK_LABEL', 'GALLERY_GROUP_KEY', 'GALLERY_SORTS', 'GALLERY_RANGES',
  'GALLERY_SOURCES', 'GALLERY_SORT_LABEL', 'GALLERY_RANGE_LABEL', 'GALLERY_SOURCE_LABEL'];
const legacyPlus = loadLegacyWithInternals(EXTRA);

const NOW = new Date(2026, 10, 21, 10, 0, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();

function withClock(run) {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    run();
  } finally {
    mock.timers.reset();
  }
}

function eq(name, args, label = '', oldSide = legacy) {
  const before = encodeValue(oldSide[name](...args));
  const after = encodeValue(galleryModel[name](...args));
  assert.deepEqual(after, before, name + (label === '' ? '' : ' / ' + label));
}

test('barrel 导出 5 个符号，且都在旧侧 __internals 里', () => {
  const names = ['GalleryCell', 'GalleryPanel', 'filterGalleryItems', 'galleryHaystack', 'GALLERY_CANVAS_KEY'];
  assert.deepEqual(Object.keys(gallery).sort(), names.slice().sort());
  for (const name of names) assert.ok(name in legacy, '旧侧没有 ' + name);
});

test('注入式对照的 24 个符号都能在旧侧解析到（锚点没漂）', () => {
  for (const name of EXTRA) {
    assert.ok(name in legacyPlus, '注入后旧侧仍没有 ' + name);
    assert.ok(name in galleryModel, 'gallery/model.ts 缺 ' + name);
  }
});

test('galleryHaystack：taskId/文件名/kind/name + meta 四个字段 + params 深度 4 展平', () => {
  const samples = [
    null, undefined, 'junk', {},
    { taskId: 'T1', file: 'a.png', kind: 'image', name: 'N' },
    { taskId: '', file: 'A.PNG', kind: 'IMAGE' },
    { meta: { recipe: 'R', name: 'N2', label: 'L', kind: 'video' } },
    { meta: { params: { a: 'X', b: ['Y', { c: 'Z' }] } } },
    { meta: { params: { l1: { l2: { l3: { l4: { l5: 'DEEP' } } } } } } },
    { meta: { params: [1, 'TWO', null, undefined, true] } },
    { meta: 'not-object' },
    { meta: { params: 'STR' } },
  ];
  for (const item of samples) eq('galleryHaystack', [item], JSON.stringify(item), legacy);
});

test('filterGalleryItems：空查询全量、kind 交集、大小写不敏感、脏列表不抛', () => {
  const items = [
    { taskId: 'A1', kind: 'image', meta: { recipe: 'Qwen Turbo', params: { prompt: '一只猫 Cat' } } },
    { taskId: 'B2', kind: 'video', file: 'clip.mp4', meta: null },
    { taskId: 'C3', kind: 'image', meta: { params: { nested: { deep: 'DEEPWORD' } } } },
    null,
    { kind: 'image' },
  ];
  for (const query of ['', '  ', 'cat', 'QWEN', 'deepword', 'clip', 'nope', null, undefined, 42]) {
    for (const kind of ['all', 'image', 'video', 'weird', undefined]) {
      eq('filterGalleryItems', [items, query, kind], String(query) + '/' + String(kind), legacy);
    }
  }
  eq('filterGalleryItems', [null, 'x', 'image'], 'null list', legacy);
  eq('filterGalleryItems', ['not-array', '', 'all'], 'string list', legacy);
});

test('galleryMs / gallerySizeOf：坏时间给 0、非正尺寸给 0', () => {
  for (const item of [null, {}, { mtime: '' }, { mtime: 'bad' }, { mtime: iso(NOW) }, { mtime: 123 },
    { size: 0 }, { size: -5 }, { size: '1.5' }, { size: 'x' }, { size: Infinity }]) {
    eq('galleryMs', [item], JSON.stringify(item), legacyPlus);
    eq('gallerySizeOf', [item], JSON.stringify(item), legacyPlus);
  }
});

test('sortGalleryItems：四向排序 + 同时间戳保持输入顺序（稳定性）', () => {
  const same = iso(NOW - 3600 * 1000);
  const items = [
    { taskId: 'a', mtime: same, size: 10 },
    { taskId: 'b', mtime: iso(NOW - 7200 * 1000), size: 30 },
    { taskId: 'c', mtime: same, size: 20 },
    { taskId: 'd', mtime: iso(NOW - 60 * 1000), size: 10 },
    { taskId: 'e', mtime: 'bad', size: 20 },
  ];
  for (const sort of ['new', 'old', 'sizeDesc', 'sizeAsc', 'weird', undefined]) {
    eq('sortGalleryItems', [items, sort], String(sort), legacyPlus);
  }
  // 稳定性：同 mtime 的 a/c 不得互换（旧实现靠 Array#sort 的稳定性，Node 的 V8 保证）。
  const stable = galleryModel.sortGalleryItems(items, 'new').map((item) => item.taskId).join('');
  assert.equal(stable.indexOf('a') < stable.indexOf('c'), true);
  eq('sortGalleryItems', [null, 'new'], 'null list', legacyPlus);
});

test('时间范围：today/7d/30d 桶与筛选在固定时钟下逐项一致', () => {
  const items = [
    { taskId: 'today', mtime: iso(NOW - 60 * 60 * 1000) },
    { taskId: 'yesterday', mtime: iso(NOW - 20 * 60 * 60 * 1000) },
    { taskId: 'd6', mtime: iso(NOW - 6 * 86400000) },
    { taskId: 'd7', mtime: iso(NOW - 7 * 86400000) },
    { taskId: 'd29', mtime: iso(NOW - 29 * 86400000) },
    { taskId: 'd40', mtime: iso(NOW - 40 * 86400000) },
    { taskId: 'bad', mtime: 'bad' },
  ];
  withClock(() => {
    for (const range of ['all', 'today', '7d', '30d', 'weird', undefined]) {
      eq('galleryRangeFilter', [items, range], String(range), legacyPlus);
      eq('groupGalleryByTime', [items], 'group/' + String(range), legacyPlus);
    }
    for (const at of [NOW, NOW - 3600 * 1000, NOW - 6 * 86400000, NOW - 7 * 86400000, NOW - 29 * 86400000,
      NOW - 30 * 86400000, 0, -1, NaN, undefined]) {
      eq('galleryRangeBucket', [at], String(at), legacyPlus);
    }
    for (const bucket of ['today', '7d', '30d', 'older', 'weird']) {
      for (const range of ['all', 'today', '7d', '30d']) {
        eq('rangeInRange', [bucket, range], bucket + '/' + range, legacyPlus);
      }
    }
    eq('startOfTodayMs', [], '', legacyPlus);
    eq('galleryRangeFilter', [null, 'today'], 'null list', legacyPlus);
    eq('groupGalleryByTime', [null], 'null list', legacyPlus);
  });
});

test('来源筛选：canvas / recipe（需 meta.recipe 非空）/ nometa / all', () => {
  const items = [
    { taskId: 'a', source: 'canvas' },
    { taskId: 'b', source: 'recipe', meta: { recipe: 'r1' } },
    { taskId: 'c', meta: { recipe: '' } },
    { taskId: 'd' },
    { taskId: 'e', source: 'canvas', meta: { recipe: 'r2' } },
    null,
  ];
  for (const source of ['all', 'recipe', 'canvas', 'nometa', 'weird', undefined]) {
    eq('gallerySourceFilter', [items, source], String(source), legacyPlus);
  }
  eq('gallerySourceFilter', [null, 'all'], 'null list', legacyPlus);
});

test('formatBytes：四档单位与坏值', () => {
  for (const bytes of [null, undefined, 0, -1, 1, 1023, 1024, 1536, 1048576, 1073741824, 5.5e9, NaN, Infinity, '2048']) {
    eq('formatBytes', [bytes], String(bytes), legacyPlus);
  }
});

test('14 个 GALLERY_* 常量：键名与标签逐值相等（localStorage 键一个字符都不能变）', () => {
  const names = EXTRA.filter((name) => name.startsWith('GALLERY_'));
  assert.equal(names.length, 14);
  for (const name of names) {
    assert.deepEqual(encodeValue(galleryModel[name]), encodeValue(legacyPlus[name]), name);
    assert.ok(name in galleryModel, 'model 缺 ' + name);
  }
  // 存储键的原文要单独钉死：改一个字符就等于用户面板折叠状态/筛选偏好全丢。
  assert.equal(galleryModel.GALLERY_SORT_KEY, 'dsh-comfy-studio:gallery-sort');
  assert.equal(galleryModel.GALLERY_RANGE_KEY, 'dsh-comfy-studio:gallery-range');
  assert.equal(galleryModel.GALLERY_SOURCE_KEY, 'dsh-comfy-studio:gallery-source');
  assert.equal(galleryModel.GALLERY_LINK_KEY, 'dsh-comfy-studio:gallery-link');
  assert.equal(galleryModel.GALLERY_GROUP_KEY, 'dsh-comfy-studio:gallery-group');
  assert.equal(gallery.GALLERY_CANVAS_KEY, 'dsh-comfy-studio:gallery-canvas');
});

test('GalleryCell：图片/视频/选中/选择模式五种形态的渲染树与旧实现一致', () => {
  const base = {
    taskId: 't1', url: '/api/comfy-studio/view?filename=a.png', size: 2048,
    mtime: '2026-11-20T02:03:04.000Z', kind: 'image', source: 'canvas',
  };
  const cases = [
    { item: base, selected: false, checked: false, selectMode: false },
    { item: base, selected: true, checked: false, selectMode: false },
    { item: { ...base, kind: 'video', url: '/v.mp4' }, selected: false, checked: false, selectMode: false },
    { item: { ...base, kind: 'video' }, selected: false, checked: true, selectMode: true },
    { item: { ...base, source: 'recipe', size: 0, mtime: '' }, selected: false, checked: false, selectMode: true },
  ];
  for (const sample of cases) {
    const props = { ...sample, onOpen() {}, onDelete() {}, onCheck() {} };
    assert.equal(typeof gallery.GalleryCell, 'function');
    assert.deepEqual(encodeValue(gallery.GalleryCell(props)), encodeValue(legacy.GalleryCell(props)),
      'GalleryCell / ' + JSON.stringify(sample));
  }
});

test('GalleryPanel：有侧车 / 无侧车（画布/旧产物）/ 恢复结果 / 耗时 的渲染树一致', () => {
  const pick = { kind: 'video', taskId: 'abcdef123456', url: '/u.mp4', mtime: '2026-11-20T02:03:04.000Z', source: 'recipe' };
  const cases = [
    { pick, meta: { recipe: 'qwen-turbo', params: { a: 1 }, elapsed: 12.34 } },
    { pick, meta: null, recovery: null },
    { pick: { ...pick, source: 'canvas' }, meta: null, recovery: { ok: true, note: '找到了', workflow: { 1: {} }, recipe: 'r' } },
    { pick: { ...pick, kind: 'image' }, meta: null, recovery: { ok: false, note: '没找到' }, recovering: true },
    { pick: null, meta: null },
  ];
  for (const sample of cases) {
    const props = { ...sample, onReuse() {}, onDefaults() {}, onOpenViewer() {}, onRecover() {} };
    assert.equal(typeof gallery.GalleryPanel, 'function');
    assert.deepEqual(encodeValue(gallery.GalleryPanel(props)), encodeValue(legacy.GalleryPanel(props)),
      'GalleryPanel / ' + JSON.stringify(sample));
  }
});

test('GalleryCell / GalleryPanel 的点击回调语义：选择模式只切选中、非选择模式才打开', () => {
  const calls = [];
  const item = { taskId: 't', url: '/u', size: 1, mtime: '', kind: 'image', source: 'recipe' };
  const props = { item, selected: false, checked: false, selectMode: true,
    onOpen: () => calls.push('open'), onDelete: () => calls.push('delete'), onCheck: () => calls.push('check') };
  const tree = gallery.GalleryCell(props);
  const open = tree.props.children[0];
  open.props.onClick({ stopPropagation() {} });
  assert.deepEqual(calls, ['check']);

  const panelCalls = [];
  const panel = gallery.GalleryPanel({ pick: item, meta: { recipe: 'r', params: {} }, onReuse: () => panelCalls.push('reuse'),
    onDefaults: () => panelCalls.push('defaults'), onOpenViewer: () => panelCalls.push('viewer') });
  const labelRow = panel.props.children[0];
  const viewerButton = labelRow.props.children[1];
  viewerButton.props.onClick();
  const buttons = panel.props.children[panel.props.children.length - 1].props.children.filter(Boolean);
  buttons[0].props.onClick();
  assert.deepEqual(panelCalls, ['viewer', 'reuse']);
});
