/**
 * 图库几何回归（2026-11-22 图库分页白屏）。
 *
 * 事故不是异常，是布局数学错：虚拟窗口按「4 列 × 188px」算，真实面板 1580px 下是
 * 9 列 × 143px —— 96 项只挂 24 格（429px），却撑出 3384px 的 padding-bottom。
 * 用户为够到分页条把外层滚了 551px，翻页后那块位置落进空区，整片图库看不见。
 *
 * 这里钉住三件事：
 *   1) metricsFromMeasure 能从实测宽度/格子高/视口推出 9 列 / 143px / 真实视口；
 *   2) 用实测值算的窗口在任何滚动位置都覆盖可见区，末尾空白不超过 overscan 行；
 *   3) 旧常量（4 列 / 188px）在同一份 96 项数据上会复现那片 3384px 空白 —— 作为反证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { computeVirtualWindow } from '../../src/client/features/gallery/useVirtual.ts';
import { GALLERY_GRID_GAP, MIN_VIRTUAL_VIEWPORT, metricsFromMeasure, shouldVirtualize } from '../../src/client/features/gallery/GalleryGrid.ts';

/** 事故现场的真实数字（子 agent 在真实面板上量到的）。
 * width 是 .cfs-ggrid 的实测宽度，不是窗口宽：面板 1580px 减去侧栏与内边距之后，
 * 容器实际约 1260px —— 这才是 CSS auto-fill 排 9 列的依据（1580 会排 11 列）。
 */
const PANEL = {
  width: 1260,
  cellHeight: 135,
  viewportHeight: 104,
  itemsOnPage: 96,
};

const FALLBACK = {perRow: 4, rowHeight: 188, viewportHeight: 560};

test('实测几何：1580px 面板 → 9 列 / 143px 行高 / 真实视口', () => {
  const metrics = metricsFromMeasure(
    {width: PANEL.width, cellHeight: PANEL.cellHeight, viewportHeight: PANEL.viewportHeight},
    FALLBACK,
  );
  assert.equal(metrics.perRow, 9, '1260px 下 auto-fill minmax(132,1fr) 是 9 列');
  assert.equal(metrics.rowHeight, PANEL.cellHeight + GALLERY_GRID_GAP, '行高 = 格子高 + row-gap');
  assert.equal(metrics.rowHeight, 143);
  assert.equal(metrics.viewportHeight, 104);
  assert.equal(metrics.measured, true);
});

test('实测几何：量不到的字段各自退回 fallback（不互相污染）', () => {
  const onlyWidth = metricsFromMeasure({width: 1260}, FALLBACK);
  assert.equal(onlyWidth.perRow, 9);
  assert.equal(onlyWidth.rowHeight, FALLBACK.rowHeight);
  assert.equal(onlyWidth.viewportHeight, FALLBACK.viewportHeight);

  const nothing = metricsFromMeasure({}, FALLBACK);
  assert.deepEqual(nothing, {...FALLBACK, measured: false});

  // 0 / 负数 / NaN 一律按「没量到」处理，绝不产出 0 列或 0 行高。
  for (const bad of [0, -1, NaN, Infinity]) {
    const metrics = metricsFromMeasure({width: bad, cellHeight: bad, viewportHeight: bad}, FALLBACK);
    assert.deepEqual(metrics, {...FALLBACK, measured: false}, 'bad=' + bad);
  }
});

test('实测窗口：96 项在任意滚动位置都覆盖可见区，末尾空白不超过 overscan 行', () => {
  const metrics = metricsFromMeasure(
    {width: PANEL.width, cellHeight: PANEL.cellHeight, viewportHeight: PANEL.viewportHeight},
    FALLBACK,
  );
  const rows = Math.ceil(PANEL.itemsOnPage / metrics.perRow);
  assert.equal(rows, 11, '96 项 / 9 列 = 11 行');

  const totalHeight = rows * metrics.rowHeight;
  assert.equal(totalHeight, 1573);
  const maxTop = Math.max(0, totalHeight - metrics.viewportHeight);

  for (let scrollTop = 0; scrollTop <= totalHeight; scrollTop += 7) {
    const win = computeVirtualWindow({
      count: rows, itemHeight: metrics.rowHeight, viewportHeight: metrics.viewportHeight,
      scrollTop, overscan: 3,
    });
    const top = Math.min(Math.max(0, scrollTop), maxTop);
    const visibleBottom = top + metrics.viewportHeight;
    const mountedTop = win.start * metrics.rowHeight;
    const mountedBottom = win.end * metrics.rowHeight;
    assert.ok(mountedTop <= top + 1, '挂载区起点必须盖住可见区顶部 @' + scrollTop);
    assert.ok(mountedBottom >= visibleBottom - 1, '挂载区终点必须盖住可见区底部 @' + scrollTop);
    assert.ok(mountedBottom - mountedTop >= metrics.viewportHeight,
      '挂载高度必须不小于视口高度，否则一屏都填不满 @' + scrollTop);
    const padBottom = totalHeight - mountedBottom;
    assert.ok(padBottom >= 0, 'padding 不能是负数 @' + scrollTop);
    if (top >= maxTop) assert.equal(padBottom, 0, '滚到底时末尾不留空白');
  }
});

test('是否虚拟化：抽屉太矮时退回全量渲染（否则容器比外层高，底部被吸底分页条压住）', () => {
  const THRESHOLD = 60;
  // 没超阈值：永远不虚拟（与旧行为一致，60 = 每页默认条数）。
  assert.equal(shouldVirtualize({items: 60, threshold: THRESHOLD, viewportHeight: 900, measured: true}), false);
  // 还没量到：先按调用方参数走虚拟，静态渲染树/测试因此与旧行为一致。
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: 560, measured: false}), true);
  // 抽屉 144px：144 − 工具栏 84 − 分页条 39 = 21，远不足一屏 → 退回全量。
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: 21, measured: true}), false);
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: MIN_VIRTUAL_VIEWPORT - 1, measured: true}), false);
  // 抽屉 940px：904 − 84 − 39 = 781 → 正常虚拟化。
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: 781, measured: true}), true);
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: MIN_VIRTUAL_VIEWPORT, measured: true}), true);
  // 脏输入不抛、不误判。
  assert.equal(shouldVirtualize({items: NaN, threshold: THRESHOLD, viewportHeight: 781, measured: true}), false);
  assert.equal(shouldVirtualize({items: 96, threshold: THRESHOLD, viewportHeight: NaN, measured: true}), false);
});

test('反证：旧的 4 列 / 188px 常量把 96 项切成 24 格 + 3384px 空白（这就是白屏）', () => {
  const rows = Math.ceil(PANEL.itemsOnPage / FALLBACK.perRow);
  assert.equal(rows, 24);
  const win = computeVirtualWindow({
    count: rows, itemHeight: FALLBACK.rowHeight, viewportHeight: FALLBACK.viewportHeight,
    scrollTop: 0, overscan: 3,
  });
  const mounted = (win.end - win.start) * FALLBACK.perRow;
  assert.equal(mounted, 24, '旧参数只挂 24 格');
  const totalHeight = rows * FALLBACK.rowHeight;
  const padBottom = totalHeight - win.end * FALLBACK.rowHeight;
  assert.equal(padBottom, 3384, '旧参数撑出的空白高度（事故现场量到的一致）');

  // 这 24 格在真实的 9 列布局下只占 3 行 = 429px；用户为够到分页条把外层滚了 551px，
  // 可见区完全越过已挂载内容，落进那片 3384px 的空白里 → 图库全空。
  const realRows = Math.ceil(mounted / 9);
  const contentHeight = realRows * (PANEL.cellHeight + GALLERY_GRID_GAP);
  assert.equal(contentHeight, 429);
  assert.ok(551 > contentHeight, '可见区越过最后一行已挂载内容 → 白屏');
});
