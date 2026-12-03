/**
 * 归属计算（Task 5）：每份配方属于哪个工作流，以及每个签名组的主条目。
 *
 * 隔离方式与 test/library/dedupe.test.ts 一致：STATE_DIR / LIBRARY_DIR / RECIPES_DIR 都在
 * 模块求值时就算死了（comfy.js:20-24、recipes.js:37），所以必须先把 DSH_HOME 指到临时目录，
 * 再动态 import 生产模块。任何一处写进 ~/.dsh/comfy-studio 都会让下面两条边界断言先红。
 *
 * 判定顺序是本用例锁死的东西（attribution.js 的注释与这里同一份口径）：
 *  a. 配方有 workflowId 且该 id 在库中 → 直接归属，不比对签名
 *  b. 否则在同签名条目里算 workflowDistance，取唯一最小
 *  c. 并列最小 / 同签名候选为空 → pending，不从候选里随手挑一个
 * primaries（每个签名组的主条目）与 map（每份配方的归属）是两套输出，但共用同一份
 * pointerCount 数据 —— 所以「三条同签名、距离全 0」时 map 必须 pending、primaries 仍要选出人。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-attribution-'));
process.env.DSH_HOME = sandbox;
const STUDIO_STATE = join(sandbox, 'comfy-studio');
const LIBRARY = join(STUDIO_STATE, 'workflows');
const RECIPES = join(STUDIO_STATE, 'recipes');
mkdirSync(LIBRARY, { recursive: true });

const comfy: any = await import('../../comfy.js');
const recipeStore: any = await import('../../recipes.js');
const signature: any = await import('../../signature.js');
const studio: any = await import('../../index.js');
const attribution: any = await import('../../attribution.js');

const { computeAttribution } = attribution;
const { workflowDistance, workflowSignature } = signature;

// 隔离边界自己先验一遍：三个目录常量都是模块求值时定的，靠「先设 env 再动态 import」
// 这条纪律才落在临时目录。哪天有人改成静态 import，这里立刻红 —— 而不是静默读写用户库。
assert.equal(comfy.LIBRARY_DIR, LIBRARY, 'LIBRARY_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(recipeStore.RECIPES_DIR, RECIPES, 'RECIPES_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(attribution.LIBRARY_DIR, LIBRARY, 'attribution.js 读的库目录必须同一个 sandbox');

/** 同一张节点图，只改标量参数 —— 不改变签名（workflowSignature 只看节点类型与连线）。 */
function graph(width = 768, prompt = 'keep-me'): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width, base_prompt: prompt } },
    '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
  };
}

/** 另一个形态的图：节点集合不同 → 签名不同。 */
function otherGraph(): Record<string, any> {
  return {
    '3': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
    '4': { class_type: 'KSampler', inputs: { model: ['3', 0], steps: 20 } },
  };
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

test('有 workflowId 且目标存在时直接采用，不比对签名', () => {
  const target = graph(768);
  const out = computeAttribution({
    library: [
      // wf-a 是另一个形态（签名不同）。直接归属不比对签名：那是写入侧（Task 4）的保证，
      // 读侧再比一次会让「刚换了底图、还没重存」的配方突然掉出归属。
      { id: 'wf-a', workflow: otherGraph() },
      { id: 'wf-b', workflow: graph(768) },
    ],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target, workflowId: 'wf-a' }],
  });
  assert.equal(out.map.r1, 'wf-a');
  assert.deepEqual(out.pending, []);
});

test('无 workflowId 时按唯一最小差异归属', () => {
  const target = graph(768, 'a');
  const far = graph(2048, 'a');
  const farther = graph(2048, 'b');
  // 前提：三者与 target 同签名，只有参数距离不同 —— 否则本用例测不到「取最小」。
  assert.equal(workflowSignature(far), workflowSignature(target));
  assert.equal(workflowSignature(farther), workflowSignature(target));
  assert.deepEqual(
    [workflowDistance(target, target), workflowDistance(target, far), workflowDistance(target, farther)],
    [0, 1, 2],
  );

  const out = computeAttribution({
    library: [
      { id: 'wf-a', workflow: target },
      { id: 'wf-b', workflow: far },
      { id: 'wf-c', workflow: farther },
    ],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target }],
  });
  assert.equal(out.map.r1, 'wf-a', '距离 0 的那条是唯一最小，必须归属它');
  assert.deepEqual(out.pending, []);
});

test('差异并列时进 pending 而不是乱挂', () => {
  const target = graph(2048, 'a');
  const left = graph(768, 'a');
  const right = graph(3072, 'a');
  assert.equal(workflowDistance(target, left), workflowDistance(target, right), '前提：两侧距离相等');

  const out = computeAttribution({
    library: [
      { id: 'wf-a', workflow: left },
      { id: 'wf-b', workflow: right },
    ],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target }],
  });
  assert.equal(out.map.r1, undefined, '并列时不许挑一个挂上去');
  assert.equal(out.pending.length, 1);
  assert.equal(out.pending[0].recipeId, 'r1');
  assert.deepEqual(out.pending[0].candidates, ['wf-a', 'wf-b']);
});

test('primaries 给出每个签名组的主条目（pointerCount 用真实数据）', () => {
  const wf = graph(768);
  const out = computeAttribution({
    library: [
      { id: 'wf-a', workflow: graph(768) },
      { id: 'wf-b', workflow: graph(768) },
      { id: 'wf-c', workflow: graph(768) },
    ],
    recipes: [
      { id: 'r1', workflow: graph(768), workflowId: 'wf-b' },
      { id: 'r2', workflow: graph(768), workflowId: 'wf-b' },
    ],
  });
  const sig = workflowSignature(wf);
  assert.equal(Object.keys(out.primaries).length, 1, '三条同签名条目只产生一个主条目');
  // 三条参数数相同、createdAt 相同 → 只有 pointerCount 能把它挑出来；传 0 会退化成 id 升序的 wf-a。
  assert.equal(out.primaries[sig], 'wf-b');
});

test('workflowId 指向已删除的工作流时退回距离推断，不崩', () => {
  const target = graph(768, 'a');
  const out = computeAttribution({
    library: [
      { id: 'wf-a', workflow: target },
      { id: 'wf-b', workflow: graph(2048, 'a') },
    ],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target, workflowId: 'wf-gone' }],
  });
  assert.equal(out.map.r1, 'wf-a');
  assert.deepEqual(out.pending, []);
});

test('同签名三条目、距离全为 0 时进 pending，primaries 仍要选出主条目', () => {
  const target = graph(768, 'a');
  const out = computeAttribution({
    library: [
      { id: 'wf-a', workflow: graph(768, 'a') },
      { id: 'wf-b', workflow: graph(768, 'a') },
      { id: 'wf-c', workflow: graph(768, 'a') },
    ],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target }],
  });
  assert.deepEqual(
    [workflowDistance(target, graph(768, 'a')), workflowDistance(target, graph(768, 'a'))],
    [0, 0],
    '前提：完全等价',
  );
  assert.equal(out.map.r1, undefined, '完全等价的三条没有唯一最小，不能按 id 随便挑');
  assert.equal(out.pending.length, 1);
  assert.deepEqual(out.pending[0].candidates, ['wf-a', 'wf-b', 'wf-c']);
  // primaries 不是 map 的兜底：它照样要给出这一组的主条目（全 0 指针 + 同参数 → id 升序）。
  assert.equal(out.primaries[workflowSignature(target)], 'wf-a');
});

test('同签名候选为空时进 pending，候选是空数组', () => {
  const target = graph(768);
  const out = computeAttribution({
    library: [],
    recipes: [{ id: 'r1', workflowSig: workflowSignature(target), workflow: target }],
  });
  assert.equal(out.map.r1, undefined);
  assert.deepEqual(out.pending, [{ recipeId: 'r1', candidates: [] }]);
  assert.deepEqual(out.primaries, {});
});

test('GET library/attribution 用盘上真实数据返回同一形状', async () => {
  clearState();
  comfy.saveLibrary({ id: 'wf-a', name: 'A', workflow: graph(768) });
  comfy.saveLibrary({ id: 'wf-b', name: 'B', workflow: graph(2048) });
  const r1 = recipeStore.saveRecipe({ kind: 'image', name: 'r1', workflow: graph(768), workflowId: 'wf-a', params: { width: 768 } }).id;
  // 不给 workflowId：参数束按拓扑挂到既有工作流（同一张图只有一条工作流）。
  const r2 = recipeStore.saveRecipe({ kind: 'image', name: 'r2', workflow: graph(768), params: { width: 1024 } }).id;

  const row = studio.ROUTES.find((item: any[]) => item[0] === 'GET' && item[1] === 'library/attribution');
  assert.ok(row !== undefined, 'GET library/attribution 路由不存在');

  const res = fakeRes();
  await row[2]({ headers: {}, url: '/library/attribution' }, res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body());

  assert.equal(body.map[r1], 'wf-a', '显式 workflowId 直接生效');
  assert.equal(body.map[r2], 'wf-a', '无 workflowId 的按拓扑挂到同一条工作流');
  assert.deepEqual(body.pending, []);
  assert.equal(body.primaries[workflowSignature(graph(768))], 'wf-a', 'wf-a 被两份束指向，是这一组的主条目');
  // 形状与 computeAttribution 完全一致：三个键，没有多余字段。
  assert.deepEqual(Object.keys(body).sort(), ['map', 'pending', 'primaries']);
});
/** UI 格式存档：顶层是 id/revision/nodes/links…，一个 class_type 节点都没有。 */
function uiArchive(): Record<string, any> {
  return { id: 'arch', revision: 0, last_node_id: 0, last_link_id: 0, nodes: [], links: [] };
}

test('library 只给 id 不给节点图时当场报错，而不是返回一份全 pending 的空结果', () => {
  // brief 声明的形状（library: object[]）不带 workflow。照它写会得到
  // {"map":{},"pending":[{"recipeId":"r1","candidates":[]}],...} —— 看着像正常结果，
  // 其实是「一张图都没比过」。这种静默退化必须变成一句能读的错。
  assert.throws(
    () => computeAttribution({ library: [{ id: 'wf-a' }], recipes: [{ id: 'r1', workflow: graph(768) }] }),
    /需要库条目带节点图/,
  );
});

test('0 节点存档不进同签名分组、不当距离候选，但显式 workflowId 仍直接归属', () => {
  const archive = uiArchive();
  const realSig = workflowSignature(graph(768));
  const out = computeAttribution({
    library: [
      { id: 'wf-archive', workflow: archive },
      { id: 'wf-real', workflow: graph(768) },
    ],
    recipes: [
      // 0 节点的配方：签名与那堆存档同一个空签名，距离也是 0 —— 不挡就会把它选成归属。
      { id: 'r-empty', workflow: {}, workflowSig: workflowSignature({}) },
      { id: 'r-real', workflow: graph(768), workflowSig: realSig },
      { id: 'r-arch', workflow: graph(768), workflowSig: realSig, workflowId: 'wf-archive' },
    ],
  });
  assert.deepEqual(out.primaries, { [realSig]: 'wf-real' }, '空的 0 节点组不该被指定主条目');
  const empty = out.pending.find((item: any) => item.recipeId === 'r-empty');
  assert.deepEqual(empty.candidates, [], '0 节点存档不能当候选');
  assert.equal(out.map['r-real'], 'wf-real');
  assert.equal(out.map['r-arch'], 'wf-archive', '显式 workflowId 不受 0 节点守卫影响');
});

test('libraryEntriesWithGraph 与 listLibrary 的 id 集合恒等，createdAt 不再因内部 id≠文件名退 0', () => {
  clearState();
  writeFileSync(join(LIBRARY, 'weird-empty-id.json'), JSON.stringify({ id: '', name: '空 id', workflow: graph(768) }), 'utf8');
  writeFileSync(join(LIBRARY, 'weird-number-id.json'), JSON.stringify({ id: 123, workflow: graph(768) }), 'utf8');
  writeFileSync(join(LIBRARY, 'dup-one.json'), JSON.stringify({ id: 'wf-dup', workflow: graph(768) }), 'utf8');
  writeFileSync(join(LIBRARY, 'dup-two.json'), JSON.stringify({ id: 'wf-dup', workflow: graph(2048) }), 'utf8');
  writeFileSync(join(LIBRARY, 'mismatch.json'), JSON.stringify({ id: 'wf-internal', workflow: graph(768) }), 'utf8');
  writeFileSync(join(LIBRARY, 'archive.json'), JSON.stringify({ id: 'wf-archive', workflow: uiArchive() }), 'utf8');

  const byText = (left: any, right: any) => String(left).localeCompare(String(right));
  // 三种夹具钉住 id 规则：data.id 为 ''、data.id 非字符串、同 id 双文件。原实现（要求 string 且非空）
  // 会把前两种走成别的 id 或整条丢掉，id 集合就对不上了。
  assert.deepEqual(
    comfy.libraryEntriesWithGraph().map((entry: any) => entry.id).sort(byText),
    comfy.listLibrary().map((item: any) => item.id).sort(byText),
  );

  const entries = comfy.libraryEntriesWithGraph();
  const internal = entries.find((entry: any) => entry.id === 'wf-internal');
  // 旧口径按 id 反推文件名 → stat 到 mismatch.json 之外的路径 → 0；
  // 现在按真实文件名 stat，拿到真实 birthtime，与 saveLibrary 的复用判据同源。
  assert.ok(internal.createdAt > 0, '内部 id ≠ 文件名时也必须拿到真实创建时间');
  assert.equal(entries.find((entry: any) => entry.id === 'wf-archive').nodeCount, 0, '存档是 0 节点');
  assert.equal(entries.find((entry: any) => entry.id === 'wf-internal').nodeCount, 2);
});
