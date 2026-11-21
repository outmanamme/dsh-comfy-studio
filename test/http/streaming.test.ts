/**
 * 流式出口（M5-A）的行为测试。
 *
 * 这一层的判据不是「内容对」，而是**时序对**：
 *   1. 流式 Response 必须在 handler 调用 end() 之前就返回（否则 SSE 永远发不出第一帧）；
 *   2. 每次 write 要立刻变成客户端可读的一块（边写边发）；
 *   3. 客户端断开要能传导到 handler（不让它在后台空转）；
 *   4. 缓冲路径（toFetchHandler）行为不变 —— 既有 20 例测试仍然守着它。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import Koa from 'koa';
import Router from '@koa/router';

import { toFetchHandler, toStreamingFetchHandler } from '../../src/server/http/adapters/fetch-bridge.ts';

type Handler = (req: any, res: any) => unknown;

/** 把一条 node handler 装进 Koa（与 createApp 的注册方式一致：path + 全方法 + node 形态）。 */
function appWith(path: string, handler: Handler): Koa {
  const app = new Koa();
  const router = new Router() as any;
  router.register(path, ['GET'], async (ctx: any) => {
    ctx.respond = false;
    await handler(ctx.req, ctx.res);
  });
  app.use(router.routes());
  return app;
}

const URL_BASE = 'http://127.0.0.1';

test('流式：Response 在 handler end 之前返回，且每块 write 立即可读', async () => {
  let ended = false;
  const app = appWith('/sse', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('data: 1\n\n');
    setTimeout(() => {
      res.write('data: 2\n\n');
      ended = true;
      res.end();
    }, 30);
  });

  const handler = toStreamingFetchHandler(app);
  const response = await handler(new Request(URL_BASE + '/sse'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.ok(response.body !== null, '流式响应必须有 body');
  // 关键断言：handler 还没 end，Response 就已经交到调用方手里
  assert.equal(ended, false, '流式 Response 不能等 handler end() 才返回');

  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), 'data: 1\n\n', '第一块必须立刻可读');

  const second = await reader.read();
  assert.equal(new TextDecoder().decode(second.value), 'data: 2\n\n');

  const done = await reader.read();
  assert.equal(done.done, true, 'handler end() 之后流必须关闭');
  assert.equal(ended, true);
});

test('流式：客户端取消会传导到 handler（res 被 abort，不后台空转）', async () => {
  let aborted = false;
  const app = appWith('/abort', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: hi\n\n');
    res.on('close', () => { aborted = true; });
  });

  const handler = toStreamingFetchHandler(app);
  const response = await handler(new Request(URL_BASE + '/abort'));
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  await reader.read();
  await reader.cancel('client gone');
  // 取消是异步传导的，给一个 tick
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(aborted, true, 'cancel 之后 handler 必须收到 close/abort');
});

test('流式：没有 body 的响应返回 null body（204 语义不变）', async () => {
  const app = appWith('/empty', (req, res) => {
    res.writeHead(204);
    res.end();
  });
  const response = await toStreamingFetchHandler(app)(new Request(URL_BASE + '/empty'));
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});

test('流式：handler 既不写头也不写体时超时收口成 504（不挂死）', async () => {
  const app = appWith('/hang', () => { /* 什么都不做 */ });
  const started = Date.now();
  const response = await toStreamingFetchHandler(app, { headTimeoutMs: 60 })(new Request(URL_BASE + '/hang'));
  const elapsed = Date.now() - started;
  assert.equal(response.status, 504);
  assert.ok(elapsed >= 50 && elapsed < 3000, '应在超时窗口附近收口，实际 ' + elapsed + 'ms');
});

test('缓冲路径不受影响：toFetchHandler 仍在 handler 结束后一次性交出完整 body', async () => {
  let settledInHandler = false;
  const app = appWith('/buffered', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('he');
    res.write('llo');
    res.end();
    settledInHandler = true;
  });
  const response = await toFetchHandler(app)(new Request(URL_BASE + '/buffered'));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'hello');
  assert.equal(settledInHandler, true);
});
