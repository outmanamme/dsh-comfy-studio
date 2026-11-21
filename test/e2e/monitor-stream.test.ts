/**
 * M5-SSE：GET /monitor/stream 的端到端行为（真 HTTP + 真 Koa + 假 ComfyUI）。
 *
 * 判据是**时序**，不是字段：
 *   1. 首帧必须在第一个轮询周期（MONITOR_STREAM_POLL_MS，默认 3000ms）之前到，
 *      否则客户端 onopen 之后要空等三秒才见到第一行；
 *   2. 之后每 MONITOR_STREAM_POLL_MS 一帧，帧体与 GET /monitor 的响应体同形；
 *   3. 心跳按 MONITOR_STREAM_HEARTBEAT_MS 插入（`: ping` 注释帧），防中间层超时断链；
 *   4. 客户端 abort 后服务端定时器必须立刻停 —— 用 monitorStreamStats() 的可观测计数验，
 *      而不是等「下一个不该来的帧」自己消失；
 *   5. 405 / 401 / 403（跨站）与其它路由逐条一致：受保护、只认 GET、拒跨站。
 *
 * 两条出口都测：Koa 出口（entry.ts 的 streamingPaths -> toStreamingFetchHandler）是本任务
 * 新接的线；dispatch 出口（index.js 的 toStreamingFetchRoute）是**默认配置**（未设
 * CFS_USE_KOA）下真正跑的那条 —— 漏了它等于交付一条只在不默认的开关下可用的路由。
 *
 * DSH_HOME / COMFY_STUDIO_BASE 必须在 import index.js **之前**设置（STATE_DIR 是模块加载时算的）。
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startFakeComfy, type FakeComfy } from './helpers/fake-comfy.ts';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-sse-'));
const PREFIX = '/api/comfy-studio';
const PATH = PREFIX + '/monitor/stream';

let comfy: FakeComfy;
let koaHttp: Server;
let dispatchHttp: Server;
let koaBase = '';
let dispatchBase = '';
let legacy: any;
let ticket = '';

interface FetchRoute {
  path: string;
  fetch: (request: Request) => Promise<Response>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** node IncomingMessage -> Fetch Request（保留 method / headers / url 与 abort 信号）。 */
function toWebRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(', '));
  }
  return new Request(url, { method: req.method ?? 'GET', headers, signal });
}

/**
 * 真 HTTP 服务：把每个请求还原成 Fetch Request 交给路由，再把 Response 的流原样写回 socket。
 * 断言依赖「逐块到达」，所以这里不能用 await response.text() 之类的一次性读法。
 */
function serve(routes: readonly FetchRoute[]): Server {
  return createServer((req, res) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const request = toWebRequest(req, controller.signal);
    const pathname = new URL(request.url).pathname;
    const route = routes.find((item) => item.path === pathname);
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    void (async () => {
      try {
        const response = await route.fetch(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        // 立刻把头推出去：node 默认会攒到首次 write，而 SSE 的第一块可能几百毫秒后才来。
        // 不 flush 的话「连接已建立」这件事客户端根本观察不到（fetch 也要等首块才 resolve）。
        res.flushHeaders?.();
        if (response.body === null) {
          res.end();
          return;
        }
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => res.once('drain', () => resolve()));
          }
        }
        res.end();
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end(String(error));
          return;
        }
        if (!res.writableEnded) res.end();
      }
    })();
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return 'http://127.0.0.1:' + port;
}

interface Sse {
  status: number;
  headers: Headers;
  readonly buffer: string;
  /** 读到 check(buffer) 为真为止；超时/流提前结束都抛，便于定位是「没发」还是「发错」。 */
  waitFor(check: (buffer: string) => boolean, timeoutMs?: number): Promise<string>;
  frames(): Array<Record<string, any>>;
  close(): void;
}

/** 只认完整的帧：`event: monitor\ndata: <json>\n\n`。半帧留给下一块再解析。 */
function parseFrames(buffer: string): Array<Record<string, any>> {
  const frames: Array<Record<string, any>> = [];
  for (const match of buffer.matchAll(/event: monitor\ndata: (.*)\n\n/g)) {
    try { frames.push(JSON.parse(match[1])); } catch { /* 半帧 */ }
  }
  return frames;
}

async function openSse(base: string, init: { ticket?: string; headers?: Record<string, string> } = {}): Promise<Sse> {
  const controller = new AbortController();
  const headers = new Headers({ host: '127.0.0.1' });
  if (init.ticket !== undefined) headers.set('x-cfs-ticket', init.ticket);
  for (const [key, value] of Object.entries(init.headers ?? {})) headers.set(key, value);
  const response = await fetch(base + PATH, { headers, signal: controller.signal });
  const reader = response.body === null ? null : response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const pull = async (): Promise<void> => {
    if (reader === null) throw new Error('响应没有 body（status=' + response.status + '）');
    const { done, value } = await reader.read();
    if (done) throw new Error('流提前结束；已收到 ' + JSON.stringify(buffer.slice(-300)));
    buffer += decoder.decode(value, { stream: true });
  };

  return {
    status: response.status,
    headers: response.headers,
    get buffer() { return buffer; },
    async waitFor(check, timeoutMs = 6000) {
      const deadline = Date.now() + timeoutMs;
      while (!check(buffer)) {
        if (Date.now() > deadline) throw new Error('等待超时；已收到 ' + JSON.stringify(buffer.slice(-300)));
        await pull();
      }
      return buffer;
    },
    frames: () => parseFrames(buffer),
    close: () => {
      try { controller.abort(); } catch { /* 已关闭 */ }
      void reader?.cancel().catch(() => undefined);
    },
  };
}

/** 短时序：poll 80ms / heartbeat 160ms —— 一帧 80ms，两个周期后就能看到心跳。 */
function useShortTiming(): void {
  process.env.CFS_MONITOR_STREAM_POLL_MS = '80';
  process.env.CFS_MONITOR_STREAM_HEARTBEAT_MS = '160';
}

function useDefaultTiming(): void {
  delete process.env.CFS_MONITOR_STREAM_POLL_MS;
  delete process.env.CFS_MONITOR_STREAM_HEARTBEAT_MS;
}

/** 上一条连接必须真的收干净（active 归零）再开下一条，否则计数断言会互相串。 */
async function waitIdle(timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const stats = legacy.monitorStreamStats();
    if (stats.active === 0) return;
    if (Date.now() > deadline) throw new Error('还有 ' + stats.active + ' 条活连接没关');
    await sleep(50);
  }
}

before(async () => {
  comfy = await startFakeComfy();
  process.env.DSH_HOME = sandbox;
  process.env.COMFY_STUDIO_BASE = comfy.base;
  const stateDir = join(sandbox, 'comfy-studio');
  mkdirSync(stateDir, { recursive: true });
  for (const sub of ['runs', 'workflows', 'recipes', 'outputs/images', 'outputs/videos', 'outputs/.meta']) {
    mkdirSync(join(stateDir, sub), { recursive: true });
  }
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
    studioDir: join(sandbox, 'fake-studio'),
    python: 'python',
    baseUrl: comfy.base,
    authMode: 'enforce',
  }), 'utf8');

  legacy = await import('../../index.js');
  const { createKoaFetchHandlers } = await import('../../src/server/entry.ts');

  koaHttp = serve(createKoaFetchHandlers({
    routes: legacy.ROUTES,
    verifyTicket: (value?: string) => legacy.verifyTicket(value, 'write'),
    prefix: PREFIX,
    authMode: () => 'enforce',
    streamingPaths: legacy.STREAMING_SUFFIXES,
  }) as FetchRoute[]);
  koaBase = await listen(koaHttp);

  // 默认配置（未设 CFS_USE_KOA）跑的是 dispatch 出口：同一条 handler 走 toStreamingFetchRoute。
  const row = (legacy.ROUTES as any[][]).find((item) => item[0] === 'GET' && item[1] === 'monitor/stream');
  assert.ok(row !== undefined, 'index.js 的 ROUTES 必须有 GET monitor/stream');
  dispatchHttp = serve([{ path: PATH, fetch: legacy.toStreamingFetchRoute(row[2], 'GET') }]);
  dispatchBase = await listen(dispatchHttp);

  const response = await fetch(koaBase + PREFIX + '/ticket', { headers: { host: '127.0.0.1' } });
  const body = await response.json() as { ticket?: unknown };
  ticket = String(body.ticket ?? '');
  assert.ok(ticket.length > 20, '取票据失败');
});

after(async () => {
  // before 中途失败时这两个 server 可能还没建起来：收尾不能因此再抛一次，
  // 否则真正的红灯（缺路由）会被一个 TypeError 盖住。
  for (const server of [koaHttp, dispatchHttp]) {
    if (server !== undefined && server !== null) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  if (comfy !== undefined && comfy !== null) await comfy.close();
  try {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  } catch {
    // 忽略：残留目录不影响任何断言
  }
});

test('首帧立刻到：不等第一个轮询周期（默认 3000ms）', async () => {
  useDefaultTiming();
  await waitIdle();
  // 计时必须从「发起连接」开始：fetch 要等到首个 body 块才 resolve，
  // 拿它返回的时刻当起点，等于把首帧延迟整段抹掉（这条用例就永远绿）。
  const started = Date.now();
  const sse = await openSse(koaBase, { ticket });
  try {
    await sse.waitFor((buffer) => parseFrames(buffer).length >= 1, 5000);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1500, '首帧必须在第一个轮询周期之前到，实际 ' + elapsed + 'ms（等周期后才发会落在 3000ms 附近）');
    assert.match(sse.buffer, /event: monitor\ndata: /, '帧的格式必须是 event + data 两行');
  } finally {
    sse.close();
  }
});

test('帧体与 GET /monitor 同形：status/summary/compact + 快照字段', async () => {
  useShortTiming();
  await waitIdle();
  const sse = await openSse(koaBase, { ticket });
  try {
    await sse.waitFor((buffer) => parseFrames(buffer).length >= 1);
    const first = sse.frames()[0];
    const response = await fetch(koaBase + PREFIX + '/monitor', {
      headers: { host: '127.0.0.1', 'x-cfs-ticket': ticket },
    });
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, any>;
    assert.deepEqual(Object.keys(first).sort(), Object.keys(body).sort(), '流式帧必须与 GET monitor 的响应体同形');
    for (const key of ['status', 'summary', 'compact']) {
      assert.equal(typeof first[key], 'string', key + ' 必须是字符串');
    }
    assert.ok(first.summary.length > 0, 'summary 不该是空串');
  } finally {
    sse.close();
  }
});

test('至少第二帧：帧按 MONITOR_STREAM_POLL_MS 继续推进', async () => {
  useShortTiming();
  await waitIdle();
  const sse = await openSse(koaBase, { ticket });
  try {
    await sse.waitFor((buffer) => parseFrames(buffer).length >= 2, 4000);
    const frames = sse.frames();
    assert.ok(frames.length >= 2, '应当至少收到两帧，实际 ' + frames.length);
    assert.equal(typeof frames[1].summary, 'string', '第二帧也必须是完整 JSON');
  } finally {
    sse.close();
  }
});

test('心跳：读到 : ping 注释帧（防中间层超时断链）', async () => {
  useShortTiming();
  await waitIdle();
  const sse = await openSse(koaBase, { ticket });
  try {
    await sse.waitFor((buffer) => buffer.includes(': ping\n\n'), 4000);
    assert.ok(sse.buffer.includes(': ping\n\n'), '心跳必须是独立的注释帧');
  } finally {
    sse.close();
  }
});

test('客户端 abort 后服务端立刻停：活连接归零、帧计数不再增长', async () => {
  useShortTiming();
  await waitIdle();
  const sse = await openSse(koaBase, { ticket });
  try {
    await sse.waitFor((buffer) => parseFrames(buffer).length >= 2, 4000);
    assert.equal(legacy.monitorStreamStats().active, 1, '连上之后应当恰好一条活连接');
  } finally {
    sse.close();
  }
  // abort -> res.destroy -> 'close' 是异步传导的：先给一个周期让在飞的那帧结算。
  await sleep(400);
  const settled = legacy.monitorStreamStats();
  assert.equal(settled.active, 0, '客户端断开后活连接必须归零');
  await sleep(480); // 6 个 80ms 周期
  const later = legacy.monitorStreamStats();
  assert.equal(later.active, 0, '断开后不该再有活连接');
  assert.equal(later.frames, settled.frames, '断开后不该再发帧（定时器必须 clearInterval）');
});

test('未声明的方法 → 405，文案与其它路由一致', async () => {
  useShortTiming();
  const response = await fetch(koaBase + PATH, {
    method: 'POST',
    headers: { host: '127.0.0.1', 'x-cfs-ticket': ticket, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(response.status, 405);
  assert.equal((await response.json() as Record<string, unknown>).error, '只支持 GET');
});

test('无票 → 401，且不是一条长连接（响应是 JSON）', async () => {
  useShortTiming();
  const response = await fetch(koaBase + PATH, { headers: { host: '127.0.0.1' } });
  assert.equal(response.status, 401);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const body = await response.json() as Record<string, unknown>;
  assert.match(String(body.error), /缺少有效票据/);
});

test('跨站请求 → 403（与其它写/流路由一致）', async () => {
  useShortTiming();
  const response = await fetch(koaBase + PATH, {
    headers: { host: '127.0.0.1', 'x-cfs-ticket': ticket, 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(response.status, 403);
});

test('dispatch 出口（默认配置）同样是真流式：首帧到、断开即停', async () => {
  useShortTiming();
  await waitIdle();
  const started = Date.now();
  const sse = await openSse(dispatchBase, { ticket });
  try {
    await sse.waitFor((buffer) => parseFrames(buffer).length >= 1, 5000);
    assert.ok(Date.now() - started < 1000, 'dispatch 出口的首帧也不该等一个轮询周期');
  } finally {
    sse.close();
  }
  await sleep(400);
  const settled = legacy.monitorStreamStats();
  assert.equal(settled.active, 0, 'dispatch 出口断开后活连接必须归零');
  await sleep(480);
  assert.equal(legacy.monitorStreamStats().frames, settled.frames, 'dispatch 出口断开后不该再发帧');
});
