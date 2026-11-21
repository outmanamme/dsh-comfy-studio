/**
 * 对账 + 提交身份的行为验证（离线，不需要真 ComfyUI）：
 *   node scripts/reconcile-check.mjs
 *
 * 覆盖的是最容易「静默出错」的那几条：对账误判、幂等、轮询器补位、提交身份恒定。
 *   1. 队列里有的记录 → 恢复成 running，并重新盯上；
 *   2. 队列和历史都没有 → lost（不再是假排队）；
 *   3. 有历史 → 合并成 done 并带产物；
 *   4. markLost 幂等（不把 done 打成 lost）；
 *   5. 轮询器满了进 waiting，前面的停表后补位。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SANDBOX = join(tmpdir(), 'dsh-reconcile-check-' + process.pid);
mkdirSync(join(SANDBOX, 'comfy-studio'), { recursive: true });
writeFileSync(join(SANDBOX, 'comfy-studio', 'config.json'),
  JSON.stringify({ studioDir: join(SANDBOX, 'fake-studio'), python: 'python' }), 'utf8');
process.env.DSH_HOME = SANDBOX;

const HISTORY = {
  'have-id': {
    status: { status_str: 'success', completed: true, messages: [] },
    outputs: { '9': { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } },
  },
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (url.pathname === '/system_stats') return send({ system: { comfyui_version: 'mock' }, devices: [] });
  if (url.pathname === '/queue') return send({ queue_running: [[0, 'live-id', {}, {}]], queue_pending: [] });
  if (url.pathname === '/prompt' && req.method === 'POST') {
    return send({ prompt_id: 'submitted-' + Math.random().toString(36).slice(2, 8), number: 1, node_errors: {} });
  }
  if (url.pathname.startsWith('/history/')) {
    const id = decodeURIComponent(url.pathname.slice('/history/'.length));
    return send(HISTORY[id] ? { [id]: HISTORY[id] } : {});
  }
  res.writeHead(404);
  res.end('{}');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:' + server.address().port;

// 插件根：脚本自己算，不写死绝对路径。
const PLUGIN_BASE = pathToFileURL(fileURLToPath(new URL('../', import.meta.url))).href;
const pluginFile = (name) => new URL(name, PLUGIN_BASE).href;
const { STATE_DIR } = await import(pluginFile('comfy.js'));
assert.ok(STATE_DIR.startsWith(SANDBOX), 'STATE_DIR 必须落在沙箱：' + STATE_DIR);
const { recordSubmit, readRun, writeRun, markLost, listStaleRuns, isTerminalStatus } = await import(pluginFile('runs.js'));
const { reconcileRuns, createRunTracker } = await import(pluginFile('index.js'));
const { makeClient, STUDIO_CLIENT_ID, lastSubmit } = await import(pluginFile('comfy.js'));

const WF = { '1': { class_type: 'KSampler', inputs: { steps: 8 } } };
const old = new Date(Date.now() - 10 * 60_000).toISOString();
for (const [id, status] of [['live-id', 'queued'], ['gone-id', 'queued'], ['have-id', 'running']]) {
  recordSubmit(STATE_DIR, { promptId: id, workflow: WF, source: 'canvas' });
  const run = readRun(STATE_DIR, id);
  writeRun(STATE_DIR, { ...run, status, at: old, startedAt: old, updatedAt: old });
}
assert.equal(listStaleRuns(STATE_DIR).length, 3, '对账前应该有 3 条未落终态');

const result = await reconcileRuns({ force: true });
assert.equal(result.status, 'ok', '对账应成功：' + JSON.stringify(result));
assert.equal(readRun(STATE_DIR, 'live-id').status, 'running', '队列里有的记录应恢复成 running');
assert.equal(readRun(STATE_DIR, 'gone-id').status, 'lost', '队列与历史都没有的记录应判 lost');
assert.match(String(readRun(STATE_DIR, 'gone-id').lostReason), /队列与历史/, 'lost 要写清原因');
assert.equal(readRun(STATE_DIR, 'have-id').status, 'done', '有历史应合并成 done');
assert.equal(readRun(STATE_DIR, 'have-id').outputs['9'].images[0].filename, 'a.png', '产物要合并进来');
assert.equal(isTerminalStatus('lost'), true);

// markLost 幂等：done 的记录不能被打回 lost
const before = readRun(STATE_DIR, 'have-id');
markLost(STATE_DIR, 'have-id', { reason: '不该生效' });
assert.equal(readRun(STATE_DIR, 'have-id').status, 'done', 'markLost 不能改写终态');
assert.equal(readRun(STATE_DIR, 'have-id').finishedAt, before.finishedAt, 'finishedAt 不该被改');

// 轮询器补位
const tracker = createRunTracker({ maxPollers: 1, intervalMs: 1_000_000, stateDir: STATE_DIR, fetchHistory: async () => undefined });
tracker.track('p1');
tracker.track('p2');
assert.deepEqual(tracker.active(), ['p1'], '上限 1 时只有第一条在跑');
assert.deepEqual(tracker.waiting(), ['p2'], '第二条应在 waiting 里等补位');
tracker.stop('p1');
assert.deepEqual(tracker.active(), ['p2'], '前面的停表后 waiting 要补位');
tracker.stopAll();
assert.deepEqual(tracker.active(), [], 'stopAll 必须清空');

// 提交身份必须恒定：随机 id 会让监控认不出「后提交的」以外的任何任务
const cli = makeClient(process.env.COMFY_STUDIO_BASE);
await cli.submit(WF, { promptId: 'id-1' });
const first = lastSubmit();
await cli.submit(WF, { promptId: 'id-2' });
const second = lastSubmit();
assert.equal(first.clientId, STUDIO_CLIENT_ID, '第一次提交要用插件固定身份');
assert.equal(second.clientId, STUDIO_CLIENT_ID, '第二次提交仍要用同一个身份（不能每次换 id）');

server.close();
if (existsSync(SANDBOX)) rmSync(SANDBOX, { recursive: true, force: true });
console.log('PASS reconcile-check');