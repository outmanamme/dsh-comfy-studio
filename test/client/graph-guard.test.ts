import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isEmptyGraph, normalizeGraphSafe } from '../../src/client/features/graph/model.ts';

test('空对象视为无图', () => {
  assert.equal(isEmptyGraph({}), true);
});

test('null / undefined / 数组 / 字符串 / 数字视为无图', () => {
  assert.equal(isEmptyGraph(null), true);
  assert.equal(isEmptyGraph(undefined), true);
  assert.equal(isEmptyGraph([]), true);
  assert.equal(isEmptyGraph('abc'), true);
  assert.equal(isEmptyGraph(0), true);
});

test('只要有一个节点就不是空图（孤立未连线节点也算）', () => {
  assert.equal(isEmptyGraph({ '1': { class_type: 'KSampler', inputs: {} } }), false);
});


test('normalizeGraphSafe：非空但不是图 → null（不再抛到 click handler）', () => {
  assert.equal(normalizeGraphSafe({foo: 1}, {}), null);
  assert.equal(normalizeGraphSafe({slim: true}, {}), null);
  assert.equal(normalizeGraphSafe({'1': 'abc'}, {}), null);
});

test('normalizeGraphSafe：UI 格式空图 → null（第二道防线内化）', () => {
  assert.equal(normalizeGraphSafe({nodes: [], links: []}, {}), null);
});

test('normalizeGraphSafe：合法 API 图照常返回', () => {
  const wf = normalizeGraphSafe({'1': {class_type: 'KSampler', inputs: {}}}, {});
  assert.ok(wf !== null);
  assert.deepEqual(Object.keys(wf as object), ['1']);
});
