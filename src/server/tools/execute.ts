/**
 * 工具出口的两个收口动作（M3-A）。
 *
 * 1) toLosslessJson：宿主只接收 lossless JSON，任何一处 NaN / undefined / 循环引用
 *    都会让整次工具调用报 "not lossless JSON"——图已经在磁盘上了，模型却拿不到结果。
 * 所以这里按「保语义折叠」而不是 stringify：字段能留就留，留不下才丢。
 * 2) withToolCancellation：dsh 的取消是协作式的，注册表只 abort signal、不抛弃已经
 * 启动的 promise。长等待（起服务、排队出片）不收口，用户点「终止」后界面上就是没反应。
 */
import type { ToolArgs, ToolExec, ToolRuntime } from './types.ts';

/** lossless JSON 的递归类型：能出现在工具返回值里的只有这几种。 */
export type LosslessValue =
  | null
  | boolean
  | number
  | string
  | LosslessValue[]
  | { [key: string]: LosslessValue };

/**
 * 把任意返回值折叠成 lossless JSON。
 *
 * 逐字对应 index.js 的 toLosslessJson：-0 折 0（JSON 里与 0 不可区分）、
 * NaN/Infinity 落 null、undefined/函数/symbol/bigint 交给调用方「按无此字段」处理、
 * 循环引用整枝丢弃、稀疏数组补 null（数组长度是契约，删索引会让下游对位失败）。
 */
export function toLosslessJson(value: unknown, ancestors: Set<unknown> = new Set<unknown>()): LosslessValue | undefined {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value as string | boolean;
  if (type === 'number') {
    const parsed = value as number;
    return Number.isFinite(parsed) ? (Object.is(parsed, -0) ? 0 : parsed) : null;
  }
  // 用显式守卫而不是上面那个 typeof 别名：别名收窄到这里只剩 {} | undefined，
  // 满足不了 Object.keys(value) 的 object 约束（null 已在函数开头返回）。
  if (value === null || typeof value !== 'object') return undefined;
  if (ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    if (value instanceof Date) {
      const time = value.getTime();
      return Number.isFinite(time) ? value.toISOString() : null;
    }
    if (value instanceof Error) {
      const code = (value as Error & { code?: unknown }).code;
      return {
        name: value.name,
        message: value.message,
        ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
      };
    }
    if (ArrayBuffer.isView(value)) {
      const ctor = value.constructor as { name?: string } | undefined;
      return '<' + (ctor?.name ?? 'binary') + ' ' + value.byteLength + 'B>';
    }
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, (_, index) => {
        const item = toLosslessJson(value[index], ancestors);
        return item === undefined ? null : item;
      });
    }
    if (value instanceof Map) return toLosslessJson(Object.fromEntries(value as Map<string, unknown>), ancestors);
    if (value instanceof Set) return toLosslessJson([...value], ancestors);
    const out: { [key: string]: LosslessValue } = {};
    for (const key of Object.keys(value)) {
      const item = toLosslessJson((value as Record<string, unknown>)[key], ancestors);
      if (item !== undefined) out[key] = item;
    }
    return out;
  } finally {
    // 只挡住「回到祖先」的环；兄弟节点共享同一个对象不算环，必须能各自展开。
    ancestors.delete(value);
  }
}

/**
 * 取消后立刻收口的工具结果。
 *
 * 取消只决定「这次调用还占不占用会话」，不撤销已经发生的副作用：服务照样启动、
 * 任务照样出片，所以文案要告诉用户去哪儿跟进。
 */
export function cancelledToolResult(name: string): { status: 'cancelled'; message: string } {
  return {
    status: 'cancelled',
    message: name + ' 已按停止请求中断：后台工作没有被丢下（服务照样启动、任务照样出片），用 comfy_status 或 comfy_monitor 跟进即可。',
  };
}

/**
 * 把 exec.signal 接到执行体上：信号一到立刻返回 cancelled，后台 promise 继续跑。
 *
 * 与 index.js 逐字等价（工具层是 Agent 调用面，语义不在这里顺手改）：
 *   - signal 在调用前已 abort：addEventListener 加不上，onAbort 不会触发，
 *     照常等 work 结算并返回它的真实结果（不是 cancelled）；
 *   - 调用中 abort：settle(resolve, cancelled)，此后 work 的成败都被吞掉，
 *     既不会二次结算，也不会冒出 unhandled rejection。
 * 「已 abort 就该直接取消」看起来更合理，但那是 M5 的语义变更，本次保持等价。
 */
export function withToolCancellation(
  name: string,
  run: ToolRuntime,
  args: ToolArgs,
  exec: ToolExec | undefined,
): Promise<unknown> {
  const signal = exec?.signal;
  const work = Promise.resolve().then(() => run(args, exec));
  if (signal === undefined || typeof signal.addEventListener !== 'function') return work;
  if (signal.aborted) return work;
  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    const settle = (fn: (value: unknown) => void, value: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = (): void => settle(resolve, cancelledToolResult(name));
    signal.addEventListener('abort', onAbort, { once: true });
    // work 始终挂着 settle：取消之后它自己结算（含失败）也不会变成 unhandled rejection。
    work.then((value) => settle(resolve, value), (error: unknown) => settle(reject, error));
  });
}
