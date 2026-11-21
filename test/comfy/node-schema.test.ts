/**
 * node_schema 表 DAO + NodeSchemaCache 的 SQLite 适配层契约（M5-B）。
 *
 * 为什么必须真库：STRICT 的 INTEGER 硬约束、payload 作为 JSON 文本往返、
 * 「没有记录」与「记录损坏」的区分，只有真过一遍 SQLite 才能证。
 * 一律用临时目录的新库，绝不写 ~/.dsh/comfy-studio/studio.db。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import {
  getNodeSchema,
  putNodeSchema,
  deleteNodeSchema,
  countNodeSchemas,
} from '../../src/server/db/dao/node-schema.ts';
import { NodeSchemaCache, createDbSchemaStorage } from '../../src/server/comfy/schema-cache.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');
const URL_A = 'http://127.0.0.1:8188';
const URL_B = 'http://127.0.0.1:8189';

/** 断言失败也要关句柄，否则 Windows 上临时目录删不掉，真错误会被 EPERM 掩盖。 */
function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function withDb<T>(fn: (handle: DbHandle) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'cfs-nodeschema-'));
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
    cleanup(root);
  }
}

/** async 用例：句柄必须等 await 完成后再关，否则临时库会被提前释放。 */
async function withDbAsync<T>(fn: (handle: DbHandle) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'cfs-nodeschema-'));
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return await fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
    cleanup(root);
  }
}

/** 最小 /object_info：只要 cache 能压出一张节点表就够，不必是完整 MB 级 payload。 */
const RAW_OBJECT_INFO = {
  KSampler: {
    category: 'sampling',
    input: { required: { seed: ['INT', { default: 7 }] } },
    output: ['LATENT'],
  },
};

function counterOf(): { fetch: (baseUrl: string) => Promise<unknown>; calls: number } {
  const state = {
    calls: 0,
    fetch: async (): Promise<unknown> => {
      state.calls += 1;
      return RAW_OBJECT_INFO;
    },
  };
  return state;
}

test('无记录：getNodeSchema 返回 missing，不是空对象', () => {
  withDb((handle) => {
    assert.deepEqual(getNodeSchema(handle.db, URL_A), { kind: 'missing' });
    assert.equal(countNodeSchemas(handle.db), 0);
  });
});

test('写入后读回：payload 按 JSON 文本原样落库，读回时解析成值', () => {
  withDb((handle) => {
    const text = '{"version":1,"nodes":{"KSampler":{}}}';
    putNodeSchema(handle.db, URL_A, text, 1_700_000_000_000);

    const stored = handle.db.prepare('SELECT payload FROM node_schema WHERE base_url = ?')
      .get(URL_A) as Record<string, unknown>;
    assert.equal(stored.payload, text, '库里必须是调用方给的 JSON 文本，不得二次包装');

    const found = getNodeSchema(handle.db, URL_A);
    assert.equal(found.kind, 'ok');
    assert.equal(found.kind === 'ok' ? found.fetchedMs : -1, 1_700_000_000_000);
    assert.equal(found.kind === 'ok' ? found.text : '', text);
    assert.deepEqual(found.kind === 'ok' ? found.value : null, { version: 1, nodes: { KSampler: {} } });
    assert.equal(countNodeSchemas(handle.db), 1);
  });
});

test('覆盖写：同 baseUrl 只留一行，读到的是新值', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"v":1}', 1_000);
    putNodeSchema(handle.db, URL_A, '{"v":2}', 2_000);

    assert.equal(countNodeSchemas(handle.db), 1, '主键冲突必须走 UPSERT，不能留两行');
    const found = getNodeSchema(handle.db, URL_A);
    assert.equal(found.kind === 'ok' ? found.fetchedMs : -1, 2_000);
    assert.deepEqual(found.kind === 'ok' ? found.value : null, { v: 2 });
  });
});

test('deleteNodeSchema：删掉后回到 missing', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"v":1}', 1_000);
    assert.equal(deleteNodeSchema(handle.db, URL_A), true);
    assert.equal(deleteNodeSchema(handle.db, URL_A), false, '删不存在的行必须报告 false');
    assert.deepEqual(getNodeSchema(handle.db, URL_A), { kind: 'missing' });
    assert.equal(countNodeSchemas(handle.db), 0);
  });
});

test('payload 损坏：corrupt 与 missing 必须可区分，不得静默当空', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"nodes":{}}', 1_000);
    handle.db.prepare('UPDATE node_schema SET payload = ? WHERE base_url = ?').run('{oops', URL_A);

    const found = getNodeSchema(handle.db, URL_A);
    assert.equal(found.kind, 'corrupt');
    assert.notEqual(found.kind, getNodeSchema(handle.db, URL_B).kind, '损坏不能与没有记录混为一谈');
    if (found.kind !== 'corrupt') return;
    assert.equal(found.text, '{oops');
    assert.equal(found.fetchedMs, 1_000);
    assert.ok(found.error.length > 0, '必须带上解析错误原文');
    assert.equal(countNodeSchemas(handle.db), 1, '坏记录仍然占一行');
  });
});

test('STRICT 类型：fetchedMs 浮点四舍五入成整数毫秒，REAL 直插被拒', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"n":1}', 1234.6);
    const row = handle.db.prepare('SELECT fetched_ms FROM node_schema WHERE base_url = ?')
      .get(URL_A) as Record<string, unknown>;
    assert.equal(row.fetched_ms, 1235);
    assert.ok(Number.isInteger(row.fetched_ms), 'INTEGER 列里不能是 REAL');
    const found = getNodeSchema(handle.db, URL_A);
    assert.equal(found.kind, 'ok');
    if (found.kind !== 'ok') return;
    assert.equal(found.fetchedMs, 1235);

    // 反过来证表确实是 STRICT + INTEGER：绕过 DAO 直接塞 REAL 必须报错。
    assert.throws(
      () => handle.db.prepare('INSERT INTO node_schema (base_url, fetched_ms, payload) VALUES (?,?,?)')
        .run('http://strict/check', 5.5, '{}'),
      /REAL|INTEGER|datatype|constraint/i,
    );
    assert.equal(countNodeSchemas(handle.db), 1);
  });
});

test('非有限或非数字的 fetchedMs 被拒，不落半行数据', () => {
  withDb((handle) => {
    assert.throws(() => putNodeSchema(handle.db, URL_A, '{}', Number.NaN), TypeError);
    assert.throws(() => putNodeSchema(handle.db, URL_A, '{}', Number.POSITIVE_INFINITY), TypeError);
    assert.throws(() => putNodeSchema(handle.db, URL_A, '{}', '1000' as unknown as number), TypeError);
    assert.equal(countNodeSchemas(handle.db), 0);
  });
});

test('空 baseUrl / 非字符串 payload 被拒', () => {
  withDb((handle) => {
    assert.throws(() => putNodeSchema(handle.db, '   ', '{}', 1_000), Error);
    assert.throws(() => putNodeSchema(handle.db, URL_A, 42 as unknown as string, 1_000), TypeError);
    assert.throws(() => getNodeSchema(handle.db, ''), Error);
    assert.equal(countNodeSchemas(handle.db), 0);
  });
});

test('多 baseUrl 隔离：各存各的，删一个不影响另一个', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"host":"a"}', 1_000);
    putNodeSchema(handle.db, URL_B, '{"host":"b"}', 2_000);

    assert.equal(countNodeSchemas(handle.db), 2);
    const left = getNodeSchema(handle.db, URL_A);
    const right = getNodeSchema(handle.db, URL_B);
    assert.equal(left.kind, 'ok');
    assert.equal(right.kind, 'ok');
    if (left.kind !== 'ok' || right.kind !== 'ok') return;
    assert.deepEqual(left.value, { host: 'a' });
    assert.deepEqual(right.value, { host: 'b' });

    deleteNodeSchema(handle.db, URL_A);
    assert.deepEqual(getNodeSchema(handle.db, URL_A), { kind: 'missing' });
    assert.equal(getNodeSchema(handle.db, URL_B).kind, 'ok');
    assert.equal(countNodeSchemas(handle.db), 1);
  });
});

test('baseUrl 尾斜杠与 cache 的归一化一致：不会存出两个 key', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A + '/', '{"v":1}', 1_000);
    assert.equal(countNodeSchemas(handle.db), 1);
    const found = getNodeSchema(handle.db, URL_A);
    assert.equal(found.kind, 'ok');
  });
});

test('NodeSchemaCache + SQLite：冷启动吃库记录，TTL 到点重取并刷新', async () => {
  await withDbAsync(async (handle) => {
    const storage = createDbSchemaStorage(handle.db);
    let clock = 1_000;

    const warm = counterOf();
    await new NodeSchemaCache({ ttlMs: 500, storage, now: () => clock }).get(URL_A, warm.fetch);
    assert.equal(warm.calls, 1);
    assert.equal(countNodeSchemas(handle.db), 1);

    // 新实例 = 冷启动：只从 SQLite 拿，未到 TTL 不得重取。
    clock = 1_499;
    const cold = counterOf();
    const nodes = await new NodeSchemaCache({ ttlMs: 500, storage, now: () => clock }).get(URL_A, cold.fetch);
    assert.equal(cold.calls, 0, '冷启动应直接吃 SQLite 记录');
    assert.equal(nodes.KSampler.input.required.seed.default, 7);

    // 到点（1499 -> 1501 越过 500ms）：必须重取，并把新 fetched_ms 写回库。
    clock = 1_501;
    const stale = counterOf();
    await new NodeSchemaCache({ ttlMs: 500, storage, now: () => clock }).get(URL_A, stale.fetch);
    assert.equal(stale.calls, 1, '过了 TTL 必须重取');
    const row = handle.db.prepare('SELECT fetched_ms FROM node_schema WHERE base_url = ?')
      .get(URL_A) as Record<string, unknown>;
    assert.equal(row.fetched_ms, 1_501, '重取后库里的时间戳必须刷新');
    assert.equal(countNodeSchemas(handle.db), 1);
  });
});

test('invalidate 清库：set(baseUrl, "") 等价于删记录', async () => {
  await withDbAsync(async (handle) => {
    const storage = createDbSchemaStorage(handle.db);
    const cache = new NodeSchemaCache({ storage, now: () => 1_000 });

    await cache.get(URL_A, counterOf().fetch);
    assert.equal(countNodeSchemas(handle.db), 1);

    cache.invalidate(URL_A);
    assert.equal(countNodeSchemas(handle.db), 0, 'invalidate 必须删掉库里那一行');
    assert.equal(storage.get(URL_A), null);

    const again = counterOf();
    await new NodeSchemaCache({ storage, now: () => 1_000 }).get(URL_A, again.fetch);
    assert.equal(again.calls, 1, '清了库之后必须重新抓');
    assert.equal(countNodeSchemas(handle.db), 1);
  });
});

test('库里 payload 坏掉：缓存层当未命中重取，并把记录修回合法 JSON', async () => {
  await withDbAsync(async (handle) => {
    putNodeSchema(handle.db, URL_A, 'not-json', 1_000);
    const storage = createDbSchemaStorage(handle.db);

    const fetcher = counterOf();
    const nodes = await new NodeSchemaCache({ storage, now: () => 1_000 }).get(URL_A, fetcher.fetch);

    assert.equal(fetcher.calls, 1, '坏记录不能让整体抛错，应当当未命中重取');
    assert.equal(nodes.KSampler.category, 'sampling');
    assert.equal(getNodeSchema(handle.db, URL_A).kind, 'ok', '重取后记录必须被覆盖成合法 JSON');
  });
});

test('适配器 get 不因 corrupt 记录抛错，直接报告未命中', () => {
  withDb((handle) => {
    putNodeSchema(handle.db, URL_A, '{"broken', 1_000);
    const storage = createDbSchemaStorage(handle.db);
    assert.equal(storage.get(URL_A), null);
    assert.equal(storage.get(URL_B), null);
  });
});
