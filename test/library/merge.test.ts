/**
 * 合并重复工作流（Task 6）：POST library/merge 与 comfy_workflow_merge。
 *
 * 隔离方式与 test/library/attribution.test.ts 一致：STATE_DIR / LIBRARY_DIR / RECIPES_DIR
 * 都在模块求值时就算死了（comfy.js:24、recipes.js:37），所以必须先把 DSH_HOME 指到临时目录，
 * 再动态 import 生产模块。下面三条边界断言先替这条纪律站岗。
 *
 * 语义（控制方裁定，不是实现细节）：
 *  - from 里每一条都必须与 into 命中 compareWorkflows 的 equal / shape-copy；
 *    任一条是 variant → 整批 409，且一个字节都不写（先全量校验，再执行写）。
 *  - 重绑走 saveRecipe 的三态：显式传 into 的 id，不传 undefined（否则会被「沿用磁盘」留住旧值）。
 *  - 删 from 条目**不**传 recipes:'delete'：配方还在，只是换了个爹。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-merge-'));
process.env.DSH_HOME = sandbox;
const STUDIO_STATE = join(sandbox, 'comfy-studio');
const LIBRARY = join(STUDIO_STATE, 'workflows');
const RECIPES = join(STUDIO_STATE, 'recipes');
mkdirSync(LIBRARY, { recursive: true });

const comfy: any = await import('../../comfy.js');
const recipeStore: any = await import('../../recipes.js');
const attribution: any = await import('../../attribution.js');
const signature: any = await import('../../signature.js');
const studio: any = await import('../../index.js');

const { readLibrary, saveLibrary } = comfy;
const { compareWorkflows, workflowDistance } = signature;

// 三个目录常量都是模块求值时定的：靠「先设 env 再动态 import」才落在临时目录。
// 哪天有人改成静态 import，这里立刻红 —— 而不是静默读写用户库。
assert.equal(comfy.LIBRARY_DIR, LIBRARY, 'LIBRARY_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(recipeStore.RECIPES_DIR, RECIPES, 'RECIPES_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(attribution.LIBRARY_DIR, LIBRARY, 'attribution.js 读的库目录必须同一个 sandbox');

/** 完整本体：节点 1 有两个标量参数。 */
function fullGraph(width = 768, prompt = 'keep-me'): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width, base_prompt: prompt } },
    '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
  };
}

/** 形态副本：同节点、同连线，标量参数全丢（浏览器历史上传的典型形态）。 */
function shellGraph(): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0] } },
    '2': { class_type: 'UNETLoader', inputs: {} },
  };
}

/** 另一个形态的图：节点集合不同 → 签名不同，与任何本体都是 variant。 */
function otherGraph(): Record<string, any> {
  return {
    '3': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
    '4': { class_type: 'KSampler', inputs: { model: ['3', 0], steps: 20 } },
  };
}

function libraryCount(): number {
  return existsSync(LIBRARY) ? readdirSync(LIBRARY).filter((name: string) => name.endsWith('.json')).length : 0;
}

function recipeCount(): number {
  let total = 0;
  for (const kind of ['image', 'video']) {
    const dir = join(RECIPES, kind);
    if (!existsSync(dir)) continue;
    total += readdirSync(dir).filter((name: string) => name.endsWith('.json')).length;
  }
  return total;
}

function clearState(): void {
  for (const dir of [LIBRARY, join(RECIPES, 'image'), join(RECIPES, 'video')]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true });
  }
}

/** 最小 node 风格 res：sendJson 只用到 writeHead / end。 */
function fakeRes(): any {
  const chunks: string[] = [];
  return {
    statusCode: 0,
    writeHead(status: number) { this.statusCode = status; return this; },
    end(text?: string) { if (typeof text === 'string') chunks.push(text); },
    body() { return chunks.join(''); },
  };
}

/** POST library/merge 的 handler：body 用 node 流喂进去（与 dedupe.test.ts 同一种做法）。 */
async function mergeRoute(body: unknown): Promise<{ statusCode: number; json: any }> {
  const row = studio.ROUTES.find((item: any[]) => item[0] === 'POST' && item[1] === 'library/merge');
  assert.ok(row !== undefined, 'POST library/merge 路由不存在');
  const req: any = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = {};
  req.url = '/library/merge';
  const res = fakeRes();
  await row[2](req, res);
  return { statusCode: res.statusCode, json: JSON.parse(res.body()) };
}

/** 调 handler 并抓回抛出的错误（409 断言要 status，不是只匹配文案）。 */
async function mergeError(body: unknown): Promise<any> {
  const row = studio.ROUTES.find((item: any[]) => item[0] === 'POST' && item[1] === 'library/merge');
  assert.ok(row !== undefined, 'POST library/merge 路由不存在');
  const req: any = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = {};
  req.url = '/library/merge';
  try {
    await row[2](req, fakeRes());
  } catch (error) {
    return error;
  }
  return undefined;
}

test('形态副本可合并：配方重绑到 into，from 被删且 into 的元数据没被动', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', note: '别动我', tags: ['tag-a'], workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  // 前提：这对确实是等价副本（shape-copy），不是变体 —— 否则本用例测不到合并。
  assert.deepEqual(compareWorkflows(fullGraph(768), shellGraph()), { kind: 'shape-copy', richer: 'a' });

  const recipeId = recipeStore.saveRecipe({ kind: 'image', name: 'r1', workflow: fullGraph(768), workflowId: 'wf-copy' }).id;
  const before = { library: libraryCount(), recipes: recipeCount() };

  const { statusCode, json } = await mergeRoute({ from: ['wf-copy'], into: 'wf-into' });
  assert.equal(statusCode, 200);
  assert.equal(json.ok, true);
  assert.deepEqual(json.deleted, ['wf-copy'], 'from 必须被删');
  assert.equal(json.moved.length, 1, '一份配方换爹');
  assert.deepEqual(json.moved[0], { recipeId, from: 'wf-copy' });
  assert.equal(json.moved[0].from, 'wf-copy');

  assert.throws(() => readLibrary('wf-copy'), /找不到工作流/, 'from 的库文件必须消失');
  const kept = readLibrary('wf-into');
  assert.equal(kept.name, '本体', 'into 的 name 必须原样保留');
  assert.equal(kept.note, '别动我', 'into 的 note 必须原样保留');
  assert.deepEqual(kept.tags, ['tag-a'], 'into 的 tags 必须原样保留');
  assert.equal(libraryCount(), before.library - 1, '库只少 from 那一条');
  assert.equal(recipeCount(), before.recipes, '配方一个都不能少：合并不是删除');

  const rows = recipeStore.listRecipes({ name: 'r1' }).items;
  assert.equal(rows.length, 1, '合并不产生第二条束');
  assert.equal(rows[0].workflowId, 'wf-into', '显式传入 into 的 id：不许被「沿用磁盘」留住 wf-copy');
  assert.equal(attribution.libraryAttribution().map[rows[0].id], 'wf-into', '归属口径也必须跟着走');
});

test('真实变体拒绝合并并列出差异 409', async () => {
  clearState();
  const into = fullGraph(768, 'a');
  const variant = fullGraph(2048, 'b');
  saveLibrary({ id: 'wf-into', name: '本体', workflow: into });
  saveLibrary({ id: 'wf-variant', name: '变体', workflow: variant });
  const recipeId = recipeStore.saveRecipe({ kind: 'image', name: 'r1', workflow: variant, workflowId: 'wf-variant' }).id;
  const before = { library: libraryCount(), recipes: recipeCount() };
  // 前提：这是同签名但共有参数不同的真实变体。
  assert.equal(compareWorkflows(into, variant).kind, 'variant');
  const distance = workflowDistance(into, variant);
  assert.ok(distance > 0, '前提：变体之间距离非 0');

  const error = await mergeError({ from: ['wf-variant'], into: 'wf-into' });
  assert.ok(error !== undefined, 'variant 必须被拒绝，不能静默合并');
  assert.equal(error.status, 409);
  assert.match(error.message, /wf-variant/, 'message 必须点名是哪一条');
  assert.match(error.message, /variant/);
  assert.match(error.message, new RegExp('距离 ' + distance), 'message 要给出 workflowDistance 的数');
  // 拒绝时零写入。
  assert.equal(libraryCount(), before.library);
  assert.equal(recipeCount(), before.recipes);
  assert.equal(readLibrary('wf-variant').name, '变体');
  assert.equal(recipeStore.readRecipe(recipeId).workflowId, 'wf-variant');
});

test('合并不会删掉 into 之外的配方', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  saveLibrary({ id: 'wf-other', name: '别人', workflow: otherGraph() });
  const movedId = recipeStore.saveRecipe({ kind: 'image', name: 'moved', workflow: fullGraph(768), workflowId: 'wf-copy' }).id;
  const otherId = recipeStore.saveRecipe({ kind: 'image', name: 'other', workflow: otherGraph(), workflowId: 'wf-other' }).id;
  const before = recipeCount();

  const { json } = await mergeRoute({ from: ['wf-copy'], into: 'wf-into' });
  assert.deepEqual(json.moved.map((row: any) => row.recipeId), [movedId]);
  assert.equal(recipeCount(), before, '合并只改归属，不删任何配方文件');
  assert.equal(readLibrary('wf-other').name, '别人', 'into 与 from 之外的库条目不许动');
  assert.equal(recipeStore.readRecipe(otherId).workflowId, 'wf-other', '别的配方不许被顺手改归属');
});

test('from 里混一条 variant：整批 409，库与配方文件数都不变（半途写入回归锁）', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  saveLibrary({ id: 'wf-variant', name: '变体', workflow: fullGraph(2048, 'b') });
  const copyRecipe = recipeStore.saveRecipe({ kind: 'image', name: 'copy', workflow: fullGraph(768), workflowId: 'wf-copy' }).id;
  const variantRecipe = recipeStore.saveRecipe({ kind: 'image', name: 'variant', workflow: fullGraph(2048, 'b'), workflowId: 'wf-variant' }).id;
  const before = { library: libraryCount(), recipes: recipeCount() };

  // 等价的一条排在前面：如果实现边校验边写，wf-copy 会先被删掉，这里就抓到了。
  const error = await mergeError({ from: ['wf-copy', 'wf-variant'], into: 'wf-into' });
  assert.ok(error !== undefined, '混入 variant 必须整批拒绝');
  assert.equal(error.status, 409);
  assert.match(error.message, /wf-variant/);
  assert.equal(libraryCount(), before.library, '库文件数不许变');
  assert.equal(recipeCount(), before.recipes, '配方文件数不许变');
  assert.equal(readLibrary('wf-copy').name, '副本', '先校验再写：等价的那条也不许被提前删掉');
  assert.equal(recipeStore.readRecipe(copyRecipe).workflowId, 'wf-copy', '配方归属不许被提前改掉');
  assert.equal(recipeStore.readRecipe(variantRecipe).workflowId, 'wf-variant');
});

test('只合并 from 中一条、另一条同类条目保留', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  saveLibrary({ id: 'wf-keep', name: '留着', workflow: shellGraph() });

  const { json } = await mergeRoute({ from: ['wf-copy'], into: 'wf-into' });
  assert.deepEqual(json.deleted, ['wf-copy']);
  assert.equal(readLibrary('wf-keep').name, '留着', 'from 之外的同类条目必须留着');
  assert.equal(libraryCount(), 2);
});

test('工具 comfy_workflow_merge 的 from / into 与执行结果', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  const recipeId = recipeStore.saveRecipe({ kind: 'image', name: 'r1', workflow: fullGraph(768), workflowId: 'wf-copy' }).id;

  const definition = studio.toolSet().find((item: any) => item.name === 'comfy_workflow_merge');
  assert.ok(definition !== undefined, '找不到 comfy_workflow_merge');
  assert.deepEqual(Object.keys(definition.parameters.properties).sort(), ['from', 'into']);
  assert.deepEqual(definition.parameters.required.slice().sort(), ['from', 'into']);

  const result = await definition.execute({ from: ['wf-copy'], into: 'wf-into' }, {});
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.deleted, ['wf-copy']);
  assert.deepEqual(result.moved, [{ recipeId, from: 'wf-copy' }]);
  // 重绑换了束 id（由工作流 + 参数派生），按名字找新那条确认归属。
  const moved = recipeStore.listRecipes({ name: 'r1' }).items;
  assert.equal(moved.length, 1);
  assert.equal(moved[0].workflowId, 'wf-into');
});

test('重绑不洗掉束的 params / label / ui，bind 并进 into', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-copy', name: '副本', workflow: shellGraph() });
  const recipeId = recipeStore.saveRecipe({
    kind: 'image',
    name: 'form-recipe',
    label: '表单版',
    workflow: fullGraph(768),
    workflowId: 'wf-copy',
    bind: { width: '1.width' },
    params: { width: 1024 },
    output: { type: 'image' },
  }).id;
  const ui = { version: 1, fields: [{ key: 'width', label: '宽度', type: 'int' }] };
  recipeStore.saveRecipeUi(recipeId, ui);
  // 前提：ui 真的落到了磁盘（否则下面的断言测不到「重绑是否保住它」）。
  assert.ok(recipeStore.readRecipe(recipeId).ui, '前提：束带 ui');

  await mergeRoute({ from: ['wf-copy'], into: 'wf-into' });

  // 束 id 由（工作流 + 参数）派生：重绑换 id，按名字找新那条。
  const rows = recipeStore.listRecipes({ name: 'form-recipe' }).items;
  assert.equal(rows.length, 1);
  const after = recipeStore.readRecipe(rows[0].id);
  assert.equal(after.workflowId, 'wf-into');
  // 重绑是整份字段搬运：漏带任何一个字段，重绑一次就把用户配的表单/参数洗掉。
  assert.equal(after.label, '表单版');
  assert.deepEqual(after.params, { width: 1024 });
  assert.deepEqual(after.output, { type: 'image' });
  assert.deepEqual(after.ui, ui, 'uiOverride 不在 saveRecipe 的写入范围里，必须单独补回去');
  // bind 属于工作流：合并时 from 的映射要并进 into，否则 width 落不到 1.width。
  assert.equal(after.bind.width, '1.width', 'from 的 bind 必须并进 into');
});

test('跨 from 的半途状态：后一条数据非法时整批 400，前一条也不能被重绑', async () => {
  clearState();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-b', name: 'B', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  // wf-a 的配方完全合法：若实现是「边写边校验」，它会在 wf-b 报错之前就被重绑、wf-a 也被删掉。
  const okId = recipeStore.saveRecipe({ kind: 'image', name: 'ok', workflow: fullGraph(768), workflowId: 'wf-a' }).id;
  // wf-b 的束绕过 API 手写：uiOverride 里塞一个不存在的字段类型（normalizeUi 会拒，只能直接落盘）。
  const badId = 'b' + '1'.repeat(15) + 'd';
  writeFileSync(
    recipeStore.recipeFile('image', badId),
    JSON.stringify({
      id: badId,
      kind: 'image',
      name: 'bad-ui',
      workflowId: 'wf-b',
      params: {},
      output: { type: 'image' },
      uiOverride: { version: 1, fields: [{ key: 'x', type: '不存在的类型' }] },
    }, null, 2),
    'utf8',
  );
  const before = { library: libraryCount(), recipes: recipeCount() };

  const error = await mergeError({ from: ['wf-a', 'wf-b'], into: 'wf-into' });
  assert.ok(error !== undefined, '后一条数据非法必须整批拒绝');
  assert.equal(error.status, 400);
  assert.match(error.message, /不存在的类型/, 'message 要点名哪条规则被违反');
  assert.equal(libraryCount(), before.library, '库文件数不许变：wf-a 不许被提前删掉');
  assert.equal(recipeCount(), before.recipes, '配方文件数不许变');
  assert.equal(readLibrary('wf-a').name, 'A', '前一条必须还在');
  assert.equal(recipeStore.readRecipe(okId).workflowId, 'wf-a', '前一条的配方归属不许被提前改');
});

test('自并入选按 safeId 归一后的身份拦：wf-into/ 也指向 into 自己', async () => {
  clearState();
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  const before = libraryCount();
  // safeId 把 'wf-into/' 归一成 'wf-into'：readLibrary / deleteLibrary 都会落到 into 自己的文件。
  // 只比原串的话这里会判 equal，然后把 into 删掉，回调还拿成功回执。
  const error = await mergeError({ from: ['wf-into/'], into: 'wf-into' });
  assert.ok(error !== undefined, '自并入必须被拦');
  assert.equal(error.status, 400);
  assert.match(error.message, /并到自己/);
  assert.equal(readLibrary('wf-into').name, '本体', 'into 必须还在');
  assert.equal(libraryCount(), before);
});

test('读不出来的坏束不进入归属表：合并照常成功，坏文件原封不动', async () => {
  clearState();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-b', name: 'B', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  const okId = recipeStore.saveRecipe({ kind: 'image', name: 'ok2', workflow: fullGraph(768), workflowId: 'wf-a' }).id;
  // kind 非法的束：loadRecipes 会跳过它（记 errors），因此它不在归属表里 —— 合并既不校验它、
  // 也不碰它。这是新模型的容错约定：坏文件不能把整批合并拖死，但也绝不能借合并之手被"修好"。
  const badId = 'b' + '0'.repeat(15) + 'e';
  const badFile = recipeStore.recipeFile('image', badId);
  const badBody = JSON.stringify({
    id: badId,
    kind: 'audio',
    name: 'bad-kind',
    workflowId: 'wf-b',
    params: {},
    output: { type: 'image' },
  }, null, 2);
  writeFileSync(badFile, badBody, 'utf8');

  const { statusCode } = await mergeRoute({ from: ['wf-a', 'wf-b'], into: 'wf-into' });
  assert.equal(statusCode, 200);
  assert.throws(() => readLibrary('wf-a'), /找不到工作流/);
  assert.equal(readFileSync(badFile, 'utf8'), badBody, '坏文件的内容一个字节都不许变');
  const moved = recipeStore.listRecipes({ name: 'ok2' }).items;
  assert.equal(moved.length, 1);
  assert.equal(moved[0].workflowId, 'wf-into', '能读的束归属要跟着合并走');
  assert.notEqual(moved[0].id, okId, '束 id 由「工作流 + 参数」派生，重绑后换 id');
});

test('from 里的重复身份按 safeId 去重：wf-a 与 wf-a/ 只并一次，into 的斜杠也不写进归属', async () => {
  clearState();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  saveLibrary({ id: 'wf-into', name: '本体', workflow: fullGraph(768) });
  const recipeId = recipeStore.saveRecipe({ kind: 'image', name: 'dup', workflow: fullGraph(768), workflowId: 'wf-a' }).id;

  // 两条指同一份条目（safeId 归一后都是 wf-a）：按原串去重会处理两次 —— 第一次删掉条目，
  // 第二次 deleteLibrary('wf-a/') 抛 404，而归属已经改完了。into 带斜杠则考验「写进配方的
  // workflowId 必须是归一化 id」，否则配方合并完就掉出归属。
  const { statusCode, json } = await mergeRoute({ from: ['wf-a', 'wf-a/'], into: 'wf-into/' });
  assert.equal(statusCode, 200);
  assert.deepEqual(json.deleted, ['wf-a'], '同一份条目只能出现在 deleted 里一次');
  assert.deepEqual(json.moved, [{ recipeId, from: 'wf-a' }]);
  assert.throws(() => readLibrary('wf-a'), /找不到工作流/);
  assert.equal(readLibrary('wf-into').name, '本体');
  // 束 id 由「工作流 + 参数」派生：重绑到 into 后 id 变了，旧 id 不该再存在。
  assert.throws(() => recipeStore.readRecipe(recipeId), /找不到参数束/);
  const moved = recipeStore.listRecipes({ name: 'dup' }).items;
  assert.equal(moved.length, 1, '重绑后仍然只有一条 dup');
  assert.equal(moved[0].workflowId, 'wf-into', '写进归属的必须是归一化 id');
  assert.equal(attribution.libraryAttribution().map[moved[0].id], 'wf-into', '合并后归属仍然对得上库条目');
});
