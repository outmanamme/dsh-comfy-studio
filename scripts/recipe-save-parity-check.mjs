/**
 * 配方保存的一致性自检：HTTP POST /recipe/save 与工具 comfy_recipe_save 必须走同一套逻辑。
 * 两边的差别只允许是「回执怎么组装」，校验、写盘、ui 推导不许有第二套。
 *
 *   node scripts/recipe-save-parity-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-recipe-parity-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = ROOT;
console.log('临时目录：' + ROOT);

const { saveRecipeCore, toolSet } = await import('../index.js');
const { saveLibrary } = await import('../comfy.js');
const { loadRecipes, workflowSignature } = await import('../recipes.js');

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
const UI = { version: 1, fields: [{ key: 'seed', label: '种子', type: 'seed', default: 7, bind: '1.width' }] };
const readRecipe = (id) => JSON.parse(readFileSync(join(ROOT, 'comfy-studio', 'recipes', 'image', id + '.json'), 'utf8'));
const readRecipeUi = (id) => readRecipe(id).ui;

await check('不传 ui：core 按配方推导一份并落盘（两条入口同一行为）', async () => {
  const out = await saveRecipeCore({ kind: 'image', name: 'parity-derived', workflow: WF, bind: { seed: '1.width' }, params: { seed: 7 } });
  assert.equal(out.derivedUi, true);
  assert.ok(out.ui.fields.length > 0, '必须推导出字段');
  assert.ok(readRecipe(out.saved.id).ui, 'ui 必须落进同一份配方文件');
  assert.deepEqual(readRecipeUi(out.saved.id).fields.map((f) => f.key), out.ui.fields.map((f) => f.key));
});

await check('传了 ui：原样落盘，不覆盖调用方给的表单', async () => {
  const out = await saveRecipeCore({ kind: 'image', name: 'parity-explicit', workflow: WF, ui: UI });
  assert.equal(out.derivedUi, false);
  assert.deepEqual(readRecipeUi(out.saved.id).fields.map((f) => f.key), ['seed']);
  assert.equal(readRecipeUi(out.saved.id).fields[0].label, '种子');
});

await check('workflowId 指向不存在的工作流 → 404（两个入口同一条校验）', async () => {
  // saveRecipeCore 是同步的：校验在写盘前就抛，用 throws 而不是 rejects。
  assert.throws(
    () => saveRecipeCore({ kind: 'image', name: 'parity-missing', workflow: WF, workflowId: 'zzzznotexist' }),
    (error) => error.status === 404,
  );
});

await check('workflowId 与内联工作流签名不一致 → 400', async () => {
  const lib = saveLibrary({ name: 'parity-lib', workflow: WF });
  assert.throws(
    () => saveRecipeCore({ kind: 'image', name: 'parity-mismatch', workflow: OTHER, workflowId: lib.id }),
    (error) => error.status === 400,
  );
});

await check('工具入口与 core 落盘结果一致（同名覆盖后 baseSig/bind 相同）', async () => {
  const tool = toolSet().find((item) => item.name === 'comfy_recipe_save');
  const spec = tool && tool.__spec ? tool.__spec : tool;
  const viaCore = await saveRecipeCore({ kind: 'image', name: 'parity-same', workflow: WF, bind: { seed: '1.width' } });
  const before = readRecipe(viaCore.saved.id);
  const viaTool = await spec.run({ kind: 'image', name: 'parity-same', workflow: WF, bind: { seed: '1.width' } });
  const after = readRecipe(viaCore.saved.id);
  assert.equal(viaTool.status, 'saved');
  assert.equal(viaTool.id, before.id, '同一 kind+name 必须派生同一个 id');
  assert.equal(after.baseSig, workflowSignature(WF));
  assert.deepEqual(after.bind, before.bind);
  assert.equal(loadRecipes({ kind: 'image' }).filter((r) => r.name === 'parity-same').length, 1, '同名不得产生第二份');
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');
