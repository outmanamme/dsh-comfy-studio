/**
 * src/server/comfy/schema-cache.ts 的行为契约（M3-c）。
 *
 * 缓存本身的持久化通过注入的 storage 完成（M4 才把它接到 SQLite），
 * 所以这里只用一个 Map 当「盘」，不 import node:sqlite。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { NodeSchemaCache, compactNodeSchema } from '../../src/server/comfy/schema-cache.ts';
import type { SchemaStorage } from '../../src/server/comfy/schema-cache.ts';

/** /object_info 的真实形状：位置参数 + 类型元数据。 */
const RAW_OBJECT_INFO = {
  KSampler: {
    category: 'sampling',
    description: 'sample',
    input: {
      required: { seed: ['INT', { default: 0, min: 0, max: 100 }], model: ['MODEL'] },
      optional: { steps: ['INT', { default: 20 }] },
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
    output_node: false,
  },
  Krea2RegionalBuilder: {
    category: 'krea2',
    input: { required: { regions_data: ['STRING', { default: '', multiline: true }] } },
    output: ['KREA2_REGIONS'],
  },
  SomeCaptionNode: {
    input: { required: { caption_json: ['STRING', { default: '' }] } },
    output: ['STRING'],
  },
};

interface TrackedStorage extends SchemaStorage {
  records: Map<string, string>;
  writes: string[];
}

function createStorage(): TrackedStorage {
  const records = new Map<string, string>();
  const writes: string[] = [];
  const storage: TrackedStorage = {
    records,
    writes,
    get: (baseUrl: string) => records.get(baseUrl) ?? null,
    set: (baseUrl: string, json: string) => {
      writes.push(baseUrl);
      records.set(baseUrl, json);
    },
  };
  return storage;
}

function counterOf(raw: unknown = RAW_OBJECT_INFO): { fetch: () => Promise<unknown>; calls: number } {
  const state = { fetch: async () => { state.calls += 1; return raw; }, calls: 0 };
  return state;
}

test('compactNodeSchema：把位置参数压成 {kind,type,default}，并给 JSON 文本输入打标', () => {
  const nodes = compactNodeSchema(RAW_OBJECT_INFO);

  const sampler = nodes.KSampler;
  assert.equal(sampler.category, 'sampling');
  assert.deepEqual(sampler.order.required, ['seed', 'model']);
  assert.deepEqual(sampler.order.optional, ['steps']);
  assert.equal(sampler.input.required.seed.kind, 'int');
  assert.equal(sampler.input.required.seed.type, 'INT');
  assert.equal(sampler.input.required.seed.default, 0);
  assert.equal(sampler.input.required.seed.max, 100);
  assert.equal(sampler.input.required.model.kind, 'link');
  assert.equal(sampler.input.required.model.type, 'MODEL');
  assert.equal(sampler.input.optional.steps.default, 20);
  assert.equal(sampler.input.required.seed.jsonText, undefined, 'INT 不是 JSON 文本输入');
  assert.deepEqual(sampler.output, ['LATENT']);

  const builder = nodes.Krea2RegionalBuilder.input.required.regions_data;
  assert.equal(builder.kind, 'string');
  assert.equal(builder.jsonText, 'object');
  assert.deepEqual(builder.jsonSeed, { regions: [] });

  // 非白名单类只按名字兜底 → 'auto'（能解析成对象才上树，不劫持普通文本）。
  assert.equal(nodes.SomeCaptionNode.input.required.caption_json.jsonText, 'auto');
});

test('首次 miss 调 fetcher 并缓存压缩结果', async () => {
  const fetcher = counterOf();
  const cache = new NodeSchemaCache({ now: () => 1_000 });

  const nodes = await cache.get('http://127.0.0.1:8188', fetcher.fetch);

  assert.equal(fetcher.calls, 1);
  assert.equal(nodes.KSampler.input.required.seed.kind, 'int');
});

test('二次命中不调 fetcher', async () => {
  const fetcher = counterOf();
  const cache = new NodeSchemaCache({ now: () => 1_000 });

  const first = await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  const second = await cache.get('http://127.0.0.1:8188', fetcher.fetch);

  assert.equal(fetcher.calls, 1);
  assert.deepEqual(second, first);
});

test('TTL 过期后重取', async () => {
  let clock = 1_000;
  const fetcher = counterOf();
  const cache = new NodeSchemaCache({ ttlMs: 500, now: () => clock });

  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  clock += 499;
  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 1, '未到 TTL 不得重取');

  clock += 2;
  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 2, '过了 TTL 必须重取');
});

test('invalidate 后重取，并清掉持久化副本', async () => {
  const fetcher = counterOf();
  const storage = createStorage();
  const cache = new NodeSchemaCache({ storage, now: () => 1_000 });

  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(typeof storage.records.get('http://127.0.0.1:8188'), 'string');

  cache.invalidate('http://127.0.0.1:8188');
  assert.equal(storage.get('http://127.0.0.1:8188'), '', 'invalidate 必须把持久化记录置空');

  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 2);
  assert.match(String(storage.get('http://127.0.0.1:8188')), /"nodes"/);
});

test('持久化命中：新实例（冷启动）不调 fetcher', async () => {
  const storage = createStorage();
  const fetcher = counterOf();
  const warm = new NodeSchemaCache({ storage, now: () => 1_000 });
  await warm.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 1);

  const coldFetcher = counterOf();
  const cold = new NodeSchemaCache({ storage, now: () => 1_500 });
  const nodes = await cold.get('http://127.0.0.1:8188', coldFetcher.fetch);

  assert.equal(coldFetcher.calls, 0, '冷启动应直接吃持久化记录');
  assert.equal(nodes.KSampler.input.required.seed.default, 0);
});

test('持久化记录坏掉（非法 JSON / 版本不符）时忽略并重取', async () => {
  const storage = createStorage();
  storage.set('http://127.0.0.1:8188', 'not-json');
  const cache = new NodeSchemaCache({ storage, now: () => 1_000 });
  const fetcher = counterOf();
  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 1);

  const other = createStorage();
  other.set('http://127.0.0.1:8188', JSON.stringify({ version: 99, baseUrl: 'http://127.0.0.1:8188', fetchedAt: 1_000, nodes: { X: {} } }));
  const second = new NodeSchemaCache({ storage: other, now: () => 1_000 });
  const secondFetcher = counterOf();
  await second.get('http://127.0.0.1:8188', secondFetcher.fetch);
  assert.equal(secondFetcher.calls, 1);
});

test('baseUrl 尾斜杠视为同一个 key，不同端口各自缓存', async () => {
  const fetcher = counterOf();
  const cache = new NodeSchemaCache({ now: () => 1_000 });

  await cache.get('http://127.0.0.1:8188/', fetcher.fetch);
  await cache.get('http://127.0.0.1:8188', fetcher.fetch);
  assert.equal(fetcher.calls, 1, '尾斜杠不该造成第二次抓取');

  await cache.get('http://127.0.0.1:8189', fetcher.fetch);
  assert.equal(fetcher.calls, 2, '换端口必须重新抓取');
});

test('并发 get 合并成一次抓取：object_info 有几 MB，不该同时下两遍', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const fetch = async (): Promise<unknown> => {
    calls += 1;
    await gate;
    return RAW_OBJECT_INFO;
  };
  const cache = new NodeSchemaCache({ now: () => 1_000 });

  const [left, right] = [cache.get('http://127.0.0.1:8188', fetch), cache.get('http://127.0.0.1:8188', fetch)];
  release();
  const [a, b] = await Promise.all([left, right]);

  assert.equal(calls, 1, '两个并发请求必须共用一次抓取');
  assert.deepEqual(a, b);
});
