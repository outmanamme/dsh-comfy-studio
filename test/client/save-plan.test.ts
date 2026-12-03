/**
 * 保存链的纯函数（Task 7）：点一次保存不该多出两条几乎一样的条目。
 *
 * 起因是一条确定性链条：openWorkflowOnCanvas 会清空 libId，而载入配方只恢复了 canvasRecipe，
 * 保存时 workflowId 为空 → newWorkflow() 新建一张「X · 配方 · 工作流」，配方 id 是
 * sha256(kind:name)，名字多一层就是新文件、永不覆盖。
 *
 * 这里的契约：
 *   - planSaveTarget：归属（recipe.workflowId > attribution.map[canvasRecipe.id] > libId）优先，
 *     都没有就留空交给服务端去重分支 —— 客户端不猜 id。
 *   - defaultName 按 purpose 分开（Ruling 25）：写回不读名字；另存带「 · 副本」防撞；
 *     存工作流用绑定条目既有名字，绝不用配方 label 去改别人的工作流名。
 *   - canvasLabel：只返回名字本身，剥掉历史拼接的「 · 配方」层。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_ATTRIBUTION, canvasLabel, normalizeAttribution, planSaveTarget,
} from '../../src/client/features/recipes/save-plan.ts';

test('载入配方后默认写回它绑定的工作流', () => {
  const out = planSaveTarget({
    purpose: 'save-back',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区'},
    libId: undefined,
    attribution: {map: {r1: 'wf-a'}},
    libraryName: new Map(),
  });
  assert.equal(out.workflowId, 'wf-a');
  assert.equal(out.defaultName, '', '写回不读名字');
  assert.equal(out.suffix, '');
});

test('画布标签不再拼配方后缀', () => {
  assert.equal(canvasLabel({label: 'Krea2 分区'}), 'Krea2 分区');
});

test('没有归属时 workflowId 为空，交给服务端去重', () => {
  const out = planSaveTarget({
    purpose: 'save-copy',
    canvasRecipe: {id: 'r9', label: '新配方'},
    libId: undefined,
    attribution: {map: {}},
    libraryName: new Map(),
  });
  assert.equal(out.workflowId, undefined);
});

test('归属优先于画布当前的库绑定', () => {
  const out = planSaveTarget({
    purpose: 'save-copy',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区'},
    libId: 'wf-b',
    attribution: {map: {r1: 'wf-a'}},
    libraryName: new Map([['wf-b', '另一条']]),
  });
  assert.equal(out.workflowId, 'wf-a', '配方自己的归属压过画布上碰巧绑着的库条目');
});

test('attribution 降级为空映射时 workflowId 为 undefined 而不是抛错', () => {
  const variants: any[] = [EMPTY_ATTRIBUTION, null, undefined, {}, {map: null}, {map: 42}];
  for (const attribution of variants) {
    const out = planSaveTarget({
      purpose: 'save-copy',
      canvasRecipe: {id: 'r1', label: 'X'},
      libId: undefined,
      attribution,
      libraryName: new Map(),
    });
    assert.equal(out.workflowId, undefined);
    assert.equal(out.defaultName, 'X · 副本');
  }
});

test('历史上带「· 配方」的 label 经 canvasLabel 后不带后缀', () => {
  assert.equal(canvasLabel({label: 'Krea2 分区 · 配方'}), 'Krea2 分区');
  assert.equal(canvasLabel({label: 'Krea2 分区 · 配方 · 工作流'}), 'Krea2 分区');
});

test('canvasLabel 无 label 退到 name、再退到 id，全空给空串', () => {
  assert.equal(canvasLabel({name: '名字', id: 'r1'}), '名字');
  assert.equal(canvasLabel({id: 'r1'}), 'r1');
  assert.equal(canvasLabel(null), '');
  assert.equal(canvasLabel({}), '');
  assert.equal(canvasLabel({label: '   '}), '');
});

test('没有画布配方时用画布绑定的库条目', () => {
  const out = planSaveTarget({
    purpose: 'save-workflow',
    canvasRecipe: null,
    libId: 'wf-b',
    attribution: {map: {}},
    libraryName: new Map([['wf-b', '我的工作流']]),
  });
  assert.equal(out.workflowId, 'wf-b');
  assert.equal(out.defaultName, '我的工作流', '默认名取库条目自己的名字，不拼后缀');
});

test('配方没有 label 时从名字映射取默认名，再拼副本后缀', () => {
  const out = planSaveTarget({
    purpose: 'save-copy',
    canvasRecipe: {id: 'r1'},
    libId: undefined,
    attribution: {map: {}},
    libraryName: new Map([['r1', '分区配方']]),
  });
  assert.equal(out.defaultName, '分区配方 · 副本');
});

test('save-copy 的默认名不等于原配方名（同名会按 sha256(kind:name) 覆盖原文件）', () => {
  const out = planSaveTarget({
    purpose: 'save-copy',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区'},
    libId: undefined,
    attribution: {map: {r1: 'wf-a'}},
    libraryName: new Map(),
  });
  assert.equal(out.defaultName, 'Krea2 分区 · 副本');
  assert.notEqual(out.defaultName, 'Krea2 分区');
});

test('save-workflow 用绑定条目既有名字，不拿配方 label 去改工作流名', () => {
  const out = planSaveTarget({
    purpose: 'save-workflow',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区'},
    libId: 'wf-a',
    attribution: {map: {r1: 'wf-a'}},
    libraryName: new Map([['wf-a', '本体工作流']]),
  });
  assert.equal(out.defaultName, '本体工作流');
  assert.notEqual(out.defaultName, 'Krea2 分区');
});

test('save-workflow 没有绑定条目时不给名字（调用方退回 nameRef）', () => {
  const out = planSaveTarget({
    purpose: 'save-workflow',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区'},
    libId: undefined,
    attribution: {map: {}},
    libraryName: new Map(),
  });
  assert.equal(out.defaultName, '', '不能用配方 label 顶替工作流名');
});

test('配方自带的 workflowId 优先于 attribution 快照（Ruling 26）', () => {
  const out = planSaveTarget({
    purpose: 'save-back',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区', workflowId: 'wf-live'},
    libId: 'wf-b',
    attribution: {map: {r1: 'wf-stale'}},
    libraryName: new Map(),
  });
  assert.equal(out.workflowId, 'wf-live');
});

test('配方没有 workflowId 时回落到 attribution（历史配方）', () => {
  const out = planSaveTarget({
    purpose: 'save-back',
    canvasRecipe: {id: 'r1', label: 'Krea2 分区', workflowId: ''},
    libId: undefined,
    attribution: {map: {r1: 'wf-a'}},
    libraryName: new Map(),
  });
  assert.equal(out.workflowId, 'wf-a');
});

test('normalizeAttribution 只保留字符串归属，缺字段补空', () => {
  const att = normalizeAttribution({map: {r1: 'wf-a', r2: '', r3: 7}, pending: 'x', primaries: {sig: 'wf-a'}});
  assert.deepEqual(att.map, {r1: 'wf-a'});
  assert.deepEqual(att.pending, []);
  assert.deepEqual(att.primaries, {sig: 'wf-a'});
  assert.deepEqual(normalizeAttribution(undefined), {map: {}, pending: [], primaries: {}});
});
