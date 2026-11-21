/**
 * M3 收尾的接线护栏：工具 schema 单源之后，两条路径必须仍然等价。
 *
 * 背景：16 个工具的 schema 现在住在 src/server/tools/registry.ts（构建进 dist/server.js），
 * index.js 用动态 import 取它、把 legacyRunMap() 当 runtime 传进去。只要有人改了
 * registry 的某个 description、或改了 index.js 的 tool() 包装（parameters / output schema /
 * 取消与 lossless 出口），这里就会红——这正是「Agent 每天调用的面」的回归网。
 *
 * dist/server.js 缺失（干净 checkout、还没 build）时跳过：构建不是测试的前置条件。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = join(import.meta.dirname, '..', '..');
const distFile = join(root, 'dist', 'server.js');

const legacy = await import(pathToFileURL(join(root, 'index.js')).href);
const dist = existsSync(distFile)
  ? await import(pathToFileURL(distFile).href)
  : undefined;

const skip = dist === undefined || typeof dist.createToolSet !== 'function'
  ? 'dist/server.js 还没构建（node build.mjs）：跳过 schema 单源对照'
  : false;

test('registry 的 16 条 schema 与 index.js 内联定义逐字等价', { skip }, () => {
  const inline = legacy.toolSet();
  const runs = Object.fromEntries(legacy.legacyRunMap());
  const registry = dist.createToolSet({ runtime: runs });

  assert.equal(registry.length, inline.length, '工具数量必须一致');
  for (let index = 0; index < inline.length; index += 1) {
    const a = inline[index];
    const b = registry[index];
    assert.equal(b.name, a.name, '第 ' + index + ' 个工具名字/顺序不一致');
    assert.equal(b.description, a.description, a.name + ' 的 description 变了');
    assert.equal(b.timeoutMs, a.timeoutMs, a.name + ' 的 timeoutMs 变了');
    assert.ok(isDeepStrictEqual(b.parameters, a.parameters), a.name + ' 的 parameters 变了');
    assert.ok(isDeepStrictEqual(b.output.schema, a.output.schema), a.name + ' 的 output.schema 变了');
  }
});

test('registry 的 execute 与 index.js 的出口净化等价（-0 / NaN / 稀疏数组 / Date）', { skip }, async () => {
  const sample = { status: 'ok', message: 'm', n: -0, bad: NaN, when: new Date(0), arr: [1, , 3] };
  const runs: Record<string, () => Promise<unknown>> = {};
  for (const name of legacy.legacyRunMap().keys()) runs[name] = async () => sample;
  const registry = dist.createToolSet({ runtime: runs });
  const actual = await registry[0].execute({}, {});
  const expected = legacy.toLosslessJson(sample);
  assert.ok(isDeepStrictEqual(actual, expected), '净化结果与内联实现不一致');
});

test('registry 调用的是注入的 runtime 本身（而不是复制一份实现）', { skip }, async () => {
  let called = 0;
  let seen: unknown;
  const runs: Record<string, (args: unknown, exec: unknown) => Promise<unknown>> = {};
  for (const name of legacy.legacyRunMap().keys()) {
    runs[name] = async (args) => { called += 1; seen = args; return { status: 'ok' }; };
  }
  const registry = dist.createToolSet({ runtime: runs });
  const target = registry.find((tool: { name: string }) => tool.name === 'comfy_cancel');
  assert.ok(target !== undefined, '找不到 comfy_cancel');
  await target.execute({ prompt_id: 'p1', action: 'cancel' }, {});
  assert.equal(called, 1, 'runtime 必须被调用一次');
  assert.ok(isDeepStrictEqual(seen, { prompt_id: 'p1', action: 'cancel' }), '入参必须原样传下去');
});

test('index.js 的 legacyRunMap 覆盖全部 16 个工具', { skip }, () => {
  const map = legacy.legacyRunMap();
  assert.equal(map.size, 16);
  for (const definition of legacy.toolSet()) {
    assert.equal(typeof map.get(definition.name), 'function', definition.name + ' 缺少裸 run');
  }
});
