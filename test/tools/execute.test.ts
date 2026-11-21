/**
 * 工具出口两个收口动作的行为契约（M3-A）。
 *
 * toLosslessJson 的每条用例都对应宿主会判「not lossless JSON」的一种输入：
 * 漏掉任何一种，工具可能已经把图写进磁盘、模型却拿不到结果。取消语义按
 * index.js 的现有行为写死：调用前已 abort 不会被拦，调用中 abort 才收口。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cancelledToolResult, toLosslessJson, withToolCancellation } from '../../src/server/tools/execute.ts';

test('toLosslessJson：-0 折成 0，NaN 与正负 Infinity 落 null', () => {
  assert.ok(Object.is(toLosslessJson(-0), 0));
  assert.equal(toLosslessJson(Number.NaN), null);
  assert.equal(toLosslessJson(Number.POSITIVE_INFINITY), null);
  assert.equal(toLosslessJson(Number.NEGATIVE_INFINITY), null);
});

test('toLosslessJson：undefined/函数/symbol/bigint 字段剔除，其余保留', () => {
  const out = toLosslessJson({
    keep: 1,
    flag: false,
    text: 'x',
    gone: undefined,
    fn: () => 1,
    sym: Symbol('s'),
    big: 10n,
  });
  assert.deepEqual(out, { keep: 1, flag: false, text: 'x' });
});

test('toLosslessJson：Date 折 ISO，非法 Date 落 null', () => {
  assert.equal(toLosslessJson(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03:04:05.000Z');
  assert.equal(toLosslessJson(new Date(Number.NaN)), null);
});

test('toLosslessJson：Error 折成 name/message，code 只在字符串或数字时带上', () => {
  const withCode = Object.assign(new Error('boom'), { code: 'E_BOOM' });
  assert.deepEqual(toLosslessJson(withCode), { name: 'Error', message: 'boom', code: 'E_BOOM' });
  assert.deepEqual(toLosslessJson(new TypeError('bad')), { name: 'TypeError', message: 'bad' });
  const numericCode = Object.assign(new Error('x'), { code: 500 });
  assert.deepEqual(toLosslessJson(numericCode), { name: 'Error', message: 'x', code: 500 });
  const oddCode = Object.assign(new Error('y'), { code: { nested: true } });
  assert.deepEqual(toLosslessJson(oddCode), { name: 'Error', message: 'y' });
});

test('toLosslessJson：TypedArray 与 DataView 折成占位串，不展开字节', () => {
  assert.equal(toLosslessJson(new Uint8Array([1, 2, 3])), '<Uint8Array 3B>');
  assert.equal(toLosslessJson(new Float64Array(2)), '<Float64Array 16B>');
  assert.equal(toLosslessJson(new DataView(new ArrayBuffer(4))), '<DataView 4B>');
});

test('toLosslessJson：循环引用整枝丢弃，兄弟节点共享同一对象仍各自展开', () => {
  const cyclic: Record<string, unknown> = { id: 'a' };
  cyclic.self = cyclic;
  assert.deepEqual(toLosslessJson(cyclic), { id: 'a' });

  const shared = { id: 1 };
  assert.deepEqual(toLosslessJson({ left: shared, right: shared }), { left: { id: 1 }, right: { id: 1 } });
});

test('toLosslessJson：稀疏数组按长度补 null，不缩短数组', () => {
  const sparse: unknown[] = [];
  sparse[0] = 1;
  sparse[2] = 3;
  assert.deepEqual(toLosslessJson(sparse), [1, null, 3]);
});

test('toLosslessJson：Map 展开成对象，Set 展开成数组', () => {
  assert.deepEqual(toLosslessJson(new Map([['a', 1], ['b', 2]])), { a: 1, b: 2 });
  assert.deepEqual(toLosslessJson(new Set(['x', 'y'])), ['x', 'y']);
});

test('cancelledToolResult：带工具名，并说明后台工作没有被丢下', () => {
  const result = cancelledToolResult('comfy_free');
  assert.equal(result.status, 'cancelled');
  assert.match(result.message, /comfy_free/);
  assert.match(result.message, /没有.*丢下/);
});

test('withToolCancellation：signal 调用前已 abort 时不拦截，返回 work 的真实结果', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await withToolCancellation('comfy_status', async () => ({ status: 'online' }), {}, {
    signal: controller.signal,
  });
  assert.deepEqual(result, { status: 'online' });
});

test('withToolCancellation：运行中 abort 立刻收口成 cancelled，后台失败不产生 unhandled rejection', async () => {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = async (): Promise<unknown> => {
      await gate;
      throw new Error('后台晚到的失败');
    };
    const pending = withToolCancellation('comfy_run', run, {}, { signal: controller.signal });
    controller.abort();
    assert.deepEqual(await pending, cancelledToolResult('comfy_run'));
    // 取消之后后台照常跑：它失败时不能再冒泡成 unhandled rejection。
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(seen, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
