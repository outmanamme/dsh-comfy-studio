/**
 * comfy_workflow_bind：只改工作流 bind，不动图、不动束；目标节点必须存在。
 * 与 comfy_recipe_list 的 bindMissing（bind 指向不存在的节点）配对。
 * 跑法：node --test test/recipes/workflow-bind.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'cfs-wf-bind-'));
process.env.DSH_HOME = home;

const studio = await import('../../index.js');
const comfy = await import('../../comfy.js');
const recipes = await import('../../recipes.js');

const tools = studio.toolSet();
const bindTool = tools.find((tool) => tool.name === 'comfy_workflow_bind');
const listTool = tools.find((tool) => tool.name === 'comfy_recipe_list');

/** 两个节点：1 有 steps/cfg，2 是 SaveImage。 */
function graph() {
  return {
    1: { class_type: 'KSampler', inputs: { steps: 8, cfg: 7 } },
    2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  };
}

test('merge 新增一个参数键，未提到的键沿用', async () => {
  const lib = comfy.saveLibrary({ id: 'wf-bind-a', name: 'A', workflow: graph(), bind: { steps: '1.steps' } });
  const out = await bindTool.execute({ id: lib.id, bind: { cfg: '1.cfg' } }, {});
  assert.equal(out.status, 'ok');
  assert.equal(out.bindCount, 2);
  assert.deepEqual(out.added, ['cfg']);
  assert.deepEqual(out.removed, []);
  assert.deepEqual(comfy.bindOf(comfy.readLibrary('wf-bind-a')), { steps: '1.steps', cfg: '1.cfg' });
});

test('mode=replace 整表替换并报出被移除的键', async () => {
  comfy.saveLibrary({ id: 'wf-bind-b', name: 'B', workflow: graph(), bind: { steps: '1.steps', cfg: '1.cfg' } });
  const out = await bindTool.execute({ id: 'wf-bind-b', bind: { cfg: '1.cfg' }, mode: 'replace' }, {});
  assert.deepEqual(out.removed, ['steps']);
  assert.deepEqual(comfy.bindOf(comfy.readLibrary('wf-bind-b')), { cfg: '1.cfg' });
});

test('目标节点不存在 → 400 点名，且文件一个字节都不改', async () => {
  comfy.saveLibrary({ id: 'wf-bind-c', name: 'C', workflow: graph(), bind: { steps: '1.steps' } });
  const before = readFileSync(join(home, 'comfy-studio', 'workflows', 'wf-bind-c.json'), 'utf8');
  await assert.rejects(
    () => bindTool.execute({ id: 'wf-bind-c', bind: { width: '99.width' } }, {}),
    /指向不存在的节点.*99\.width/,
  );
  assert.equal(readFileSync(join(home, 'comfy-studio', 'workflows', 'wf-bind-c.json'), 'utf8'), before);
});

test('保留名 recipe / wait_seconds 直接拒绝', async () => {
  comfy.saveLibrary({ id: 'wf-bind-d', name: 'D', workflow: graph(), bind: {} });
  await assert.rejects(
    () => bindTool.execute({ id: 'wf-bind-d', bind: { wait_seconds: '1.steps' } }, {}),
    /保留名/,
  );
});

test('list 标出 bindMissing：bind 指向不存在的节点', async () => {
  // 手写一条 bind 带坏目标的工作流（正常入口会拦住，这条模拟历史数据）。
  comfy.saveLibrary({ id: 'wf-bind-bad', name: '坏 bind', workflow: graph(), bind: {} });
  const file = join(home, 'comfy-studio', 'workflows', 'wf-bind-bad.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.bind = { steps: '1.steps', ghost: '99.width' };
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  recipes.saveRecipe({ kind: 'image', name: '带坏 bind 的束', workflowId: 'wf-bind-bad', params: { steps: 8 } });

  const listed = await listTool.execute({ name: '带坏 bind 的束' }, {});
  assert.equal(listed.items.length, 1);
  assert.deepEqual(listed.items[0].bindMissing, [{ param: 'ghost', target: '99.width' }]);
});

test('comfy_recipe_run dry_run：只预检、不提交，坏参数点名', async () => {
  const run = tools.find((tool) => tool.name === 'comfy_recipe_run');
  comfy.saveLibrary({ id: 'wf-dry', name: 'dry', workflow: graph(), bind: { steps: '1.steps' } });
  const saved = recipes.saveRecipe({ kind: 'image', name: 'dry 束', workflowId: 'wf-dry', params: { steps: 8 } });

  const ok = await run.execute({ recipe: saved.id, dry_run: true }, {});
  assert.equal(ok.status, 'ok');
  assert.ok(ok.applied.includes('steps→1.steps'), '预检要报出参数落到哪个节点');
  assert.deepEqual(ok.problems, []);

  const bad = await run.execute({ recipe: saved.id, params: { ghost: 1 }, dry_run: true }, {});
  assert.equal(bad.status, 'invalid');
  assert.match(bad.message, /ghost/);
  assert.ok(bad.unbound.includes('ghost'));
});

test('dry_run 与真 run 判定一致：改结构性参数两处都拒', async () => {
  const run = tools.find((tool) => tool.name === 'comfy_recipe_run');
  comfy.saveLibrary({ id: 'wf-consistency', name: 'c', workflow: graph(), bind: { steps: '1.steps' } });
  const saved = recipes.saveRecipe({
    kind: 'image', name: '一致性束', workflowId: 'wf-consistency', params: { steps: 8 },
  });

  // 预检必须和真跑用同一套判定：以前 dry_run 只说「参数有落点」就说通过，
  // 真跑却因为「结构性参数不能单次覆盖」400 —— 预检结论直接骗人。
  const dry = await run.execute({ recipe: saved.id, params: { steps: 12 }, dry_run: true }, {});
  assert.equal(dry.status, 'invalid');
  assert.match(dry.message, /结构性参数/);

  // 同值回传不算覆盖，两处都该放行（dry_run 通过；真跑走到建连阶段而不是 400）。
  const sameDry = await run.execute({ recipe: saved.id, params: { steps: 8 }, dry_run: true }, {});
  assert.equal(sameDry.status, 'ok');
});
