/**
 * M4-D4 · 虚拟滚动接线：两处列表从 Page.ts 的内联写法切到已交付组件。
 *
 * 判据四层：
 *   1) 小列表（≤ VIRTUAL_THRESHOLD）必须与「接线前的内联写法」逐节点 deepEqual ——
 *      接线本身不能改变渲染树（client-parity 的 178 条与 m4b4 的 Page 树对照都靠这一点）；
 *   2) 大列表（图库 96 = 一页上限 / 运行 > 60）只挂窗口内条目，且窗口随 scrollTop 移动；
 *   3) 接线处的分支选择：小列表直接调用纯渲染器（不多一层组件节点），大列表才用组件边界
 *      （组件里的 useVirtual 不能落进 Page 的 hook 序列 —— 那是 m4b4 R1 的静态判据）；
 *   4) 图库列数从 gallery.css 推导，1/2/3/4 列可注入，不靠猜。
 *
 * Red-green：把 VIRTUAL_THRESHOLD 改成 0，第 1) 层与第 3) 层的小列表断言必红
 *（小列表会被当成大列表切窗口 / 变成组件节点）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createReactStub } from '../../scripts/client-parity.mjs';
import { bindReact, h } from '../../src/client/shared/react.ts';
import { VIRTUAL_THRESHOLD } from '../../src/client/features/gallery/useVirtual.ts';
import { GalleryCell } from '../../src/client/features/gallery/GalleryCell.ts';
import {
  GALLERY_GRID_GAP, GALLERY_GRID_MIN_COL, GALLERY_GRID_WIDTH, GalleryGrid, columnsForWidth, renderGalleryGrid,
} from '../../src/client/features/gallery/GalleryGrid.ts';
import { JobList, renderJobList } from '../../src/client/features/jobs/JobList.ts';
import { GALLERY_GRID_COLUMNS, galleryGridNode, jobListNodes } from '../../src/client/app/Page.ts';

bindReact(createReactStub());

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');
const PAGE_SOURCE = readFileSync(resolve(PLUGIN_ROOT, 'src/client/app/Page.ts'), 'utf8');
const require = createRequire(import.meta.url);

/** React 桩的 children 规整：0 个 -> []，1 个 -> [1]，多个 -> 原数组。 */
function kids(node) {
  const value = node && node.props ? node.props.children : undefined;
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** 图库产物（字段与真产物同形）。 */
function makeItems(count) {
  return Array.from({length: count}, (_unused, index) => ({
    taskId: 't' + index,
    file: 'f' + index + '.png',
    url: '/outputs/f' + index + '.png',
    kind: index % 3 === 0 ? 'video' : 'image',
    mtime: '2026-11-20T10:00:00.000Z',
    size: 2048 + index,
    source: index % 2 === 0 ? 'canvas' : 'recipe',
  }));
}

/** 运行记录（Page 里 runRowNode 认 promptId / status / at）。 */
function makeRuns(count) {
  return Array.from({length: count}, (_unused, index) => ({
    promptId: 'p' + index,
    at: '2026-11-20T10:00:00.000Z',
    status: 'done',
    outputs: {},
  }));
}

/* ---------------- 1. 图库小列表：逐节点与旧内联写法相同 ---------------- */

test('图库 10 条：GalleryCell 数 = 10，且与接线前的内联 h 树逐节点相同', () => {
  const items = makeItems(10);
  const onOpen = () => {};
  const onDelete = () => {};
  const onCheck = () => {};
  const checkedFiles = new Set(['f1.png']);

  const tree = galleryGridNode({
    items, selected: 't3', checkedFiles, selectMode: false, onOpen, onDelete, onCheck,
  });

  // 小列表必须直接返回 div：多一层组件节点就会让 m4b4 的 Page 树对照红。
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.key, 'ggrid');
  assert.equal(tree.props.className, 'cfs-ggrid');
  assert.equal(tree.props.role, 'list');
  const cells = kids(tree);
  assert.equal(cells.length, 10, '10 条必须全量挂载');
  for (const cell of cells) assert.equal(cell.type, GalleryCell);
  assert.equal(cells[0].props.onOpen, onOpen);

  // 接线前的写法（app/Page.ts 2295-2305 那段）原样手搓一份。
  const legacy = h('div', {key: 'ggrid', className: 'cfs-ggrid', role: 'list'},
    ...items.map((item, index) => h(GalleryCell, {
      key: item.taskId + ':' + item.file,
      item,
      selected: index === 3,
      checked: index === 1,
      selectMode: false,
      onOpen,
      onDelete,
      onCheck,
    })));
  assert.deepEqual(tree, legacy);
});

/* ---------------- 2. 图库大列表：一页上限 96 条 ---------------- */

test('图库 96 条（一页上限）：接线走组件边界，挂载数 < 96 且 > 0，窗口随 scrollTop 移动', () => {
  const items = makeItems(96);
  const node = galleryGridNode({items});
  assert.equal(node.type, GalleryGrid, '大列表必须走组件边界，否则 useVirtual 会改写 Page 的 hook 序列');
  assert.equal(node.props.key, 'ggrid');

  const base = {items, perRow: GALLERY_GRID_COLUMNS, rowHeight: 188, viewportHeight: 560};
  const first = GalleryGrid({...base, scrollTop: 0});
  assert.equal(first.props.className, 'cfs-gscroll');
  const firstInner = kids(first)[0];
  const firstCells = kids(firstInner);
  assert.ok(firstCells.length > 0, '首屏不能是空的');
  assert.ok(firstCells.length < 96, '挂载数必须小于一页 96 条，实际 ' + firstCells.length);
  assert.equal(firstCells[0].props.item.taskId, 't0');
  assert.equal(firstInner.props.style.paddingTop, 0);

  const mid = GalleryGrid({...base, scrollTop: 188 * 12});
  const midInner = kids(mid)[0];
  const midCells = kids(midInner);
  assert.ok(midCells.length > 0 && midCells.length < 96);
  // 12 行 -> 窗口从第 9 行开始（上 overscan 3 行）-> 9*4 = 36
  assert.equal(midCells[0].props.item.taskId, 't36', '窗口必须跟着 scrollTop 移动');
  assert.equal(midInner.props.style.paddingTop, 9 * 188);
  assert.notDeepEqual(
    midCells.map((cell) => cell.props.key),
    firstCells.map((cell) => cell.props.key));

  // 纯渲染器（Page 直接调用形态）同样支持受控窗口：不带 hook 也能切。
  const pure = renderGalleryGrid({...base, scrollTop: 188 * 12});
  assert.equal(pure.props.className, 'cfs-gscroll');
  assert.deepEqual(kids(kids(pure)[0]).map((cell) => cell.props.key),
    midCells.map((cell) => cell.props.key));
});

/* ---------------- 3. 任务列表小列表：与 rows.flatMap 相同 ---------------- */

test('任务列表 10 条：与接线前的 rows.flatMap(…) 结果 deepEqual（含详情块位置）', () => {
  const rows = makeRuns(10);
  // 接线前的写法：选中那一条后面跟一个详情块，其余只挂行。
  const renderItem = (run) => (run.promptId === 'p3'
    ? [h('button', {key: 'run:' + run.promptId, type: 'button'}, run.promptId),
      h('div', {key: 'rdetail:' + run.promptId, className: 'cfs-detail'}, 'detail')]
    : [h('button', {key: 'run:' + run.promptId, type: 'button'}, run.promptId)]);
  const legacy = rows.flatMap(renderItem);

  const nodes = jobListNodes(rows, renderItem, 'rlist:all');
  assert.ok(Array.isArray(nodes), '小列表必须返回数组（调用方直接展开，不多一层节点）');
  assert.deepEqual(nodes, legacy);
  assert.equal(nodes.length, 11, '10 行 + 1 个详情块');
  assert.deepEqual(nodes.map((node) => node.props.key),
    ['run:p0', 'run:p1', 'run:p2', 'run:p3', 'rdetail:p3', 'run:p4', 'run:p5', 'run:p6', 'run:p7', 'run:p8', 'run:p9']);
});

/* ---------------- 4. 任务列表大列表：只挂窗口内条目 ---------------- */

test('任务列表 100 条：接线走组件边界，只挂窗口内条目且随 scrollTop 移动', () => {
  const rows = makeRuns(100);
  const renderItem = (run) => h('button', {key: 'run:' + run.promptId, type: 'button'}, run.promptId);

  const node = jobListNodes(rows, renderItem, 'rlist:all');
  assert.equal(node.type, JobList, '大列表必须走组件边界');
  assert.equal(node.props.key, 'rlist:all');

  const base = {items: rows, renderItem, rowHeight: 34, viewportHeight: 340, overscan: 2};
  const first = JobList({...base, scrollTop: 0});
  assert.equal(first.props.className, 'cfs-jlist');
  assert.equal(first.props.role, 'list');
  const firstRows = kids(kids(kids(first)[0])[0]);
  assert.equal(firstRows.length, 12, '首屏 = 10 行视口 + 下 overscan 2');
  assert.ok(firstRows.length < 100, '大列表必须远小于全量');
  assert.equal(firstRows[0].props.key, 'run:p0');

  const scrolled = JobList({...base, scrollTop: 34 * 50});
  const scrolledRows = kids(kids(kids(scrolled)[0])[0]);
  assert.ok(scrolledRows.length > 0 && scrolledRows.length < 100);
  assert.equal(scrolledRows[0].props.key, 'run:p48', '窗口必须跟着 scrollTop 移动（50 - overscan 2）');

  // renderItem 返回数组时也要摊平（运行行 + 详情块算同一个条目）。
  const grouped = renderJobList({
    items: rows.slice(0, 61), rowHeight: 34, viewportHeight: 340, overscan: 2, scrollTop: 0,
    renderItem: (run) => [h('button', {key: 'run:' + run.promptId}, run.promptId)],
  });
  const groupedRows = kids(kids(kids(grouped)[0])[0]);
  assert.equal(groupedRows.length, 12);
  assert.equal(groupedRows[0].props.key, 'run:p0');
});

/* ---------------- 5. 列数：从 gallery.css 推导，1/2/3/4 列 ---------------- */

test('图库列数从 CSS 推导：1/2/3/4 列可注入，常量与 gallery.css 文本一致', () => {
  const css = readFileSync(resolve(PLUGIN_ROOT, 'src/client/styles/gallery.css'), 'utf8');
  assert.ok(css.includes('repeat(auto-fill,minmax(' + GALLERY_GRID_MIN_COL + 'px,1fr))'),
    'gallery.css 的最小列宽变了：GALLERY_GRID_MIN_COL 要跟着改');
  assert.ok(/\.cfs-ggrid\{[^}]*gap:\s*8px/.test(css), 'gallery.css 的 gap 变了：GALLERY_GRID_GAP 要跟着改');
  assert.equal(GALLERY_GRID_GAP, 8);

  // 列数 = floor((width + gap) / (min + gap))：132 / 280 / 420 / 560 分别 1 / 2 / 3 / 4 列。
  assert.equal(columnsForWidth(132), 1);
  assert.equal(columnsForWidth(280), 2);
  assert.equal(columnsForWidth(420), 3);
  assert.equal(columnsForWidth(560), 4);
  // 非法宽度不产出 NaN 列。
  assert.equal(columnsForWidth(0), 1);
  assert.equal(columnsForWidth(-100), 1);
  assert.equal(columnsForWidth(NaN), 1);
  assert.equal(columnsForWidth(Infinity), 1);

  assert.equal(GALLERY_GRID_COLUMNS, columnsForWidth(GALLERY_GRID_WIDTH));
  assert.equal(GALLERY_GRID_COLUMNS, 4, '面板默认宽 560px 应放 4 列');
});

/* ---------------- 6. 小列表不虚拟化（Red-green 判据） ---------------- */

test('小列表不虚拟化：阈值 60 时 10 条图库/运行都走原路径（阈值改 0 这条必红）', () => {
  // 行为断言放最前：阈值若被改成 0，这里是组件节点 / 滚动容器，而不是 div / 数组。
  const gallery = galleryGridNode({items: makeItems(10)});
  assert.equal(gallery.type, 'div', '阈值变成 0 时这里会变成组件节点');
  assert.equal(gallery.props.className, 'cfs-ggrid');
  assert.equal(kids(gallery).length, 10);

  const runs = jobListNodes(makeRuns(10), (run) => h('button', {key: 'run:' + run.promptId}), 'k');
  assert.ok(Array.isArray(runs), '阈值变成 0 时这里会变成滚动容器');
  assert.equal(runs.length, 10);

  // 兜底：常量本身被改（哪怕行为断言恰好绕过）也要红。
  assert.equal(VIRTUAL_THRESHOLD, 60, '默认阈值被改了：Red-green 会失效');
});

/* ---------------- 7. 接线点：Page 不再内联 ---------------- */

test('接线点：Page 的两处内联列表已改成调用 galleryGridNode / jobListNodes', () => {
  assert.ok(PAGE_SOURCE.includes('galleryGridNode({'), '图库列表没有接到组件');
  // 2026-11-22 图库分页白屏的根因就是这里写死了列数：面板 1260px 实际 9 列，
  // 写死 4 列会让虚拟窗口只挂 1/3 的内容、其余撑成 padding 空白。
  // 现在列数/行高/视口由 GalleryGrid 挂载后实测，Page 只负责把 items 交出去。
  assert.ok(!/perRow:\s*GALLERY_GRID_COLUMNS/.test(PAGE_SOURCE), '图库列数不能写死在 Page 里');
  assert.ok(PAGE_SOURCE.includes('scrollGalleryToTop'), '翻页 / 换每页条数必须把图库滚回顶部');
  assert.ok(PAGE_SOURCE.includes('jobListNodes(rows'), '运行列表没有接到组件');
  assert.ok(!PAGE_SOURCE.includes("h('div', {key: 'ggrid', className: 'cfs-ggrid', role: 'list'}"),
    '图库的内联写法还在');
  assert.ok(!PAGE_SOURCE.includes('rows.flatMap((run: any) => (rowPid(run) === runSel'),
    '运行列表的内联写法还在');
});

/* ---------------- 8. 纯渲染器里没有 hook（Page 直接调用的前提） ---------------- */

/** 取一个函数体内所有 use* 调用（与 m4b4 的 R1 判据同一套 AST 口径）。 */
function hookCallsIn(source, fileKind, functionName) {
  const ts = require('typescript');
  const sf = ts.createSourceFile('x.' + fileKind, source, ts.ScriptTarget.Latest, true,
    fileKind === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS);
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
      calls.push(node.expression.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(target.body);
  return calls;
}

test('纯渲染器 renderGalleryGrid / renderJobList 里一个 hook 都没有', () => {
  for (const [file, name] of [
    ['src/client/features/gallery/GalleryGrid.ts', 'renderGalleryGrid'],
    ['src/client/features/jobs/JobList.ts', 'renderJobList'],
  ]) {
    const source = readFileSync(resolve(PLUGIN_ROOT, file), 'utf8');
    assert.deepEqual(hookCallsIn(source, 'ts', name), [], file + ' 的 ' + name + ' 里出现了 hook');
  }
});
