/**
 * shared/api.ts 对 client.js 810-837 的行为契约。
 *
 * 这一条是 B0 的最大回归风险，而旧侧没有把 api / panelTicket 放进 __internals，
 * 所以没法「拿旧实现比对」——只能把 795-837 每一句的语义逐条钉死：
 *   - 票据优先宿主注入的 window.__CFS_TICKET__，其次 /ticket，缓存 6 小时；
 *   - 注入票带 exp 且已过期（或 60 秒内到期）时跳过它，改向 /ticket 换一张 ——
 *     面板整夜开着是常态，注入票是页面加载那一刻签的，12 小时 TTL 后必然死；
 *   - 401 表示票据 TTL（12h）过期：清缓存、重取、再试一次，且只重试一次；
 *     重试那一次跳过注入票（它就是刚被拒的那张），否则第二次必然再 401；
 *   - 错误响应的 error / report / hint / attempts 必须原样带到 Error 上（面板靠它显示排障信息）。
 * 缓存放错层（比如每次请求都重取）在这组断言下会立刻红：第二次请求的 fetch 次数会变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHostMock } from '../../scripts/client-parity.mjs';
import { TICKET_CACHE, panelTicket, api } from '../../src/client/shared/api.ts';

/** 按队列返回响应，并记录每次请求（url + init）。 */
function createFetchStub(responses) {
  const calls = [];
  const queue = responses.slice();
  const stub = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (next === undefined) throw new Error('fetch 被多调了一次：' + url);
    if (next instanceof Error) throw next;
    return {
      status: next.status,
      ok: next.ok !== undefined ? next.ok : next.status >= 200 && next.status < 300,
      text: async () => (next.text === undefined ? '' : next.text),
      // panelTicket 走 response.json()，api 走 response.text()：两个都要给，否则取票那步会被 catch 吞成空票
      json: async () => JSON.parse(next.text === undefined ? '' : next.text),
    };
  };
  return { stub, calls };
}

async function withEnv(windowMock, run) {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.window = windowMock;
  TICKET_CACHE.value = '';
  TICKET_CACHE.at = 0;
  try {
    return await run();
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
  }
}

test('panelTicket：宿主注入了 __CFS_TICKET__ 就直接用，不打 /ticket', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'injected-ticket';
  const fetchStub = createFetchStub([]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), 'injected-ticket');
  });
  assert.equal(fetchStub.calls.length, 0);
});

test('panelTicket：没有注入就向 /api/comfy-studio/ticket 取一张并缓存', async () => {
  const host = createHostMock({});
  const fetchStub = createFetchStub([{ status: 200, text: '{"ticket":"t-1"}' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), 't-1');
    assert.equal(fetchStub.calls[0].url, '/api/comfy-studio/ticket');
    assert.deepEqual(TICKET_CACHE, { value: 't-1', at: TICKET_CACHE.at });
    assert.ok(TICKET_CACHE.at > 0);
  });
});

test('panelTicket：6 小时内复用缓存（第二次不再 fetch）', async () => {
  const host = createHostMock({});
  const fetchStub = createFetchStub([{ status: 200, text: '{"ticket":"t-1"}' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), 't-1');
    assert.equal(await panelTicket(), 't-1');
  });
  assert.equal(fetchStub.calls.length, 1, '缓存命中的那次不该发请求');
});

test('panelTicket：超过 6 小时重取（缓存过期语义不能丢）', async () => {
  const host = createHostMock({});
  const fetchStub = createFetchStub([
    { status: 200, text: '{"ticket":"t-2"}' },
    { status: 200, text: '{"ticket":"t-3"}' },
  ]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), 't-2');
    TICKET_CACHE.at = Date.now() - 7 * 3600 * 1000;
    assert.equal(await panelTicket(), 't-3');
  });
  assert.equal(fetchStub.calls.length, 2);
});

test('panelTicket：fetch 抛错 / 响应没有 ticket 字符串时返回空票，不抛', async () => {
  const host = createHostMock({});
  const fetchStub = createFetchStub([new Error('offline'), { status: 200, text: '{"ticket":42}' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), '');
    assert.equal(await panelTicket(), '');
    assert.deepEqual(TICKET_CACHE, { value: '', at: 0 });
  });
});

test('api：GET 无 body 不带 content-type，带票时加 x-cfs-ticket', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'T';
  const fetchStub = createFetchStub([{ status: 200, text: '{"ok":true}' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.deepEqual(await api('GET', 'status'), { ok: true });
  });
  const [call] = fetchStub.calls;
  assert.equal(call.url, '/api/comfy-studio/status');
  assert.equal(call.init.method, 'GET');
  assert.deepEqual(call.init.headers, { 'x-cfs-ticket': 'T' });
  assert.equal('body' in call.init, false, '无 body 的请求不该带 body 字段');
});

test('api：带 body 时序列化并加 content-type', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'T';
  const fetchStub = createFetchStub([{ status: 200, text: '' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await api('POST', 'submit', { a: 1 }), undefined, '空响应体应返回 undefined');
  });
  const [call] = fetchStub.calls;
  assert.equal(call.init.headers['content-type'], 'application/json');
  assert.equal(call.init.body, '{"a":1}');
});

test('api：401 时换一张新票重试一次（注入票过期也救得回来）', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'stale';
  const fetchStub = createFetchStub([
    { status: 401, text: '{"error":"bad ticket"}' }, // 原始请求：stale 被拒
    { status: 200, text: '{"ticket":"fresh"}' },     // 重试之前先向 /ticket 换票
    { status: 200, text: '{"ok":1}' },                // 重试：带 fresh 成功
  ]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.deepEqual(await api('GET', 'status'), { ok: 1 });
  });
  assert.equal(fetchStub.calls.length, 3, '401 → 换票 → 重试，共三次请求');
  assert.equal(fetchStub.calls[1].url, '/api/comfy-studio/ticket');
  assert.equal(fetchStub.calls[2].init.headers['x-cfs-ticket'], 'fresh', '重试必须带新票，不能复用刚被拒的注入票');
});

test('panelTicket：注入票已过期就跳过它，向 /ticket 换一张', async () => {
  const host = createHostMock({});
  const expired = Buffer.from(JSON.stringify({ exp: Date.now() - 60_000 })).toString('base64url') + '.sig';
  host.window.__CFS_TICKET__ = expired;
  const fetchStub = createFetchStub([{ status: 200, text: '{"ticket":"t-new"}' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    assert.equal(await panelTicket(), 't-new');
  });
  assert.equal(fetchStub.calls.length, 1);
  assert.equal(fetchStub.calls[0].url, '/api/comfy-studio/ticket');
});

test('api：401 之后仍然 401 就抛错，不再无限重试', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'stale';
  const fetchStub = createFetchStub([
    { status: 401, text: '{"error":"bad ticket"}' },
    { status: 200, text: '{"ticket":"fresh"}' },
    { status: 401, text: '{"error":"still bad"}' },
  ]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    await assert.rejects(() => api('GET', 'status'), (error) => {
      assert.equal(error.message, 'still bad');
      return true;
    });
  });
  assert.equal(fetchStub.calls.length, 3, '换票之后只重试一次，仍失败就抛');
});

test('api：错误响应把 report / hint / attempts 原样带到 Error 上', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'T';
  const body = { error: '提交被拒', report: { node: 6 }, hint: '检查节点 6', attempts: ['a', 'b'] };
  const fetchStub = createFetchStub([{ status: 500, text: JSON.stringify(body) }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    await assert.rejects(() => api('POST', 'submit', {}), (error) => {
      assert.equal(error.message, '提交被拒');
      assert.deepEqual(error.report, { node: 6 });
      assert.equal(error.hint, '检查节点 6');
      assert.deepEqual(error.attempts, ['a', 'b']);
      return true;
    });
  });
});

test('api：非 JSON 的错误体回落成 HTTP <status>，且不因为解析失败再抛一次', async () => {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'T';
  const fetchStub = createFetchStub([{ status: 502, text: '<html>bad gateway</html>' }]);
  await withEnv(host.window, async () => {
    globalThis.fetch = fetchStub.stub;
    await assert.rejects(() => api('GET', 'status'), (error) => {
      assert.equal(error.message, 'HTTP 502');
      return true;
    });
  });
});
