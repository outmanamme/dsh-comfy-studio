/**
 * 提交单点化自检（Task 3）：注入 fake client，不连 ComfyUI、不写真实 state。
 * 覆盖：提交前落记录 + planned 占位、完成时全产物落盘与 ready 侧车、batch 多槽位、
 *       失败路径写 error、waitSeconds=0 只排队、temp 产物标 .mid。
 *
 *   node scripts/submit-tracked-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-submit-check-' + process.pid);
mkdirSync(ROOT, { recursive: true });
console.log('临时目录：' + ROOT);

let submit;
try {
  submit = await import('../submit.js');
} catch (error) {
  console.log('FAIL 无法加载 ../submit.js：' + error.message);
  process.exit(1);
}
const { submitTracked, planFromWorkflow, slotsFromFiles } = submit;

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

const WORKFLOW = {
  '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'a' } },
  '12': { class_type: 'SaveVideo', inputs: { video: ['11', 0] } },
};

function runFile(id) { return join(ROOT, 'runs', id + '.json'); }
function readRunJson(id) { return JSON.parse(readFileSync(runFile(id), 'utf8')); }

check('planFromWorkflow 只认保存类节点，按类名判 kind', () => {
  const plan = planFromWorkflow(WORKFLOW);
  assert.equal(plan.length, 2);
  const image = plan.find((s) => s.nodeId === '9');
  const video = plan.find((s) => s.nodeId === '12');
  assert.equal(image.kind, 'image');
  assert.equal(video.kind, 'video');
});

check('slotsFromFiles 按节点分组给 index，temp 标 mid', () => {
  const slots = slotsFromFiles([
    { nodeId: '9', filename: 'a_1.png', type: 'output', kind: 'image' },
    { nodeId: '9', filename: 'a_2.png', type: 'output', kind: 'image' },
    { nodeId: '12', filename: 'v_1.mp4', type: 'temp', kind: 'video' },
    { nodeId: '12', filename: 'v_2.mp4', type: 'output', kind: 'video' },
  ]);
  assert.equal(slots.length, 4);
  assert.deepEqual(slots.filter((s) => s.nodeId === '9').map((s) => s.index), [0, 1]);
  const temps = slots.filter((s) => s.mid === true);
  assert.equal(temps.length, 1);
  assert.equal(temps[0].filename, 'v_1.mp4');
});

let sawRunBeforeSubmit = false;
const files = [
  { nodeId: '9', key: 'images', filename: 'a_00001_.png', subfolder: '', type: 'output', kind: 'image' },
  { nodeId: '9', key: 'images', filename: 'a_00002_.png', subfolder: '', type: 'output', kind: 'image' },
  { nodeId: '9', key: 'images', filename: 'a_00003_.png', subfolder: '', type: 'output', kind: 'image' },
  { nodeId: '12', key: 'gifs', filename: 'v_00001_.mp4', subfolder: '', type: 'temp', kind: 'video' },
];

function makeClient() {
  return {
    async submit(workflow, options) {
      sawRunBeforeSubmit = existsSync(runFile(options.promptId));
      return { promptId: options.promptId, number: 1 };
    },
    async view() {
      return { ok: true, body: {}, async arrayBuffer() { return Buffer.from('fake-media-bytes'); } };
    },
  };
}

let promotedId = '';
await check('submitTracked：提交前落记录 + planned 占位，完成后全产物 ready', async () => {
  const result = await submitTracked({
    origin: 'tool',
    source: 'recipe',
    recipe: 'krea2-turbo',
    params: { seed: 42 },
    workflow: WORKFLOW,
    waitSeconds: 60,
  }, {
    stateDir: ROOT,
    client: makeClient(),
    waitForPrompt: async () => ({ status: 'done', files, entry: {} }),
  });
  promotedId = result.promptId;
  assert.equal(sawRunBeforeSubmit, true, 'run 必须在 submit 之前落盘');
  assert.equal(result.status, 'done');
  assert.equal(result.outputs.length, 4);
  const run = readRunJson(result.promptId);
  assert.equal(run.origin, 'tool');
  assert.match(run.requestId, /^req-/);
  assert.equal(run.outputSlots.length, 4);
  assert.ok(run.outputSlots.every((slot) => slot.state === 'ready'));
  // B3：中间产物（type=temp）的槽位 id 必须带 .mid，否则面板拿到的 id 指向不存在的侧车
  const midSlot = result.outputs.find((slot) => slot.mid === true);
  assert.ok(midSlot, '夹具里应有一个 temp 产物');
  assert.match(midSlot.id, /\.mid$/);
  // 三个 png + 一个 mid mp4 都落盘了
  const images = readdirSync(join(ROOT, 'outputs', 'images'));
  assert.equal(images.filter((n) => n.endsWith('.png')).length, 3);
  const videos = readdirSync(join(ROOT, 'outputs', 'videos'));
  assert.equal(videos.filter((n) => n.endsWith('.mp4')).length, 1);
  // 侧车 state=ready 且 promptId 与文件名一致
  const meta = JSON.parse(readFileSync(join(ROOT, 'outputs', '.meta', result.promptId + '__s9-1.json'), 'utf8'));
  assert.equal(meta.state, 'ready');
  assert.equal(meta.promptId, result.promptId);
  assert.equal(meta.slot.index, 1);
});

await check('submitTracked：waitSeconds=0 只排队，槽位停在 planned', async () => {
  const result = await submitTracked({
    origin: 'ui',
    source: 'canvas',
    workflow: WORKFLOW,
    waitSeconds: 0,
  }, { stateDir: ROOT, client: makeClient() });
  assert.equal(result.status, 'queued');
  const run = readRunJson(result.promptId);
  assert.equal(run.origin, 'ui');
  assert.equal(run.outputSlots.length, 2);
  assert.ok(run.outputSlots.every((slot) => slot.state === 'planned'));
});

await check('submitTracked：waitSeconds=0 立即返回，但后台仍把产物收集成 ready', async () => {
  const stateDir = join(ROOT, 'bg');
  mkdirSync(stateDir, { recursive: true });
  const out = await submitTracked({
    origin: 'tool',
    source: 'recipe',
    workflow: WORKFLOW,
    waitSeconds: 0,
  }, {
    stateDir,
    client: makeClient(),
    waitForPrompt: async () => ({ status: 'done', files }),
  });
  assert.equal(out.status, 'queued', '同步返回必须是 queued，不能阻塞');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const run = JSON.parse(readFileSync(join(stateDir, 'runs', out.promptId + '.json'), 'utf8'));
  const states = run.outputSlots.map((slot) => slot.state);
  assert.ok(states.every((state) => state === 'ready'), '后台链应把槽位写成 ready，实际：' + JSON.stringify(states));
});

await check('submitTracked：wait_seconds 等不到时也转后台收集（长视频不丢产物）', async () => {
  const stateDir = join(ROOT, 'bg-timeout');
  mkdirSync(stateDir, { recursive: true });
  let calls = 0;
  const out = await submitTracked({
    origin: 'tool',
    source: 'canvas',
    workflow: WORKFLOW,
    promptId: 'bg-timeout-1',
    waitSeconds: 30,
  }, {
    stateDir,
    client: makeClient(),
    // 第一次（主等待）超时，第二次（后台链）立刻完成
    waitForPrompt: async () => {
      calls += 1;
      return calls === 1 ? { status: 'timeout' } : { status: 'done', files };
    },
  });
  assert.equal(out.status, 'queued', '主等待超时仍返回 queued，prompt_id 不能丢');
  assert.ok(out.done, '必须交出后台收集链');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const run = JSON.parse(readFileSync(join(stateDir, 'runs', 'bg-timeout-1.json'), 'utf8'));
  const states = run.outputSlots.map((slot) => slot.state);
  assert.ok(states.every((state) => state === 'ready'), '超时后后台链应继续收集，实际：' + JSON.stringify(states));
});

await check('submitTracked：submit 抛错时记录标 error 并保留原因', async () => {
  const client = {
    async submit() { throw new Error('队列满'); },
    async view() { return { ok: true, body: {}, async arrayBuffer() { return Buffer.from(''); } }; },
  };
  let thrown;
  try {
    await submitTracked({ workflow: WORKFLOW, waitSeconds: 60 }, { stateDir: ROOT, client });
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, '必须把提交失败抛给调用方');
  const runsDir = join(ROOT, 'runs');
  const names = readdirSync(runsDir).filter((n) => n.endsWith('.json'));
  const failed = names.map((n) => JSON.parse(readFileSync(join(runsDir, n), 'utf8'))).find((r) => r.status === 'error');
  assert.ok(failed, '必须有一条 error 记录');
  assert.match(failed.error.message, /队列满/);
});

await check('submitTracked：缺 workflow 直接 400，不建记录', async () => {
  let thrown;
  try {
    await submitTracked({}, { stateDir: ROOT, client: makeClient() });
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown);
  assert.equal(thrown.status, 400);
});


await check('submit 抛错时清掉 planned 占位（不留幽灵槽位）', async () => {
  const stateDir = join(ROOT, 'case-fail');
  mkdirSync(stateDir, { recursive: true });
  const client = {
    async submit() { throw new Error('队列满'); },
    async view() { return { ok: true, body: {}, async arrayBuffer() { return Buffer.from(''); } }; },
  };
  const before = new Set(readdirSync(join(ROOT, 'outputs', '.meta')).filter((n) => n.endsWith('.json')));
  try { await submitTracked({ workflow: WORKFLOW, waitSeconds: 60 }, { stateDir: ROOT, client }); } catch { /* 预期抛 */ }
  const after = readdirSync(join(ROOT, 'outputs', '.meta')).filter((n) => n.endsWith('.json')).filter((n) => !before.has(n));
  assert.deepEqual(after, [], '失败后不应新增侧车');
});

await check('排队时立即返回队位，槽位保持 planned', async () => {
  const outcome = await submitTracked({
    origin: 'tool',
    source: 'canvas',
    workflow: WORKFLOW,
    waitSeconds: 600,
    returnPendingWhenAhead: true,
  }, {
    stateDir: ROOT,
    client: makeClient(),
    queuePosition: async () => ({ state: 'pending', ahead: 2 }),
    waitForPrompt: async () => { throw new Error('排队时不该进入等待'); },
  });
  assert.equal(outcome.status, 'queued');
  assert.equal(outcome.queuePosition, 3);
  assert.equal(outcome.queuedAhead, 2);
});
console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  rmSync(ROOT, { recursive: true, force: true });
  process.exit(1);
}
rmSync(ROOT, { recursive: true, force: true });
console.log('全部通过');