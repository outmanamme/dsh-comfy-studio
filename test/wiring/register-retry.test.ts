import { test } from 'node:test';
import assert from 'node:assert/strict';

const legacy = await import('../../index.js');

/**
 * P8：注册失败的重试策略。
 * 现状：只补一次（50ms），重载重叠超过这个窗口就永久丢该 path。
 * 目标：退避三次（可注入，测试里用 1ms），全部失败才 warn 一次。
 */
test('前两次失败、第三次成功：三次尝试、不 warn', async () => {
  const labels: string[] = [];
  const owner = { effect: (fn: () => unknown, label: string) => { labels.push(label); return fn(); } };
  let calls = 0;
  const warns: string[] = [];
  legacy.registerRoute(owner, () => {
    calls += 1;
    if (calls < 3) throw new Error('duplicate');
    return () => {};
  }, 'route retry-ok', { delaysMs: [1, 1, 1], onWarn: (l: string) => warns.push(l) });

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, 3, '应当尝试三次');
  assert.deepEqual(warns, [], '成功就不该告警');
});

test('三次全失败：warn 恰好一次', async () => {
  const owner = { effect: (fn: () => unknown) => fn() };
  let calls = 0;
  const warns: string[] = [];
  legacy.registerRoute(owner, () => { calls += 1; throw new Error('duplicate'); }, 'route retry-fail', {
    delaysMs: [1, 1, 1],
    onWarn: (l: string) => warns.push(l),
  });

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(calls, 3, '三次后放弃');
  assert.equal(warns.length, 1, 'warn 只报一次');
});
