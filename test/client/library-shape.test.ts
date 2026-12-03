/**
 * 库条目的保存形状：工作流库一律存「完整参数」（决策 B）。
 *
 * 为什么不再剥参数：浏览器端存库时把标量参数全剥掉，落库的就是空壳 —— 一张 10 节点的图
 * 会从 39 个标量参数变成 0 个，连 width / height / base_prompt 都没有，这种条目在
 * comfy_run(library_id) 上根本跑不起来。参数属于条目本身，配方只是同一张图上预置值的下一级。
 *
 * stripWorkflowParams 作为「只存形态」的口径保留（语义未变，由 {stripParams: true} 委托），
 * 所以这里既钉默认分支保留参数、也钉两条分支的形状归一一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripWorkflowParams, workflowForLibrary } from '../../src/client/features/graph/model.ts';

/** 一张两节点的图：既有连线，也有 width / base_prompt / seed 这些必须活下来的标量参数。 */
function fixture(): Record<string, any> {
  return {
    1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 768, base_prompt: 'x'}, __ui: {x: 10, y: 20, w: 300}},
    2: {class_type: 'KSampler', inputs: {model: ['1', 0], seed: 42, steps: 20}},
  };
}

test('默认保留全部标量参数，只补 inputs 与深拷贝', () => {
  const wf = fixture();
  const out = workflowForLibrary(wf);
  assert.deepEqual(out['1'].inputs, {clip: ['2', 0], width: 768, base_prompt: 'x'});
  assert.notEqual(out['1'].inputs, wf['1'].inputs);
  assert.deepEqual(out['2'].inputs, {model: ['1', 0], seed: 42, steps: 20});
  assert.equal(out['1'].class_type, 'Krea2RegionalBuilder');
  assert.equal(out['2'].class_type, 'KSampler');
});

test('深拷贝：连线引用与 __ui 都是新对象，改输出不会回头改画布', () => {
  const wf = fixture();
  const out = workflowForLibrary(wf);
  assert.notEqual(out['1'].inputs.clip, wf['1'].inputs.clip);
  assert.deepEqual(out['1'].__ui, {x: 10, y: 20, w: 300});
  out['1'].inputs.clip.push(9);
  out['1'].__ui.x = 999;
  assert.deepEqual(wf['1'].inputs.clip, ['2', 0]);
  assert.equal(wf['1'].__ui.x, 10);
});

test('stripParams 与 stripWorkflowParams 结果一致', () => {
  const wf = fixture();
  assert.deepEqual(workflowForLibrary(wf, {stripParams: true}), stripWorkflowParams(wf));
  assert.deepEqual(workflowForLibrary(wf, {stripParams: false}), workflowForLibrary(wf));
});

test('节点没有 inputs 时补空对象，形状与 stripWorkflowParams 一致', () => {
  const wf = {1: {class_type: 'A'}, 2: {class_type: 'B', inputs: null}, 3: null};
  assert.deepEqual(workflowForLibrary(wf), stripWorkflowParams(wf));
  assert.deepEqual(workflowForLibrary(wf), {'1': {class_type: 'A', inputs: {}}, '2': {class_type: 'B', inputs: {}}});
});

test('非对象输入退化成空图', () => {
  assert.deepEqual(workflowForLibrary(null), {});
  assert.deepEqual(workflowForLibrary([]), {});
  assert.deepEqual(workflowForLibrary('x'), {});
  assert.deepEqual(workflowForLibrary(undefined), {});
});
