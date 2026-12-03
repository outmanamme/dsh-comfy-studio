/**
 * 服务端保存去重（Task 2）：同内容副本写回本体，真实变体照建新条目。
 *
 * 隔离方式与 test/entry/helpers.ts 一致：STATE_DIR / LIBRARY_DIR 在 comfy.js
 * 模块求值时就算死了（comfy.js:16-20），所以必须先把 DSH_HOME 指到临时目录，
 * 再动态 import 生产模块。不换生产代码的公开签名。
 *
 * 「四种写盘情况」各有一条锚点：
 *  - 既存更全（shape-copy richer=b）：不覆盖，保留既存 workflow
 *  - 调用方更全（shape-copy richer=a）：用调用方 workflow，保留既存 name/note/tags
 *  - equal：用调用方 workflow，保留既存 name/note/tags
 *  - variant：不复用，照建新条目（手工改过的参数不被洗掉）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-dedupe-'));
process.env.DSH_HOME = sandbox;
const LIBRARY = join(sandbox, 'comfy-studio', 'workflows');
mkdirSync(LIBRARY, { recursive: true });

const comfy: any = await import('../../comfy.js');
const studio: any = await import('../../index.js');
const { readLibrary, saveLibrary } = comfy;

// 隔离边界自己先验一遍：LIBRARY_DIR 是模块求值时定的常量，靠「先设 env 再动态 import」
// 这条纪律才落在临时目录。哪天有人改成静态 import，这里立刻红 —— 而不是静默写进用户库。
assert.equal(comfy.LIBRARY_DIR, LIBRARY, 'LIBRARY_DIR 必须落在本用例的临时 sandbox 内');

/** 完整本体：节点 1 有两个标量参数，节点 2 一个。 */
function fullGraph(width = 768, uiX = 10): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width, base_prompt: 'keep-me' }, __ui: { x: uiX } },
    '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
  };
}

/** 浏览器历史留下的空壳：只剩连线，标量参数全丢。 */
function shellGraph(): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0] }, __ui: { x: 10 } },
    '2': { class_type: 'UNETLoader', inputs: {} },
  };
}

/** 一个标量参数都没有的图：comfy_run 的空壳检查要靠它。 */
function paramsFreeGraph(): Record<string, any> {
  return {
    '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0] } },
    '2': { class_type: 'UNETLoader', inputs: {} },
  };
}

/**
 * UI 格式存档：顶层是 id/revision/nodes/links…，一个 class_type 节点都没有。
 * 真实库里就有这种条目（wf-orig-lbh3d-2stage.json，source: 'import'）。
 */
function uiArchive(tag: string, lastNodeId: number): Record<string, any> {
  return {
    id: tag,
    revision: 0,
    last_node_id: lastNodeId,
    last_link_id: 0,
    nodes: [],
    links: [],
    groups: [],
    config: {},
    extra: {},
    version: 0.4,
  };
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

function clearLibrary(): void {
  for (const name of readdirSync(LIBRARY)) rmSync(join(LIBRARY, name), { force: true });
}

function fileCount(): number {
  return readdirSync(LIBRARY).filter((name) => name.endsWith('.json')).length;
}

test('空壳保存并进完整本体，且本体参数一个不少', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-full', name: 'wf-full 的名字', note: '既有备注', tags: ['既有'], workflow: fullGraph(768) });
  const out = saveLibrary({ name: '派生名', workflow: shellGraph() });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-full');
  assert.equal(out.requestedName, '派生名');
  const back = readLibrary('wf-full');
  assert.equal(back.workflow['1'].inputs.width, 768);
  assert.equal(back.workflow['1'].inputs.base_prompt, 'keep-me');
  assert.equal(back.name, 'wf-full 的名字');
  assert.equal(back.note, '既有备注');
  assert.deepEqual(back.tags, ['既有']);
});

test('同形态同内容二次保存不新增文件', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  const before = fileCount();
  const out = saveLibrary({ name: '另一个名字', workflow: fullGraph(768) });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-a');
  assert.equal(fileCount(), before);
});

test('同签名不同参数照建新条目', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  const before = fileCount();
  const out = saveLibrary({ name: 'B', workflow: fullGraph(1024) });
  assert.equal(out.reused, false);
  assert.notEqual(out.id, 'wf-a');
  assert.equal(fileCount(), before + 1);
});

test('new_copy 强制建第二条', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  const before = fileCount();
  const out = saveLibrary({ name: '副本', workflow: fullGraph(768) }, { newCopy: true });
  assert.equal(out.reused, false);
  assert.equal(fileCount(), before + 1);
});

test('手工改过参数的条目再保存不被旧值覆盖', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-full', name: '本体', workflow: fullGraph(768) });
  const out = saveLibrary({ name: '改过参数', workflow: fullGraph(1024) });
  assert.equal(out.reused, false);
  assert.equal(readLibrary(out.id).workflow['1'].inputs.width, 1024);
  assert.equal(readLibrary('wf-full').workflow['1'].inputs.width, 768);
});

test('调用方更全时覆盖 workflow，但保留既存 name/note/tags', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-shell', name: '空壳本体', note: '旧备注', tags: ['旧'], workflow: shellGraph() });
  const out = saveLibrary({ name: '完整版', note: '新备注', tags: ['新'], workflow: fullGraph(768) });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-shell');
  const back = readLibrary('wf-shell');
  assert.equal(back.workflow['1'].inputs.width, 768);
  assert.equal(back.workflow['2'].inputs.unet_name, 'a.safetensors');
  assert.equal(back.name, '空壳本体');
  assert.equal(back.note, '旧备注');
  assert.deepEqual(back.tags, ['旧']);
});

test('equal 命中时用调用方 workflow 并刷新 updatedAt', async () => {
  clearLibrary();
  const first = saveLibrary({ id: 'wf-eq', name: '原始', note: 'n', tags: ['t'], workflow: fullGraph(768, 10) });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const out = saveLibrary({ name: '新名', note: 'n2', tags: ['t2'], workflow: fullGraph(768, 99) });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-eq');
  assert.ok(Date.parse(out.updatedAt) > Date.parse(first.updatedAt));
  const back = readLibrary('wf-eq');
  assert.equal(back.workflow['1'].__ui.x, 99);
  assert.equal(back.name, '原始');
  assert.equal(back.note, 'n');
  assert.deepEqual(back.tags, ['t']);
});

test('comfy_run 拿空壳条目时报明确错误', async () => {
  clearLibrary();
  saveLibrary({ id: 'wf-shell', name: '空壳', workflow: paramsFreeGraph() });
  const target = studio.toolSet().find((tool: any) => tool.name === 'comfy_run');
  assert.ok(target !== undefined, '找不到 comfy_run');
  await assert.rejects(() => target.execute({ library_id: 'wf-shell' }, {}), /这份工作流没有参数/);
});

test('UI 格式存档不会因空签名被同形态图并入覆盖', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-archive', name: 'UI 存档', source: 'import', workflow: uiArchive('u1', 5) });
  const archivePath = join(LIBRARY, 'wf-archive.json');
  const beforeText = readFileSync(archivePath, 'utf8');
  // 另一份同样没有 class_type 节点、顶层键数相同的存档：签名都是空签名，不拦就会被判 equal
  const out = saveLibrary({ name: '另一份存档', workflow: uiArchive('u2', 9) });
  assert.equal(out.reused, false, '无节点图的条目只能被显式 id 覆盖，不能被同签名推断命中');
  assert.notEqual(out.id, 'wf-archive');
  assert.equal(readFileSync(archivePath, 'utf8'), beforeText, '既有 UI 存档必须逐字节不变');
});

test('多候选时按 pickPrimary 选参数更全的本体', () => {
  clearLibrary();
  saveLibrary({ id: 'wf-shell', name: '空壳', workflow: shellGraph() });
  saveLibrary({ id: 'wf-full', name: '完整', workflow: fullGraph(768) });
  const out = saveLibrary({ name: '再来一份空壳', workflow: shellGraph() });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-full', 'slotParams 多的那条才是本体');
  assert.equal(readLibrary('wf-full').workflow['1'].inputs.width, 768);
});

test('参数相同时复用最早创建的那条（createdAt 升序）', async () => {
  clearLibrary();
  // id 故意与创建时间反序：字典序会选 wf-alpha，只有 createdAt 生效才会选中 wf-zeta
  saveLibrary({ id: 'wf-zeta', name: '早', workflow: fullGraph(768) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  saveLibrary({ id: 'wf-alpha', name: '晚', workflow: fullGraph(768) });
  const out = saveLibrary({ name: '再来', workflow: fullGraph(768) });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-zeta');
});

test('读不出的候选被跳过，不挡住正常复用', () => {
  clearLibrary();
  // 文件名正常，但内部 id 经 safeId 过滤后不指向这个文件 → readLibrary 抛 404 → 必须 catch 后跳过
  writeFileSync(join(LIBRARY, 'wf-broken.json'), JSON.stringify({ id: 'broken/../../outside', workflow: fullGraph(768) }), 'utf8');
  saveLibrary({ id: 'wf-ok', name: '正常', workflow: fullGraph(768) });
  const out = saveLibrary({ name: 'x', workflow: shellGraph() });
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-ok');
});

test('候选全部读不出时走新建，不改坏文件', () => {
  clearLibrary();
  writeFileSync(join(LIBRARY, 'wf-broken.json'), JSON.stringify({ id: 'broken/../../outside', workflow: fullGraph(768) }), 'utf8');
  const before = fileCount();
  const out = saveLibrary({ name: '新条目', workflow: shellGraph() });
  assert.equal(out.reused, false, '没有可用候选时必须新建，不能写出半条记录');
  assert.equal(fileCount(), before + 1);
  assert.equal(existsSync(join(LIBRARY, 'wf-broken.json')), true, '跳过的候选不能被顺手删掉');
});

test('工具 comfy_workflow_save 把 new_copy 透传到 saveLibrary', async () => {
  clearLibrary();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  const before = fileCount();
  const target = studio.toolSet().find((tool: any) => tool.name === 'comfy_workflow_save');
  assert.ok(target !== undefined, '找不到 comfy_workflow_save');
  const out = await target.execute({ name: '副本', workflow: fullGraph(768), new_copy: true }, {});
  assert.equal(out.status, 'saved');
  assert.notEqual(out.id, 'wf-a', 'new_copy 必须强制新建');
  assert.equal(fileCount(), before + 1);
});

test('HTTP POST library 把 newCopy 透传到 saveLibrary', async () => {
  clearLibrary();
  saveLibrary({ id: 'wf-a', name: 'A', workflow: fullGraph(768) });
  const before = fileCount();
  const row = studio.ROUTES.find((item: any[]) => item[0] === 'POST' && item[1] === 'library');
  assert.ok(row !== undefined, 'POST library 路由不存在');
  const req: any = Readable.from([Buffer.from(JSON.stringify({ name: '副本', workflow: fullGraph(768), newCopy: true }))]);
  req.headers = {};
  req.url = '/library';
  const res = fakeRes();
  await row[2](req, res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body());
  assert.equal(body.ok, true);
  assert.equal(body.reused, false, 'HTTP 的 newCopy 没透传的话这里会并回既有条目');
  assert.equal(fileCount(), before + 1);
});
