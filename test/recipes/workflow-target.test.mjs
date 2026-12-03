/**
 * 参数束的目标工作流规则（2026-11-24 重构后）。
 *
 * 锁定：
 *  1. 无 workflowId 但有图 → 按拓扑挂到既有工作流（参数不同也算同一张图）；
 *  2. 一条同拓扑条目都没有 → 新建一条容器工作流，再把束挂上去；
 *  3. 容器只建一次：第二份同拓扑的束复用它；
 *  4. newCopy / new_copy 强制新建容器，不复用；
 *  5. 不同 kind 的同一张图也是两条束（唯一性作用域含 kind）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-bundle-target-'));
process.env.DSH_HOME = sandbox;

const recipes = await import('../../recipes.js');
const comfy = await import('../../comfy.js');
const studio = await import('../../index.js');
const { workflowSignature } = await import('../../signature.js');

const { RECIPES_DIR, readRecipe } = recipes;
const { LIBRARY_DIR, listLibrary, readLibrary } = comfy;
const { saveRecipeCore } = studio;

assert.equal(RECIPES_DIR, join(sandbox, 'comfy-studio', 'recipes'));
assert.equal(LIBRARY_DIR, join(sandbox, 'comfy-studio', 'workflows'));

function graph(width, loraName) {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width } },
    '2': { class_type: 'UNETLoader', inputs: { unet_name: loraName } },
  };
}

const base = graph(768, 'a.safetensors');
const variant = graph(512, 'b.safetensors');

test('参数不同但拓扑相同 → 挂到同一条既有工作流', () => {
  assert.equal(workflowSignature(base), workflowSignature(variant), '前提：改参数与 lora 名不改签名');
  const first = saveRecipeCore({ kind: 'image', name: 'target-a', workflow: base, params: { width: 768 } });
  const second = saveRecipeCore({ kind: 'image', name: 'target-b', workflow: variant, params: { width: 512 } });
  assert.equal(first.saved.workflowId, second.saved.workflowId);
  assert.equal(listLibrary().filter((item) => item.name === 'target-b').length, 0, '不该为第二条束再造工作流');
});

test('一条同拓扑条目都没有时：新建容器工作流，名字用束名', () => {
  const fresh = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
    '2': { class_type: 'VAEDecode', inputs: {} },
  };
  const saved = saveRecipeCore({ kind: 'image', name: 'orphan', label: '孤儿束', workflow: fresh, params: { text: 'x' } });
  const entry = readLibrary(saved.saved.workflowId);
  assert.equal(workflowSignature(entry.workflow), workflowSignature(fresh));
  assert.equal(entry.name, '孤儿束', '容器条目用束名命名，便于在库里认出');
});

test('容器工作流只建一次：第二份同拓扑束复用它', () => {
  const fresh = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
    '2': { class_type: 'VAEDecode', inputs: {} },
  };
  const a = saveRecipeCore({ kind: 'image', name: 'orphan-1', workflow: fresh, params: { text: 'x' } });
  const before = listLibrary().length;
  const b = saveRecipeCore({ kind: 'image', name: 'orphan-2', workflow: fresh, params: { text: 'y' } });
  assert.equal(a.saved.workflowId, b.saved.workflowId);
  assert.equal(listLibrary().length, before, '复用同拓扑条目时不该新增库条目');
});

test('new_copy 强制新建容器条目', () => {
  const created = saveRecipeCore({ kind: 'image', name: 'dup-a', workflow: base, params: { width: 768 } });
  const before = listLibrary().length;
  const duplicated = saveRecipeCore({
    kind: 'image', name: 'dup-b', workflow: base, params: { width: 512 }, new_copy: true,
  });
  assert.equal(listLibrary().length, before + 1, '强制新建必须多一条库条目');
  assert.notEqual(duplicated.saved.workflowId, created.saved.workflowId);
  assert.equal(workflowSignature(readLibrary(duplicated.saved.workflowId).workflow), workflowSignature(base));
});

test('同一张图不同 kind 是两条束', () => {
  const a = saveRecipeCore({ kind: 'image', name: 'k-image', workflow: base, params: { width: 768 } });
  const b = saveRecipeCore({ kind: 'video', name: 'k-video', workflow: base, params: { width: 768 } });
  assert.notEqual(a.saved.id, b.saved.id);
  assert.equal(readRecipe(b.saved.id).kind, 'video');
});
