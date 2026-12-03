/**
 * 参数束端到端（纯文件层）：撞键复用 / 别名 / 名称模糊查 / 工作流结构冻结 / 运行时白名单。
 * 跑法：node --test test/recipes/bundle-flow.test.mjs
 *
 * 用临时 DSH_HOME 隔离：comfy.js 在模块加载时读环境变量，所以必须先设再动态 import。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'cfs-bundle-'));
process.env.DSH_HOME = home;

const comfy = await import('../../comfy.js');
const recipes = await import('../../recipes.js');

/** 一张最小的 API 格式图：一个采样节点 + 一个保存节点。 */
function graph({ steps = 8, width = 1024 } = {}) {
  return {
    1: { class_type: 'KSampler', inputs: { steps, cfg: 7, seed: 1 } },
    2: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'x' } },
  };
}

test('同一工作流 + 同一组参数 → 同一条束（撞键复用，名字进别名）', () => {
  const lib = comfy.saveLibrary({
    name: 'krea2-ref',
    workflow: graph(),
    bind: { steps: '1.steps', width: '1.width' },
  }, { newCopy: true });
  assert.ok(lib.id);

  const first = recipes.saveRecipe({
    kind: 'image',
    name: '基准 8 步',
    workflowId: lib.id,
    params: { steps: 8, width: 1024, prompt: '雪山' },
  });
  assert.equal(first.matched, false);

  // 参数写法不同（"8" / 1024.0）但归一后相同：必须命中同一条。
  const second = recipes.saveRecipe({
    kind: 'image',
    name: '另一个名字',
    workflowId: lib.id,
    params: { steps: '8', width: '1024', prompt: '换一个提示词' },
  });
  assert.equal(second.id, first.id);
  assert.equal(second.matched, true);
  assert.equal(second.name, '基准 8 步', '撞键不覆盖既有名字');
  assert.ok(second.aliases.includes('另一个名字'));

  const files = readdirSync(join(home, 'comfy-studio', 'recipes', 'image')).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 1, '撞键不产生第二个文件');
});

test('结构性参数变一个就是新束', () => {
  const lib = comfy.saveLibrary({ name: 'w2', workflow: graph({ steps: 4 }) }, { newCopy: true });
  const a = recipes.saveRecipe({ kind: 'image', name: 'a', workflowId: lib.id, params: { steps: 4 } });
  const b = recipes.saveRecipe({ kind: 'image', name: 'b', workflowId: lib.id, params: { steps: 6 } });
  assert.notEqual(a.id, b.id);
});

test('提示词/种子不进唯一键，只作为运行时默认值', () => {
  const lib = comfy.saveLibrary({ name: 'w3', workflow: graph({ steps: 2 }) }, { newCopy: true });
  const a = recipes.saveRecipe({ kind: 'image', name: 'p1', workflowId: lib.id, params: { steps: 2, prompt: '猫' } });
  const b = recipes.saveRecipe({ kind: 'image', name: 'p2', workflowId: lib.id, params: { steps: 2, prompt: '狗', seed: 99 } });
  assert.equal(a.id, b.id);
  const full = recipes.readRecipe(a.id);
  assert.deepEqual(full.params, { steps: 2 });
  assert.equal(full.defaults.prompt, '猫');
});

test('按名称模糊查命中集合，exact 要求唯一', () => {
  const lib = comfy.saveLibrary({ name: 'w4', workflow: graph({ steps: 3 }) }, { newCopy: true });
  recipes.saveRecipe({ kind: 'image', name: '风景 1024', workflowId: lib.id, params: { steps: 3, cfg: 7 } });
  recipes.saveRecipe({ kind: 'image', name: '风景 1536', workflowId: lib.id, params: { steps: 3, cfg: 9 } });

  const fuzzy = recipes.listRecipes({ name: '风景' });
  assert.equal(fuzzy.items.length, 2);
  assert.throws(() => recipes.resolveRecipeRef('风景'), /命中 2 条/);
  const exact = recipes.resolveRecipeRef('风景 1024');
  assert.equal(exact.name, '风景 1024');
});

test('束回显工作流 bind，且缺 bind 时按节点 widget 自动推导', () => {
  const lib = comfy.saveLibrary({
    name: 'w5', workflow: graph({ steps: 5 }), bind: { steps: '1.steps' },
  }, { newCopy: true });
  const saved = recipes.saveRecipe({ kind: 'image', name: 'b', workflowId: lib.id, params: { steps: 5 } });
  const full = recipes.readRecipe(saved.id);
  assert.deepEqual(full.bind, { steps: '1.steps' });
  assert.equal(full.workflowId, lib.id);
  assert.equal(full.stale, false);

  const bare = comfy.saveLibrary({ name: 'w6', workflow: graph({ steps: 7 }) }, { newCopy: true });
  const auto = recipes.readRecipe(recipes.saveRecipe({ kind: 'image', name: 'auto', workflowId: bare.id, params: { steps: 7 } }).id);
  // 参数名优先用裸输入名：同名输入只在一个节点出现时叫 steps，多个节点都有时才加节点前缀。
  assert.equal(auto.bind.steps, '1.steps');
  assert.equal(auto.bind.cfg, '1.cfg');
});

test('工作流结构不允许覆盖：同 id 改节点 → 400 并点名新建', () => {
  const lib = comfy.saveLibrary({ name: 'frozen', workflow: graph() }, { newCopy: true });
  assert.doesNotThrow(() => comfy.saveLibrary({ id: lib.id, name: 'frozen', workflow: graph({ steps: 40 }) }, {}));
  const changed = { ...graph(), 3: { class_type: 'Upscale', inputs: {} } };
  assert.throws(
    () => comfy.saveLibrary({ id: lib.id, name: 'frozen', workflow: changed }),
    /结构不允许覆盖/,
  );
});

test('运行时只放行白名单覆盖，结构性参数直接拒绝', async () => {
  const lib = comfy.saveLibrary({ name: 'run', workflow: graph(), bind: { steps: '1.steps', width: '1.width' } }, { newCopy: true });
  const saved = recipes.saveRecipe({ kind: 'image', name: 'r', workflowId: lib.id, params: { steps: 8, width: 1024 } });
  await assert.rejects(
    () => recipes.runRecipe({ recipe: saved.id, steps: 12 }),
    /结构性参数，不能单次覆盖/,
  );
});

test('旧 id 别名表：按旧 id 能读到新束', () => {
  const lib = comfy.saveLibrary({ name: 'alias', workflow: graph({ steps: 9 }) }, { newCopy: true });
  const saved = recipes.saveRecipe({ kind: 'image', name: '旧名', workflowId: lib.id, params: { steps: 9 } });
  mkdirSync(join(home, 'comfy-studio', 'recipes'), { recursive: true });
  writeFileSync(join(home, 'comfy-studio', 'recipes', '_migration.json'), JSON.stringify({ map: { oldabc123: saved.id } }));
  assert.equal(recipes.readRecipe('oldabc123').id, saved.id);
});

test('结构冻结拦住「参数值被改成连线」（第二种拓扑变化）', () => {
  const lib = comfy.saveLibrary({ name: 'w-link', workflow: graph({ steps: 3 }) }, { newCopy: true });
  const linked = graph({ steps: 3 });
  linked['1'].inputs.steps = ['2', 0];
  assert.throws(
    () => comfy.saveLibrary({ id: lib.id, name: 'w-link', workflow: linked }),
    /结构不允许覆盖/,
  );
  const diff = comfy.topologyDiff(graph({ steps: 3 }), linked);
  assert.equal(diff.same, false, '值变连线必须被认成不同拓扑');
  assert.match(JSON.stringify(diff.changed), /新增连线 steps/);
});

test('参数在 bind 里没有落点时拒绝保存（不许存死参数）', () => {
  const lib = comfy.saveLibrary({
    name: 'w-bind', workflow: graph({ steps: 2 }), bind: { steps: '1.steps' },
  }, { newCopy: true });
  assert.throws(
    () => recipes.saveRecipe({ kind: 'image', name: '死参数', workflowId: lib.id, params: { not_a_param: 1 } }),
    /没有落点/,
  );
});

test('运行期把整张表单原样回传（结构性键同值）不算覆盖，真改才拒', async () => {
  const lib = comfy.saveLibrary({
    name: 'w-form', workflow: graph({ steps: 6 }), bind: { steps: '1.steps', cfg: '1.cfg' },
  }, { newCopy: true });
  const saved = recipes.saveRecipe({ kind: 'image', name: 'form', workflowId: lib.id, params: { steps: 6, cfg: 7 } });
  // 同值 + 提示词：白名单放行，继续走到建连阶段（离线时是 503，不是 400）。
  await assert.rejects(
    () => recipes.runRecipe({ recipe: saved.id, steps: 6, cfg: 7, prompt: '猫' }),
    (error) => error.status !== 400,
  );
  await assert.rejects(
    () => recipes.runRecipe({ recipe: saved.id, steps: 9 }),
    /结构性参数，不能单次覆盖/,
  );
});

test('空值统一当缺省：不写节点、不算 unbound（seed:"" 不许变成 0）', () => {  const recipe = {
    id: 'empty-probe',
    workflow: { 1: { class_type: 'KSampler', inputs: { seed: 42, steps: 20 } } },
    bind: { seed: '1.seed', steps: '1.steps' },
  };
  for (const empty of ['', null, [], {}, '   ']) {
    const bound = recipes.applyBind(recipe, { seed: empty });
    assert.equal(
      bound.workflow['1'].inputs.seed,
      42,
      JSON.stringify(empty) + ' 应当视为缺省，节点保留原值',
    );
    assert.ok(bound.skipped.includes('seed'), JSON.stringify(empty) + ' 应当记进 skipped');
    assert.ok(!bound.applied.some((item) => item.param === 'seed'), JSON.stringify(empty) + ' 不该被写进节点');
    assert.deepEqual(bound.unbound, [], JSON.stringify(empty) + ' 不该被当成未绑定参数');
  }
  // undefined 依旧走 skipped
  assert.ok(recipes.applyBind(recipe, { seed: undefined }).skipped.includes('seed'));
});

test('表单默认值取 defaults：不显示节点里烘死的旧值', () => {
  const lib = comfy.saveLibrary({
    name: 'w-defaults',
    workflow: {
      1: { class_type: 'KSampler', inputs: { steps: 20, prompt: 'BAKED' } },
      2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    },
    bind: { steps: '1.steps', prompt: '1.prompt' },
  }, { newCopy: true });
  const saved = recipes.saveRecipe({
    kind: 'image',
    name: '带默认值的束',
    workflowId: lib.id,
    params: { steps: 8, prompt: '猫' },
  });
  const full = recipes.readRecipe(saved.id);
  assert.deepEqual(full.params, { steps: 8 }, '结构性参数只有 steps');
  assert.deepEqual(full.defaults, { prompt: '猫' }, 'prompt 进 defaults');
  const promptField = full.ui.fields.find((field) => field.key === 'prompt');
  assert.ok(promptField, '表单里必须有 prompt 字段');
  assert.equal(promptField.default, '猫', '默认值应是 defaults 里的值，而不是节点里的 BAKED');
});
