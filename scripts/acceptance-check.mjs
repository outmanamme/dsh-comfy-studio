// 规格「验收基线」的逐条机器判定：只读 ComfyUI，不提交任务、不调 free/release service。
// 用法：node scripts/acceptance-check.mjs
import { createMonitor } from '../monitor.js';
import { makeClient, releaseTargets, resolvePromptStatus, validateWorkflow, compactObjectInfo, ownedPid } from '../comfy.js';
import { listWorkflows, readWorkflow } from '../index.js';

const results = [];
const record = (name, ok, evidence) => {
  results.push({ name, ok, evidence });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + ' — ' + evidence);
};

// 严格 JSON 往返：undefined 键会被 JSON.stringify 丢键，NaN 变 null —— 两者都算「不 lossless」
function strict(value, path = 'root') {
  if (value === undefined) throw new Error('undefined at ' + path);
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite at ' + path);
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strict(v, path + '.' + k);
}

// 1) comfy_monitor({})：返回成功且严格 lossless
const monitor = createMonitor({ port: 8188, pollMs: 0 });
await monitor.refresh();
const snap = monitor.snapshot();
let lossless = true;
let losslessWhy = '';
try { strict(snap); strict(JSON.parse(JSON.stringify(snap)), 'roundtrip'); } catch (e) { lossless = false; losslessWhy = String(e.message); }
record('1. comfy_monitor({}) 返回值严格 JSON 往返（无 undefined / NaN）', lossless,
  lossless ? 'online=' + snap.online + ' vram=' + JSON.stringify(snap.vram) : losslessWhy);

// 2) comfy_monitor({prompt_id}) 四态
const client = makeClient('http://127.0.0.1:8188');
const queue = await client.queue().catch(() => ({}));
const hist = await (await fetch('http://127.0.0.1:8188/history?max_items=5', { signal: AbortSignal.timeout(5000) })).json();
const runningIds = (queue.queue_running ?? []).map((x) => x[1]);
const doneIds = Object.keys(hist);
const seen = [];
if (runningIds.length > 0) {
  const s = resolvePromptStatus(runningIds[0], queue, hist);
  seen.push('running=' + s.status);
  record('2a. 运行中任务 -> running', s.status === 'running', 'pid ' + runningIds[0] + ' -> ' + s.status);
} else {
  console.log('SKIP 2a. 运行中任务 -> running（真机队列此刻为空；Task 2 曾用真实运行中 pid 验证，单测亦覆盖）');
}
if (doneIds.length > 0) {
  const s = resolvePromptStatus(doneIds[0], queue, hist);
  seen.push('done=' + s.status);
  record('2b. 已完成任务 -> done', s.status === 'done', 'pid ' + doneIds[0] + ' -> ' + s.status);
}
const unknown = resolvePromptStatus('pid-not-a-real-prompt', queue, hist);
record('2c. 不存在任务 -> unknown', unknown.status === 'unknown', '伪造 id -> ' + unknown.status);
const pendingIds = (queue.queue_pending ?? []).map((x) => x[1]);
if (pendingIds.length > 0) {
  const s = resolvePromptStatus(pendingIds[0], queue, hist);
  record('2d. 排队任务 -> pending', s.status === 'pending', 'pid ' + pendingIds[0] + ' -> ' + s.status + ' 位次 ' + s.queue_position);
} else {
  console.log('SKIP 2d. 排队任务 -> pending（真机队列没有排队项，由 monitor-prompt-status-check 单测覆盖）');
}

// 3) comfy_build 拒绝两条坏图（在线 schema）
const raw = await (await fetch('http://127.0.0.1:8188/object_info', { signal: AbortSignal.timeout(30000) })).json();
const nodes = compactObjectInfo(raw);
const wf = (inputs) => ({
  1: { class_type: 'KSampler', inputs },
  9: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
});
const base = { seed: 1, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'normal', positive: ['9', 0], negative: ['9', 0], latent_image: ['9', 0] };
const e1 = validateWorkflow(wf({ ...base, model: '1' }), nodes).errors;
const e2 = validateWorkflow(wf({ ...base, model: ['404', 0] }), nodes).errors;
record('3a. model:"1" 报错（不是静默通过）', e1.length > 0, JSON.stringify(e1.slice(0, 2)));
record('3b. model:["404",0] 报错', e2.some((e) => e.includes('404')), JSON.stringify(e2.filter((e) => e.includes('404'))));

// 4) workflow_list 的 id + source:"all" 与 {id} 一致
const items = listWorkflows();
const sample = items.find((i) => i.source === 'template') ?? items[0];
const a = readWorkflow(sample.id);
const b = readWorkflow(sample.id, 'all');
const same = JSON.stringify(a) === JSON.stringify(b);
record('4. workflow_list({id, source:"all"}) 与 {id} 一致', same, 'id=' + sample.id + ' source=' + a.source + ' nodes=' + Object.keys(a.workflow ?? {}).length);

// 5) release：started.json 的 pid 命令行不是 main.py -> 拒绝并点名（不调 releaseService）
const notMainPy = ownedPid({ pid: 4321, commandLine: 'node server.js --port 8188', port: 8188, expectedPort: 8188, requireMainPy: true });
const realTargets = releaseTargets({ port: 8188 });
record('5a. 非 main.py 的 pid 被拒绝且理由点名 main.py', notMainPy.owned === false && String(notMainPy.reason).includes('main.py'), JSON.stringify(notMainPy));
record('5b. 真机所有权名单只含命令行确为 main.py 的 pid', realTargets.refused.length === 0, JSON.stringify(realTargets));

const failed = results.filter((r) => !r.ok);
console.log('');
console.log(failed.length === 0 ? 'ACCEPTANCE PASS · ' + results.length + '/' + results.length : 'ACCEPTANCE FAIL · ' + failed.map((f) => f.name).join('; '));
if (failed.length > 0) process.exitCode = 1;
