/**
 * 两个真实 bug 的回归网（2026-11-21 用户实测报的）：
 *
 *  A. 「图库删干净了，任务记录还在」
 *     根因：mediaOf 把侧车里登记的、但磁盘上已经不存在的路径也算成产物，
 *           于是 deleteOutputs / sweep 的「产物归零」永远判不成立，记录永远不删。
 *  B. 「任务点不进画布，没有选项」
 *     根因：pruneRuns 对受保护的记录做 workflowSlim，把 workflow 清成 {}，
 *           而前端「载入画布」正是靠 workflow 非空才渲染。
 *
 * 这两个用例都直接钉住根因，不测表面现象。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { pruneOrphanRuns } from '../../deletion.js';
import { pruneRuns } from '../../runs.js';

function makeState(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cfs-orphan-'));
  for (const sub of [join('outputs', 'images'), join('outputs', 'videos'), join('outputs', '.meta'), 'runs']) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  return dir;
}

function writeRun(stateDir: string, id: string, extra: Record<string, unknown> = {}): void {
  writeFileSync(join(stateDir, 'runs', id + '.json'), JSON.stringify({
    promptId: id,
    at: '2026-11-20T00:00:00.000Z',
    status: 'done',
    outputs: { '9': { images: [{ filename: 'x.png' }] } },
    outputSlots: [{ id: id + '__s9-0' }],
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    nodeCount: 1,
    ...extra,
  }), 'utf8');
}

/** 写一份「指向已经不在磁盘上的媒体」的侧车 —— 这是 bug A 的关键夹具。 */
function writeStaleSidecar(stateDir: string, id: string): void {
  writeFileSync(join(stateDir, 'outputs', '.meta', id + '__s9-0.json'), JSON.stringify({
    // v2 侧车的形状：id 是槽位 stem（dropOutputs 按它删），promptId 用来归属。
    // 少写 id 会让「删记录时顺带清侧车」静默失效 —— 夹具也要照真实格式来。
    v: 2,
    id: id + '__s9-0',
    taskId: id + '__s9-0',
    file: join(stateDir, 'outputs', 'images', id + '__s9-0.png'), // 故意不创建这个文件
    promptId: id,
  }), 'utf8');
}

const ID_ORPHAN = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa';
const ID_ALIVE = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb';
const ID_NEVER = 'cccccccc-3333-4ccc-8ccc-cccccccccccc';
const ID_RUNNING = 'dddddddd-4444-4ddd-8ddd-dddddddddddd';

function seed(stateDir: string): void {
  // 1) 产物已归零，但侧车还残留（bug A 的现场）
  writeRun(stateDir, ID_ORPHAN);
  writeStaleSidecar(stateDir, ID_ORPHAN);
  // 2) 产物还在 —— 不该被清
  writeRun(stateDir, ID_ALIVE);
  writeFileSync(join(stateDir, 'outputs', 'images', ID_ALIVE + '__s9-0.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  // 3) 从没产出过的失败记录 —— 不在清扫范围
  writeRun(stateDir, ID_NEVER, { status: 'error', outputs: {}, outputSlots: [] });
  // 4) 还在跑 —— 只标 orphaned，不删
  writeRun(stateDir, ID_RUNNING, { status: 'running' });
}

test('bug A 回归：侧车指向已删文件不算「还有产物」，记录必须被清掉', async () => {
  const stateDir = makeState();
  try {
    seed(stateDir);
    // 前置：mediaOf 不再把不存在的路径算成产物（直接表现为记录可被清扫）
    const result = await pruneOrphanRuns({ stateDir, trashDays: 0 });
    assert.ok(result.dropped.includes(ID_ORPHAN), '产物已归零的记录必须被清：' + JSON.stringify(result.dropped));
    assert.equal(existsSync(join(stateDir, 'runs', ID_ORPHAN + '.json')), false, '记录文件应当被删掉');
    // 侧车也要一起走（deleteRun 的 dropOutputs 负责）
    assert.equal(existsSync(join(stateDir, 'outputs', '.meta', ID_ORPHAN + '__s9-0.json')), false, '残留侧车应当被一并清掉');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('bug A 回归：产物还在 / 从没产出 / 还在跑 —— 三种都不能误删', async () => {
  const stateDir = makeState();
  try {
    seed(stateDir);
    const result = await pruneOrphanRuns({ stateDir, trashDays: 0 });
    assert.equal(result.dropped.includes(ID_ALIVE), false, '还有产物的记录不能删');
    assert.equal(existsSync(join(stateDir, 'outputs', 'images', ID_ALIVE + '__s9-0.png')), true, '产物文件更不能被删');
    assert.equal(result.dropped.includes(ID_NEVER), false, '从没产出过的失败记录不在清扫范围');
    assert.equal(result.dropped.includes(ID_RUNNING), false, 'open 状态的记录不删');
    const running = JSON.parse(readFileSync(join(stateDir, 'runs', ID_RUNNING + '.json'), 'utf8'));
    assert.equal(running.status, 'orphaned', '跑着的记录应当被标 orphaned，等终态再清');
    assert.equal(readdirSync(join(stateDir, 'runs')).filter((n) => n.endsWith('.json')).length, 3, '只剩三条该留的');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('bug B 回归：pruneRuns 不再把受保护记录的 workflow 清空', () => {
  const stateDir = makeState();
  try {
    const id = 'eeeeeeee-5555-4eee-8eee-eeeeeeeeeeee';
    writeRun(stateDir, id);
    const result = pruneRuns(stateDir, { keep: 0, protectedIds: [id] });
    assert.equal(result.slimmed, 0, 'slimmed 恒为 0（不再瘦身）');
    const kept = JSON.parse(readFileSync(join(stateDir, 'runs', id + '.json'), 'utf8'));
    assert.notEqual(kept.workflowSlim, true, '不能标成 slim');
    assert.deepEqual(kept.workflow, { 1: { class_type: 'SaveImage', inputs: {} } }, 'workflow 必须原样保留（载入画布要用）');
    assert.equal(existsSync(join(stateDir, 'runs', id + '.json')), true, '受保护的记录本来就不参与剪枝');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
