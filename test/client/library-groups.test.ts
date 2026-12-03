/**
 * 面板「工作流 / 配方」树的分组（Task 8）。
 *
 * 起因是一个纯渲染 bug：Page 按**结构签名**取配方（recipesBySig），而签名只看节点类型
 * 与连线拓扑 —— 同拓扑的三条真实不同工作流 A/B/C 共用一个签名，于是每条工作流下面都
 * 挂上同一份三条配方清单，视觉上就是「三组里列着同样的 A/B/C」。
 *
 * 正确语义：**组头 = 一个工作流条目，组内 = 指向它的配方**。这里把这个语义抽成纯函数，
 * 不 import React、不读全局（attribution 由调用方按参数传入）。
 *
 * 冗余判定（控制方裁定）：客户端拿不到节点图，只能按「同签名组内、且不是 primaries
 * 指定的那个」判冗余 —— 保守，签名相同但内容不同的真实变体也会被标上，所以 duplicateIds
 * 只是**标记**：条目照样是独立的组、各自的配方照样可见，页面上给折叠行 + 合并按钮，
 * 是否真能合并由服务端 POST library/merge 校验（不等价 409）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLibraryTree, recipeMatches } from '../../src/client/features/library/groups.ts';

/** 一条工作流条目：GET workflows 的列表项（不含节点图）。 */
function entry(id: string, signature = 'sig-a', extra: Record<string, unknown> = {}) {
  return {id, name: id + ' 工作流', signature, nodeCount: 13, source: 'library', recipeCount: 0, ...extra};
}

/** 一份配方：GET recipes 的列表项（slim，不带 workflow）。 */
function recipe(id: string, workflowSig = 'sig-a', extra: Record<string, unknown> = {}) {
  return {id, label: id + ' 配方', workflowSig, ...extra};
}

const ids = (list: Array<{id: string}>) => list.map((item) => item.id);

test('同一签名三条、各挂一份配方时只出三组各一行，不重复渲染', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B'), entry('C')],
    recipes: [recipe('rA'), recipe('rB'), recipe('rC')],
    attribution: {map: {rA: 'A', rB: 'B', rC: 'C'}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(tree.groups.map((group) => group.recipes.length), [1, 1, 1]);
  assert.deepEqual(tree.groups.map((group) => group.workflowId), ['A', 'B', 'C']);
  assert.deepEqual(tree.groups.map((group) => ids(group.recipes)), [['rA'], ['rB'], ['rC']]);
  // 同一份配方不允许出现在两个组里（这就是截图的 bug）。
  const seen = tree.groups.flatMap((group) => ids(group.recipes));
  assert.equal(new Set(seen).size, seen.length);
});

test('冗余条目进 duplicateIds 而不是独立组', () => {
  // 同签名两条、primaries 指定 A：B 被标成冗余，但它仍是自己的组、只挂自己的配方。
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA'), recipe('rB')],
    attribution: {map: {rA: 'A', rB: 'B'}, pending: [], primaries: {'sig-a': 'A'}},
    needle: '',
  });
  assert.equal(tree.groups.length, 2, '被标记的条目不被吞掉：它还是自己的组');
  assert.deepEqual(tree.groups[0].duplicateIds, ['B'], '本体组里列出冗余条目');
  assert.deepEqual(tree.groups[1].duplicateIds, ['B'], '冗余组自己也在名单里（页面据此打「同签名副本」）');
  assert.deepEqual(ids(tree.groups[1].recipes), ['rB'], '冗余条目的配方按归属仍可见');
});

test('没有 primaries 时不乱标冗余', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA'), recipe('rB')],
    attribution: {map: {rA: 'A', rB: 'B'}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(tree.groups[0].duplicateIds, []);
  assert.deepEqual(tree.groups[1].duplicateIds, []);
});

test('找不到归属的配方进 pending，不挂到每组', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA'), recipe('rB'), recipe('rX')],
    attribution: {map: {rA: 'A', rB: 'B'}, pending: [{recipeId: 'rX', candidates: ['A', 'B']}], primaries: {}},
    needle: '',
  });
  assert.equal(tree.groups.every((group) => group.recipes.every((item) => item.id !== 'rX')), true);
  assert.equal(tree.pending.length, 1);
  assert.deepEqual(tree.pending[0], {recipeId: 'rX', candidates: ['A', 'B']});
});

test('配方进 pending 后不出现在任何组里（三条同签名也一样）', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B'), entry('C')],
    recipes: [recipe('rA'), recipe('rB'), recipe('rC'), recipe('rX')],
    attribution: {
      map: {rA: 'A', rB: 'B', rC: 'C'},
      pending: [{recipeId: 'rX', candidates: ['A', 'B', 'C']}],
      primaries: {},
    },
    needle: '',
  });
  assert.equal(tree.groups.some((group) => group.recipes.some((item) => item.id === 'rX')), false);
  assert.equal(tree.pending.length, 1);
});

test('服务端没给候选的孤儿配方也进 pending，候选按签名补出来', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA'), recipe('rX')],
    // rX 不在 map、也不在服务端 pending 里（旧宿主 / 快照过期）。
    attribution: {map: {rA: 'A'}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(ids(tree.groups[0].recipes), ['rA']);
  assert.deepEqual(tree.pending.map((row) => row.recipeId), ['rX']);
  assert.deepEqual(tree.pending[0].candidates, ['A', 'B'], '同签名的条目不唯一，按 id 罗列');
});

test('配方声明的 workflowId 优先于整库快照（防错挂）', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA', 'sig-a', {workflowId: 'B'})],
    attribution: {map: {rA: 'A'}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(ids(tree.groups[0].recipes), [], '快照说 A，原文说 B：听原文');
  assert.deepEqual(ids(tree.groups[1].recipes), ['rA']);
});

test('没有归属快照时（旧宿主）唯一同签名条目直接归它', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B', 'sig-b')],
    recipes: [recipe('rA'), recipe('rB', 'sig-b')],
    attribution: null as any,
    needle: '',
  });
  assert.deepEqual(ids(tree.groups[0].recipes), ['rA']);
  assert.deepEqual(ids(tree.groups[1].recipes), ['rB']);
  assert.deepEqual(tree.pending, []);
});

test('服务端候选 >= 2（真歧义）时不被「唯一同签名」兜底覆盖', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rX')],
    attribution: {map: {}, pending: [{recipeId: 'rX', candidates: ['A', 'B']}], primaries: {}},
    needle: '',
  });
  assert.deepEqual(tree.groups.map((group) => group.recipes), [[], []]);
  assert.deepEqual(tree.pending.map((row) => row.recipeId), ['rX']);
  assert.deepEqual(tree.pending[0].candidates, ['A', 'B']);
});

test('服务端候选为空（库条目里没有同签名条目）时，客户端唯一同签名条目照旧归位', () => {
  // 真实形状：配方挂在 recipe-base / 模板上，而服务端 entries 只来自库条目 → candidates: []。
  const tree = buildLibraryTree({
    library: [entry('wf-base-1', 'sig-only-recipe')],
    recipes: [recipe('r1', 'sig-only-recipe'), recipe('r2', 'sig-only-recipe'), recipe('r3', 'sig-only-recipe')],
    attribution: {
      map: {},
      pending: [
        {recipeId: 'r1', candidates: []},
        {recipeId: 'r2', candidates: []},
        {recipeId: 'r3', candidates: []},
      ],
      primaries: {},
    },
    needle: '',
  });
  assert.deepEqual(ids(tree.groups[0].recipes), ['r1', 'r2', 'r3'], '候选为空不是歧义：三条都归唯一同签名条目');
  assert.deepEqual(tree.pending, []);
});

test('删除确认要的签名级总数：同签名三条各一份时每组都是 3', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B'), entry('C')],
    recipes: [recipe('rA'), recipe('rB'), recipe('rC')],
    attribution: {map: {rA: 'A', rB: 'B', rC: 'C'}, pending: [], primaries: {'sig-a': 'A'}},
    needle: '',
  });
  assert.deepEqual(tree.groups.map((group) => group.recipeTotal), [1, 1, 1], '归属到本条的各一份');
  assert.deepEqual(tree.groups.map((group) => group.signatureRecipeTotal), [3, 3, 3], '签名下共三份：服务端删一条会连删三份');
});

test('签名级总数不受搜索影响、也不因归属落到别处而缩水', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [recipe('rA'), recipe('rB'), recipe('rX', 'sig-a', {workflowId: 'B'})],
    attribution: {map: {}, pending: [], primaries: {}},
    needle: 'A 工作流',
  });
  assert.deepEqual(tree.groups.map((group) => group.workflowId), ['A']);
  assert.equal(tree.groups[0].recipes.length, 0, '搜索过滤掉组内配方');
  assert.equal(tree.groups[0].signatureRecipeTotal, 3, '签名下三份：过滤不影响删除口径');
});

test('原文 workflowId 指向已删除的条目时退回快照归属', () => {
  const tree = buildLibraryTree({
    library: [entry('A')],
    recipes: [recipe('rA', 'sig-a', {workflowId: 'wf-gone'})],
    attribution: {map: {rA: 'A'}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(ids(tree.groups[0].recipes), ['rA']);
});

test('搜索词命中某组内一份配方时，该组仍显示，组内只留命中的', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B')],
    recipes: [
      recipe('rA1', 'sig-a', {label: '全身 · 3/4 侧'}),
      recipe('rA2', 'sig-a', {label: '半身 · 正面'}),
      recipe('rB1', 'sig-b', {label: '视频 · 走路'}),
    ],
    attribution: {map: {rA1: 'A', rA2: 'A', rB1: 'B'}, pending: [], primaries: {}},
    needle: '侧',
  });
  assert.deepEqual(tree.groups.map((group) => group.workflowId), ['A'], '父组不能因为过滤消失');
  assert.deepEqual(ids(tree.groups[0].recipes), ['rA1']);
  assert.equal(tree.groups[0].open, false);
});

test('组头命中但组内一份都没命中时，组头仍然显示', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B', 'sig-b')],
    recipes: [recipe('rA1'), recipe('rB1', 'sig-b')],
    attribution: {map: {rA1: 'A', rB1: 'B'}, pending: [], primaries: {}},
    needle: 'B 工作流',
  });
  assert.deepEqual(tree.groups.map((group) => group.workflowId), ['B']);
  assert.deepEqual(tree.groups[0].recipes, []);
});

test('组头与组内都不命中时整组过滤掉', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B', 'sig-b')],
    recipes: [recipe('rA1'), recipe('rB1', 'sig-b')],
    attribution: {map: {rA1: 'A', rB1: 'B'}, pending: [], primaries: {}},
    needle: 'zzz-不存在',
  });
  assert.deepEqual(tree.groups, []);
});

test('搜索词两端空白与大小写不影响匹配', () => {
  assert.equal(recipeMatches({id: 'r1', label: 'Krea2 分区'}, '  KREA2 '), true);
  assert.equal(recipeMatches({id: 'r1', label: 'Krea2 分区'}, 'krea2'), true);
  assert.equal(recipeMatches({id: 'r1', label: 'Krea2 分区'}, 'krea3'), false);
});

test('折叠状态仍按 node.id 记，open 原样透传', () => {
  const tree = buildLibraryTree({
    library: [entry('A'), entry('B', 'sig-b')],
    recipes: [recipe('rA1'), recipe('rB1', 'sig-b')],
    attribution: {map: {rA1: 'A', rB1: 'B'}, pending: [], primaries: {}},
    needle: '',
    openGroups: {A: true},
  });
  assert.equal(tree.groups[0].open, true);
  assert.equal(tree.groups[1].open, false);
});

test('空输入不抛错', () => {
  const tree = buildLibraryTree({library: [], recipes: [], attribution: null as any, needle: ''});
  assert.deepEqual(tree.groups, []);
  assert.deepEqual(tree.pending, []);
});

test('冗余判定只看库条目：模板不会被当成副本', () => {
  // 从模板存进库之后的真实形状：primaries 只来自库条目，模板不该被打成「同签名副本」。
  const tree = buildLibraryTree({
    library: [
      entry('Krea2-基础模板', 'sig-krea2', {source: 'template', name: 'Krea2 基础模板'}),
      entry('wf-lib1', 'sig-krea2', {name: '我的 Krea2'}),
    ],
    recipes: [recipe('r1', 'sig-krea2', {workflowId: 'wf-lib1'})],
    attribution: {map: {}, pending: [], primaries: {'sig-krea2': 'wf-lib1'}},
    needle: '',
  });
  assert.deepEqual(tree.groups.map((group) => group.workflowId), ['Krea2-基础模板', 'wf-lib1']);
  assert.deepEqual(tree.groups[0].duplicateIds, [], '模板在库条目桶里没有同签名兄弟');
  assert.deepEqual(tree.groups[1].duplicateIds, [], '库条目桶只有它自己');
});

test('库条目之间的冗余判定照常（模板同签名不干扰计数）', () => {
  const tree = buildLibraryTree({
    library: [
      entry('T', 'sig-a', {source: 'template'}),
      entry('A'),
      entry('B'),
    ],
    recipes: [recipe('rA'), recipe('rB')],
    attribution: {map: {rA: 'A', rB: 'B'}, pending: [], primaries: {'sig-a': 'A'}},
    needle: '',
  });
  const byId = new Map(tree.groups.map((group) => [group.workflowId, group]));
  assert.deepEqual(byId.get('A')!.duplicateIds, ['B'], '库桶里只有 A/B：B 是冗余');
  assert.deepEqual(byId.get('B')!.duplicateIds, ['B']);
  assert.deepEqual(byId.get('T')!.duplicateIds, [], '模板不进桶，也不会被标成副本');
});

test('0 节点条目（签名空）不参与冗余判定，也不吞配方', () => {
  const tree = buildLibraryTree({
    library: [entry('ui1', ''), entry('ui2', '')],
    recipes: [recipe('r1', '', {workflowId: 'ui1'})],
    attribution: {map: {}, pending: [], primaries: {}},
    needle: '',
  });
  assert.deepEqual(tree.groups.map((group) => group.duplicateIds), [[], []]);
  assert.deepEqual(ids(tree.groups[0].recipes), ['r1']);
});
