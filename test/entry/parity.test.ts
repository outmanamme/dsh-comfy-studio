/**
 * 对照测试（parity）：同一请求分别走 Koa 装配层与旧 ROUTES 里的 node handler，
 * status / body / 关键响应头必须逐字节一致。
 *
 * 旧路径一侧不经过 index.js 的 toFetchDispatch（它没导出），而是直接调用
 * ROUTES 里那个 handler + 复刻它的错误收口 —— 对照的是**业务 handler 的输出**，
 * 这正是「把 connection.fetch 入口换成 Koa 时不改行为」要保的那部分。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createKoaFetchHandlers, type KoaFetchRoute } from '../../src/server/entry.ts';
import { callNodeHandler, loadLegacy, withEmptyPath } from './helpers.ts';

const PREFIX = '/api/comfy-studio';
const BASE = 'http://127.0.0.1';

interface Reply {
  status: number;
  body: string;
  contentType: string;
  cacheControl: string;
  contentLength: string;
}

interface Setup {
  legacy: any;
  handlers: KoaFetchRoute[];
  ticket: string;
}

let cached: Setup | undefined;

async function setup(): Promise<Setup> {
  if (cached === undefined) {
    const legacy = await loadLegacy();
    cached = {
      legacy,
      handlers: createKoaFetchHandlers({ routes: legacy.ROUTES, verifyTicket: legacy.verifyTicket }),
      ticket: legacy.issueTicket({ kind: 'ui', scope: ['read', 'write'] }),
    };
  }
  return cached;
}

function fetchOf(handlers: KoaFetchRoute[], path: string): KoaFetchRoute['fetch'] {
  const found = handlers.find((item) => item.path === path);
  assert.ok(found !== undefined, '装配层没有注册 ' + path);
  return found.fetch;
}

/** 从真实 ROUTES 里取某条 handler（parity 的旧路径）。 */
function handlerOf(legacy: any, method: string, suffix: string): any {
  const row = (legacy.ROUTES as any[]).find((item) => item[0] === method && item[1] === suffix);
  assert.ok(row !== undefined, 'ROUTES 里没有 ' + method + ' ' + suffix);
  return row[2];
}

function headerOf(headers: Record<string, string | string[]>, name: string): string {
  const value = headers[name];
  if (Array.isArray(value)) return value.join(', ');
  return value ?? '';
}

async function koaReply(fetch: KoaFetchRoute['fetch'], path: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  const init: RequestInit = { method, headers: { host: '127.0.0.1', ...headers } };
  if (body !== undefined) init.body = body;
  const res = await fetch(new Request(BASE + path, init));
  return {
    status: res.status,
    body: await res.text(),
    contentType: res.headers.get('content-type') ?? '',
    cacheControl: res.headers.get('cache-control') ?? '',
    contentLength: res.headers.get('content-length') ?? '',
  };
}

async function nodeReply(handler: any, path: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  const reply = await callNodeHandler(handler, path, method, { host: '127.0.0.1', ...headers }, body);
  return {
    status: reply.status,
    body: reply.body,
    contentType: headerOf(reply.headers, 'content-type'),
    cacheControl: headerOf(reply.headers, 'cache-control'),
    contentLength: headerOf(reply.headers, 'content-length'),
  };
}

/**
 * 同一请求两边各跑一次，返回两边的完整响应。
 *
 * path 可以带 query（请求用），注册用的 path 只能是 PREFIX + suffix —— 宿主的
 * 路由表按 path 精确匹配，把 '?id=' 也塞进去就永远找不到 handler。
 */
async function both(path: string, method: string, suffix: string, headers: Record<string, string> = {}): Promise<{ koa: Reply; node: Reply }> {
  const { legacy, handlers } = await setup();
  return {
    koa: await koaReply(fetchOf(handlers, PREFIX + '/' + suffix), path, method, headers),
    node: await nodeReply(handlerOf(legacy, method, suffix), path, method, headers),
  };
}

test('status：公开路由，两边 status / body / 头逐字节一致', { timeout: 20_000 }, async () => {
  // PATH 掐空：status 里的 gpu / instances 会 spawn nvidia-smi 与 netstat，
  // 那些读数是机器实时值（显存每次都不一样），对照测试只该比确定性字段。
  await withEmptyPath(async () => {
    const { koa, node } = await both(PREFIX + '/status', 'GET', 'status');
    assert.equal(koa.status, 200);
    assert.deepEqual(koa, node);
    assert.equal((JSON.parse(koa.body) as Record<string, unknown>).online, false);
  });
});

test('ticket：status / 形状 / 响应头一致；票据值本身随机，掩码后逐字节相等', { timeout: 20_000 }, async () => {
  const { koa, node } = await both(PREFIX + '/ticket', 'GET', 'ticket');
  assert.equal(koa.status, 200);
  assert.equal(koa.contentType, node.contentType);
  assert.equal(koa.cacheControl, node.cacheControl);

  const mask = (body: string): string => body.replace(/"ticket":"[^"]*"/, '"ticket":"<issued>"');
  assert.equal(mask(koa.body), mask(node.body), '除票据值以外的每一个字节都要相同');

  const koaBody = JSON.parse(koa.body) as Record<string, any>;
  const nodeBody = JSON.parse(node.body) as Record<string, any>;
  assert.match(String(koaBody.ticket), /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.match(String(nodeBody.ticket), /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.notEqual(koaBody.ticket, nodeBody.ticket, '两次签发必然不同（jti 随机 + 毫秒 iat），所以这里用掩码');
  assert.equal(koaBody.ttlMs, nodeBody.ttlMs);
  assert.equal(koaBody.authMode, nodeBody.authMode);
});

test('runs：带票，两边 body 逐字节相等（临时 HOME 下都是空列表）', { timeout: 20_000 }, async () => {
  const { ticket } = await setup();
  const { koa, node } = await both(PREFIX + '/runs', 'GET', 'runs', { 'x-cfs-ticket': ticket });
  assert.equal(koa.status, 200);
  assert.deepEqual(koa, node);
  const body = JSON.parse(koa.body) as Record<string, unknown>;
  assert.deepEqual(body.items, []);
  assert.equal(body.total, 0);
});

test('output：空 id 的 400 错误体逐字节一致（含 checked 目录清单）', { timeout: 20_000 }, async () => {
  const { koa, node } = await both(PREFIX + '/output?id=', 'GET', 'output');
  assert.equal(koa.status, 400);
  assert.deepEqual(koa, node);
  assert.match(String((JSON.parse(koa.body) as Record<string, unknown>).error), /id 不合法/);
});

test('405：未声明方法的文案与旧实现逐字一致（36 条 path 全覆盖）', { timeout: 20_000 }, async () => {
  const { legacy, handlers, ticket } = await setup();
  // 旧实现的文案 = '只支持 ' + 该 path 已声明方法的 join(' / ')（顺序按 ROUTES 出现顺序）。
  const legacyAllowed = new Map<string, string[]>();
  for (const row of legacy.ROUTES as any[]) {
    const path = PREFIX + '/' + row[1];
    const list = legacyAllowed.get(path) ?? [];
    if (!list.includes(row[0])) list.push(row[0]);
    legacyAllowed.set(path, list);
  }
  // 免票后缀（与 index.js 的 PUBLIC_SUFFIXES 同源）：其余 path 不带票会先撞 401，
  // 405 排在鉴权之后是既定设计，所以这一轮必须带票才看得到方法表。
  const PUBLIC = new Set(['status', 'output', 'view', 'ticket']);
  assert.equal(handlers.length, 36);
  for (const handler of handlers) {
    const expected = '只支持 ' + (legacyAllowed.get(handler.path) ?? []).join(' / ');
    const missing = ['DELETE', 'PUT', 'PATCH'].find((method) => !handler.methods.includes(method));
    assert.ok(missing !== undefined);
    const suffix = handler.path.slice(PREFIX.length + 1);
    const headers = PUBLIC.has(suffix) ? undefined : { 'x-cfs-ticket': ticket };
    const res = await handler.fetch(new Request(BASE + handler.path, { method: missing, headers }));
    assert.equal(res.status, 405, handler.path + ' 未声明的方法应当 405');
    assert.equal((await res.json() as Record<string, unknown>).error, expected, handler.path + ' 的 405 文案');
  }
});

test('run：未知 id 的 404 错误收口两边一致（handler 直接抛，靠外层写 JSON）', { timeout: 20_000 }, async () => {
  const { ticket } = await setup();
  const { koa, node } = await both(PREFIX + '/run?id=missing-id', 'GET', 'run', { 'x-cfs-ticket': ticket });
  assert.equal(koa.status, 404);
  assert.deepEqual(koa, node);
  assert.deepEqual(JSON.parse(koa.body), { error: '找不到运行记录 missing-id' });
});
