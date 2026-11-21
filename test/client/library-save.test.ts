/**
 * 「工作流 = 只有节点形态，配方 = 工作流 + 参数」这条分界的下线：
 * 存工作流时 stripWorkflowParams 必须把标量参数全部剥掉，只留连线与 __ui。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripWorkflowParams } from '../../src/client/features/graph/model.ts';

test('工作流只存形态：连线保留，标量参数全部剥离', () => {
  const wf = {
    1: {class_type: 'UNETLoader', inputs: {unet_name: 'x.safetensors', weight_dtype: 'default'}, __ui: {x: 10, y: 20, w: 300}},
    2: {class_type: 'KSampler', inputs: {model: ['1', 0], seed: 42, steps: 20, cfg: 2.5}},
  };
  const out = stripWorkflowParams(wf);
  assert.deepEqual(out['1'].inputs, {});
  assert.deepEqual(out['2'].inputs, {model: ['1', 0]});
  assert.equal(out['1'].class_type, 'UNETLoader');
  assert.deepEqual(out['1'].__ui, {x: 10, y: 20, w: 300});
  assert.equal(out['2'].class_type, 'KSampler');
});

test('结构化参数（对象/数组值）也剥掉：只有 [id, slot] 连线算形态', () => {
  const wf = {
    1: {class_type: 'Krea2RegionalBuilder', inputs: {
      regions_data: '{"regions":[]}', hint: {a: 1}, list: [1, 2, 3], clip: ['2', 0],
    }},
  };
  const out = stripWorkflowParams(wf);
  assert.deepEqual(out['1'].inputs, {clip: ['2', 0]});
});

test('不改原对象（剥离出的是新图）', () => {
  const wf = {1: {class_type: 'A', inputs: {seed: 1}}};
  const out = stripWorkflowParams(wf);
  assert.deepEqual(wf['1'].inputs, {seed: 1});
  assert.notEqual(out['1'], wf['1']);
  assert.notEqual(out['1'].inputs, wf['1'].inputs);
});

test('非对象 / 空值输入退化成空图而不是抛错', () => {
  assert.deepEqual(stripWorkflowParams(null), {});
  assert.deepEqual(stripWorkflowParams([]), {});
  assert.deepEqual(stripWorkflowParams('x'), {});
  assert.deepEqual(stripWorkflowParams({1: null}), {});
  assert.deepEqual(stripWorkflowParams({1: {class_type: 'A'}}), {'1': {class_type: 'A', inputs: {}}});
});
