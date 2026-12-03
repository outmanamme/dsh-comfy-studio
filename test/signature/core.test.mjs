import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalWorkflow,
  compareWorkflows,
  isLinkRef,
  pickPrimary,
  raceWithTimeout,
  workflowDistance,
  workflowSignature,
} from '../../signature.js';

const full = {
  1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 768, height: 1152, base_prompt: 'x'}},
  2: {class_type: 'UNETLoader', inputs: {unet_name: 'a.safetensors'}},
};
// 浏览器历史保存的空壳：只剩连线
const shell = {
  1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0]}, __ui: {x: 10}},
  2: {class_type: 'UNETLoader', inputs: {}},
};

test('空壳与完整版互为形态副本，方向指向参数更全的一侧', () => {
  assert.deepEqual(compareWorkflows(shell, full), {kind: 'shape-copy', richer: 'b'});
  assert.deepEqual(compareWorkflows(full, shell), {kind: 'shape-copy', richer: 'a'});
});
test('同键不同值是真实变体，不做合并', () => {
  const other = {...full, 1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 832, height: 1216, base_prompt: 'y'}}};
  assert.equal(compareWorkflows(full, other).kind, 'variant');
});
test('互有对方没有的键也算变体', () => {
  const mixed = {...full, 2: {class_type: 'UNETLoader', inputs: {unet_name: 'b.safetensors', weight_dtype: 'fp8'}}};
  assert.equal(compareWorkflows(full, mixed).kind, 'variant');
});
test('canonical 忽略 __ui 与 key 顺序', () => {
  assert.equal(canonicalWorkflow(full), canonicalWorkflow(JSON.parse(JSON.stringify(full))));
  assert.equal(canonicalWorkflow(shell), canonicalWorkflow({...shell, 1: {...shell[1], __ui: {x: 999}}}));
});
test('workflowDistance 对空壳 vs 完整逐键计数', () => {
  // 节点 1 少 width/height/base_prompt，节点 2 少 unet_name → 4
  assert.equal(workflowDistance(shell, full), 4);
});
test('pickPrimary 先看被配方指向次数，再看参数数，最后看创建时间', () => {
  const base = {workflow: full, slotParams: 3, pointerCount: 0, createdAt: 100};
  assert.equal(pickPrimary([{...base, id: 'a', pointerCount: 0}, {...base, id: 'b', pointerCount: 2}]), 'b');
  assert.equal(pickPrimary([{...base, id: 'a', pointerCount: 1, slotParams: 0}, {...base, id: 'b', pointerCount: 1}]), 'b');
  assert.equal(pickPrimary([{...base, id: 'a', createdAt: 200}, {...base, id: 'b', createdAt: 100}]), 'b');
});

test('只有 _meta 标题不同时仍判等价，不算变体', () => {
  const titled = {
    1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 768, height: 1152, base_prompt: 'x'}, _meta: {title: '区域构建'}},
    2: {class_type: 'UNETLoader', inputs: {unet_name: 'a.safetensors'}, _meta: {title: '装载'}},
  };
  assert.deepEqual(compareWorkflows(full, titled), {kind: 'equal', richer: 'same'});
  assert.equal(canonicalWorkflow(full), canonicalWorkflow(titled));
  assert.equal(workflowDistance(full, titled), 0);
});
test('一侧多出一个节点时，距离比任何单参数差异都重', () => {
  const extraNode = {...full, 3: {class_type: 'KSampler', inputs: {seed: 1, steps: 20}}};
  const paramOnly = {...full, 1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 832, height: 1216, base_prompt: 'y'}}};
  const added = workflowDistance(full, extraNode);
  const changed = workflowDistance(full, paramOnly);
  // 整节点缺失 = 5 + 该侧该节点的输入键数（seed、steps 共 2）
  assert.equal(added, 5 + 2);
  assert.ok(added > changed, '多一个节点（' + added + '）必须重于仅参数不同（' + changed + '）');
});
test('pickPrimary 无候选回 null，有候选回 id 字符串', () => {
  assert.equal(pickPrimary([]), null);
  assert.equal(pickPrimary([{id: 'a', workflow: full, slotParams: 0, pointerCount: 0, createdAt: 1}]), 'a');
});

test('连线值不同必须判变体，三处口径一致', () => {
  // reviewer 的反例：key 集合相同，只是 clip 连到了不同的源节点 / 槽位
  const a = {1: {class_type: 'B', inputs: {clip: ['1', 0]}}, 2: {class_type: 'B', inputs: {}}};
  const b = {1: {class_type: 'B', inputs: {clip: ['2', 1]}}, 2: {class_type: 'B', inputs: {}}};
  assert.deepEqual(compareWorkflows(a, b), {kind: 'variant', richer: 'same'});
  assert.equal(workflowDistance(a, b), 1);
  assert.notEqual(canonicalWorkflow(a), canonicalWorkflow(b));
});
test('canonical 与 compare 看同一份内容键', () => {
  // (a) inputs 缺省与 {} 必须同串，否则 compare 判 equal 而两串不等
  const noInputs = {1: {class_type: 'A'}};
  const emptyInputs = {1: {class_type: 'A', inputs: {}}};
  assert.deepEqual(compareWorkflows(noInputs, emptyInputs), {kind: 'equal', richer: 'same'});
  assert.equal(workflowDistance(noInputs, emptyInputs), 0);
  assert.equal(canonicalWorkflow(noInputs), canonicalWorkflow(emptyInputs));
  // (b) 节点级呈现 / 缓存字段（pos / order / widgets_values）不参与内容
  const decorated = {1: {class_type: 'A', inputs: {}, pos: [1, 2], order: 3, widgets_values: [1]}};
  assert.deepEqual(compareWorkflows(emptyInputs, decorated), {kind: 'equal', richer: 'same'});
  assert.equal(workflowDistance(emptyInputs, decorated), 0);
  assert.equal(canonicalWorkflow(emptyInputs), canonicalWorkflow(decorated));
});
test('isLinkRef 的形状判定与图内存在性', () => {
  assert.equal(isLinkRef(['2', 0], full), true);
  assert.equal(isLinkRef(['notanode', 0], full), false);
  // 存在性以 isNode 为准：图里的空对象占位不算节点
  assert.equal(isLinkRef(['9', 0], {9: {}, 1: {class_type: 'A', inputs: {}}}), false);
  // 非数组
  assert.equal(isLinkRef('2,0', full), false);
  assert.equal(isLinkRef(2, full), false);
  assert.equal(isLinkRef({0: '2', 1: 0}, full), false);
  // 长度不是 2
  assert.equal(isLinkRef(['2'], full), false);
  assert.equal(isLinkRef(['2', 0, 1], full), false);
  // 槽号必须是 number
  assert.equal(isLinkRef(['2', '0'], full), false);
  // 不给图只校验形状
  assert.equal(isLinkRef(['whatever', 0]), true);
});
test('workflowSignature 在固定 fixture 上锁死字面值', () => {
  assert.equal(workflowSignature(full), '084cfc350774');
});
test('recipes.js 的 re-export 与 signature.js 是同一个函数', async () => {
  const recipes = await import('../../recipes.js');
  assert.equal(recipes.workflowSignature, workflowSignature);
  assert.equal(recipes.raceWithTimeout, raceWithTimeout);
});
