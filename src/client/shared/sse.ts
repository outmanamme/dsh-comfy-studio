/**
 * SSE 客户端（M5：把顶栏监控从轮询切成流）。
 *
 * 为什么不用 EventSource：
 *   EventSource 不能带自定义 header，而我们的路由靠 `x-cfs-ticket` 鉴权。
 *   要么把票据塞进 query（等于让它出现在日志/Referer 里），要么改用 fetch 流式读 ——
 *   选后者：鉴权面一个字节都不动，票据继续在 header 里。
 *
 * 分工：
 *   - `parseSseFrames` 是纯函数（分块、半帧、心跳、多事件都在它这里收口），单测覆盖；
 *   - `openMonitorStream` 只管连接、重连与生命周期，不做任何解析之外的业务判断。
 */
import { panelTicket } from './api.ts';

export interface SseFrame {
  /** 事件名；缺省 'message'（SSE 规范默认值）。 */
  event: string;
  /** data 行按规范用 \n 拼接后的原文。 */
  data: string;
}

/**
 * 从累积文本里切出完整帧，返回剩余的不完整尾部。
 *
 * 规范细节（都按 WHATWG 的 event stream 实现）：
 *   - 帧之间用空行分隔，\r\n / \r / \n 都算换行；
 *   - 以 ':' 开头的行是注释（心跳 `: ping` 走这条），不产生帧；
 *   - 同名字段重复出现时 data 追加、event 覆盖；
 *   - 只有 data 非空才发帧 —— 纯 event 行不构成事件。
 */
export function parseSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  // 统一换行后再按空行切：`\r\n\r\n` 与 `\n\n` 都要能切。
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = normalized.split('\n\n');
  // 最后一段不一定完整（可能是半帧，也可能正好是空串）—— 留给下一次。
  const rest = parts.pop() ?? '';

  for (const block of parts) {
    if (block.trim() === '') continue;
    let event = 'message';
    const dataLines: string[] = [];
    let hasData = false;
    for (const line of block.split('\n')) {
      if (line === '') continue;
      if (line.startsWith(':')) continue; // 注释 / 心跳
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      // 规范：冒号后若紧跟一个空格，去掉这一个空格（且只去掉一个）。
      const raw = colon === -1 ? '' : line.slice(colon + 1);
      const value = raw.startsWith(' ') ? raw.slice(1) : raw;
      if (field === 'data') { dataLines.push(value); hasData = true; continue; }
      if (field === 'event') { event = value === '' ? 'message' : value; continue; }
      // id / retry 暂不使用：单播监控流不需要 Last-Event-ID 续传。
    }
    if (!hasData) continue;
    frames.push({ event, data: dataLines.join('\n') });
  }
  return { frames, rest };
}

export type StreamState = 'connecting' | 'open' | 'retrying' | 'closed';

export interface MonitorStreamOptions {
  /** 连到哪儿；缺省与面板其它请求同前缀。 */
  path?: string;
  /** 票据；缺省自动 panelTicket()（含宿主注入与 6h 缓存）。 */
  ticket?: string;
  /** 收到一帧解析后的 JSON（服务端帧体与 GET /monitor 同形）。 */
  onFrame: (payload: unknown, event: string) => void;
  /**
   * 首次连接就失败（或 401/非 2xx）时调用一次，参数是原因。
   * 调用方据此降级回轮询 —— 这里只报告，不替调用方决定。
   */
  onUnavailable?: (reason: string) => void;
  /** 状态变化（排障与测试用）。 */
  onState?: (state: StreamState) => void;
  /** 断开后的重连等待序列（毫秒）；用尽则放弃并 close。缺省 [500, 2000, 6000]。 */
  retryDelaysMs?: readonly number[];
  fetchImpl?: typeof fetch;
}

export interface MonitorStreamHandle {
  close(): void;
  state(): StreamState;
}

const DEFAULT_PATH = '/api/comfy-studio/monitor/stream';
const DEFAULT_RETRY_MS: readonly number[] = [500, 2000, 6000];

/**
 * 打开监控 SSE。
 *
 * 生命周期约定（想清楚再改）：
 *   1. **首次连接失败 → onUnavailable 一次**，调用方降级轮询；不在这里死循环重连，
 *      否则「后端不支持流」的宿主会每隔几秒建一次失败连接，比轮询还费；
 *   2. **连上之后断了 → 自动重连**（retryDelaysMs 用尽为止），因为断流通常只是网络抖动；
 *   3. close() 立刻 abort 连接并清掉待重连定时器 —— 组件卸载后不许再有任何请求。
 */
export function openMonitorStream(options: MonitorStreamOptions): MonitorStreamHandle {
  const doFetch = options.fetchImpl ?? fetch;
  const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_MS;
  let state: StreamState = 'connecting';
  let closed = false;
  let everOpened = false;
  let attempt = 0;
  let controller: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const setState = (next: StreamState): void => {
    // close() 之后任何迟到的状态更新都要吞掉：连接是异步建立的，
    // 常见时序是 close() → fetch 才 resolve → 这里被改成 'open'，
    // 于是「已关」的连接又对外报活着（实测就是这么红的）。
    if (closed && next !== 'closed') return;
    state = next;
    options.onState?.(next);
  };

  const stop = (): void => {
    closed = true;
    if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined; }
    try { controller?.abort(); } catch { /* 已经结束 */ }
    controller = undefined;
    setState('closed');
  };

  const scheduleRetry = (reason: string): void => {
    if (closed) return;
    if (attempt >= retryDelays.length) {
      // 重连次数用尽：连过就静默停（调用方的轮询降级已不适用），没连过就报不可用。
      if (!everOpened) options.onUnavailable?.(reason);
      stop();
      return;
    }
    const wait = retryDelays[attempt] ?? 2000;
    attempt += 1;
    setState('retrying');
    retryTimer = setTimeout(() => { retryTimer = undefined; void connect(); }, wait);
  };

  const consume = async (response: Response): Promise<void> => {
    if (response.body === null) { scheduleRetry('响应没有 body'); return; }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (closed) { try { await reader.cancel(); } catch { /* 已关 */ } return; }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = parseSseFrames(buffer);
      buffer = rest;
      for (const frame of frames) {
        if (frame.event === 'error') continue; // 服务端单帧取数失败：下一拍照常，不用打断
        let payload: unknown;
        try { payload = JSON.parse(frame.data); } catch { continue; }
        options.onFrame(payload, frame.event);
      }
    }
    // 流正常结束（服务端收口 / 中间层断开）：当作断流处理。
    scheduleRetry('流已结束');
  };

  const connect = async (): Promise<void> => {
    if (closed) return;
    setState(everOpened ? 'retrying' : 'connecting');
    controller = new AbortController();
    let response: Response;
    try {
      const ticket = options.ticket ?? await panelTicket();
      const headers: Record<string, string> = { accept: 'text/event-stream' };
      if (ticket !== '') headers['x-cfs-ticket'] = ticket;
      response = await doFetch(options.path ?? DEFAULT_PATH, {
        headers,
        signal: controller.signal,
        // 与 api() 的请求保持同一语义：不要缓存、不要凭据之外的隐式行为。
        cache: 'no-store',
      } as RequestInit);
    } catch (error) {
      if (closed) return;
      if (!everOpened) { options.onUnavailable?.('连接失败：' + messageOf(error)); stop(); return; }
      scheduleRetry('连接失败');
      return;
    }
    if (!response.ok) {
      // 401/404/405 都算「这个宿主没有可用的流」：首次就报不可用让调用方降级。
      if (!everOpened) { options.onUnavailable?.('HTTP ' + response.status); stop(); return; }
      scheduleRetry('HTTP ' + response.status);
      return;
    }
    if (closed) { try { await response.body?.cancel(); } catch { /* 已关 */ } return; }
    everOpened = true;
    attempt = 0; // 连上过一次之后，重连预算重新计
    setState('open');
    await consume(response);
  };

  void connect();

  return {
    close: stop,
    state: () => state,
  };
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
