// monitor 的 prompt_id 分支必须能区分 running / pending / done / unknown（D-02）。
// 用纯函数测，不连真机：queue 是 /queue 的原始返回，history 是 /history 的 map。
import { promptStatusLabel, resolvePromptStatus } from '../comfy.js';

const queue = {
  queue_running: [[3, 'pid-running', {}, {}, []]],
  queue_pending: [[4, 'pid-pending-a', {}, {}, []], [5, 'pid-pending-b', {}, {}, []]],
};
const history = { 'pid-done': { status: { completed: true } } };

if (resolvePromptStatus('pid-running', queue, history).status !== 'running') throw new Error('running 未识别');
const p = resolvePromptStatus('pid-pending-b', queue, history);
if (p.status !== 'pending' || p.queue_position !== 2) throw new Error('pending 位次错');
if (resolvePromptStatus('pid-done', queue, history).status !== 'done') throw new Error('done 未识别');
if (resolvePromptStatus('pid-none', queue, history).status !== 'unknown') throw new Error('unknown 未识别');

// 边界：队列/历史缺失或形态不对时不能抛，一律 unknown
const empty = resolvePromptStatus('pid-x', undefined, undefined);
if (empty.status !== 'unknown' || empty.queue_position !== null) throw new Error('空队列应 unknown 且位次 null');
const weird = resolvePromptStatus('pid-x', { queue_running: 'oops', queue_pending: null }, { 'pid-done': {} });
if (weird.status !== 'unknown') throw new Error('畸形队列应 unknown');
// running 的位次也是 null（位次只对排队任务有意义）
if (resolvePromptStatus('pid-running', queue, history).queue_position !== null) throw new Error('running 不该有 queue_position');
// I2: 历史里有条目但执行失败的任务，不能被三态吞成 done（旧行为是 status:"error"）
const failed = promptStatusLabel('done', 'error');
if (failed.status !== 'error') throw new Error('失败任务应报 error，实际 ' + failed.status);
if (!String(failed.label).includes('失败')) throw new Error('失败任务文案要说明失败：' + failed.label);
if (promptStatusLabel('done', 'done').status !== 'done') throw new Error('正常完成应 done');
if (promptStatusLabel('running', 'running').status !== 'running') throw new Error('运行中应 running');
if (promptStatusLabel('pending', 'running').status !== 'pending') throw new Error('排队中应 pending');

// I3: 队列与历史都读失败时不能说「任务不存在」，要报 unavailable
const unavailable = resolvePromptStatus('pid-x', {}, {}, { queueFailed: true, historyFailed: true });
if (unavailable.status !== 'unavailable') throw new Error('两路读失败应 unavailable，实际 ' + unavailable.status);
const partial = resolvePromptStatus('pid-x', {}, {}, { queueFailed: true, historyFailed: false });
if (partial.status !== 'unknown' || partial.degraded !== true) throw new Error('单路失败仍应 unknown 但标记 degraded：' + JSON.stringify(partial));
if (resolvePromptStatus('pid-x', {}, {}, {}).degraded !== false) throw new Error('两路都成功时不该标 degraded');

console.log('PASS monitor-prompt-status-check');
