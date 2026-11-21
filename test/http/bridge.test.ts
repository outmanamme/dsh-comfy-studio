import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../../src/server/http/app.ts';
import { toFetchHandler } from '../../src/server/http/adapters/fetch-bridge.ts';
import { readText, writeJson, urlOf, TICKET, type RouteRow } from './helpers.ts';

const PREFIX = '/api/comfy-studio';

/**
 * 桥的验收面：Fetch Request 进、Response 出，中间跑的是货真价实的 Koa app
 * 与 node 风格 handler（writeHead / write / end / for await req）。
 */
function bridgeRoutes(): RouteRow[] {
  return [
    ['GET', 'status', (req: any, res: any) => {
      writeJson(res, 200, { ok: true, url: String(req.url), method: String(req.method), host: String(req.headers['host'] ?? '') });
    }],
    ['POST', 'echo', async (req: any, res: any) => {
      const text = await readText(req);
      writeJson(res, 200, { got: text });
    }],
    ['GET', 'cookie', (req: any, res: any) => {
      res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
      writeJson(res, 200, { ok: true });
    }],
    ['GET', 'bin', (req: any, res: any) => {
      const bytes = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x80, 0x00]);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
      res.end(bytes);
    }],
    ['GET', 'boom', () => {
      throw new Error('boom');
    }],
    ['GET', 'slow', async (req: any, res: any) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      writeJson(res, 200, { ok: 'slow' });
    }],
  ];
}

function makeFetch(): (request: Request) => Promise<Response> {
  const app = createApp({
    routes: bridgeRoutes(),
    prefix: PREFIX,
    verifyTicket: (ticket?: string) => (ticket === TICKET ? { kind: 'ui' } : undefined),
  });
  return toFetchHandler(app);
}

function get(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('x-cfs-ticket')) headers.set('x-cfs-ticket', TICKET);
  return makeFetch()(new Request(urlOf(path), { ...init, headers }));
}

test('GET 公开路由经 Koa 返回 200 JSON', async () => {
  const res = await get(PREFIX + '/status');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.method, 'GET');
});

test('请求的 query 与 host 头原样交给 node handler', async () => {
  const res = await get(PREFIX + '/status?x=1&y=two');
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.url, '/api/comfy-studio/status?x=1&y=two');
  assert.equal(body.host, '127.0.0.1');
});

test('POST 请求体完整流进 handler（for await req）', async () => {
  const payload = JSON.stringify({ hello: '世界', n: 42 });
  const res = await makeFetch()(new Request(urlOf(PREFIX + '/echo'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cfs-ticket': TICKET },
    body: payload,
  }));
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.got, payload);
});

test('响应保留多个 set-cookie 头（不被合并成一行）', async () => {
  const res = await get(PREFIX + '/cookie');
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie();
  assert.deepEqual(cookies, ['a=1; Path=/', 'b=2; Path=/']);
});

test('空 body 的 GET 不会挂起（有超时闸门）', async () => {
  const res = await Promise.race([
    get(PREFIX + '/status'),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('桥挂起了：空 body GET 未收口')), 2000)),
  ]);
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Record<string, unknown>).ok, true);
});

test('未知路径返回 404', async () => {
  const res = await get(PREFIX + '/nope');
  assert.equal(res.status, 404);
});

test('未声明的方法返回 405，文案沿用「只支持 X」', async () => {
  const res = await get(PREFIX + '/status', { method: 'DELETE' });
  assert.equal(res.status, 405);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, '只支持 GET');
});

test('handler 抛错转成 500 JSON', async () => {
  const res = await get(PREFIX + '/boom');
  assert.equal(res.status, 500);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, 'boom');
});

test('二进制响应逐字节不损坏', async () => {
  const res = await get(PREFIX + '/bin');
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf], [0x00, 0x01, 0xff, 0xfe, 0x80, 0x00]);
});

test('异步 handler 在桥返回前结算完成', async () => {
  const res = await get(PREFIX + '/slow');
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Record<string, unknown>).ok, 'slow');
});
test('handler 不主动 end 时 abort 仍能收口（SSE 前置条件）', async () => {
  // 长连接（SSE / 拖进度）的 handler 永远不会 end：桥的正确行为是等客户端 abort 后收口，
  // 而不是把 abort 监听在中间件结算时就摘掉——那会让请求永久挂起。
  let closed = false;
  const app = createApp({
    routes: [['GET', 'stream', (req: any, res: any) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: hello\n\n');
      res.on('close', () => { closed = true; });
    }]],
    verifyTicket: () => ({ kind: 'ui' }),
  });
  const fetch = toFetchHandler(app);
  const controller = new AbortController();
  const work = fetch(new Request(urlOf(PREFIX + '/stream'), { signal: controller.signal }));
  setTimeout(() => controller.abort(), 30);
  const res = await Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE 场景下 abort 未收口：桥挂死')), 1500)),
  ]);
  assert.equal(res.status, 200);
  assert.equal(closed, true, 'abort 应当传导到 handler 的 res close');
});
