/**
 * 监控行为验证（离线，不需要真 ComfyUI 也不需要 WS 服务器）：
 *   node scripts/monitor-progress-check.mjs
 *
 * 覆盖：progress 事件点亮节点高亮、/queue 超时不清零队列、离线判定、
 * 以及「队列读不回来也要按 WS 报进度」。
 *   A. progress 事件也点亮节点高亮（视频没有 executing 也能看到在跑哪个节点）；
 *   B. 只丢 /queue 不算离线：保留上一份队列并标 stale；
 *   C. 两个端点都读不到才算离线。
 */
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN_BASE = pathToFileURL(fileURLToPath(new URL('../', import.meta.url))).href;
const { createMonitor } = await import(new URL('monitor.js', PLUGIN_BASE).href);

const QUEUE_OK = {
  queue_running: [[0, 'P1', { '1': { class_type: 'KSampler', inputs: {} } }, { client_id: 'c' }]],
  queue_pending: [],
};

// ---- A: progress 驱动高亮 ----
let socket;
const a = createMonitor({
  port: 8188,
  clientId: 'c',
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async (path) => (path === '/queue' ? QUEUE_OK : { system: {}, devices: [] }),
  wsFactory: () => {
    socket = { close() {}, send() {} };
    return socket;
  },
});
a.start();
await a.refresh();
socket.onmessage({ data: JSON.stringify({ type: 'progress', data: { value: 3, max: 8, prompt_id: 'P1', node: '1' } }) });
const snapA = a.snapshot();
assert.equal(snapA.current.source, 'ws', 'A: 收到 progress 应进入 ws 口径');
assert.equal(String(snapA.current.nodeId), '1', 'A: progress 的 node 必须点亮节点高亮');
assert.equal(snapA.current.percent, 38, 'A: 3/8 应为 38%');
a.stop();

// ---- D: 身份对不上就不假装看见节点（这正是「视频没有高亮」的旧路径） ----
// 队列里跑的任务属于 client_id='c'，而监控以别的身份连上：ComfyUI 不会把事件发给它，
// 这时只能退回日志口径（nodeId=null）。固定客户端身份（STUDIO_CLIENT_ID）就是为了
// 不再出现这个分叉。
let dSock;
const d = createMonitor({
  port: 8188,
  clientId: 'someone-else',
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async (path) => (path === '/queue' ? QUEUE_OK : { system: {}, devices: [] }),
  wsFactory: () => { dSock = { close() {}, send() {} }; return dSock; },
});
d.start();
await d.refresh();
dSock.onmessage({ data: JSON.stringify({ type: 'progress', data: { value: 3, max: 8, prompt_id: 'P1', node: '1' } }) });
const snapD = d.snapshot();
assert.equal(snapD.current.nodeId, null, 'D: 身份不符时不能假装看到节点（应退回日志口径）');
d.stop();

// ---- B: /queue 超时不清零队列 ----
let queueBroken = false;
const b = createMonitor({
  port: 8188,
  clientId: 'c',
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async (path) => {
    if (path === '/queue' && queueBroken) throw new Error('The operation was aborted due to timeout');
    if (path === '/queue') return QUEUE_OK;
    return { system: {}, devices: [] };
  },
  wsFactory: () => ({ close() {}, send() {} }),
});
b.start();
await b.refresh();
assert.equal(b.snapshot().queue.running, 1, 'B: 正常读数下应有 1 个运行中');
queueBroken = true;
await b.refresh();
const snapB = b.snapshot();
assert.equal(snapB.queue.running, 1, 'B: /queue 超时必须保留上一份队列（清零就等于「查不到进度」）');
assert.equal(snapB.queue.stale, true, 'B: 保留的队列必须标 stale');
assert.equal(snapB.online, true, 'B: 只丢 /queue 不算离线');
b.stop();

// ---- C: 两个端点都失败才算离线 ----
const c = createMonitor({
  port: 8188,
  clientId: 'c',
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async () => { throw new Error('ECONNREFUSED'); },
  wsFactory: () => ({ close() {}, send() {} }),
});
c.start();
await c.refresh();
const snapC = c.snapshot();
assert.equal(snapC.online, false, 'C: 都读不到应如实说离线');
assert.equal(snapC.queue.stale, true, 'C: 离线时队列也是陈旧读数');
c.stop();

// ---- E: /queue 从没读回来，WS 照样能报进度（长队列首读超时的真实形态） ----
let eSock;
const e = createMonitor({
  port: 8188,
  clientId: 'c',
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async (path) => {
    if (path === '/queue') throw new Error('The operation was aborted due to timeout');
    return { system: {}, devices: [] };
  },
  wsFactory: () => { eSock = { close() {}, send() {} }; return eSock; },
});
e.start();
await e.refresh();
eSock.onmessage({ data: JSON.stringify({ type: 'progress', data: { value: 4, max: 8, prompt_id: 'PX', node: '2' } }) });
const snapE = e.snapshot();
assert.equal(snapE.current.source, 'ws', 'E: 队列读不回来时也要按 WS 报进度');
assert.equal(String(snapE.current.nodeId), '2', 'E: 队列缺失不该挡住节点');
assert.equal(snapE.current.queueUnknown, true, 'E: 要标明队列读数缺失');
assert.equal(snapE.queue.stale, true, 'E: 队列读数标 stale');
e.stop();

// ---- F: 加载阶段要说出「加载哪个模型、多久」 ----
// 生图只有十几秒，用户卡住时最需要的就是这一句；光有 stage:'loading' 等于没说。
const LOG_DIR = join(tmpdir(), 'dsh-monitor-load-' + process.pid);
mkdirSync(LOG_DIR, { recursive: true });
const LOG_PATH = join(LOG_DIR, 'comfy.log');
writeFileSync(LOG_PATH, '[INFO] Requested to load Krea2\n', 'utf8');

const f = createMonitor({
  port: 8188,
  clientId: 'c',
  logPath: LOG_PATH,
  pollMs: 0,
  gpuProbe: async () => undefined,
  fetchJson: async (path) => (path === '/queue' ? QUEUE_OK : { system: {}, devices: [] }),
  wsFactory: () => ({ close() {}, send() {} }),
});
f.start();
await f.refresh();
const loadingPhase = f.snapshot().current;
assert.equal(loadingPhase.stage, 'loading', 'F: 只有模型加载日志时应判成 loading');
assert.match(String(loadingPhase.phaseText), /正在加载 Krea2/, 'F: 要说出正在加载哪个模型，实际 ' + loadingPhase.phaseText);
assert.match(String(loadingPhase.phaseText), /已 \d+ 秒/, 'F: 要带上已经等了多久');
assert.equal(loadingPhase.model, 'Krea2', 'F: 模型名要单独给出来');

// 模型载入完成 → 文案变成「已载入（N MB），准备采样」
appendFileSync(LOG_PATH, '\n[INFO] Model Krea2 prepared for dynamic VRAM loading. 12530MB Staged. 256 patches attached.\n', 'utf8');
await f.refresh();
const readyPhase = f.snapshot().current;
assert.match(String(readyPhase.phaseText), /已载入/, 'F: 载入完成要有单独文案，实际 ' + readyPhase.phaseText);
assert.equal(readyPhase.modelMb, 12530, 'F: 载入体积要带出来');

// 开始采样 → 步数优先，不再说「加载」
appendFileSync(LOG_PATH, '\n 14%|█▍        | 4/28 [00:49<05:15, 13.13s/it]\n', 'utf8');
await f.refresh();
const sampling = f.snapshot().current;
assert.equal(sampling.stage, 'sampling', 'F: 出现 tqdm 步数后应转 sampling');
assert.equal(sampling.step, 4);
assert.equal(sampling.totalSteps, 28);
f.stop();
rmSync(LOG_DIR, { recursive: true, force: true });

console.log('PASS monitor-progress-check');