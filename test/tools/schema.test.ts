/**
 * 18 条工具 schema 的逐字门禁（M3-A）。
 *
 * 期望值来自 test/fixtures/tool-schema-baseline.json：它由修好单包之后的
 * index.js toolSet() 真实输出生成，不是手抄。描述、参数、required 顺序、
 * timeoutMs、outputProperties 任何一处被「顺手格式化」，这里都会红——
 * 模型看到的契约就靠这条测试守住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createToolSet } from '../../src/server/tools/registry.ts';
import type { JsonSchemaNode, ToolName, ToolRuntimeMap } from '../../src/server/tools/types.ts';

interface BaselineEntry {
  name: string;
  description: string;
  parameters: {
    type: string;
    properties: Record<string, JsonSchemaNode>;
    required: string[];
    additionalProperties: boolean;
  };
  timeoutMs: number;
  outputSchema: { type: string; properties: Record<string, JsonSchemaNode>; required: string[] };
}

const baseline: BaselineEntry[] = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'tool-schema-baseline.json'), 'utf8'),
);

/** 18 条执行体都塞成同一个桩：这里只验 schema 形状，不触发业务。 */
function stubRuntime(): ToolRuntimeMap {
  const runtime: ToolRuntimeMap = {};
  for (const entry of baseline) runtime[entry.name as ToolName] = async () => ({ status: 'ok' });
  return runtime;
}

test('18 条工具 schema 与基线逐字一致（含 name 顺序、参数、timeoutMs、output schema）', () => {
  const actual = createToolSet({ runtime: stubRuntime() }).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    timeoutMs: tool.timeoutMs,
    outputSchema: tool.output.schema,
  }));
  assert.deepEqual(actual, baseline);
});

test('18 条工具的顺序与名字唯一性', () => {
  const names = createToolSet({ runtime: stubRuntime() }).map((tool) => tool.name);
  assert.equal(names.length, 18);
  assert.equal(new Set(names).size, 18);
  assert.deepEqual(names, baseline.map((entry) => entry.name));
});
