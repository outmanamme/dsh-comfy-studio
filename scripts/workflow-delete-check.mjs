/**
 * 删除工作流 / 级联删配方自检：夹具全在系统临时目录（DSH_HOME 指过去），
 * 真实 ~/.dsh/comfy-studio 一个字节都不动。
 * 覆盖：库条目连配方一起删、recipes:'keep' 只删本体、recipe-base 只删整组配方、
 *       不同签名不误删、单份配方删除、坏配方文件不挡批量、404 与空 id 口径。
 *
 *   node scripts/workflow-delete-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-wf-delete-check-' + process.pid);
const HOME = join(ROOT, 'home');
mkdirSync(join(HOME, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = HOME;
console.log('临时目录：' + ROOT);

const { LIBRARY_DIR, saveLibrary } = await import('../comfy.js');
const { saveRecipe, loadRecipes, workflowSignature } = await import('../recipes.js');
const { deleteOneRecipe, deleteWorkflowWithRecipes } = await import('../studio-deletion.js');

const graphA = {
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'hello', clip: ['1', 1] } },
  '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'x' } },
};
const graphB = { '1': { class_type: 'PreviewImage', inputs: {} } };
const sigA = workflowSignature(graphA);
const sigB = workflowSignature(graphB);
assert.notEqual(sigA, sigB, '两张夹具图必须签名不同');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const recipeIds = () => loadRecipes({ slim: true }).map((item) => item.id);
const makeWorkflow = (id, workflow = graphA) => saveLibrary({ id, name: '夹具 ' + id, workflow });
const makeRecipe = (name, workflow, kind = 'image') => saveRecipe({ kind, name, workflow });
// 库目录由 comfy.js 决定（STATE_DIR/workflows）：脚本不猜目录名，之前猜成 library 让断言假通过过。
const libFile = (id) => join(LIBRARY_DIR, id + '.json');

// ---- 夹具 ----
const libA = makeWorkflow('wf-test-a').id;
makeWorkflow('wf-test-b', graphB);
const rA1 = makeRecipe('cascade-a1', graphA).id;
const rA2 = makeRecipe('cascade-a2', graphA, 'video').id;
const rB1 = makeRecipe('keep-b1', graphB).id;
assert.deepEqual(recipeIds().sort(), [rA1, rA2, rB1].sort(), '夹具应恰好 3 份配方');

check('recipes:keep 只删工作流本体，配方全留', () => {
  const result = deleteWorkflowWithRecipes(libA, { recipes: 'keep' });
  assert.equal(result.workflowDeleted, true);
  assert.deepEqual(result.recipes.ids.sort(), [rA1, rA2].sort());
  assert.equal(result.recipes.removed.length, 0);
  assert.match(result.message, /保留 2 份配方/);
  assert.equal(existsSync(libFile(libA)), false);
  assert.deepEqual(recipeIds().sort(), [rA1, rA2, rB1].sort());
});

check('同一张图有第二个库条目时，回执点名它（配方按签名归属，分不到条目）', () => {
  makeWorkflow(libA);
  makeWorkflow('wf-test-a2');
  const result = deleteWorkflowWithRecipes(libA);
  assert.equal(result.siblingsRemaining, 1);
  assert.match(result.message, /同一张图还有 1 个库条目/);
  // 收尾：把同签名的兄弟条目删掉，后面的用例回到只剩一套夹具
  deleteWorkflowWithRecipes('wf-test-a2', { recipes: 'keep' });
});

check('默认连带删除同签名配方，别的签名不动', () => {
  makeWorkflow(libA);
  // 上一条用例把同签名的配方删掉了：同名重建回到同一批 id（id = sha256(kind:name) 前 16 位）。
  makeRecipe('cascade-a1', graphA);
  makeRecipe('cascade-a2', graphA, 'video');
  const result = deleteWorkflowWithRecipes(libA);
  assert.equal(result.workflowDeleted, true);
  assert.deepEqual(result.recipes.removed.map((item) => item.id).sort(), [rA1, rA2].sort());
  assert.equal(result.recipes.failed.length, 0);
  assert.match(result.message, /同时删除 2 份配方/);
  assert.equal(existsSync(libFile(libA)), false);
  assert.deepEqual(recipeIds(), [rB1]);
});

check('recipe-base（wf-<签名>）删整组配方，其余不动', () => {
  const rA3 = makeRecipe('cascade-a3', graphA).id;
  const result = deleteWorkflowWithRecipes('wf-' + sigA);
  assert.equal(result.workflowDeleted, false);
  assert.deepEqual(result.recipes.removed.map((item) => item.id), [rA3]);
  assert.deepEqual(recipeIds(), [rB1]);
});

check('同一张图重新挂回库条目后仍能按签名删干净', () => {
  const libC = makeWorkflow('wf-test-c').id;
  const rC1 = makeRecipe('cascade-c1', graphA).id;
  const result = deleteWorkflowWithRecipes(libC);
  assert.deepEqual(result.recipes.removed.map((item) => item.id), [rC1]);
  assert.equal(existsSync(libFile(libC)), false);
});

check('单份配方删除，重复删是 404', () => {
  const removed = deleteOneRecipe(rB1);
  assert.equal(removed.deleted, true);
  assert.equal(removed.kind, 'image');
  assert.deepEqual(recipeIds(), []);
  assert.throws(() => deleteOneRecipe(rB1), (error) => error.status === 404);
});

check('签名下已经没有配方时按签名删是 404', () => {
  assert.throws(() => deleteWorkflowWithRecipes('wf-' + sigA), (error) => error.status === 404);
});

check('不存在的 id 与空 id 各自报错', () => {
  assert.throws(() => deleteWorkflowWithRecipes('wf-does-not-exist'), (error) => error.status === 404);
  assert.throws(() => deleteWorkflowWithRecipes(''), (error) => error.status === 400);
});

check('坏配方文件不挡批量删除，也不被顺手删掉', () => {
  const libD = makeWorkflow('wf-test-d').id;
  const good = makeRecipe('cascade-d1', graphA).id;
  const stray = join(HOME, 'comfy-studio', 'recipes', 'image', 'broken-json.json');
  writeFileSync(stray, '{ not json', 'utf8');
  const result = deleteWorkflowWithRecipes(libD);
  assert.deepEqual(result.recipes.removed.map((item) => item.id), [good]);
  assert.equal(existsSync(stray), true);
  rmSync(stray, { force: true });
});

check('keep + recipe-base 不再误报 404，并说明要删配方得用 recipes:delete', () => {
  const rid = makeRecipe('keep-base-a', graphA).id;
  const result = deleteWorkflowWithRecipes('wf-' + sigA.toUpperCase(), { recipes: 'keep' });
  assert.equal(result.workflowDeleted, false);
  assert.deepEqual(result.recipes.ids, [rid]);
  assert.match(result.message, /recipes:"delete"/);
  // keep 时一个字节都没删：回执里不能出现「已删除」（reviewer N1）。
  assert.ok(!result.message.includes('已删除'), 'keep 分支说了「已删除」：' + result.message);
  deleteOneRecipe(rid);
});

check('裸签名与 wf-<签名> 等价', () => {
  const rid = makeRecipe('bare-sig-a', graphA).id;
  assert.deepEqual(deleteWorkflowWithRecipes(sigA).recipes.removed.map((item) => item.id), [rid]);
});

check('库 id 恰好是 12 位十六进制时按库条目删（先查库优先于认签名）', () => {
  const id = 'abcdef123456';
  saveLibrary({ id, name: 'hex id 夹具', workflow: graphA });
  const rid = makeRecipe('hex-lib-a', graphA).id;
  const result = deleteWorkflowWithRecipes(id);
  assert.equal(result.workflowDeleted, true);
  assert.equal(existsSync(libFile(id)), false, '库文件应被删掉');
  assert.deepEqual(result.recipes.removed.map((item) => item.id), [rid]);
});

check('空图库条目不拿空图常量签名去误删配方', () => {
  const id = 'wf-test-empty';
  saveLibrary({ id, name: '空图夹具', workflow: {} });
  // 注入计数：签名空时必须一次删除调用都不发（不能靠「恰好没有配方」这种巧合过关）。
  let calls = 0;
  const result = deleteWorkflowWithRecipes(id, {
    removeRecipe: () => { calls += 1; throw new Error('空图不该走到删除配方'); },
  });
  assert.equal(calls, 0, '空图签名不该触发任何配方删除');
  assert.equal(result.workflowDeleted, true);
  assert.equal(result.signature, '');
  assert.equal(result.recipes.removed.length, 0);
  assert.deepEqual(recipeIds(), []);
});

check('配方删不掉时返回 partial 并保留本体，修好后重试幂等', () => {
  const libE = makeWorkflow('wf-test-e').id;
  // 同签名的第二个条目：partial 回执要能同时报出「还有谁在共用配方」与正确计数。
  makeWorkflow('wf-test-e2').id;
  // 只读属性与 ACL 都挡不住 Node 的 unlink（实测），所以「删一半失败」走 deleteRecipesBySignature
  // 的测试钩子注入：这就是真实磁盘删不掉（EBUSY / 权限）时代码会走的那条分支。
  const created = makeRecipe('cascade-e1', graphA);
  const file = created.path;
  assert.equal(existsSync(file), true, '夹具配方没落盘：' + file);
  const result = deleteWorkflowWithRecipes(libE, {
    removeRecipe: () => {
      const error = new Error('EBUSY: 配方文件被占用');
      error.code = 'EBUSY';
      throw error;
    },
  });
  assert.equal(result.partial, true, '有配方删不掉时必须报 partial');
  assert.equal(existsSync(file), true, '注入的失败不该真的删掉文件');
  assert.equal(result.workflowDeleted, false, 'partial 时不能删本体');
  assert.equal(existsSync(libFile(libE)), true, '配方删不掉时库文件必须留着');
  assert.equal(result.recipes.failed.length, 1);
  // partial 与正常分支的回执形状必须一致：sharedWith 有明细，siblingsRemaining 就不能写死 0。
  assert.equal(result.sharedWith.length, 1, '同签名兄弟要被列出来');
  assert.equal(result.siblingsRemaining, result.sharedWith.length, 'partial 的 siblingsRemaining 应与 sharedWith 一致');
  const retry = deleteWorkflowWithRecipes(libE);
  assert.equal(retry.partial, false);
  assert.equal(retry.workflowDeleted, true);
  assert.equal(retry.recipes.removed.length, 1);
  assert.deepEqual(recipeIds(), []);
});

check('删除回执带 sharedWith 与 recipeNames（同签名共享可解释）', () => {
  const graphC = {
    '1': { class_type: 'PreviewImage', inputs: { x: 1 } },
    '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  };
  const twinA = makeWorkflow('wf-twin-a', graphC).id;
  const twinB = makeWorkflow('wf-twin-b', graphC).id;
  const sharedRecipe = makeRecipe('shared-recipe', graphC).id;
  const result = deleteWorkflowWithRecipes(twinA);
  assert.ok(Array.isArray(result.sharedWith), 'sharedWith 必须是数组');
  assert.equal(result.sharedWith.length, 1, '同签名下还有 1 个条目');
  assert.equal(result.sharedWith[0].id, twinB);
  assert.ok(String(result.sharedWith[0].name).includes('twin-b'), 'sharedWith 要带名字：' + result.sharedWith[0].name);
  assert.deepEqual(result.recipeNames, ['shared-recipe'], '真删掉的配方名要列出来');
  assert.equal(existsSync(libFile(twinB)), true, '别的库条目不能被删');
  assert.equal(recipeIds().includes(sharedRecipe), false, '配方确实删了');
});

console.log('');
if (failures.length > 0) {
  console.log('FAIL ' + failures.length + ' 项：' + failures.join(' / ') + '（通过 ' + passed + '）');
  if (process.env.KEEP_FIXTURE !== '1') rmSync(ROOT, { recursive: true, force: true });
  process.exit(1);
}
console.log('PASS ' + passed + ' 项 · 夹具目录 ' + (process.env.KEEP_FIXTURE === '1' ? ROOT : '已清理'));
if (process.env.KEEP_FIXTURE !== '1') rmSync(ROOT, { recursive: true, force: true });
