/**
 * comfy_recipe_save 的 workflowId 断言自检：描述里承诺「必须指向已存在的工作流」，
 * 这个参数就得真的存在、真的校验。不连 ComfyUI、不写真实 state。
 *
 *   node scripts/recipe-workflowid-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-recipe-wfid-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = ROOT;
console.log('临时目录：' + ROOT);

const { toolSet } = await import('../index.js');
const { saveLibrary } = await import('../comfy.js');
const { workflowSignature } = await import('../recipes.js');

const specOf = (definition) => (definition && definition.__spec ? definition.__spec : definition);
const save = specOf(toolSet().find((item) => item.name === 'comfy_recipe_save'));
assert.ok(save && typeof save.run === 'function', 'comfy_recipe_save 必须存在');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const WF = { '1': { class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64, batch_size: 1 } } };
const OTHER = {
  '1': { class_type: 'EmptyLatentImage', inputs: { width: 128, height: 64, batch_size: 1 } },
  '2': { class_type: 'ImageInvert', inputs: { image: ['1', 0] } },
};

await check('workflowId 指向不存在的工作流 → 404', async () => {
  await assert.rejects(
    () => save.run({ kind: 'image', name: 'wfid-missing', workflow: WF, workflowId: 'zzzznotexist' }),
    (error) => error.status === 404,
  );
});

await check('workflowId 与内联工作流签名不一致 → 400', async () => {
  const lib = saveLibrary({ name: 'wfid-lib', workflow: WF });
  await assert.rejects(
    () => save.run({ kind: 'image', name: 'wfid-mismatch', workflow: OTHER, workflowId: lib.id }),
    (error) => error.status === 400,
  );
});

await check('workflowId 一致 → 保存成功（库 id / 大写 id / wf-签名 三种写法）', async () => {
  const lib = saveLibrary({ name: 'wfid-lib-2', workflow: WF });
  const signature = workflowSignature(WF);
  const byId = await save.run({ kind: 'image', name: 'wfid-ok-id', workflow: WF, workflowId: lib.id });
  assert.equal(byId.status, 'saved');
  const byUpper = await save.run({ kind: 'image', name: 'wfid-ok-upper', workflow: WF, workflowId: lib.id.toUpperCase() });
  assert.equal(byUpper.status, 'saved');
  const bySig = await save.run({ kind: 'image', name: 'wfid-ok-sig', workflow: WF, workflowId: 'wf-' + signature });
  assert.equal(bySig.status, 'saved');
});

await check('不传 workflowId 仍可保存（向后兼容）', async () => {
  const out = await save.run({ kind: 'image', name: 'wfid-none', workflow: WF });
  assert.equal(out.status, 'saved');
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');
