/**
 * shared 层「已迁移符号」的逐符号对账（B0 的验收核心）。
 *
 * 这是 client-parity.mjs --strict 的测试内版本，判据与 CLI 完全一致：
 * 同一套采集器、同一套样本、同一套编码。区别只在于这里的「新侧」是
 * 直接被 Node 装载的 src/client/shared/index.ts（B0 尚未有构建产物）。
 *
 * 反向保护：断言 matched 恰好 30 —— 如果哪天 barrel 被写空，
 * 「mismatch 为空」会假绿，这条断言会让它红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import * as shared from '../../src/client/shared/index.ts';
import { loadLegacyClient, collectSymbols, compareSides } from '../../scripts/client-parity.mjs';

/** B0 从 shared 层落地、且旧侧 __internals 里确实存在的符号（30 个）。 */
export const SHARED_MIGRATED = [
  'framesForSeconds', 'isWidget', 'rowHeight', 'nodeRows',
  'clampSize', 'clampSidebarWidth', 'clampBottomHeight',
  'readSize', 'writeSize', 'readFlag', 'writeFlag',
  'JOB_PAGE_SIZE', 'JOB_RECIPE_FOLD_KEY', 'JOB_CANVAS_FOLD_KEY', 'JOB_UNKNOWN_FOLD_KEY',
  'RUN_LIST_LIMIT', 'NODE_FOLD_LIMIT', 'RUN_LEGACY_NOTICE', 'GALLERY_CANVAS_KEY',
  'JOB_LOST_DETAIL', 'DETAIL_GRAPH_KEY', 'SIDEBAR_DEFAULT', 'SIDEBAR_MIN', 'SIDEBAR_MAX',
  'BOTTOM_DEFAULT', 'BOTTOM_MIN', 'BOTTOM_MAX', 'SIDEBAR_STORE_KEY', 'BOTTOM_STORE_KEY',
  'GALLERY_FOLD_KEY',
];

test('SHARED_MIGRATED 清单恰好 30 个且都在旧侧 __internals 里', () => {
  assert.equal(SHARED_MIGRATED.length, 30);
  const legacy = loadLegacyClient().mod.__internals;
  for (const name of SHARED_MIGRATED) assert.ok(name in legacy, '旧侧没有 ' + name);
});

test('shared barrel 导出全部 30 个符号', () => {
  for (const name of SHARED_MIGRATED) {
    assert.ok(name in shared, 'shared/index.ts 缺 ' + name);
  }
});

test('30 个已迁移符号与旧侧逐符号一致（mismatch 为 0）', () => {
  const legacy = loadLegacyClient();
  const baseline = collectSymbols(legacy.mod.__internals, SHARED_MIGRATED, legacy.host);
  const current = collectSymbols(shared, SHARED_MIGRATED, null);
  const report = compareSides(baseline, current);
  assert.deepEqual(report.missing, [], '新侧缺符号');
  assert.deepEqual(report.mismatch, [], '新侧行为与旧侧不一致');
  assert.equal(report.matched.length, 30);
});

test('shared 只导出「与旧侧同名」的符号，不夹带基础设施进对照面', () => {
  // 宿主绑定（bindReact/hostReact/resetReactBinding/h/useState…）不属于对照面：
  // 它们在旧侧是 factory 顶层的解构，不是 __internals 的符号。
  const infra = ['bindReact', 'hostReact', 'resetReactBinding', 'h', 'useState', 'useEffect'];
  for (const name of infra) assert.equal(name in shared, false, name + ' 不该进 barrel');
});
