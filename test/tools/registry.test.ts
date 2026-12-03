/**
 * createToolSet 的装配契约（M3-A）。
 *
 * 这里不碰业务：runtime 全是桩。要验的是「schema 表 + 注入的执行体」拼出来的
 * 形状能被宿主注册，以及漏注入时错误足够好定位。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TOOL_SPECS, createToolSet } from '../../src/server/tools/registry.ts';
import type { ToolRuntimeMap } from '../../src/server/tools/types.ts';

function stubRuntime(overrides: ToolRuntimeMap = {}): ToolRuntimeMap {
  const runtime: ToolRuntimeMap = {};
  for (const spec of TOOL_SPECS) runtime[spec.name] = async () => ({ status: 'ok' });
  return { ...runtime, ...overrides };
}

test('createToolSet：返回 18 条宿主定义，每条都有 name/parameters/output/execute', () => {
  const tools = createToolSet({ runtime: stubRuntime() });
  assert.equal(tools.length, 18);
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string');
    assert.ok(tool.name.startsWith('comfy_'));
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.parameters.properties, 'object');
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(tool.output.schema.type, 'object');
    assert.deepEqual(tool.output.schema.required, ['status']);
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.output.presentationMeta, 'function');
    assert.equal(typeof tool.output.render, 'function');
  }
});

test('createToolSet：execute 真的调用注入的 runtime，并原样传参', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const runtime = stubRuntime();
  runtime.comfy_monitor = async (args) => {
    calls.push({ name: 'comfy_monitor', args });
    return { status: 'online' };
  };
  const monitor = createToolSet({ runtime }).find((tool) => tool.name === 'comfy_monitor');
  assert.ok(monitor);
  const args = { sample_ms: 0, watch_hint: true };
  assert.deepEqual(await monitor.execute(args), { status: 'online' });
  assert.deepEqual(calls, [{ name: 'comfy_monitor', args }]);
});

test('createToolSet：execute 返回值经过 lossless 净化（NaN 变 null，undefined 字段剔除）', async () => {
  const tools = createToolSet({
    runtime: stubRuntime({
      comfy_status: async () => ({ status: 'online', vram: Number.NaN, ratio: Number.POSITIVE_INFINITY, gone: undefined }),
    }),
  });
  assert.deepEqual(await tools[0].execute({}), { status: 'online', vram: null, ratio: null });
});

test('createToolSet：缺执行体时抛出点名工具的中文错误', () => {
  const runtime = stubRuntime();
  delete runtime.comfy_recipe_run;
  assert.throws(
    () => createToolSet({ runtime }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /comfy_recipe_run/);
      assert.match(error.message, /缺少执行体/);
      return true;
    },
  );
});
