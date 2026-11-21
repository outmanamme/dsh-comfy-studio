/**
 * shared/persist.ts 与旧实现（client.js 2621-2671）的等价性。
 *
 * 这一族是「把 localStorage 里的脏值救回合法尺寸」的兜底：
 * 夹取边界（<=0 退回 fallback、越界夹到 min/max）改一个符号就会让面板宽度
 * 变成 0px 或 NaNpx。所以既比返回值，也比调用后的 localStorage 快照 ——
 * writeSize/writeFlag 返回 undefined，它们的全部语义都在副作用上。
 *
 * 一个必须踩准的细节：旧侧函数是闭包，用的是「装载时那个 host」的 localStorage。
 * 所以要给旧侧 reset 它自己的 host 再读它的快照；新侧读的是 globalThis.window。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadLegacyClient, createHostMock } from '../../scripts/client-parity.mjs';
import {
  clampSize, clampSidebarWidth, clampBottomHeight,
  readSize, writeSize, readFlag, writeFlag,
} from '../../src/client/shared/persist.ts';

const legacy = loadLegacyClient();
const L = legacy.mod.__internals;

/** 跑旧侧：先把它自己那份 host 的 localStorage 重置成 store，再取调用后的快照。 */
function runLegacy(store, fn) {
  legacy.host.reset(store);
  const out = fn(L);
  return { out, store: legacy.host.snapshot() };
}

/** 跑新侧：给它一份新 host 并挂到 globalThis.window（新侧读全局 window）。 */
function runShared(store, fn) {
  const host = createHostMock({ store });
  const previous = globalThis.window;
  globalThis.window = host.window;
  try {
    const out = fn();
    return { out, store: host.snapshot() };
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

test('clampSize：坏输入退回 fallback，合法值夹到 [min,max] 并四舍五入', () => {
  const cases = [
    [100, 10, 200, 50], ['100', 10, 200, 50], [1000, 10, 200, 50], [-5, 10, 200, 50],
    [0, 10, 200, 50], [NaN, 10, 200, 50], [Infinity, 10, 200, 50], ['abc', 10, 200, 50],
    [199.6, 10, 200, 50], [null, 10, 200, 50], [undefined, 10, 200, 50], ['', 10, 200, 50],
  ];
  for (const args of cases) {
    assert.deepEqual(clampSize(...args), L.clampSize(...args), 'clampSize(' + JSON.stringify(args) + ')');
  }
});

test('clampSidebarWidth / clampBottomHeight：与旧侧同输入同输出（含 0 / NaN / 超上限）', () => {
  for (const value of [100, 220, 9999, 0, NaN, '300', null, -1, 160.4]) {
    assert.deepEqual(clampSidebarWidth(value), L.clampSidebarWidth(value), 'sidebar=' + String(value));
    assert.deepEqual(clampBottomHeight(value), L.clampBottomHeight(value), 'bottom=' + String(value));
  }
});

test('readSize：合法值原样返回（不夹取），坏值/缺键/无 store 退回 fallback', () => {
  const store = { getItem: (key) => ({ k: '300', bad: 'abc', zero: '0', neg: '-5' }[key] ?? null) };
  const cases = [
    ['k', 200, store], ['bad', 200, store], ['zero', 200, store], ['neg', 200, store],
    ['missing', 200, store], ['k', 200, undefined],
  ];
  for (const args of cases) {
    const expected = runLegacy({}, () => L.readSize(...args)).out;
    const actual = runShared({}, () => readSize(...args)).out;
    assert.deepEqual(actual, expected, 'readSize(' + args[0] + ')');
  }
});

test('writeSize：把数字写成字符串，副作用与旧侧一致', () => {
  for (const [key, value] of [['k', 300], ['w', '280'], ['n', 0]]) {
    const expected = runLegacy({}, () => L.writeSize(key, value)).store;
    const actual = runShared({}, () => writeSize(key, value)).store;
    assert.deepEqual(actual, expected, 'writeSize(' + key + ')');
  }
});

test('readFlag：只认 1/0，其余值退回 fallback（fallback 只信严格 true）', () => {
  for (const store of [{ k: '1' }, { k: '0' }, { k: 'yes' }, {}]) {
    for (const fallback of [true, false, 'truthy', undefined]) {
      const expected = runLegacy(store, () => L.readFlag('k', fallback)).out;
      const actual = runShared(store, () => readFlag('k', fallback)).out;
      assert.deepEqual(actual, expected, 'readFlag(store=' + JSON.stringify(store) + ', fallback=' + String(fallback) + ')');
    }
  }
});

test('writeFlag：true 写 1、false 写 0，副作用与旧侧一致', () => {
  for (const on of [true, false, 1, 0, 'x']) {
    const expected = runLegacy({}, () => L.writeFlag('k', on)).store;
    const actual = runShared({}, () => writeFlag('k', on)).store;
    assert.deepEqual(actual, expected, 'writeFlag(' + String(on) + ')');
  }
});

test('localStorage 整个不可用时也不抛：读回 fallback，写静默失败', () => {
  const saved = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(readSize('k', 180), 180);
    assert.equal(readFlag('k', true), true);
    writeSize('k', 300);
    writeFlag('k', true);
  } finally {
    if (saved !== undefined) globalThis.window = saved;
  }
});
