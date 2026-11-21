import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../../src/server/http/app.ts';
import { toFetchHandler } from '../../src/server/http/adapters/fetch-bridge.ts';
import { writeJson, urlOf, TICKET, type RouteRow } from './helpers.ts';

const PREFIX = '/api/comfy-studio';

function routes(): RouteRow[] {
  return [
    ['GET', 'status', (req: any, res: any) => writeJson(res, 200, { route: 'status' })],
    ['GET', 'output', (req: any, res: any) => writeJson(res, 200, { route: 'output' })],
    ['GET', 'runs', (req: any, res: any) => writeJson(res, 200, { route: 'runs' })],
    ['GET', 'thing', (req: any, res: any) => writeJson(res, 200, { route: 'thing-get' })],
    ['POST', 'thing', (req: any, res: any) => writeJson(res, 200, { route: 'thing-post' })],
  ];
}

function makeFetch(overrides: Record<string, unknown> = {}): (request: Request) => Promise<Response> {
  const app = createApp({
    routes: routes(),
    prefix: PREFIX,
    verifyTicket: (ticket?: string) => (ticket === TICKET ? { kind: 'ui', scope: ['read', 'write'] } : undefined),
    ...overrides,
  });
  return toFetchHandler(app);
}

test('公开后缀（status/output）缺票也放行', async () => {
  for (const suffix of ['status', 'output']) {
    const res = await makeFetch()(new Request(urlOf(PREFIX + '/' + suffix)));
    assert.equal(res.status, 200, suffix + ' 应当免票');
    assert.equal((await res.json() as Record<string, unknown>).route, suffix);
  }
});

test('受保护路由缺票返回 401 与固定文案', async () => {
  const res = await makeFetch()(new Request(urlOf(PREFIX + '/runs')));
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(typeof body.error, 'string');
  assert.match(body.error as string, /^缺少有效票据：/);
  assert.match(body.error as string, /GET \/api\/comfy-studio\/ticket/);
});

test('有效票据放行受保护路由', async () => {
  const res = await makeFetch()(new Request(urlOf(PREFIX + '/runs'), {
    headers: { 'x-cfs-ticket': TICKET },
  }));
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Record<string, unknown>).route, 'runs');
});

test('同一路径按 HTTP 方法分派到各自的 handler', async () => {
  const fetch = makeFetch();
  const headers = { 'x-cfs-ticket': TICKET };
  const got = await fetch(new Request(urlOf(PREFIX + '/thing'), { headers }));
  const posted = await fetch(new Request(urlOf(PREFIX + '/thing'), { method: 'POST', headers, body: '{}' }));
  assert.equal((await got.json() as Record<string, unknown>).route, 'thing-get');
  assert.equal((await posted.json() as Record<string, unknown>).route, 'thing-post');
});

test('未声明方法返回 405，文案列出该路径已声明的方法', async () => {
  const res = await makeFetch()(new Request(urlOf(PREFIX + '/thing'), {
    method: 'DELETE',
    headers: { 'x-cfs-ticket': TICKET },
  }));
  assert.equal(res.status, 405);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, '只支持 GET / POST');
});

test('prefix 可配置：默认挂载点之外的路径不命中', async () => {
  const fetch = makeFetch({ prefix: '/custom' });
  const hit = await fetch(new Request(urlOf('/custom/status')));
  const miss = await fetch(new Request(urlOf(PREFIX + '/status')));
  assert.equal(hit.status, 200);
  assert.equal(miss.status, 404);
});

test('authMode 为 off 时受保护路由免票放行', async () => {
  const res = await makeFetch({ authMode: () => 'off' })(new Request(urlOf(PREFIX + '/runs')));
  assert.equal(res.status, 200);
});

test('publicSuffixes 可覆盖默认公开后缀集合', async () => {
  const res = await makeFetch({ publicSuffixes: new Set(['runs']) })(new Request(urlOf(PREFIX + '/runs')));
  assert.equal(res.status, 200);
});
/** 与 index.js 的 export const ROUTES 同形的 34 条（method, suffix），用来验证真实路由表形状。 */
const REAL_ROUTE_TABLE: ReadonlyArray<readonly ['GET' | 'POST', string]> = [
  ['GET', 'status'],
  ['GET', 'monitor'],
  ['GET', 'monitor/stream'],
  ['POST', 'start'],
  ['POST', 'gateway/start'],
  ['POST', 'release'],
  ['GET', 'nodes'],
  ['GET', 'queue'],
  ['POST', 'queue'],
  ['POST', 'prompt'],
  ['POST', 'cancel'],
  ['GET', 'history'],
  ['GET', 'view'],
  ['POST', 'upload'],
  ['GET', 'library'],
  ['POST', 'library'],
  ['POST', 'library/delete'],
  ['GET', 'templates'],
  ['POST', 'template/delete'],
  ['GET', 'workflows'],
  ['GET', 'recipes'],
  ['POST', 'recipe'],
  ['POST', 'recipe/run'],
  ['POST', 'recipe/save'],
  ['POST', 'recipe/delete'],
  ['GET', 'gallery'],
  ['POST', 'gallery/delete'],
  ['POST', 'gallery/recover'],
  ['GET', 'jobs'],
  ['GET', 'output'],
  ['GET', 'runs'],
  ['GET', 'run'],
  ['POST', 'runs/delete'],
  ['GET', 'ticket'],
];

test('真实 ROUTES 的 34 条形状全部可注册：嵌套 suffix 与同 path 多方法都能分派', async () => {
  const rows: RouteRow[] = REAL_ROUTE_TABLE.map(([method, suffix]) => [
    method,
    suffix,
    (req: any, res: any) => writeJson(res, 200, { suffix, method }),
  ]);
  const fetch = toFetchHandler(createApp({
    routes: rows,
    verifyTicket: (ticket?: string) => (ticket === TICKET ? { kind: 'ui' } : undefined),
  }));

  for (const [method, suffix] of REAL_ROUTE_TABLE) {
    const res = await fetch(new Request(urlOf(PREFIX + '/' + suffix), {
      method,
      headers: { 'x-cfs-ticket': TICKET },
    }));
    assert.equal(res.status, 200, suffix + ' 应当命中');
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.suffix, suffix);
    assert.equal(body.method, method);
  }

  // queue 同时声明了 GET 与 POST：DELETE 必须回 405 且列出两条
  const denied = await fetch(new Request(urlOf(PREFIX + '/queue'), {
    method: 'DELETE',
    headers: { 'x-cfs-ticket': TICKET },
  }));
  assert.equal(denied.status, 405);
  assert.equal((await denied.json() as Record<string, unknown>).error, '只支持 GET / POST');
});
