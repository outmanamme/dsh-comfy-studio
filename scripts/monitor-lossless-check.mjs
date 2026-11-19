// monitor 出口必须 lossless：宿主会拒收含 undefined / NaN 的返回值（D-01 + D-03）。
// 纯函数 dropUndefined 负责递归净化，snapshot() 自身也不该造出这些值。
import { createMonitor, dropUndefined, monitorReply } from '../monitor.js';

function assertLossless(value, path = 'snapshot') {
  if (value === undefined) throw new Error('undefined at ' + path);
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite at ' + path);
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertLossless(v, path + '.' + k);
  }
}

// 1) 纯函数：undefined 键必须消失，NaN 必须变 null
const cleaned = dropUndefined({ a: 1, b: undefined, c: NaN, d: { e: undefined, f: 2 } });
if ('b' in cleaned) throw new Error('dropUndefined 未删除 undefined 键');
if (cleaned.c !== null) throw new Error('dropUndefined 未把 NaN 转 null');
if ('e' in cleaned.d) throw new Error('dropUndefined 未递归');
if (cleaned.a !== 1 || cleaned.d.f !== 2) throw new Error('dropUndefined 改了有效值');
if (dropUndefined(new Date(0)) !== '1970-01-01T00:00:00.000Z') throw new Error('dropUndefined 未把 Date 转 ISO');

// 2) 数组：长度与顺序保持不变，undefined 元素用 null 占位（不能把下标挪位）
const arr = dropUndefined({ xs: [1, undefined, 3] });
if (!Array.isArray(arr.xs) || arr.xs.length !== 3 || arr.xs[0] !== 1 || arr.xs[1] !== null || arr.xs[2] !== 3) {
  throw new Error('dropUndefined 破坏了数组长度/顺序：' + JSON.stringify(arr.xs));
}

// 3) 离线快照必须 lossless（59999 端口无监听，走离线路径）
const m = createMonitor({ port: 59999, pollMs: 0 });
await m.refresh();
const snap = m.snapshot();
assertLossless(snap);
// 严格 JSON 往返：不能被 JSON.stringify 静默丢键
const round = JSON.parse(JSON.stringify(m.snapshot()));
assertLossless(round, 'roundtrip');
// 4) 工具出口本身（D-01 的第一触发点）：hint 未开启时必须是「键不存在」而不是 undefined
const reply = monitorReply(snap);
assertLossless(reply);
if ('hint' in reply) throw new Error('未开 watch_hint 时 hint 键必须消失');
if (typeof reply.summary !== 'string' || typeof reply.compact !== 'string') throw new Error('summary/compact 应是字符串');
if (reply.status !== 'offline') throw new Error('离线快照的 status 应为 offline：' + reply.status);
assertLossless(JSON.parse(JSON.stringify(reply)), 'reply.roundtrip');

// 5) watch_hint 开启时 hint 是字符串（outputProperties 声明 hint 是 string，不能是 null）
const hinted = monitorReply(snap, { watchHint: true });
if (typeof hinted.hint !== 'string') throw new Error('watch_hint 时 hint 应是字符串：' + JSON.stringify(hinted.hint));
if (!hinted.message.includes(hinted.hint)) throw new Error('开启 hint 后 message 应拼上 hint');

console.log('PASS monitor-lossless-check');
