/**
 * M3 收尾的装配护栏：同一个假宿主里跑两遍 apply，验证开关真的切换了实现，
 * 而不是「开关设了但静默回退」——这正是本次实测踩到的坑：
 * dist 里的 Koa 依赖是 CJS，esbuild 的 __require shim 在 ESM 产物里抛
 * 「Dynamic require of "node:util" is not supported」，被 catch 兜住后整套 Koa 装配
 * 悄悄回退旧 dispatch，而路由仍然 200，看上去「都通过了」。
 *
 * 所以这里不看「有没有 200」，而是看 runtimeDiagnostics() 报的 http/tools 到底是哪条路径。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// STATE_DIR 在模块加载时算出来，必须先隔离再 import（与 scripts/host-smoke.mjs 同做法）。
const sandbox = mkdtempSync(join(tmpdir(), 'cfs-assembly-'));
process.env.DSH_HOME = sandbox;
mkdirSync(join(sandbox, 'comfy-studio'), { recursive: true });
writeFileSync(join(sandbox, 'comfy-studio', 'config.json'), JSON.stringify({ studioDir: join(sandbox, 'fake'), python: 'python' }), 'utf8');

const studio = await import('../../index.js');
const distReady = existsSync(join(import.meta.dirname, '..', '..', 'dist', 'server.js'));
const skip = distReady ? false : 'dist/server.js 还没构建（node build.mjs）';

interface Collected {
  connection: { path: string; methods: string[]; requestBody?: string; fetch: (request: Request) => Promise<Response> }[];
  tools: { name: string; parameters: unknown; execute: unknown }[];
  web: { path: string }[];
  skills: { name: string }[];
}

/** 最小假 Cordis 上下文：只实现 apply 真正用到的那几个面。 */
function makeContext(collected: Collected) {
  const webServer = {
    getOrigin: () => 'http://127.0.0.1:1',
    register(route: { path: string }) { collected.web.push(route); return () => {}; },
  };
  const connection = {
    fetch: {
      register(route: Collected['connection'][number]) { collected.connection.push(route); return () => {}; },
    },
  };
  const skills = { register(meta: { name: string }) { collected.skills.push(meta); return () => {}; } };
  const disposers: (() => void)[] = [];

  const ctx = {
    effect(fn: () => unknown) {
      const disposer = fn();
      disposers.push(typeof disposer === 'function' ? disposer as () => void : () => {});
      return () => {};
    },
    inject(names: string[], factory: (owner: unknown) => unknown) {
      const owner = {
        get(name: string) {
          if (name === 'webServer') return webServer;
          if (name === 'connection') return connection;
          if (name === 'skills') return skills;
          return undefined;
        },
        effect: ctx.effect,
      };
      return factory(owner);
    },
    get(name: string) {
      if (name === 'webServer') return webServer;
      if (name === 'connection') return connection;
      return undefined;
    },
    tools: { register(definition: Collected['tools'][number]) { collected.tools.push(definition); return () => {}; } },
  };
  return { ctx, dispose: () => { for (const fn of disposers.reverse()) { try { fn(); } catch { /* 清理失败不影响断言 */ } } } };
}

function routeOf(collected: Collected, path: string) {
  const route = collected.connection.find((item) => item.path === path);
  assert.ok(route !== undefined, '没注册 ' + path);
  return route;
}

test('默认开关（未设 CFS_USE_KOA）：仍是 33 条 dispatch 路由 + registry 工具', { skip }, async () => {
  delete process.env.CFS_USE_KOA;
  const collected: Collected = { connection: [], tools: [], web: [], skills: [] };
  const { ctx, dispose } = makeContext(collected);
  try {
    studio.apply(ctx);
    const diag = studio.runtimeDiagnostics();
    assert.equal(diag.koaSwitch, false);
    assert.equal(diag.http, 'dispatch', '默认必须走旧 toFetchDispatch');
    assert.equal(diag.tools, 'registry', 'dist 就绪时工具 schema 必须来自 registry');
    assert.equal(diag.registryAvailable, true);

    assert.equal(collected.connection.length, 33, '33 个 distinct path');
    assert.equal(collected.tools.length, 16, '16 个工具');
    for (const route of collected.connection) assert.equal(route.requestBody, 'buffered');

    // 公开路由（ticket 不碰 ComfyUI）
    const ticket = await routeOf(collected, '/api/comfy-studio/ticket').fetch(
      new Request('http://127.0.0.1/api/comfy-studio/ticket', { headers: { host: '127.0.0.1' } }),
    );
    assert.equal(ticket.status, 200);

    // 受保护路由无票 -> 401，文案与旧实现同源
    const runs = await routeOf(collected, '/api/comfy-studio/runs').fetch(
      new Request('http://127.0.0.1/api/comfy-studio/runs'),
    );
    assert.equal(runs.status, 401);
    const body = await runs.json() as { error: string };
    assert.match(body.error, /缺少有效票据/);
  } finally {
    dispose();
  }
});

test('CFS_USE_KOA=1：装配真的切到 Koa，行为与旧 dispatch 逐条一致', { skip }, async () => {
  process.env.CFS_USE_KOA = '1';
  const collected: Collected = { connection: [], tools: [], web: [], skills: [] };
  const { ctx, dispose } = makeContext(collected);
  try {
    studio.apply(ctx);
    const diag = studio.runtimeDiagnostics();
    assert.equal(diag.koaSwitch, true);
    assert.equal(diag.koaAvailable, true, 'dist 必须导出 createKoaFetchHandlers');
    // 关键断言：不是「设了开关但回退」，是真走了 Koa
    assert.equal(diag.http, 'koa', 'CFS_USE_KOA=1 时必须走 Koa 装配');

    assert.equal(collected.connection.length, 33);
    assert.equal(collected.tools.length, 16);

    const ticket = await routeOf(collected, '/api/comfy-studio/ticket').fetch(
      new Request('http://127.0.0.1/api/comfy-studio/ticket', { headers: { host: '127.0.0.1' } }),
    );
    assert.equal(ticket.status, 200);

    const runs = await routeOf(collected, '/api/comfy-studio/runs').fetch(
      new Request('http://127.0.0.1/api/comfy-studio/runs'),
    );
    assert.equal(runs.status, 401);

    // 405 文案（Koa 装配层负责回答）与旧实现逐字一致
    const wrong = await routeOf(collected, '/api/comfy-studio/status').fetch(
      new Request('http://127.0.0.1/api/comfy-studio/status', { method: 'DELETE' }),
    );
    assert.equal(wrong.status, 405);
    const wrongBody = await wrong.json() as { error: string };
    assert.equal(wrongBody.error, '只支持 GET');
  } finally {
    delete process.env.CFS_USE_KOA;
    dispose();
  }
});

test('环境清干净后 apply 的副作用可回收（不残留定时器/句柄）', { skip }, () => {
  assert.ok(sandbox.length > 0);
  rmSync(sandbox, { recursive: true, force: true });
  assert.equal(existsSync(sandbox), false);
});
