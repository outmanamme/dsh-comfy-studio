// comfy_free 不能假阳性：floor=0 时 released >= 0 恒真，两次采样就报 unloaded（D-04）。
// samples 约定：samples[0] 是 /free 之前的基线，其后是实测采样；
// 只有「相对基线释放 >= floor」连续两次成立才算腾出来了。
import { decideUnloaded, freeModels } from '../comfy.js';

const releasedTwice = [{ used: 10240, free: 2048 }, { used: 9000, free: 3200 }, { used: 8800, free: 3400 }];

// 1) floor=0 必须恒 false（否则任何释放都「达标」）
const r0 = decideUnloaded(releasedTwice, 0);
if (r0.unloaded !== false) throw new Error('floor=0 不得报 unloaded');
if (!String(r0.reason).includes('floor')) throw new Error('floor=0 的 reason 应说明 floor：' + JSON.stringify(r0));

// 2) 真实释放 1240/1440 MiB，连续两次达标 → true
const r512 = decideUnloaded(releasedTwice, 512);
if (r512.unloaded !== true) throw new Error('真实释放应判定 unloaded：' + JSON.stringify(r512));

// 3) 只采到一次，不够「连续两次」
if (decideUnloaded([{ used: 10240, free: 2048 }, { used: 9000, free: 3200 }], 512).unloaded !== false) {
  throw new Error('单次采样就报 unloaded');
}

// 4) 中途回落（第二次没释放）必须打断连续计数
if (decideUnloaded([{ used: 10240 }, { used: 9000 }, { used: 10000 }], 512).unloaded !== false) {
  throw new Error('释放后又涨回去仍报 unloaded');
}

// 5) 释放不到 floor 一律 false
if (decideUnloaded([{ used: 10240 }, { used: 10100 }, { used: 10050 }], 512).unloaded !== false) {
  throw new Error('释放 190MiB 没到 512MiB 却报 unloaded');
}

// 6) 空/畸形输入不抛
if (decideUnloaded(undefined, 512).unloaded !== false) throw new Error('undefined 输入应 false');
if (decideUnloaded([], 512).unloaded !== false) throw new Error('空数组应 false');
// 7) timeoutMs:0 = 只采一次样，必须立刻返回，不能回落到默认 600 秒（D-18）。
// 未修复时会真挂住：用 race 快速失败（否则这一步要等满 10 分钟）。
let freeCalls = 0;
const fakeClient = {
  queue: async () => ({ queue_running: [], queue_pending: [] }),
  systemStats: async () => ({ devices: [{ vram_total: 12 * 1024 ** 3, vram_free: 2 * 1024 ** 3 }] }),
  json: async () => { freeCalls += 1; return {}; },
};
const t0 = Date.now();
const race = await Promise.race([
  freeModels(fakeClient, { timeoutMs: 0, intervalMs: 0, logger: { warn() {} } }).then((value) => ({ value })),
  new Promise((resolve) => setTimeout(() => resolve({ hung: true }), 2000)),
]);
const elapsedMs = Date.now() - t0;
if (race.hung === true) {
  console.error('FAIL timeoutMs:0 挂住了：显式 0 被当成未传、回落到默认 600 秒（D-18 未修复）');
  process.exit(1);
}
if (race.value.unloaded !== false) throw new Error('timeoutMs:0 应返回 unloaded:false：' + JSON.stringify(race.value));
if (freeCalls !== 1) throw new Error('应只发一次 /free，实际 ' + freeCalls);
if (elapsedMs > 1500) throw new Error('timeoutMs:0 用了 ' + elapsedMs + 'ms，应当立即返回');

console.log('PASS free-semantics-check');
