/**
 * 装配层（src/server/entry.ts）的行为测试。
 *
 * 结构类断言用真实的 index.js ROUTES（37 条 / 35 path 是当前 ROUTES 的硬数字：M5-SSE 加 monitor/stream 得 34/32，
 * 本轮加 runs/prune 得 35/33，配方归属加 library/attribution 得 36/34，合并重复工作流加 library/merge 得 37/35）；
 * 行为类断言用测试内自造路由，避免真实 handler 把测试拖进 ComfyUI / 磁盘状态。
 * 只有「公开路由 200」一条故意走真 status handler —— 它证明真 handler 能穿过 Koa 装配。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createKoaFetchHandlers, formatAllowedMethods } from '../../src/server/entry.ts';
import { DEFAULT_PREFIX, TICKET_401_BODY } from '../../src/server/http/app.ts';
import type { RouteRow } from '../../src/server/http/types.ts';
import { readText, writeJson } from '../http/helpers.ts';
import { loadLegacy, withEmptyPath } from './helpers.ts';

const PREFIX = '/api/comfy-studio';
const BASE = 'http://127.0.0.1';

function url(path: string): string {
  return BASE + path;
}

/** 自造路由：只测装配层（path 合并 / 分派 / 票据 / 错误收口），不碰真实 handler。 */
function fakeRoutes(): RouteRow[] {
  return [
    ['GET', 'status', (req: any, res: any) => writeJson(res, 200, { route: 'status' })],
    ['GET', 'thing', (req: any, res: any) => writeJson(res, 200, { route: 'thing-get' })],
    ['POST', 'thing', (req: any, res: any) => writeJson(res, 200, { route: 'thing-post' })],
    ['POST', 'echo', async (req: any, res: any) => writeJson(res, 200, { got: await readText(req) })],
    ['GET', 'cookie', (req: any, res: any) => {
      res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
      writeJson(res, 200, { ok: true });
    }],
    ['GET', 'boom', () => {
      throw new Error('boom');
    }],
  ];
}

function fetchAt(routes: readonly RouteRow[], options: Record<string, unknown> = {}) {
  const handlers = createKoaFetchHandlers({ routes, ...options });
  return (path: string, init: RequestInit = {}): Promise<Response> => {
    const handler = handlers.find((item) => item.path === path);
    assert.ok(handler !== undefined, '没有为 ' + path + ' 生成 handler');
    return handler.fetch(new Request(url(path), init));
  };
}

test('真实 ROUTES 的 38 条按 path 合并成 36 条，顺序与旧 groupRoutesByPath 一致', async () => {
  const legacy = await loadLegacy();
  const rows = legacy.ROUTES as RouteRow[];
  assert.equal(rows.length, 38, 'index.js 的 ROUTES 应当是 38 条');

  // 独立算一遍旧实现的期望值：按 ROUTES 顺序首次出现建 Map，methods 按出现顺序。
  const expected = new Map<string, string[]>();
  for (const row of rows) {
    const method = String(row[0]);
    const path = PREFIX + '/' + String(row[1]);
    const methods = expected.get(path) ?? [];
    if (!methods.includes(method)) methods.push(method);
    expected.set(path, methods);
  }
  assert.equal(expected.size, 36, '分组后应当是 36 个 distinct path');

  const handlers = createKoaFetchHandlers({ routes: rows });
  assert.equal(handlers.length, 36);
  assert.deepEqual(handlers.map((item) => item.path), [...expected.keys()], 'path 顺序必须与旧实现一致');
  for (const handler of handlers) {
    assert.deepEqual(handler.methods, expected.get(handler.path), handler.path + ' 的 methods 必须与旧实现同序');
    assert.equal(typeof handler.fetch, 'function', handler.path + ' 必须带 fetch');
  }
});

test('默认 prefix 是 /api/comfy-studio，path 与旧注册逐字同名（无尾斜杠变体）', async () => {
  const legacy = await loadLegacy();
  const handlers = createKoaFetchHandlers({ routes: legacy.ROUTES });
  assert.equal(DEFAULT_PREFIX, PREFIX);
  assert.ok(handlers.every((item) => item.path.startsWith(PREFIX + '/')), '所有 path 都挂在前缀下');
  assert.ok(handlers.some((item) => item.path === PREFIX + '/status'));
  assert.ok(handlers.every((item) => !item.path.endsWith('/')), 'path 末尾不该有斜杠');
});

test('GET 公开路由经 entry 返回 200（真 status handler）', async () => {
  const legacy = await loadLegacy();
  const handlers = createKoaFetchHandlers({ routes: legacy.ROUTES });
  const status = handlers.find((item) => item.path === PREFIX + '/status');
  assert.ok(status !== undefined);
  const res = await withEmptyPath(() => status.fetch(new Request(url(PREFIX + '/status'))));
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.online, false, '临时 DSH_HOME 下没有 config.json，应当离线');
});

test('无票访问受保护路由返回 401，文案与旧 TICKET_401 逐字一致', async () => {
  const legacy = await loadLegacy();
  const runs = createKoaFetchHandlers({ routes: legacy.ROUTES }).find((item) => item.path === PREFIX + '/runs');
  assert.ok(runs !== undefined);
  const res = await runs.fetch(new Request(url(PREFIX + '/runs')));
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(await res.json(), TICKET_401_BODY);
  // 字面量再钉一遍：面板与工具两侧都按这段文案判断「是不是票据问题」。
  assert.equal(
    TICKET_401_BODY.error,
    '缺少有效票据：面板操作请从 DSH 页面发起（工具调用不受影响）；也可以 GET /api/comfy-studio/ticket 取一张。',
  );
});

test('不传 verifyTicket 时一律拒绝（401），不会因为「没配校验器」放行写路由', async () => {
  const call = fetchAt(fakeRoutes());
  const res = await call(PREFIX + '/thing');
  assert.equal(res.status, 401, '缺省校验器必须拒绝，而不是放行');
  assert.deepEqual(await res.json(), TICKET_401_BODY);
});

test('显式传 verifyTicket 时按它的返回值放行 / 拒绝', async () => {
  const call = fetchAt(fakeRoutes(), { verifyTicket: (ticket?: string) => (ticket === 'ok' ? { kind: 'ui' } : undefined) });
  const passed = await call(PREFIX + '/thing', { headers: { 'x-cfs-ticket': 'ok' } });
  const denied = await call(PREFIX + '/thing', { headers: { 'x-cfs-ticket': 'bad' } });
  assert.equal(passed.status, 200);
  assert.equal(denied.status, 401);
});

test('未声明方法 405，文案与旧实现一致（真 ROUTES 的 queue：GET / POST）', async () => {
  const legacy = await loadLegacy();
  // 405 现在排在鉴权之后，所以这里必须带票才看得到方法判定。
  const queue = createKoaFetchHandlers({ routes: legacy.ROUTES, verifyTicket: () => ({ kind: 'ui' }) })
    .find((item) => item.path === PREFIX + '/queue');
  assert.ok(queue !== undefined);
  assert.deepEqual(queue.methods, ['GET', 'POST'], 'queue 的 methods 顺序按 ROUTES 出现顺序');
  const res = await queue.fetch(new Request(url(PREFIX + '/queue'), { method: 'DELETE', headers: { 'x-cfs-ticket': 'ok' } }));
  assert.equal(res.status, 405);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await res.json() as Record<string, unknown>).error, '只支持 GET / POST');
  assert.equal(formatAllowedMethods(['GET', 'POST']), '只支持 GET / POST');
});

test('先验票、再判方法：无票 + 未声明方法 → 401（有意变更，见 CHANGELOG）', async () => {
  const legacy = await loadLegacy();
  const queue = createKoaFetchHandlers({ routes: legacy.ROUTES }).find((item) => item.path === PREFIX + '/queue');
  assert.ok(queue !== undefined);
  const noTicket = await queue.fetch(new Request(url(PREFIX + '/queue'), { method: 'PUT' }));
  assert.equal(noTicket.status, 401, '无票先撞鉴权：方法表不再免费暴露给未授权调用方');
});

test('POST body 完整穿过桥到达 handler', async () => {
  const payload = JSON.stringify({ hello: '世界', n: 42 });
  const call = fetchAt(fakeRoutes(), { verifyTicket: () => ({ kind: 'ui' }) });
  const res = await call(PREFIX + '/echo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Record<string, unknown>).got, payload);
});

test('响应保留多个 set-cookie 头（不被合并成一行）', async () => {
  const call = fetchAt(fakeRoutes(), { verifyTicket: () => ({ kind: 'ui' }) });
  const res = await call(PREFIX + '/cookie');
  assert.equal(res.status, 200);
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
});

test('handler 抛错转成 500 JSON（不泄漏成空响应）', async () => {
  const call = fetchAt(fakeRoutes(), { verifyTicket: () => ({ kind: 'ui' }) });
  const res = await call(PREFIX + '/boom');
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'boom' });
});

test('自定义 prefix：注册的 path 与 Koa 实际匹配的 path 一起变', async () => {
  const handlers = createKoaFetchHandlers({
    routes: fakeRoutes(),
    prefix: '/custom/',
    verifyTicket: () => ({ kind: 'ui' }),
  });
  assert.ok(handlers.every((item) => item.path.startsWith('/custom/')));
  const status = handlers.find((item) => item.path === '/custom/status');
  assert.ok(status !== undefined);
  const hit = await status.fetch(new Request(url('/custom/status')));
  const miss = await status.fetch(new Request(url(PREFIX + '/status')));
  assert.equal(hit.status, 200);
  assert.equal(miss.status, 404, '旧前缀下不该命中');
});

test('publicSuffixes 可覆盖：默认免票集合之外的路径仍然要票', async () => {
  const defaults = fetchAt(fakeRoutes());
  assert.equal((await defaults(PREFIX + '/status')).status, 200, 'status 默认免票');
  assert.equal((await defaults(PREFIX + '/thing')).status, 401);

  const overridden = fetchAt(fakeRoutes(), { publicSuffixes: new Set(['thing']) });
  assert.equal((await overridden(PREFIX + '/thing')).status, 200, '覆盖后 thing 免票');
  assert.equal((await overridden(PREFIX + '/status')).status, 401, '覆盖后 status 不再免票');
});

test('authMode=off 时受保护路由免票放行；默认是 enforce', async () => {
  const off = fetchAt(fakeRoutes(), { authMode: () => 'off' });
  assert.equal((await off(PREFIX + '/thing')).status, 200);

  const warn: string[] = [];
  const warned = fetchAt(fakeRoutes(), { authMode: () => 'warn', onWarn: (message: string) => warn.push(message) });
  assert.equal((await warned(PREFIX + '/thing')).status, 200);
  assert.equal(warn.length, 1);
  assert.match(warn[0] as string, /无票请求（authMode=warn，已放行）：thing/);
});

test('routes 缺省为空：不传也能装配，只是没有任何 path', () => {
  assert.deepEqual(createKoaFetchHandlers(), []);
});
