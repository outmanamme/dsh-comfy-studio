// 任务已入队后，/history 的一次抖动不能让调用方丢掉 prompt_id（D-05）。
import { pollHistory } from '../comfy.js';

// 1) 连续两次 ECONNRESET 后成功：应重试并返回条目
let n = 0;
const flaky = { history: async () => { n += 1; if (n <= 2) throw new Error('ECONNRESET'); return { done: true }; } };
const r = await pollHistory(flaky, 'pid-1', { maxFailures: 3, intervalMs: 0 });
if (!r.done) throw new Error('瞬时错误后应重试成功');
if (n !== 3) throw new Error('应重试到第 3 次，实际 ' + n);

// 2) 连续失败达上限必须抛，且错误里保留 prompt_id 与「已入队」语义
const dead = { history: async () => { throw new Error('ECONNRESET'); } };
let threw = false;
let message = '';
try { await pollHistory(dead, 'pid-2', { maxFailures: 2, intervalMs: 0 }); } catch (error) { threw = true; message = String(error?.message ?? error); }
if (!threw) throw new Error('连续失败达上限必须抛');
if (!message.includes('pid-2')) throw new Error('错误必须保留 prompt_id：' + message);
if (!/已入队|队列/.test(message)) throw new Error('错误要说明任务已入队、别重复提交：' + message);

// 3) 成功一次就重置计数：失败-成功-失败-成功 不该抛
let k = 0;
const mixed = { history: async () => { k += 1; if (k === 1 || k === 3) throw new Error('boom'); return { ok: k }; } };
const first = await pollHistory(mixed, 'pid-3', { maxFailures: 2, intervalMs: 0 });
if (first.ok !== 2) throw new Error('失败后应立即重试成功，实际 ' + JSON.stringify(first));

// 4) history 返回 undefined 不是错误：上层还要继续等任务跑完
const empty = await pollHistory({ history: async () => undefined }, 'pid-4', { maxFailures: 3, intervalMs: 0 });
if (empty !== undefined) throw new Error('空历史应原样返回 undefined');

console.log('PASS wait-history-check');
