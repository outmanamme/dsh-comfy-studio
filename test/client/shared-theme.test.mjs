/**
 * shared/theme.ts + shared/hooks/useTheme.ts 的行为契约。
 *
 * 旧侧没有把 THEME_KEY / readThemePref / systemTheme / useTheme 放进 __internals
 * （实测 143 个键里没有它们），所以这条链无法拿旧实现逐输入对照，
 * 只能把 client.js 10-45 行的语义固化成断言：偏好只认 auto/dark/light、
 * 读不到就 auto、cycle 按 auto→dark→light 循环、写盘失败只是记不住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createHostMock } from '../../scripts/client-parity.mjs';
import { bindReact, hostReact, resetReactBinding, h, useState } from '../../src/client/shared/react.ts';
import { THEME_KEY, THEME_ORDER, readThemePref, systemTheme } from '../../src/client/shared/theme.ts';
import { useTheme } from '../../src/client/shared/hooks/useTheme.ts';

const SOURCE = readFileSync(new URL('../../client.js', import.meta.url), 'utf8');

function withWindow(windowMock, run) {
  const previous = globalThis.window;
  globalThis.window = windowMock;
  try { return run(); } finally {
    if (previous === undefined) delete globalThis.window; else globalThis.window = previous;
  }
}

test('THEME_KEY / THEME_ORDER 与 client.js 第 10-11 行一致', () => {
  const key = /const THEME_KEY = '([^']+)';/.exec(SOURCE);
  const order = /const THEME_ORDER = \[([^\]]+)\];/.exec(SOURCE);
  assert.ok(key && order, '第 10-11 行的主题声明不见了');
  assert.equal(THEME_KEY, key[1]);
  assert.deepEqual(THEME_ORDER, order[1].split(',').map((item) => item.trim().replace(/^'|'$/g, '')));
  assert.deepEqual(THEME_ORDER, ['auto', 'dark', 'light']);
});

test('readThemePref：只认三个合法值，其余（含读盘抛错）一律 auto', () => {
  for (const [stored, expected] of [['dark', 'dark'], ['light', 'light'], ['auto', 'auto'], ['blue', 'auto'], [null, 'auto']]) {
    const host = createHostMock({ store: stored === null ? {} : { [THEME_KEY]: stored } });
    assert.equal(withWindow(host.window, readThemePref), expected, 'stored=' + String(stored));
  }
  const throwing = createHostMock({});
  throwing.window.localStorage.getItem = () => { throw new Error('SecurityError'); };
  assert.equal(withWindow(throwing.window, readThemePref), 'auto');
});

test('systemTheme：matchMedia 说亮就是 light，其余（含抛错 / 没有 matchMedia）就是 dark', () => {
  const light = createHostMock({});
  light.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  assert.equal(withWindow(light.window, systemTheme), 'light');

  const dark = createHostMock({});
  dark.window.matchMedia = () => ({ matches: false });
  assert.equal(withWindow(dark.window, systemTheme), 'dark');

  const throwing = createHostMock({});
  throwing.window.matchMedia = () => { throw new Error('no matchMedia'); };
  assert.equal(withWindow(throwing.window, systemTheme), 'dark');
});

/** 最小 hooks 桩：按调用顺序记录，setPref 用真实累加语义（cycle 靠 updater）。 */
function createHookHarness(initial = {}) {
  const calls = [];
  const slots = [];
  let index = 0;
  const api = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(init) {
      const at = index;
      index += 1;
      calls.push(['useState', at]);
      if (!(at in slots)) slots[at] = typeof init === 'function' ? init() : init;
      return [slots[at], (next) => {
        slots[at] = typeof next === 'function' ? next(slots[at]) : next;
        calls.push(['setState', at]);
      }];
    },
    useEffect(fn) { calls.push(['useEffect', index]); index += 1; fn(); },
    useRef(value) { calls.push(['useRef', index]); index += 1; return { current: value }; },
    useMemo(fn) { calls.push(['useMemo', index]); index += 1; return fn(); },
    useCallback(fn) { calls.push(['useCallback', index]); index += 1; return fn; },
    memo: (fn) => fn,
    Component: class { constructor(props) { this.props = props; this.state = {}; } setState() {} },
    ...initial,
  };
  return { api, calls, slots, reset: () => { index = 0; calls.length = 0; } };
}

test('useTheme：返回 [偏好, 生效主题, cycle]，偏好 auto 时跟随系统', () => {
  const host = createHostMock({});
  host.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const harness = createHookHarness();
  bindReact(harness.api);
  const result = withWindow(host.window, () => useTheme());
  assert.equal(result.length, 3);
  assert.equal(result[0], 'auto');
  assert.equal(result[1], 'light', 'auto 应跟随系统亮色');
  assert.equal(typeof result[2], 'function');
});

test('useTheme：cycle 按 auto → dark → light → auto 循环，且每次都写盘', () => {
  const host = createHostMock({});
  const harness = createHookHarness();
  bindReact(harness.api);

  let result = withWindow(host.window, () => useTheme());
  assert.deepEqual(host.window.localStorage.getItem(THEME_KEY), 'auto', '初次渲染应把 auto 写盘');

  for (const expected of ['dark', 'light', 'auto']) {
    harness.reset();
    withWindow(host.window, () => result[2]());
    harness.reset();
    result = withWindow(host.window, () => useTheme());
    assert.equal(result[0], expected, 'cycle 后偏好应为 ' + expected);
    assert.equal(host.window.localStorage.getItem(THEME_KEY), expected, 'cycle 后应写盘 ' + expected);
  }
});

test('useTheme：写盘抛错不影响本次渲染（隐私模式只是记不住）', () => {
  const host = createHostMock({});
  host.window.localStorage.setItem = () => { throw new Error('QuotaExceeded'); };
  const harness = createHookHarness();
  bindReact(harness.api);
  const result = withWindow(host.window, () => useTheme());
  assert.equal(result[0], 'auto');
});

test('宿主 React 未绑定时 hostReact 报点名错误，bindReact 拒绝空壳（不静默走第二份 React）', () => {
  resetReactBinding();
  assert.throws(() => hostReact(), /React/);
  assert.throws(() => bindReact(null), /React/);
  assert.throws(() => bindReact({}), /React/, '缺 hooks 的空壳必须被拒');
});

test('绑定宿主 React 后 h/useState 等转发到同一份实例（R6：禁止第二份 React）', () => {
  const harness = createHookHarness();
  bindReact(harness.api);
  assert.equal(hostReact(), harness.api, '取回的必须是宿主那一份实例');
  assert.deepEqual(h('div', { id: 'x' }, 'kid'), { type: 'div', props: { id: 'x' }, children: ['kid'] });
  const [value] = useState('init');
  assert.equal(value, 'init');
  resetReactBinding();
});
