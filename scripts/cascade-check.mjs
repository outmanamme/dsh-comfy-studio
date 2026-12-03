/**
 * 级联删除自检（Task 4）：夹具全在系统临时目录。
 * 覆盖：删 run 清光产物、删单条保留 run、删最后一条删 run、批量末次结算、
 *       回收站 vs 硬删、open 状态先 cancel、cancel 失败挂 deleting、幂等。
 *
 *   node scripts/cascade-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-cascade-check-' + process.pid);
mkdirSync(ROOT, { recursive: true });
console.log('临时目录：' + ROOT);

let deletion;
try {
  deletion = await import('../deletion.js');
} catch (error) {
  console.log('FAIL 无法加载 ../deletion.js：' + error.message);
  process.exit(1);
}
const { deleteRun, deleteOutputs } = deletion;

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

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

function makeState() {
  const state = join(ROOT, 'state-' + Math.random().toString(36).slice(2));
  const images = join(state, 'outputs', 'images');
  const videos = join(state, 'outputs', 'videos');
  const meta = join(state, 'outputs', '.meta');
  const runs = join(state, 'runs');
  for (const dir of [images, videos, meta, runs]) mkdirSync(dir, { recursive: true });
  const slot = (promptId, nodeId, index, kind) => {
    const stem = promptId + '__s' + nodeId + '-' + index;
    const ext = kind === 'video' ? 'mp4' : 'png';
    const dir = kind === 'video' ? videos : images;
    const file = join(dir, stem + '.' + ext);
    writeFileSync(file, 'media-' + stem, 'utf8');
    writeFileSync(join(meta, stem + '.json'), JSON.stringify({
      v: 2, id: stem, promptId, nodeId, slot: { index, mid: false }, kind,
      file, ext, bytes: 12, sha256: '', state: 'ready', source: 'recipe', origin: 'tool',
      createdAt: '2026-11-20T10:00:00Z', completedAt: '2026-11-20T10:01:00Z',
    }, null, 2), 'utf8');
    return file;
  };
  const filesA = [slot(A, '9', 0, 'image'), slot(A, '9', 1, 'image'), slot(A, '12', 0, 'video')];
  slot(B, '9', 0, 'image');
  slot(C, '9', 0, 'image');
  writeFileSync(join(runs, A + '.json'), JSON.stringify({ promptId: A, status: 'done', at: '2026-11-20T10:00:00Z', outputs: {} }), 'utf8');
  writeFileSync(join(runs, B + '.json'), JSON.stringify({ promptId: B, status: 'queued', at: '2026-11-20T10:00:00Z', outputs: {} }), 'utf8');
  writeFileSync(join(state, 'jobs.json'), JSON.stringify([
    { promptId: A, at: '2026-11-20T10:00:00Z' },
    { promptId: B, at: '2026-11-20T10:00:00Z' },
  ]), 'utf8');
  return { state, images, videos, meta, runs, filesA };
}

await check('删任务记录：产物全消失、run 与 job 条目消失、ledger 留一行', async () => {
  const fx = makeState();
  const result = await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 7 });
  assert.equal(result.runDeleted, true);
  assert.equal(result.deletedOutputs.length, 3);
  assert.equal(existsSync(join(fx.runs, A + '.json')), false);
  // 只断言 A 名下的产物没了：B / C 的产物还在同一个目录里
  assert.deepEqual(readdirSync(fx.images).filter((n) => n.startsWith(A)), []);
  assert.deepEqual(readdirSync(fx.videos).filter((n) => n.startsWith(A)), []);
  assert.deepEqual(readdirSync(fx.meta).filter((n) => n.startsWith(A)), []);
  const jobs = JSON.parse(readFileSync(join(fx.state, 'jobs.json'), 'utf8'));
  assert.deepEqual(jobs.map((j) => j.promptId), [B]);
  const ledger = readFileSync(join(fx.state, 'outputs', '.ledger', 'deletions.jsonl'), 'utf8').trim().split('\n');
  assert.equal(ledger.length, 1);
  assert.equal(JSON.parse(ledger[0]).trigger, 'ui:run');
});

await check('回收站：媒体进 .trash/<date>/，可找回', async () => {
  const fx = makeState();
  await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 7 });
  const trashRoot = join(fx.state, 'outputs', '.trash');
  const days = readdirSync(trashRoot);
  assert.equal(days.length, 1);
  const kept = readdirSync(join(trashRoot, days[0]));
  assert.equal(kept.filter((n) => n.endsWith('.png')).length, 2);
  assert.equal(kept.filter((n) => n.endsWith('.mp4')).length, 1);
});

await check('trashDays=0 时硬删，不进回收站', async () => {
  const fx = makeState();
  await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 0 });
  assert.equal(existsSync(join(fx.state, 'outputs', '.trash')), false);
  assert.deepEqual(readdirSync(fx.images).filter((n) => n.startsWith(A)), []);
});

await check('删单条产物：run 保留', async () => {
  const fx = makeState();
  const result = await deleteOutputs({ stateDir: fx.state, items: [{ file: fx.filesA[0] }], trigger: 'ui:output', trashDays: 7 });
  assert.equal(result.deleted.length, 1);
  assert.deepEqual(result.runsDropped, []);
  assert.equal(existsSync(join(fx.runs, A + '.json')), true);
  // 该任务还剩 1 条产物（另一张图），同名前缀只少了被删的那一条
  assert.equal(readdirSync(fx.images).filter((n) => n.startsWith(A)).length, 1);
});

await check('批量删同任务剩余产物：批末统一结算，run 只掉一次', async () => {
  const fx = makeState();
  const result = await deleteOutputs({
    stateDir: fx.state,
    // 三条一起删：批量删除的语义是「用户勾选的那一批」，不是「删到剩一条」
    items: [{ file: fx.filesA[0] }, { file: fx.filesA[1] }, { file: fx.filesA[2] }],
    trigger: 'ui:output',
    trashDays: 7,
  });
  assert.equal(result.deleted.length, 3);
  assert.equal(result.runsDropped.filter((id) => id === A).length, 1);
  assert.equal(existsSync(join(fx.runs, A + '.json')), false);
});

await check('open 状态删 run：先 cancel 再删', async () => {
  const fx = makeState();
  let cancelled = '';
  const result = await deleteRun({
    stateDir: fx.state, promptId: B, trigger: 'ui:run', trashDays: 7,
    cancel: async (id) => { cancelled = id; return { ok: true }; },
  });
  assert.equal(cancelled, B);
  assert.equal(result.runDeleted, true);
  assert.equal(existsSync(join(fx.runs, B + '.json')), false);
});

await check('open 状态 cancel 失败：挂 deleting，媒体保留', async () => {
  const fx = makeState();
  const result = await deleteRun({
    stateDir: fx.state, promptId: B, trigger: 'ui:run', trashDays: 7,
    cancel: async () => { throw new Error('队列清空被拒'); },
  });
  assert.equal(result.pending, true);
  assert.equal(existsSync(join(fx.runs, B + '.json')), true);
  const run = JSON.parse(readFileSync(join(fx.runs, B + '.json'), 'utf8'));
  assert.equal(run.status, 'deleting');
  assert.equal(readdirSync(fx.images).filter((n) => n.startsWith(B)).length, 1);
});

await check('幂等：重复删同一条 run 不抛', async () => {
  const fx = makeState();
  await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 7 });
  const again = await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 7 });
  assert.equal(again.runDeleted, false);
  assert.deepEqual(again.deletedOutputs, []);
});

await check('删未关联产物（无 run）：只删文件，不碰别人', async () => {
  const fx = makeState();
  const file = join(fx.images, C + '__s9-0.png');
  const result = await deleteOutputs({ stateDir: fx.state, items: [{ file }], trigger: 'ui:output', trashDays: 7 });
  assert.equal(result.deleted.length, 1);
  assert.deepEqual(result.runsDropped, []);
  assert.equal(existsSync(join(fx.runs, A + '.json')), true);
});


await check('剪枝：有产物的记录只瘦身不删（I8）', async () => {
  const runsMod = await import('../runs.js');
  const stateDir = join(ROOT, 'prune-' + Math.random().toString(36).slice(2));
  mkdirSync(join(stateDir, 'runs'), { recursive: true });
  const mk = (id, at, workflow) => writeFileSync(join(stateDir, 'runs', id + '.json'), JSON.stringify({
    promptId: id, at, status: 'done', workflow, nodes: [], outputs: {},
  }), 'utf8');
  mk('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-11-01T00:00:00Z', { 1: { class_type: 'SaveImage' } });
  mk('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '2026-11-02T00:00:00Z', { 1: { class_type: 'SaveImage' } });
  mk('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '2026-11-03T00:00:00Z', { 1: { class_type: 'SaveImage' } });
  const result = runsMod.pruneRuns(stateDir, {
    keep: 1,
    protectedIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
  });
  assert.equal(result.removed, 1, '只有一条该被删');
  assert.equal(existsSync(join(stateDir, 'runs', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.json')), true, '有产物的那条必须在');
  assert.equal(existsSync(join(stateDir, 'runs', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.json')), false, '最老的无产物记录该被删');
  const kept = JSON.parse(readFileSync(join(stateDir, 'runs', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.json'), 'utf8'));
  // 设计已改：受保护的记录**不再**瘦身 workflow（workflowSlim 撤销）。
  // 因为 workflow 是「载入画布」的唯一输入，清成 {} 会让那条记录再也进不了画布。
  assert.notEqual(kept.workflowSlim, true, '被保护的记录不再瘦身');
  assert.deepEqual(kept.workflow, { 1: { class_type: 'SaveImage' } }, 'workflow 必须原样保留（载入画布要用）');
  assert.equal(result.slimmed, 0, 'slimmed 恒为 0（保留字段只为兼容调用方）');
});
await check('删 run 也清 v1 侧车登记的 files（配方通道的旧命名产物）', async () => {
  const stateDir = join(ROOT, 'legacy-' + Math.random().toString(36).slice(2));
  const images = join(stateDir, 'outputs', 'images');
  const meta = join(stateDir, 'outputs', '.meta');
  const runs = join(stateDir, 'runs');
  for (const dir of [images, meta, runs]) mkdirSync(dir, { recursive: true });
  const legacyFile = join(images, A + '.png');
  writeFileSync(legacyFile, 'legacy-media', 'utf8');
  // v1 侧车：没有 file 字段，产物清单在 files 数组里
  writeFileSync(join(meta, A + '.json'), JSON.stringify({
    taskId: A, recipe: 'krea2', kind: 'image', params: { seed: 1 },
    files: [legacyFile], startedAt: '2026-11-20T10:00:00Z', elapsed: 12,
  }), 'utf8');
  writeFileSync(join(runs, A + '.json'), JSON.stringify({ promptId: A, status: 'done', at: '2026-11-20T10:00:00Z' }), 'utf8');
  const result = await deleteRun({ stateDir, promptId: A, trigger: 'ui:run', trashDays: 7 });
  assert.equal(result.runDeleted, true);
  assert.equal(existsSync(legacyFile), false, 'v1 侧车 files 里登记的产物也必须被删');
});

await check('mediaOf 只认 outputs 目录内的媒体文件（v1 侧车里的 URL/外部路径被滤掉）', async () => {
  const stateDir = join(ROOT, 'guard-' + Math.random().toString(36).slice(2));
  const images = join(stateDir, 'outputs', 'images');
  const meta = join(stateDir, 'outputs', '.meta');
  mkdirSync(images, { recursive: true });
  mkdirSync(meta, { recursive: true });
  const real = join(images, A + '.png');
  writeFileSync(real, 'x', 'utf8');
  const outside = join(ROOT, 'outside-secret.png');
  writeFileSync(outside, 'do-not-delete', 'utf8');
  writeFileSync(join(meta, A + '.json'), JSON.stringify({
    taskId: A, recipe: 'krea2', kind: 'image',
    files: [real, 'output?id=' + A, '/api/comfy-studio/output?id=' + A, outside],
  }), 'utf8');
  const list = deletion.mediaOf(stateDir, A);
  assert.deepEqual(list, [real], '必须只留下 outputs 内的真实媒体路径');
  assert.equal(existsSync(outside), true, '目录外文件不许被列入待删清单');
});

await check('B1：非法 promptId（路径穿越）被拒，不碰任何外部文件', async () => {
  const fx = makeState();
  const before = readdirSync(fx.runs).sort().join(',');
  const evil = join(ROOT, 'secret');
  const result = await deleteRun({ stateDir: fx.state, promptId: '../../secret', trigger: 'ui:run', trashDays: 7 });
  assert.equal(result.runDeleted, false);
  assert.ok(result.errors.length > 0, '必须报错而不是静默');
  assert.equal(existsSync(evil + '.json'), false, '不许在 runs 之外造文件');
  assert.equal(readdirSync(fx.runs).sort().join(','), before, 'runs 目录不能被改动');
  assert.equal(existsSync(join(fx.images, A + '__s9-0.png')), true, 'A 的产物不能被误删');
});

await check('E7：删除审计里的 bytes 是真实体积', async () => {
  const fx = makeState();
  await deleteRun({ stateDir: fx.state, promptId: A, trigger: 'ui:run', trashDays: 7 });
  const line = readFileSync(join(fx.state, 'outputs', '.ledger', 'deletions.jsonl'), 'utf8').trim().split('\n').pop();
  const entry = JSON.parse(line);
  assert.ok(entry.bytes > 0, 'bytes 必须累加真实大小，实际 ' + entry.bytes);
});

await check('B4：启动重放 tombstone（半途崩溃能续删）', async () => {
  const stateDir = join(ROOT, 'tomb-' + Math.random().toString(36).slice(2));
  const images = join(stateDir, 'outputs', 'images');
  const meta = join(stateDir, 'outputs', '.meta');
  const tombDir = join(stateDir, 'runs', '.tombstone');
  for (const dir of [images, meta, tombDir]) mkdirSync(dir, { recursive: true });
  const file = join(images, A + '__s9-0.png');
  writeFileSync(file, 'left-over', 'utf8');
  writeFileSync(join(meta, A + '__s9-0.json'), JSON.stringify({ v: 2, id: A + '__s9-0', promptId: A, nodeId: '9', slot: { index: 0, mid: false }, kind: 'image', file, state: 'ready' }), 'utf8');
  writeFileSync(join(tombDir, A + '.json'), JSON.stringify({ promptId: A, files: [file], slots: [A + '__s9-0'], at: '2026-11-20T10:00:00Z' }), 'utf8');
  const replayed = await deletion.replayTombstones({ stateDir, trashDays: 0 });
  assert.ok(replayed.done >= 1, '应重放至少一条 tombstone，实际 ' + JSON.stringify(replayed));
  assert.equal(existsSync(file), false, '残留产物应被清掉');
  assert.equal(existsSync(join(tombDir, A + '.json')), false, 'tombstone 收尾后应删除');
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