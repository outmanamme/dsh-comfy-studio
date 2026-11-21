import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isEmptyGraph } from '../../src/client/features/graph/model.ts';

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
