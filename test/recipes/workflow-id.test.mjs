/**
 * 参数束的落盘形状与归属（2026-11-24 参数束重构后）。
 *
 * 契约：
 *  1. 束文件必备 workflowId；不存节点图、不存 bind（图与 bind 在工作流上）。
 *  2. 保存后 readRecipe 能读回同一个 workflowId，且磁盘原文里就是它（不是内存幻觉）。
 *  3. 显式 workflowId + 结构不一致 → 400，且不落盘。
 *  4. 传图但不传 workflowId：按拓扑找既有工作流，找不到才新建（同一张图只有一条工作流）。
 *  5. 结构不同的图 → 换一条工作流，不覆盖原工作流。
 *
 * 隔离：先指 DSH_HOME 再动态 import（STATE_DIR 在模块求值时算死）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-bundle-wfid-'));
process.env.DSH_HOME = sandbox;

const recipes = await import('../../recipes.js');
const comfy = await import('../../comfy.js');
const studio = await import('../../index.js');
const { workflowSignature } = await import('../../signature.js');

const { RECIPES_DIR, readRecipe, recipeDir, saveRecipe } = recipes;
const { LIBRARY_DIR, listLibrary, readLibrary } = comfy;
const { saveRecipeCore } = studio;

assert.equal(RECIPES_DIR, join(sandbox, 'comfy-studio', 'recipes'), 'RECIPES_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(LIBRARY_DIR, join(sandbox, 'comfy-studio', 'workflows'), 'LIBRARY_DIR 必须落在本用例的临时 sandbox 内');

/** 完整节点图：两个节点、一条连线、两个标量参数。 */
const shellGraph = {
  '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width: 768 } },
  '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
};

/** 同拓扑、只改参数值。 */
const paramOnlyGraph = {
  '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width: 512 } },
  '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
};

/** 结构不同的另一张图。 */
const restructuredGraph = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
  '2': { class_type: 'VAEDecode', inputs: {} },
};

function diskBundle(id, kind = 'image') {
  return JSON.parse(readFileSync(join(recipeDir(kind), id + '.json'), 'utf8'));
}

test('落盘带 workflowId 且不存节点图 / bind', () => {
  const saved = saveRecipeCore({ kind: 'image', name: 'r1', workflow: shellGraph, params: { width: 768 } });
  const data = diskBundle(saved.saved.id);
  assert.equal(data.workflowId, saved.saved.workflowId);
  assert.equal(Object.hasOwn(data, 'workflow'), false, '束不存节点图');
  assert.equal(Object.hasOwn(data, 'bind'), false, '束不存 bind');
  assert.equal(readRecipe(saved.saved.id).workflowId, saved.saved.workflowId);
});

test('同一张图（拓扑相同、参数不同）只建一条工作流，多束共享', () => {
  const a = saveRecipeCore({ kind: 'image', name: 'r2a', workflow: shellGraph, params: { width: 768 } });
  const b = saveRecipeCore({ kind: 'image', name: 'r2b', workflow: paramOnlyGraph, params: { width: 512 } });
  assert.equal(a.saved.workflowId, b.saved.workflowId);
  assert.notEqual(a.saved.id, b.saved.id, '参数不同就是两条束');
  const sameTopology = listLibrary().filter((item) => workflowSignature(readLibrary(item.id).workflow) === workflowSignature(shellGraph));
  assert.equal(sameTopology.length, 1, '同拓扑工作流只有一条');
});

test('结构不同的图 → 换一条工作流，不覆盖原工作流', () => {
  const first = saveRecipeCore({ kind: 'image', name: 'r3', workflow: shellGraph, params: { width: 768 } });
  const second = saveRecipeCore({ kind: 'image', name: 'r4', workflow: restructuredGraph, params: { text: 'x' } });
  assert.notEqual(second.saved.workflowId, first.saved.workflowId);
  const entry = readLibrary(second.saved.workflowId);
  assert.equal(workflowSignature(entry.workflow), workflowSignature(restructuredGraph));
});

test('显式 workflowId + 结构不一致 → 400 且不落盘', () => {
  const created = saveRecipeCore({ kind: 'image', name: 'r5', workflow: shellGraph, params: { width: 768 } });
  const before = listLibrary().length;
  assert.throws(
    () => saveRecipeCore({ kind: 'image', name: 'r6', workflow: restructuredGraph, workflowId: created.saved.workflowId, params: { text: 'y' } }),
    (error) => error.status === 400,
  );
  assert.equal(listLibrary().length, before, '拒绝写盘时不该新增工作流');
  assert.equal(recipes.listRecipes({ name: 'r6' }).items.length, 0, '拒绝写盘时不该新增束');
});

test('显式 workflowId 优先：只给 id 就能建束', () => {
  const created = saveRecipeCore({ kind: 'image', name: 'r7', workflow: shellGraph, params: { width: 768 } });
  const again = saveRecipeCore({ kind: 'image', name: 'r8', workflowId: created.saved.workflowId, params: { width: 2048 } });
  assert.equal(again.saved.workflowId, created.saved.workflowId);
  assert.equal(readRecipe(again.saved.id).workflowId, created.saved.workflowId);
});

test('直接调 saveRecipe 缺 workflowId 且无图 → 400（束必须属于工作流）', () => {
  assert.throws(() => saveRecipe({ kind: 'image', name: 'no-wf', params: {} }), (error) => error.status === 400);
});
