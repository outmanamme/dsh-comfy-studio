/**
 * 前端「参数束」模型的判据（2026-11-24 配方 → 参数束重构）。
 *
 * 这一批改动最容易静默错的是四件事，所以逐条钉住：
 *   1) 显示口径：束名 + pin 徽标（pinned=false 必须显式写「未固定」，否则用户不知道
 *      「30 天没跑会被归档到 _trash」这件事）；
 *   2) 名称搜索的请求形状：GET recipes?kind=&name=<q>，名字要 encodeURIComponent
 *      （束名里有空格、中文、斜杠），结果按集合处理；
 *   3) 表单字段的派生：响应带 ui 就用 ui，否则从**工作流级 bind + 这套 params** 推；
 *      params 里 bind 没有的键也要列出来，否则 prompt / seed 这类白名单参数改不了；
 *   4) 保存回执：matched:true = 该参数组合已存在、服务端复用既有那条（提示必须说「已复用」），
 *      同时带上 workflowId 与 bind 键数。
 *
 * 后端尚未同步上线，这些断言就是「前端按契约说话」的唯一证据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHostMock } from '../../scripts/client-parity.mjs';
import { TICKET_CACHE } from '../../src/client/shared/api.ts';
import {
  RECIPE_SEARCH_DEBOUNCE_MS, bundleFields, deriveBind, fieldsFromBind, paramFieldOf, paramsFromBind,
  recipeBindCount, recipeBindOf, recipeDisplayName, recipeIsPinned, recipeItemsOf, recipeParamsOf,
  recipePinHint, recipePinText, recipeTotalOf, recipesPath, resolveBind, saveNotice, splitBindTarget,
} from '../../src/client/features/recipes/bundle.ts';
import { listRecipes, pinRecipe } from '../../src/client/features/recipes/endpoints.ts';
import { recipeMatchesKind, recipeOutputKinds, recipeOutputLabel } from '../../src/client/features/recipes/outputs.ts';

const SHA = 'a'.repeat(64);

/** 一条完整形状的参数束（与 docs/superpowers/plans/2026-11-24-params-bundle.md 的 DTO 对齐）。 */
function bundleItem(overrides = {}) {
  return {
    id: 'b3f9c1d2a4e5f607',
    kind: 'image',
    name: 'krea2 1080x1536 lora0.8',
    label: 'Krea 人像',
    aliases: ['旧名字'],
    workflowId: 'wf-mwolnj2f0000',
    workflowSig: 'mwolnj2f0000',
    params: { width: 1080, seed: -1 },
    bind: { width: '12.width' },
    output: { type: 'image' },
    pinned: false,
    stale: false,
    updatedAt: '2026-11-24T08:00:00.000Z',
    ...overrides,
  };
}

/** 按队列返回响应并记录每次请求（与 shared-api.test.mjs 同一手法）。 */
function createFetchStub(responses) {
  const calls = [];
  const queue = responses.slice();
  const stub = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (next === undefined) throw new Error('fetch 被多调了一次：' + url);
    const text = next.text === undefined ? '' : next.text;
    return {
      status: next.status,
      ok: next.status >= 200 && next.status < 300,
      text: async () => text,
      json: async () => JSON.parse(text === '' ? '{}' : text),
    };
  };
  return { stub, calls };
}

/** 注入票据 + 假 fetch 的宿主环境（api() 会先要票，票据缓存必须清掉）。 */
async function withHost(run) {
  const host = createHostMock({});
  host.window.__CFS_TICKET__ = 'T';
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.window = host.window;
  TICKET_CACHE.value = '';
  TICKET_CACHE.at = 0;
  try {
    return await run();
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
  }
}

/* ------------------------------ 显示口径 ------------------------------ */

test('显示名：label 优先、其次 name、最后 id；非对象给空串', () => {
  assert.equal(recipeDisplayName(bundleItem()), 'Krea 人像');
  assert.equal(recipeDisplayName({ name: '只有名字' }), '只有名字');
  assert.equal(recipeDisplayName({ id: 'b1' }), 'b1');
  assert.equal(recipeDisplayName({ label: '   ', name: 'n' }), 'n', '空白 label 不该顶掉 name');
  assert.equal(recipeDisplayName(null), '');
  assert.equal(recipeDisplayName(undefined), '');
});

test('pin 文案：pinned=false 显式写「未固定」，并说明 30 天归档的后果', () => {
  assert.equal(recipeIsPinned(bundleItem()), false);
  assert.equal(recipeIsPinned(bundleItem({ pinned: true })), true);
  assert.equal(recipeIsPinned(null), false);
  assert.equal(recipePinText(bundleItem()), '未固定');
  assert.equal(recipePinText(bundleItem({ pinned: true })), '已固定');
  assert.match(recipePinHint(bundleItem()), /30 天/);
  assert.match(recipePinHint(bundleItem()), /_trash/);
  assert.match(recipePinHint(bundleItem({ pinned: true })), /不会被归档/);
});

test('bind / params 归一：脏数据一律当空，不抛错', () => {
  assert.deepEqual(recipeBindOf(bundleItem()), { width: '12.width' });
  assert.deepEqual(recipeBindOf({ bind: null }), {});
  assert.deepEqual(recipeBindOf({ bind: [1, 2] }), {});
  assert.deepEqual(recipeBindOf({ bind: { a: 1, b: '', c: '3.c' } }), { c: '3.c' });
  assert.deepEqual(recipeParamsOf({ params: { a: 1 } }), { a: 1 });
  assert.deepEqual(recipeParamsOf({ params: [1] }), {});
  assert.equal(recipeBindCount(bundleItem()), 1);
  assert.equal(recipeBindCount({}), 0);
});

/* ------------------------------ 列表查询 ------------------------------ */

test('列表路径：kind + name 都进 query，name 必须编码（束名里常有空格与中文）', () => {
  assert.equal(recipesPath(), 'recipes');
  assert.equal(recipesPath('all', ''), 'recipes', 'kind=all 不该写进 query');
  assert.equal(recipesPath(null, '   '), 'recipes');
  assert.equal(recipesPath('image'), 'recipes?kind=image');
  assert.equal(recipesPath('video', 'krea 2 人像'), 'recipes?kind=video&name=krea%202%20%E4%BA%BA%E5%83%8F');
  assert.equal(recipesPath('image', 'a/b'), 'recipes?kind=image&name=a%2Fb');
});

test('回执归一：items 缺失给空数组、total 缺失退回 items.length', () => {
  assert.deepEqual(recipeItemsOf({ items: [1, 2], total: 9 }), [1, 2]);
  assert.deepEqual(recipeItemsOf({ total: 3 }), []);
  assert.deepEqual(recipeItemsOf(undefined), []);
  assert.deepEqual(recipeItemsOf({ items: 'nope' }), []);
  assert.equal(recipeTotalOf({ items: [1, 2], total: 9 }), 9);
  assert.equal(recipeTotalOf({ items: [1, 2] }), 2);
  assert.equal(recipeTotalOf({ items: [], total: 'x' }), 0);
  assert.equal(recipeTotalOf(null), 0);
});

/* ------------------------------ 表单字段派生 ------------------------------ */

const BIND = { width: '12.width', steps: '12.steps', lora_1_strength: '20.strength_model', prompt: '9.text' };
const PARAMS = {
  width: 1080, steps: 20, lora_1_strength: 0.8, prompt: 'a cat',
  seed: -1, loras: [{ sha: SHA, scale: 0.8 }], extra: { mode: 'x' },
};

test('字段派生：bind 的键在前（带节点目标），params 独有的键在后（prompt/seed 这类白名单参数不能丢）', () => {
  const fields = fieldsFromBind(BIND, PARAMS);
  assert.deepEqual(fields.map((field) => field.key), ['width', 'steps', 'lora_1_strength', 'prompt', 'seed', 'loras', 'extra']);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  assert.equal(byKey.get('width').bind, '12.width', '字段要带节点目标，CreatorField 会显示它');
  assert.equal(byKey.get('prompt').bind, '9.text');
  assert.equal(byKey.get('seed').bind, undefined, 'params 独有的键没有节点目标');
  assert.equal(byKey.get('seed').type, 'seed');
  assert.equal(byKey.get('width').type, 'int');
  assert.equal(byKey.get('steps').type, 'int');
  assert.equal(byKey.get('lora_1_strength').type, 'float');
  assert.equal(byKey.get('prompt').type, 'textarea');
  assert.equal(byKey.get('loras').type, 'loras');
  assert.equal(byKey.get('extra').type, 'json');
  assert.equal(byKey.get('extra').rootKind, 'object');
});

test('字段派生：值缺（bind 有、params 没有）时按名字猜类型，不丢字段', () => {
  const fields = fieldsFromBind({ cfg_scale: '7.cfg', height: '12.height', sampler_name: '12.sampler_name', seed: '12.seed' }, {});
  const byKey = new Map(fields.map((field) => [field.key, field]));
  assert.equal(byKey.get('cfg_scale').type, 'float');
  assert.equal(byKey.get('height').type, 'int');
  assert.equal(byKey.get('sampler_name').type, 'text');
  assert.equal(byKey.get('seed').type, 'seed');
  assert.equal(fields.length, 4);
});

test('字段派生：参考图与 LoRA 走专用控件（多图/多 LoRA 不能退化成文本框）', () => {
  const fields = fieldsFromBind({ source_sha: '4.image', loras: '20.loras' }, { source_shas: [SHA] });
  const byKey = new Map(fields.map((field) => [field.key, field]));
  assert.equal(byKey.get('source_sha').type, 'images');
  assert.equal(byKey.get('source_shas').type, 'images');
  assert.equal(byKey.get('loras').type, 'loras');
  assert.equal(byKey.get('loras').max, 8);
});

test('paramFieldOf：单个参数的七种类型与 json 原样保留', () => {
  assert.equal(paramFieldOf('flag', true).type, 'bool');
  assert.equal(paramFieldOf('n', 12).type, 'int');
  assert.equal(paramFieldOf('f', 1.5).type, 'float');
  assert.equal(paramFieldOf('seed', 42).type, 'seed');
  assert.equal(paramFieldOf('caption', 'x').type, 'textarea');
  assert.deepEqual(paramFieldOf('extra', { a: 1 }).default, { a: 1 }, 'json 字段的默认值必须是对象本身');
  assert.equal(paramFieldOf('list', [1, 2]).rootKind, 'array');
});

test('bundleFields：响应带 ui 就优先用 ui（工作流可能显式改过表单），没 ui 才派生', () => {
  const ui = { version: 1, fields: [{ key: 'prompt', type: 'text', label: '提示词' }] };
  assert.deepEqual(bundleFields(bundleItem({ ui })), ui.fields);
  assert.deepEqual(bundleFields(bundleItem({ ui: { fields: [] } })).map((field) => field.key), ['width', 'seed'],
    '空 fields 的 ui 不算，退回派生');
  assert.deepEqual(bundleFields(bundleItem()).map((field) => field.key), ['width', 'seed']);
  assert.deepEqual(bundleFields(null), []);
});

/* ------------------------------ 画布 ↔ 参数 ------------------------------ */

const WORKFLOW = {
  12: { class_type: 'EmptyLatent', inputs: { width: 1080, height: 1536, model: ['6', 0], steps: 20, cfg: 7 } },
  9: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat', clip: ['6', 1] } },
};

test('paramsFromBind：只读标量，连线引用（["6",0]）与不存在的目标一律跳过', () => {
  const params = paramsFromBind(WORKFLOW, {
    width: '12.width', steps: '12.steps', model: '12.model', text: '9.text', gone: '9.nope', bad: 'nodot',
  });
  assert.deepEqual(params, { width: 1080, steps: 20, text: 'a cat' });
});

test('deriveBind：跳过连线与 __ 前缀，参数名用「节点id.输入名」', () => {
  assert.deepEqual(deriveBind(WORKFLOW), {
    '12.width': '12.width', '12.height': '12.height', '12.steps': '12.steps', '12.cfg': '12.cfg', '9.text': '9.text',
  });
  assert.deepEqual(deriveBind({ 1: { inputs: { __ui: 1, a: ['2', 0], b: 'x' } } }), { '1.b': '1.b' });
  assert.deepEqual(deriveBind(null), {});
});

test('resolveBind：有合法映射就沿用（保住可读参数名），半截映射退回推导', () => {
  assert.deepEqual(resolveBind(WORKFLOW, { width: '12.width' }), { width: '12.width' });
  assert.deepEqual(resolveBind(WORKFLOW, {}), deriveBind(WORKFLOW));
  assert.deepEqual(resolveBind(WORKFLOW, undefined), deriveBind(WORKFLOW));
  assert.deepEqual(resolveBind(WORKFLOW, { width: '' }), deriveBind(WORKFLOW), '空目标等于没有映射');
});

test('splitBindTarget：只认 node.input 两段', () => {
  assert.deepEqual(splitBindTarget('12.width'), { nodeId: '12', input: 'width' });
  assert.equal(splitBindTarget('12'), null);
  assert.equal(splitBindTarget('12.'), null);
  assert.equal(splitBindTarget('.width'), null);
  assert.equal(splitBindTarget(12), null);
});

/* ------------------------------ 保存回执文案 ------------------------------ */

test('保存回执：matched:true 说「已复用」并带上 workflowId 与 bind 键数', () => {
  const text = saveNotice({ matched: true, id: 'b1', name: 'krea2 1080x1536', workflowId: 'wf-mwolnj2f0000' },
    { width: '12.width', steps: '12.steps' });
  assert.match(text, /该参数组合已存在参数束「krea2 1080x1536」，已复用/);
  assert.match(text, /工作流 wf-mwolnj2f0…/);
  assert.match(text, /bind 2 项/);
});

test('保存回执：matched:false 说「已新建」，没有 bind 时不硬凑字数', () => {
  const text = saveNotice({ matched: false, id: 'b2', name: '新参数束' }, {});
  assert.match(text, /已新建参数束「新参数束」/);
  assert.doesNotMatch(text, /已复用/);
  assert.doesNotMatch(text, /bind/);
});

test('保存回执：名字优先用 label（用户可见名），workflowCreated 单独点名', () => {
  const text = saveNotice({ matched: true, name: 'raw-name', label: '人类可读的名字', workflowId: 'wf-1', workflowCreated: true }, { bind: { a: '1.a' } });
  assert.match(text, /「人类可读的名字」/);
  assert.match(text, /新建了工作流/);
});

test('保存回执：撞键复用时说明「你给的名字已记为别名」（否则用户以为名字被吞了）', () => {
  const text = saveNotice({ matched: true, id: 'b1', name: '既有名字', workflowId: 'wf-1' }, { width: '12.width' }, '我起的新名字');
  assert.match(text, /已复用/);
  assert.match(text, /你给的名字「我起的新名字」已记为该束的别名/);
  // 名字一致时不该多说一句
  assert.doesNotMatch(saveNotice({ matched: true, name: '同名' }, {}, '同名'), /别名/);
  // 新建（matched:false）也不该说别名
  assert.doesNotMatch(saveNotice({ matched: false, name: '新束' }, {}, '新束'), /别名/);
});

/* ------------------------------ 两条写接口 ------------------------------ */

test('listRecipes：GET recipes?kind=&name=<q>，结果按集合返回', async () => {
  const items = [bundleItem(), bundleItem({ id: 'b2', label: '另一条' })];
  const fetchStub = createFetchStub([{ status: 200, text: JSON.stringify({ items, total: 7 }) }]);
  const result = await withHost(async () => {
    globalThis.fetch = fetchStub.stub;
    return listRecipes({ kind: 'image', name: 'krea 2' });
  });
  assert.equal(fetchStub.calls.length, 1, '有注入票就不该再打 /ticket');
  assert.equal(fetchStub.calls[0].url, '/api/comfy-studio/recipes?kind=image&name=krea%202');
  assert.equal(fetchStub.calls[0].init.method, 'GET');
  assert.deepEqual(result.items, items);
  assert.equal(result.total, 7);
});

test('listRecipes：无参就是 GET recipes，回执缺 items 时给空集合', async () => {
  const fetchStub = createFetchStub([{ status: 200, text: '{}' }]);
  const result = await withHost(async () => {
    globalThis.fetch = fetchStub.stub;
    return listRecipes();
  });
  assert.equal(fetchStub.calls[0].url, '/api/comfy-studio/recipes');
  assert.deepEqual(result, { items: [], total: 0 });
});

test('pinRecipe：POST recipe/pin {id,pinned}，回执就是请求本身', async () => {
  const fetchStub = createFetchStub([{ status: 200, text: '{"id":"b1","pinned":true}' }]);
  const result = await withHost(async () => {
    globalThis.fetch = fetchStub.stub;
    return pinRecipe('b1', true);
  });
  const [call] = fetchStub.calls;
  assert.equal(call.url, '/api/comfy-studio/recipe/pin');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(JSON.parse(call.init.body), { id: 'b1', pinned: true });
  assert.deepEqual(result, { id: 'b1', pinned: true });
});

test('pinRecipe：旧宿主回空体也按请求值返回；空 id 立刻报错不发请求', async () => {
  const fetchStub = createFetchStub([{ status: 204, text: '' }]);
  const result = await withHost(async () => {
    globalThis.fetch = fetchStub.stub;
    return pinRecipe('b9', false);
  });
  assert.deepEqual(result, { id: 'b9', pinned: false });
  await assert.rejects(() => pinRecipe('', true), /需要参数束 id/);
  assert.equal(fetchStub.calls.length, 1, '空 id 不该发请求');
});

test('pinRecipe：服务端回执的 pinned 才是权威（幂等写被拒时能看出来）', async () => {
  const fetchStub = createFetchStub([{ status: 200, text: '{"id":"b1","pinned":false}' }]);
  const result = await withHost(async () => {
    globalThis.fetch = fetchStub.stub;
    return pinRecipe('b1', true);
  });
  assert.equal(result.pinned, false);
});

/* ------------------------------ 产物标签 ------------------------------ */

test('产物标签：output.type 优先，outputs[] 与 kind 兜底', () => {
  assert.equal(recipeOutputLabel(bundleItem()), '图像');
  assert.equal(recipeOutputLabel(bundleItem({ output: { type: 'video' } })), '视频');
  assert.equal(recipeOutputLabel({ kind: 'image' }), '图像', '旧数据没有 output 也不能丢标签');
  assert.equal(recipeOutputLabel({ outputs: ['image', 'video'] }), '图像+视频');
  assert.equal(recipeOutputLabel({}), '参数束');
  assert.deepEqual(recipeOutputKinds(bundleItem()), ['image']);
  assert.equal(recipeMatchesKind(bundleItem({ output: { type: 'image' } }), 'video'), false);
  assert.equal(recipeMatchesKind(bundleItem({ output: { type: 'image' } }), 'image'), true);
  assert.equal(recipeMatchesKind(bundleItem(), 'all'), true);
});

test('搜索防抖常数存在且是正数（列表请求不该每敲一个字打一次）', () => {
  assert.equal(typeof RECIPE_SEARCH_DEBOUNCE_MS, 'number');
  assert.ok(RECIPE_SEARCH_DEBOUNCE_MS > 0);
});

/* ------------------------------ 库树搜索口径 ------------------------------ */

test('库树搜索：命中别名与新产物形状（撞键复用后用户给的新名字必须能搜到）', async () => {
  const { recipeMatches } = await import('../../src/client/features/library/groups.ts');
  const item = bundleItem({ label: 'Krea 人像', aliases: ['旧名字'], output: { type: 'video' } });
  assert.equal(recipeMatches(item, '旧名字'), true, '别名没进搜索口径');
  assert.equal(recipeMatches(item, '别名'), false);
  assert.equal(recipeMatches(item, 'video'), true, '新形状 output.type 没进搜索口径');
  assert.equal(recipeMatches(item, 'krea'), true);
  assert.equal(recipeMatches(item, ''), true);
  assert.equal(recipeMatches(null, 'x'), false);
  // 旧形状（outputs 数组）仍然认
  assert.equal(recipeMatches({ id: 'b', outputs: ['image'] }, 'image'), true);
});
