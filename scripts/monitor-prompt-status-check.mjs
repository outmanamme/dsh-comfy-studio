// monitor 的 prompt_id 分支必须能区分 running / pending / done / unknown（D-02）。
// 用纯函数测，不连真机：queue 是 /queue 的原始返回，history 是 /history 的 map。
import { resolvePromptStatus } from '../comfy.js';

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
console.log('PASS monitor-prompt-status-check');
