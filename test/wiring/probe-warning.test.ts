import { test } from 'node:test';
import assert from 'node:assert/strict';

const legacy = await import('../../index.js');

/**
 * P7：CFS_CONNECTION_PROBE_MS 默认 0（探测一次就定型）。一旦设成 >0，
 * 插件可能切到 connection.fetch 分支，无 host cookie 的调用方会全 401（3abcc59）。
 * 这是有说明的逃生阀，缺的是打开时出声。
 */
test('默认 0 与非法值不出声', () => {
  assert.equal(legacy.connectionProbeWarning(0), null);
  assert.equal(legacy.connectionProbeWarning(-1), null);
  assert.equal(legacy.connectionProbeWarning(Number.NaN), null);
});

test('>0 时给出可搜索的告警文案', () => {
  const message = legacy.connectionProbeWarning(500);
  assert.ok(typeof message === 'string');
  assert.match(message, /401/);
  assert.match(message, /3abcc59/);
  assert.match(message, /500/);
});
