/**
 * M4-D3 虚拟滚动（gallery / jobs）。三层断言：
 *   1) computeVirtualWindow：边界（count=0 / viewport=0 / itemHeight 非正 / scrollTop 越界）
 *      与单调性（scrollTop 增大时 start/end 不减），纯函数直接喂数字；
 *   2) 小列表（count ≤ VIRTUAL_THRESHOLD）渲染树与旧路径逐节点相同 ——
 *      这是 client-parity 组件样本不红的前提，也是本任务唯一的等价证据；
 *   3) 大列表只挂视口 + overscan，远小于总数。
 * Red-green：把 VIRTUAL_THRESHOLD 改成 0，第 2 条必红（10 条会被当成大列表切窗口）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createReactStub } from '../../scripts/client-parity.mjs';
import { bindReact, h } from '../../src/client/shared/react.ts';
import { VIRTUAL_THRESHOLD, computeVirtualWindow } from '../../src/client/features/gallery/useVirtual.ts';
import { GalleryGrid } from '../../src/client/features/gallery/GalleryGrid.ts';
import { GalleryCell } from '../../src/client/features/gallery/GalleryCell.ts';
import { JobList } from '../../src/client/features/jobs/JobList.ts';

bindReact(createReactStub());

/** 造 n 条图库/任务条目；字段与真实产物同形（taskId/file/kind/mtime/size）。 */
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

/** React 桩的 children 规整：0 个 -> []，1 个 -> [1]，多个 -> 原数组。 */
function kids(node) {
  const value = node && node.props ? node.props.children : undefined;
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/* ---------------- 1. 纯函数：边界 ---------------- */

test('computeVirtualWindow：count=0 全零', () => {
  assert.deepEqual(
    computeVirtualWindow({count: 0, itemHeight: 40, viewportHeight: 600, scrollTop: 999}),
    {start: 0, end: 0, offsetY: 0, totalHeight: 0},
  );
});

test('computeVirtualWindow：viewportHeight=0 不挂行，但总高仍撑住', () => {
  assert.deepEqual(
    computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 0, scrollTop: 100}),
    {start: 0, end: 0, offsetY: 0, totalHeight: 20000},
  );
});

test('computeVirtualWindow：itemHeight 非正数退化成整表渲染，且不产出 NaN', () => {
  for (const itemHeight of [0, -40, NaN]) {
    const window = computeVirtualWindow({count: 12, itemHeight, viewportHeight: 600, scrollTop: 100});
    assert.deepEqual(window, {start: 0, end: 12, offsetY: 0, totalHeight: 0}, 'itemHeight=' + itemHeight);
  }
});

test('computeVirtualWindow：scrollTop 超过总高时夹到末尾', () => {
  // total=20000，viewport=600 → maxTop=19400；first=485，再减 overscan=3。
  assert.deepEqual(
    computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 600, scrollTop: 1e9, overscan: 3}),
    {start: 482, end: 500, offsetY: 19280, totalHeight: 20000},
  );
});

test('computeVirtualWindow：负 scrollTop 等同 0；负 overscan 等同 0', () => {
  const top = computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 600, scrollTop: -120, overscan: 3});
  assert.deepEqual(top, {start: 0, end: 18, offsetY: 0, totalHeight: 20000});
  const mid = computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 600, scrollTop: 4000, overscan: -5});
  assert.deepEqual(mid, {start: 100, end: 115, offsetY: 4000, totalHeight: 20000});
});

test('computeVirtualWindow：scrollTop 增大时 start/end 单调不减，且不变式恒成立', () => {
  let previousStart = 0;
  let previousEnd = 0;
  for (let scrollTop = 0; scrollTop <= 20000; scrollTop += 137) {
    const window = computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 600, scrollTop, overscan: 3});
    assert.ok(window.start >= previousStart, 'start 回退了 @' + scrollTop);
    assert.ok(window.end >= previousEnd, 'end 回退了 @' + scrollTop);
    assert.ok(window.start >= 0 && window.start <= window.end && window.end <= 500);
    assert.equal(window.totalHeight, 20000);
    assert.equal(window.offsetY, window.start * 40);
    previousStart = window.start;
    previousEnd = window.end;
  }
});

test('computeVirtualWindow：任何输入都不产出 NaN / Infinity', () => {
  const cases = [
    {count: NaN, itemHeight: 40, viewportHeight: 600, scrollTop: 0},
    {count: -3, itemHeight: 40, viewportHeight: 600, scrollTop: 0},
    {count: 500, itemHeight: Infinity, viewportHeight: 600, scrollTop: 0},
    {count: 500, itemHeight: 40, viewportHeight: NaN, scrollTop: 0},
    {count: 500, itemHeight: 40, viewportHeight: 600, scrollTop: NaN},
    {count: 500.9, itemHeight: 40.5, viewportHeight: 600.5, scrollTop: 999.9, overscan: 2.7},
  ];
  for (const input of cases) {
    const window = computeVirtualWindow(input);
    for (const [key, value] of Object.entries(window)) {
      assert.ok(Number.isFinite(value), JSON.stringify(input) + ' 的 ' + key + ' 不是有限数：' + value);
    }
  }
});

/* ---------------- 2. 小列表：渲染树一行都不变 ---------------- */

test('小列表不虚拟化：count=10 渲染 10 个 GalleryCell，树与旧路径逐节点相同', () => {
  const items = makeItems(10);
  const checkedFiles = new Set(['f1.png']);
  const onOpen = () => {};
  const onDelete = () => {};
  const onCheck = () => {};
  // 显式给 1 列布局：阈值若被改成 0，窗口只有 6 条，这条断言就会按「行为」变红
  // （不是靠下面那句常量守卫红的）。
  const tree = GalleryGrid({
    items, selected: 't3', checkedFiles, selectMode: false, onOpen, onDelete, onCheck,
    perRow: 1, rowHeight: 188, viewportHeight: 560,
  });

  assert.equal(tree.type, 'div');
  // 行为断言放最前：阈值若被改成 0，这里就是 1（外层滚动容器）而不是 10。
  const cells = kids(tree);
  assert.equal(cells.length, 10, '小列表必须全量挂载');
  assert.equal(tree.props.className, 'cfs-ggrid');
  assert.equal(tree.props.role, 'list');
  assert.equal(VIRTUAL_THRESHOLD, 60, '默认阈值被改了：Red-green 会失效');
  for (const cell of cells) assert.equal(cell.type, GalleryCell);
  // 回调引用必须原样透传（GalleryCell 是 memo + useCallback 的搭档，换引用会全量重画）。
  assert.equal(cells[0].props.onOpen, onOpen);
  assert.equal(cells[0].props.onDelete, onDelete);
  assert.equal(cells[0].props.onCheck, onCheck);

  // 旧路径（app/Page.ts 现在的写法）逐节点手搓一份，必须 deepEqual。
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

test('阈值边界：60 条不虚拟化、61 条才虚拟化', () => {
  const small = GalleryGrid({items: makeItems(60), perRow: 1, rowHeight: 40, viewportHeight: 600});
  assert.equal(small.props.className, 'cfs-ggrid');
  assert.equal(kids(small).length, 60);

  const big = GalleryGrid({items: makeItems(61), perRow: 1, rowHeight: 40, viewportHeight: 600});
  assert.equal(big.props.className, 'cfs-gscroll');
  assert.ok(kids(kids(big)[0]).length < 61);
});

test('任务列表小列表：10 条原样映射，返回数组、不额外套节点', () => {
  const items = makeItems(10);
  const seen = [];
  const rows = JobList({
    items,
    renderItem: (item) => {
      seen.push(item);
      return h('button', {key: 'run:' + item.taskId, type: 'button'}, item.taskId);
    },
  });
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 10);
  assert.equal(seen.length, 10);
  assert.deepEqual(rows.map((row) => row.props.key), items.map((item) => 'run:' + item.taskId));
});

/* ---------------- 3. 大列表：只挂视口 + overscan ---------------- */

test('count=500 / viewport=600 / itemHeight=40：挂载数≈视口+overscan，远小于 500', () => {
  const items = makeItems(500);
  const tree = GalleryGrid({items, perRow: 1, rowHeight: 40, viewportHeight: 600, overscan: 3});

  // 外层是滚动容器：固定视口高度。
  assert.equal(tree.props.className, 'cfs-gscroll');
  assert.equal(tree.props.style.height, 600);
  assert.equal(tree.props.style.overflowY, 'auto');

  const inner = kids(tree)[0];
  assert.equal(inner.props.role, 'list');
  const mounted = kids(inner).length;
  const expected = computeVirtualWindow({count: 500, itemHeight: 40, viewportHeight: 600, scrollTop: 0, overscan: 3});
  assert.equal(mounted, expected.end - expected.start);
  assert.equal(mounted, 18, '首屏 = 15 行视口 + 3 行下 overscan');
  assert.ok(mounted <= Math.ceil(600 / 40) + 2 * 3, '挂载数必须≈视口行数+overscan');
  assert.ok(mounted < 500, '大列表必须远小于全量');
  assert.equal(inner.props.style.paddingTop, 0);
  assert.equal(inner.props.style.paddingBottom, 20000 - expected.end * 40);
});

test('滚动到中段 / 末尾：窗口与 padding 正确', () => {
  const items = makeItems(500);
  const props = {items, perRow: 1, rowHeight: 40, viewportHeight: 600, overscan: 3};

  const mid = GalleryGrid({...props, scrollTop: 4000});
  const midInner = kids(mid)[0];
  const midCells = kids(midInner);
  assert.equal(midCells.length, 21, '中段 = 15 行视口 + 上下各 3 行');
  assert.equal(midCells[0].props.item, items[97]);
  assert.equal(midCells[midCells.length - 1].props.item, items[117]);
  assert.equal(midInner.props.style.paddingTop, 97 * 40);

  const end = GalleryGrid({...props, scrollTop: 1e9});
  const endInner = kids(end)[0];
  const endCells = kids(endInner);
  assert.equal(endCells.length, 18, '末尾只剩视口 15 行 + 上 overscan 3 行');
  assert.equal(endCells[0].props.item, items[482]);
  assert.equal(endCells[endCells.length - 1].props.item, items[499], '最后一条必须在窗口里');
  assert.equal(endInner.props.style.paddingTop, 482 * 40);
  assert.equal(endInner.props.style.paddingBottom, 0, '末尾不留空白');
});

test('任务列表大列表：只渲染窗口内条目，key 用 promptId 稳定', () => {
  const items = makeItems(500).map((item) => ({...item, promptId: item.taskId}));
  let calls = 0;
  const tree = JobList({
    items,
    rowHeight: 40,
    viewportHeight: 600,
    overscan: 3,
    renderItem: (item) => {
      calls += 1;
      return h('button', {key: 'run:' + item.promptId, type: 'button'}, item.promptId);
    },
  });

  assert.equal(tree.props.role, 'list');
  assert.equal(tree.props.style.height, 600);
  const rows = kids(kids(kids(tree)[0])[0]);
  assert.equal(rows.length, 18);
  assert.equal(calls, 18, 'renderItem 只该被调 window 次，而不是 500 次');
  assert.ok(calls < 500);
  assert.equal(rows[0].props.key, 'run:t0');

  const end = JobList({
    items,
    rowHeight: 40,
    viewportHeight: 600,
    overscan: 3,
    scrollTop: 1e9,
    renderItem: (item) => h('button', {key: 'run:' + item.promptId, type: 'button'}, item.promptId),
  });
  const endRows = kids(kids(kids(end)[0])[0]);
  assert.equal(endRows[endRows.length - 1].props.key, 'run:t499');
});
