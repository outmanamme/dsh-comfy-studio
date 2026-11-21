/**
 * shared/format.ts 与旧实现（client.js 844-878）的逐输入等价性。
 *
 * 夹具来自既有脚本，不另造：DEF / NODE 与 client-smoke.mjs:186-201 同一份，
 * 这样「smoke 断言得过的输入」在这里也能对照，避免两套夹具各说各话。
 * 旧实现从 client.js 现场装载（parity 的 loader），不复制旧代码进测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadLegacyClient } from '../../scripts/client-parity.mjs';
import { isWidget, rowHeight, nodeRows } from '../../src/client/shared/format.ts';

const legacy = loadLegacyClient().mod.__internals;

const DEF = {
  input: {
    required: {
      model: { kind: 'link', type: 'MODEL' },
      seed: { kind: 'int', type: 'INT', default: 0, min: 0, max: 1000 },
      steps: { kind: 'int', type: 'INT', default: 20 },
      sampler_name: { kind: 'combo', type: 'COMBO', options: ['euler', 'dpmpp_2m'], default: 'euler' },
      positive: { kind: 'link', type: 'CONDITIONING' },
      text: { kind: 'string', type: 'STRING', multiline: true, default: '' },
    },
    optional: { denoise: { kind: 'float', type: 'FLOAT', default: 1 } },
  },
  output: ['LATENT', 'MODEL'],
  outputName: ['LATENT', 'MODEL'],
};
const NODE = { class_type: 'KSampler', inputs: { seed: 7, steps: 20 }, __ui: { x: 0, y: 0, w: 300 } };

test('isWidget：与旧实现同输入同输出（含 undefined 返回 undefined，不擅自变 false）', () => {
  for (const spec of [
    { kind: 'int' }, { kind: 'float' }, { kind: 'string' }, { kind: 'boolean' }, { kind: 'combo' },
    { kind: 'link' }, { kind: 'COMBO' }, {}, null, undefined, { kind: 'int', type: 'INT' },
  ]) {
    assert.deepEqual(isWidget(spec), legacy.isWidget(spec), 'isWidget(' + JSON.stringify(spec) + ')');
  }
});

test('rowHeight：连线值固定一行、多行文本 64、名字命中 prompt/text/text_g 也 64', () => {
  const rows = [
    { row: { name: 'seed' }, node: { inputs: { seed: 7 } } },
    { row: { name: 'seed' }, node: { inputs: { seed: ['6', 0] } } },
    { row: { name: 'x' }, node: {} },
    { row: { name: 'x' }, node: { inputs: {} } },
    { row: { name: 'any', spec: { kind: 'string', multiline: true } }, node: {} },
    { row: { name: 'prompt', spec: { kind: 'string' } }, node: {} },
    { row: { name: 'text', spec: { kind: 'string' } }, node: {} },
    { row: { name: 'text_g', spec: { kind: 'string' } }, node: {} },
    { row: { name: 'other', spec: { kind: 'string' } }, node: {} },
    { row: { name: 'other', spec: { kind: 'combo' } }, node: {} },
    { row: { name: 'other', spec: { kind: 'int' } }, node: {} },
  ];
  for (const { row, node } of rows) {
    assert.deepEqual(rowHeight(row, node), legacy.rowHeight(row, node), 'rowHeight(' + row.name + ')');
  }
});

test('nodeRows：required 在 optional 之前，输出名缺省回落到类型', () => {
  assert.deepEqual(nodeRows(NODE, DEF), legacy.nodeRows(NODE, DEF));
  const flat = legacy.nodeRows(NODE, DEF);
  assert.deepEqual(flat.inputs.map((row) => row.name), ['model', 'seed', 'steps', 'sampler_name', 'positive', 'text', 'denoise']);
  assert.deepEqual(flat.inputs.map((row) => row.required), [true, true, true, true, true, true, false]);
  assert.deepEqual(flat.outputs.map((out) => out.name), ['LATENT', 'MODEL']);
});

test('nodeRows：def 缺 input / 缺 outputName / 完全没 def 都不抛（画布不能因脏定义白屏）', () => {
  const cases = [
    { node: NODE, def: undefined },
    { node: NODE, def: {} },
    { node: NODE, def: { input: {} } },
    { node: NODE, def: { input: { required: { a: { kind: 'int' } } }, output: ['X'] } },
    { node: { inputs: { a: 1, b: ['1', 0] } }, def: undefined },
    { node: {}, def: undefined },
  ];
  for (const { node, def } of cases) {
    assert.deepEqual(nodeRows(node, def), legacy.nodeRows(node, def), 'case=' + JSON.stringify(def));
  }
  const inferred = nodeRows({ inputs: { a: 1, b: ['1', 0] } }, undefined);
  assert.deepEqual(inferred.inputs.map((row) => row.spec.kind), ['literal', 'link']);
});
