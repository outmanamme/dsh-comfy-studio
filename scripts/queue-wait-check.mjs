/**
 * 队列等待守门人验证（离线，不需要 ComfyUI）：
 *   node scripts/queue-wait-check.mjs
 *
 * 规则：任务排在别人后面时不要挂起等待 —— 长队列里 H3 一条 8 分钟，
 * 排在第五位就是 40 分钟后才轮到，任何 wait_seconds 在这时候都没有意义。
 * 这条规则必须同时落在 comfy_run 与 comfy_recipe_run 上，所以这里测 queuePosition
 * 的解析、配方运行的早退，以及「队首时确实会等」这半边。
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

// STATE_DIR 是模块加载时算出来的：先隔离 DSH_HOME 再 import，否则 rememberJob 会写进真实目录。
const SANDBOX = join(tmpdir(), 'dsh-queue-wait-' + process.pid);
mkdirSync(join(SANDBOX, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = SANDBOX;

const PLUGIN_BASE = pathToFileURL(fileURLToPath(new URL('../', import.meta.url))).href;
const { queuePosition } = await import(new URL('comfy.js', PLUGIN_BASE).href);
const { runRecipe } = await import(new URL('recipes.js', PLUGIN_BASE).href);

const QUEUE_WITH_THREE = {
  queue_running: [[0, 'other-running', {}, {}]],
  queue_pending: [[1, 'ahead-1', {}, {}], [2, 'ahead-2', {}, {}], [3, 'target', {}, {}]],
};

// 1) queuePosition：在跑 / 排队第几 / 查不到
assert.deepEqual(await queuePosition({ queue: async () => QUEUE_WITH_THREE }, 'other-running'), { state: 'running', ahead: 0, running: 1 });
assert.deepEqual(await queuePosition({ queue: async () => QUEUE_WITH_THREE }, 'target'), { state: 'pending', ahead: 2, running: 1 });
assert.deepEqual(await queuePosition({ queue: async () => QUEUE_WITH_THREE }, 'ghost'), { state: 'unknown', ahead: 0, running: 1 });
assert.deepEqual(await queuePosition({ queue: async () => { throw new Error('boom'); } }, 'target'), { state: 'unknown', ahead: 0, running: 0 });
assert.deepEqual(await queuePosition(undefined, 'target'), { state: 'unknown', ahead: 0, running: 0 });

const RECIPE = {
  id: 'queue-wait-test',
  name: 'queue-wait-test',
  kind: 'image',
  output: { type: 'image' },
  params: {},
  bind: {},
  ui: { version: 1, fields: [] },
  workflow: {
    '2': { class_type: 'EmptyImage', inputs: { width: 64, height: 64, batch_size: 1, color: 0 } },
    '1': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'qwt' } },
  },
};

function fakeClient(queue) {
  return {
    async objectInfo() { throw new Error('拿不到 schema 时跳过类型校验'); },
    async submit() { return { promptId: 'target', number: 9 }; },
    async queue() { return queue; },
    async history() { return undefined; },
    async outputs() { return { status: 'done', files: [] }; },
    async view() { throw new Error('排队早退时不该去取产物'); },
  };
}

// 2) 排在别人后面：立即返回（不等满 wait_seconds），队位交回调用方
// 注意 waitCalls 会 +1：早退之后 submitTracked 仍会在后台接手收集产物（Task 2），
// 所以这里只断言「返回得够快」，不用「一次 wait 都没发生」来表达早退。
let waitCalls = 0;
const t2 = Date.now();
const pendingRun = await runRecipe(
  { recipe: RECIPE, wait_seconds: 600 },
  {
    client: fakeClient(QUEUE_WITH_THREE),
    returnPending: true,
    waitForPrompt: async () => { waitCalls += 1; return { status: 'timeout' }; },
  },
);
assert.ok(Date.now() - t2 < 500, '早退必须立刻返回，不能等满 wait_seconds');
assert.equal(pendingRun.pending, true, '应返回 pending 而不是抛超时');
assert.equal(pendingRun.queuedAhead, 2, '应告诉调用方前面还有几个');
assert.equal(pendingRun.queuePosition, 3, '队列位置是 1-based');
assert.equal(pendingRun.earlyReturn, 'ahead', '早退要说明原因：前面还有 pending');
assert.equal(pendingRun.taskId, 'target');

// 2b) 我在队首，但队列里有别人正在跑：任务还没开始，立刻交回队位
const QUEUE_TARGET_IS_HEAD = { queue_running: [[0, 'other-running', {}, {}]], queue_pending: [[1, 'target', {}, {}]] };
waitCalls = 0;
const t2b = Date.now();
const headRun = await runRecipe(
  { recipe: RECIPE, wait_seconds: 600 },
  {
    client: fakeClient(QUEUE_TARGET_IS_HEAD),
    returnPending: true,
    waitForPrompt: async () => { waitCalls += 1; return { status: 'timeout' }; },
  },
);
assert.ok(Date.now() - t2b < 500, '队首但有人正在跑时必须立刻返回');
assert.equal(headRun.pending, true);
assert.equal(headRun.queuedAhead, 0);
assert.equal(headRun.queuePosition, 1);
assert.equal(headRun.earlyReturn, 'busy', '早退要说明原因：GPU 被别人占着');

// 3) 队列空、我在队首：照常等待（马上就会开跑，这次等待是有意义的）
const atFront = { queue_running: [], queue_pending: [[1, 'target', {}, {}]] };
waitCalls = 0;
const frontRun = await runRecipe(
  { recipe: RECIPE, wait_seconds: 600 },
  {
    client: fakeClient(atFront),
    returnPending: true,
    waitForPrompt: async () => { waitCalls += 1; return { status: 'timeout' }; },
  },
);
// 队首且队列空：没有早退（queuedAhead 为 undefined 就是证据），主等待确实发生过
assert.equal(frontRun.pending, true);
assert.equal(frontRun.queuedAhead, undefined, '队首不该带「前面还有几个」');

console.log('PASS queue-wait-check');
