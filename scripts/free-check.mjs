/**
 * Offline checks for freeModels() — the comfy_free backend.
 *
 * Everything here runs against a fake client: no ComfyUI, no GPU, no network.
 * It pins the three things the live swap test relies on:
 *   1. POST /free carries exactly {unload_models:true, free_memory:true}
 *   2. unloaded=true ONLY when the measured release (used before - used after,
 *      read from /system_stats) reaches the configured floor
 *   3. on timeout it returns unloaded=false and logs the elapsed seconds
 *
 *   node scripts/free-check.mjs
 */
import assert from 'node:assert/strict';
import { freeModels, freeSettings } from '../comfy.js';

const TOTAL_BYTES = 12282 * 1048576;

/**
 * Fake ComfyUI client. `freeSamples` is the vram_free (MiB) sequence handed
 * back by /system_stats; the last value repeats forever. `used` is derived from
 * the total, exactly like the plugin and the gateway do.
 * `queue` is what /queue answers; `queueFails` makes it throw.
 */
function fakeClient({ freeSamples, statsFails = false, queue = {}, queueFails = false }) {
  const calls = [];
  let index = 0;
  let statsAtFree = -1;
  const stats = async () => {
    if (statsFails) throw new Error('system_stats unavailable');
    const free = freeSamples[Math.min(index, freeSamples.length - 1)];
    index += 1;
    return { system: { comfyui_version: 'fake' }, devices: [{ vram_total: TOTAL_BYTES, vram_free: free * 1048576 }] };
  };
  return {
    calls,
    statsReads: () => index,
    /** stats 读数次数在第一个 /free 发出那一刻的快照：用来断言「先读基线再发 /free」的顺序。 */
    statsReadsAtFree: () => statsAtFree,
    systemStats: stats,
    async queue() {
      if (queueFails) throw new Error('queue unavailable');
      return { queue_running: [], queue_pending: [], ...queue };
    },
    async json(path, init = {}) {
      if (path === '/free' && statsAtFree < 0) statsAtFree = index;
      calls.push({ path, init });
      return undefined;
    },
  };
}

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

console.log('\n[1] 请求体');
await check('POST /free 带 {unload_models:true, free_memory:true}', async () => {
  const client = fakeClient({ freeSamples: [1000, 9000] });
  await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 200 });
  assert.equal(client.calls.length, 1, '/free 应该只发一次，实际 ' + client.calls.length + ' 次');
  const [call] = client.calls;
  assert.equal(call.path, '/free');
  assert.equal(String(call.init.method).toUpperCase(), 'POST');
  assert.equal(call.init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(call.init.body), { unload_models: true, free_memory: true });
});

await check('顺序：先读 /queue 与 /system_stats 基线，再 POST /free', async () => {
  const client = fakeClient({ freeSamples: [1000, 9000] });
  await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 200 });
  assert.equal(client.statsReadsAtFree() >= 1, true, '/free 发出时还没读过 /system_stats，顺序不对（读到 ' + client.statsReadsAtFree() + ' 次）');
});

console.log('\n[2] unloaded 的判据');
await check('实测释放 ≥ 阈值 → unloaded=true 且返回 MiB 整数', async () => {
  // used: 12282-1000=11282 → 12282-8000=4282，释放 7000 MiB
  const client = fakeClient({ freeSamples: [1000, 8000] });
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 500 });
  assert.deepEqual(result, { unloaded: true, vram_used: 4282, vram_free: 8000 });
});

await check('释放量不到阈值时不算成功（阈值必须被尊重）', async () => {
  const client = fakeClient({ freeSamples: [1000, 1600] }); // 只释放 600 MiB
  const result = await freeModels(client, { floorMiB: 4096, intervalMs: 1, timeoutMs: 30 });
  assert.equal(result.unloaded, false, '600 MiB 释放 < 4096 MiB 阈值，不能报 unloaded=true');
});

await check('阈值边缘：释放恰好等于阈值算成功', async () => {
  const client = fakeClient({ freeSamples: [512, 1024] }); // 释放正好 512 MiB
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 300 });
  assert.deepEqual(result, { unloaded: true, vram_used: 11258, vram_free: 1024 });
});

await check('本来就没占显存（used ≤ 阈值）→ 立刻 unloaded=true，不发 /free', async () => {
  // 网关 120 秒空闲就先换过载了：used 只剩 82 MiB，这时再轮询只会等满上限然后谎报失败。
  const client = fakeClient({ freeSamples: [12200] });
  const started = Date.now();
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 5, timeoutMs: 5000 });
  const elapsed = Date.now() - started;
  assert.deepEqual(result, { unloaded: true, already_empty: true, vram_used: 82, vram_free: 12200 });
  assert.equal(client.calls.length, 0, '已经是空的就不该发 /free');
  assert.ok(elapsed < 1000, '短路必须立刻返回，不该等轮询（实际 ' + elapsed + 'ms）');
});

await check('显存几乎全空（free ≥ total − 阈值）也走同一条短路', async () => {
  // 因为 used = total - free，free ≥ total - floor 与 used ≤ floor 数学上等价；
  // 两个判据都留着是为了防 total 舍入漂移，这里钉住 free 那一侧也不会掉进轮询。
  const client = fakeClient({ freeSamples: [11770] });
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 5, timeoutMs: 5000 });
  assert.equal(result.unloaded, true);
  assert.equal(result.already_empty, true);
  assert.equal(result.vram_free, 11770);
  assert.equal(client.calls.length, 0, '已经是空的就不该发 /free');
});

await check('返回体只有 unloaded / vram_used / vram_free', async () => {
  const client = fakeClient({ freeSamples: [1000, 8000] });
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 500 });
  assert.deepEqual(Object.keys(result).sort(), ['unloaded', 'vram_free', 'vram_used']);
});

console.log('\n[3] 超时必须诚实');
await check('超时 → unloaded=false 并等到 timeoutMs', async () => {
  const client = fakeClient({ freeSamples: [1000, 1100] }); // 永远只释放 100 MiB
  const started = Date.now();
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 5, timeoutMs: 120 });
  const elapsed = Date.now() - started;
  assert.equal(result.unloaded, false);
  assert.ok(elapsed >= 120, '应该等满 timeoutMs，实际 ' + elapsed + 'ms');
  assert.ok(elapsed < 5000, '不该远超 timeoutMs，实际 ' + elapsed + 'ms');
});

await check('超时日志点名已等待的秒数与实测释放量', async () => {
  const lines = [];
  const logger = { warn: (message) => lines.push(String(message)), info: () => {}, error: () => {} };
  const client = fakeClient({ freeSamples: [1000, 1100] });
  await freeModels(client, { floorMiB: 512, intervalMs: 5, timeoutMs: 120, logger });
  assert.equal(lines.length, 1, '超时应该只留一行日志，实际 ' + lines.length + ' 行：' + lines.join(' | '));
  assert.ok(/\d+\s*秒/.test(lines[0]), '日志里没有秒数：' + lines[0]);
  assert.ok(lines[0].includes('100'), '日志里没有实测释放量 100MiB：' + lines[0]);
  assert.ok(lines[0].includes('512'), '日志里没有阈值 512MiB：' + lines[0]);
});

await check('基线读不到 → 抛 503（不返回 0/0 假读数，也不发 /free）', async () => {
  const client = fakeClient({ freeSamples: [1000], statsFails: true });
  await assert.rejects(
    () => freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 50 }),
    (error) => error.status === 503 && /system_stats/.test(error.message),
  );
  assert.equal(client.calls.length, 0, '基线都读不到就不该发 /free');
});

console.log('\n[3b] 换载前的 409 保护（直连时自己补上网关那层）');
await check('队列里有任务 → 拒绝换载（409 并点名任务），不发 /free', async () => {
  const client = fakeClient({ freeSamples: [1000, 9000], queue: { queue_running: [[1, 'prompt-abc123', {}, {}, []]] } });
  await assert.rejects(
    () => freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 100 }),
    (error) => error.status === 409 && String(error.message).includes('prompt-abc123'),
  );
  assert.equal(client.calls.length, 0, '有任务在跑时绝不能发 /free（那是生成中途抽显存）');
});

await check('排队中的任务也算活动任务（queue_pending）', async () => {
  const client = fakeClient({ freeSamples: [1000, 9000], queue: { queue_pending: [[2, 'prompt-pending-9', {}, {}, []]] } });
  await assert.rejects(() => freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 100 }), (error) => error.status === 409);
  assert.equal(client.calls.length, 0);
});

await check('/queue 读不到 → fail closed（502），不发 /free', async () => {
  const client = fakeClient({ freeSamples: [1000, 9000], queueFails: true });
  await assert.rejects(() => freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 100 }), (error) => error.status === 502);
  assert.equal(client.calls.length, 0);
});

console.log('\n[3c] 两连续采样（抖动窗口不能被单次采样骗过）');
await check('只有一次采样达标时不算成功', async () => {
  // 后置样本序列：8000（释放 7000，达标一次）→ 1000 一直不达标
  const client = fakeClient({ freeSamples: [1000, 8000, 1000] });
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 40 });
  assert.equal(result.unloaded, false, '单次达标不能报 unloaded=true（要连续两次，与网关 streak>=2 一致）');
});

await check('连续两次达标才算成功', async () => {
  const client = fakeClient({ freeSamples: [1000, 8000, 8200] });
  const result = await freeModels(client, { floorMiB: 512, intervalMs: 1, timeoutMs: 200 });
  assert.equal(result.unloaded, true);
  assert.equal(result.vram_free, 8200);
});

console.log('\n[4] 配置');
await check('config 缺省 → 512 MiB / 600 s / 1 s', () => {
  assert.deepEqual(freeSettings({}), { floorMiB: 512, waitSeconds: 600, pollSeconds: 1 });
});

await check('config 里的 free_min_release_mib 被读到', () => {
  assert.equal(freeSettings({ free_min_release_mib: 1024 }).floorMiB, 1024);
  assert.equal(freeSettings({ free_min_release_mib: '768' }).floorMiB, 768);
});

await check('非法配置回落到默认值', () => {
  assert.equal(freeSettings({ free_min_release_mib: 0 }).floorMiB, 512);
  assert.equal(freeSettings({ free_min_release_mib: -8 }).floorMiB, 512);
  assert.equal(freeSettings({ free_min_release_mib: 'abc' }).floorMiB, 512);
  assert.equal(freeSettings({ gpu_wait_seconds: 0 }).waitSeconds, 600);
  assert.equal(freeSettings({ gpu_poll_seconds: null }).pollSeconds, 1);
});

console.log('\n' + (failures.length === 0 ? 'PASS ' : 'FAIL ') + passed + '/' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '));
}
process.exit(failures.length);
