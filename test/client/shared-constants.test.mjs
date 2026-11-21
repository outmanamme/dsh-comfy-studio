/**
 * shared/constants.ts 与旧实现的等价性。
 *
 * 分两路核对，因为旧侧有两类常量：
 *   1) 进了 __internals 的 19 个（JOB_PAGE_SIZE / SIDEBAR_* / *_KEY …）——直接深等值；
 *   2) 没进 internals 的（ROW / HEADER / PAD / DEF_W / MIN_W / MONITOR_POLL_MS / MAX_SEED
 *      以及 DRAFTS_KEY / EDIT_* / H3_* 等）——只能按 client.js 的声明行取字面量来比。
 * 第 2 路是「源码级」的，看起来很脆，但它是这些值唯一的存在形式：
 * 旧侧没把它们导出，行为层面的间接覆盖（measure 覆盖 ROW/HEADER/PAD）也锁不住 MIN_W 这类只在极端宽度生效的值。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadLegacyClient } from '../../scripts/client-parity.mjs';
import * as shared from '../../src/client/shared/constants.ts';

const SOURCE = readFileSync(new URL('../../client.js', import.meta.url), 'utf8');

/** 按 client.js 声明行取字面量：取不到就抛（说明旧文件真的变了，裁判要红）。 */
function sourceLiteral(pattern, name) {
  const match = pattern.exec(SOURCE);
  assert.ok(match, 'client.js 里找不到 ' + name + ' 的声明');
  return match[1];
}

const legacy = loadLegacyClient().mod.__internals;

test('framesForSeconds：与旧实现逐字节同式（含 NaN / Infinity / 负数 / 字符串 / 15 秒上限）', () => {
  for (const seconds of [0, 1, 2.5, 5, 10, 15, 15.1, 39, -3, NaN, Infinity, -Infinity, '5', null, undefined]) {
    assert.deepEqual(shared.framesForSeconds(seconds), legacy.framesForSeconds(seconds), 'framesForSeconds(' + String(seconds) + ')');
  }
  // 公式锚点：1s=39 帧 / 5s=124 / 10s=243 / 15s=362（与 recipe-h3.js 的 17k+5 一致）。
  assert.deepEqual(
    [1, 5, 10, 15].map((s) => shared.framesForSeconds(s)),
    [39, 124, 243, 362],
  );
});

test('进了 __internals 的 19 个常量与旧侧深等值', () => {
  const names = [
    'JOB_PAGE_SIZE', 'JOB_RECIPE_FOLD_KEY', 'JOB_CANVAS_FOLD_KEY', 'JOB_UNKNOWN_FOLD_KEY',
    'RUN_LIST_LIMIT', 'NODE_FOLD_LIMIT', 'RUN_LEGACY_NOTICE', 'GALLERY_CANVAS_KEY',
    'JOB_LOST_DETAIL', 'DETAIL_GRAPH_KEY', 'SIDEBAR_DEFAULT', 'SIDEBAR_MIN', 'SIDEBAR_MAX',
    'BOTTOM_DEFAULT', 'BOTTOM_MIN', 'BOTTOM_MAX', 'SIDEBAR_STORE_KEY', 'BOTTOM_STORE_KEY',
    'GALLERY_FOLD_KEY',
  ];
  assert.equal(names.length, 19);
  for (const name of names) {
    assert.ok(name in shared, 'shared/constants.ts 缺 ' + name);
    assert.deepEqual(shared[name], legacy[name], name);
  }
});

test('布局常量与 client.js 第 4 行的声明逐值一致（MIN_W 这类值只能这样锁）', () => {
  const match = /const ROW = (\d+), HEADER = (\d+), PAD = (\d+), DEF_W = (\d+), MIN_W = (\d+);/.exec(SOURCE);
  assert.ok(match, '第 4 行的五个布局常量声明不见了');
  assert.deepEqual(
    [shared.ROW, shared.HEADER, shared.PAD, shared.DEF_W, shared.MIN_W],
    match.slice(1).map(Number),
  );
});

test('轮询间隔 / 种子上限 / 草稿键与声明行一致', () => {
  assert.equal(shared.MONITOR_POLL_MS, Number(sourceLiteral(/const MONITOR_POLL_MS = (\d+);/, 'MONITOR_POLL_MS')));
  assert.equal(shared.MAX_SEED, Number(sourceLiteral(/const MAX_SEED = (\d+);/, 'MAX_SEED')));
  assert.equal(shared.DRAFTS_KEY, sourceLiteral(/const DRAFTS_KEY = '([^']+)';/, 'DRAFTS_KEY'));
  assert.equal(shared.JOB_ALL_FOLD_KEY, sourceLiteral(/const JOB_ALL_FOLD_KEY = '([^']+)';/, 'JOB_ALL_FOLD_KEY'));
});

test('编辑约束 / H3 栅格 / 提示文案与声明行一致', () => {
  assert.equal(shared.EDIT_DIMENSION_STEP, Number(sourceLiteral(/const EDIT_DIMENSION_STEP = (\d+);/, 'EDIT_DIMENSION_STEP')));
  assert.equal(shared.EDIT_MAX_DIMENSION, Number(sourceLiteral(/const EDIT_MAX_DIMENSION = (\d+);/, 'EDIT_MAX_DIMENSION')));
  assert.equal(shared.EDIT_MIN_DIMENSION, Number(sourceLiteral(/const EDIT_MIN_DIMENSION = (\d+);/, 'EDIT_MIN_DIMENSION')));
  assert.equal(shared.EDIT_SCHEDULER, sourceLiteral(/const EDIT_SCHEDULER = '([^']+)';/, 'EDIT_SCHEDULER'));
  assert.equal(shared.H3_FPS, Number(sourceLiteral(/const H3_FPS = (\d+);/, 'H3_FPS')));
  assert.equal(shared.H3_GRID_BASE, Number(sourceLiteral(/const H3_GRID_BASE = (\d+);/, 'H3_GRID_BASE')));
  assert.equal(shared.H3_GRID_STEP, Number(sourceLiteral(/const H3_GRID_STEP = (\d+);/, 'H3_GRID_STEP')));
  assert.equal(shared.H3_MIN_SECONDS, Number(sourceLiteral(/const H3_MIN_SECONDS = (\d+);/, 'H3_MIN_SECONDS')));
  assert.equal(shared.H3_MAX_SECONDS, Number(sourceLiteral(/const H3_MAX_SECONDS = (\d+);/, 'H3_MAX_SECONDS')));
  assert.equal(shared.H3_MAX_FRAMES, Number(sourceLiteral(/const H3_MAX_FRAMES = (\d+);/, 'H3_MAX_FRAMES')));
  assert.equal(shared.DURATION_GRID_HINT, sourceLiteral(/const DURATION_GRID_HINT = '([^']+)';/, 'DURATION_GRID_HINT'));
});

test('durationHint 用到的上限组合在新旧两侧给出同一句话（间接锁住 H3_MAX_FRAMES 的用法）', () => {
  // durationHint 归 recipes（B3），这里只验证常量组合后的边界语义没变：
  // 15 秒 = 362 帧正好等于上限，15.1 秒应超限。
  assert.equal(shared.framesForSeconds(15), shared.H3_MAX_FRAMES);
  assert.ok(shared.framesForSeconds(15.1) > shared.H3_MAX_FRAMES);
});
