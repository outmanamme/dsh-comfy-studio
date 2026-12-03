import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createKoaFetchHandlers } from '../../src/server/entry.ts';
import type { RouteRow } from '../../src/server/http/types.ts';

const PREFIX = '/api/comfy-studio';

/** 同 path 双方法：GET 走 read，POST 走 write（Review Focus #3）。 */
const ROUTES: RouteRow[] = [
  ['GET', 'dual', async (_req: any, res: any) => { res.writeHead(200); res.end('{"ok":true}'); }],
  ['POST', 'dual', async (_req: any, res: any) => { res.writeHead(200); res.end('{"ok":true}'); }],
];

function makeHandlers(needs: string[], authMode: () => 'enforce' | 'warn' | 'off' = () => 'enforce') {
  return createKoaFetchHandlers({
    routes: ROUTES,
    authMode,
    // 只认 'good' 票；把收到的 need 记下来供断言。
    verifyTicket: (ticket: string | undefined, need?: 'read' | 'write') => {
      needs.push(String(need));
      return ticket === 'good' ? { kind: 'ui' } : undefined;
    },
  });
}

function find(handlers: ReturnType<typeof makeHandlers>, suffix: string) {
  const found = handlers.find((item) => item.path === PREFIX + '/' + suffix);
  assert.ok(found !== undefined, '没找到路由 ' + suffix);
  return found;
}

test('need 跟着请求方法走：GET → read，POST → write', async () => {
  const needs: string[] = [];
  const route = find(makeHandlers(needs), 'dual');
  const headers = { 'x-cfs-ticket': 'good' };

  await route.fetch(new Request('http://localhost' + route.path, { method: 'GET', headers }));
  await route.fetch(new Request('http://localhost' + route.path, { method: 'POST', headers }));

  assert.deepEqual(needs, ['read', 'write'], '同一条 path 的两种方法要取不同的 need');
});

test('已声明方法 + 无票 → 401（两种顺序下都成立，不作为排序证据）', async () => {
  const needs: string[] = [];
  const route = find(makeHandlers(needs), 'dual');
  const response = await route.fetch(new Request('http://localhost' + route.path, { method: 'GET' }));
  assert.equal(response.status, 401, '无票先撞 401');
});

test('B5：无票 + 未声明方法 → 401（顺序回退成 405 这条会红）', async () => {
  const needs: string[] = [];
  const route = find(makeHandlers(needs), 'dual');
  const response = await route.fetch(new Request('http://localhost' + route.path, { method: 'DELETE' }));
  assert.equal(response.status, 401, '无票时方法判定不得抢在鉴权前面');
});

test('authMode=warn：无票 + 未声明方法 → 405（告警放行后落到方法判定）', async () => {
  const needs: string[] = [];
  const route = find(makeHandlers(needs, () => 'warn'), 'dual');
  const response = await route.fetch(new Request('http://localhost' + route.path, { method: 'DELETE' }));
  assert.equal(response.status, 405, 'warn 模式放行后必须继续走到方法判定');
  assert.equal((await response.json() as { error: string }).error, '只支持 GET / POST');
});

test('有票 + 未声明方法 → 405，文案仍逐字列出已声明方法', async () => {
  const needs: string[] = [];
  const route = find(makeHandlers(needs), 'dual');
  const response = await route.fetch(new Request('http://localhost' + route.path, {
    method: 'DELETE', headers: { 'x-cfs-ticket': 'good' },
  }));
  assert.equal(response.status, 405);
  assert.equal((await response.json() as { error: string }).error, '只支持 GET / POST');
});
