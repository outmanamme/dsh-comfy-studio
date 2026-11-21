/**
 * 面板票据与 HTTP 客户端（client.js 795-837）。
 *
 * 这是 B0 抽离时最容易改坏的一块，两个语义必须原样保留：
 *   1) 票据优先用宿主注入的 window.__CFS_TICKET__（index 页面已经认证过，注入的是长期票）；
 *      没有才向 /ticket 取，并缓存 6 小时 —— 缓存放错层（比如每次请求都重取）会让
 *      每个动作都多一次往返，登录态刷新时还会互相打架。
 *   2) 401 表示票据 TTL（12h）过期：清缓存 → 重取 → 重试一次，且只重试一次。
 *      没有这一步，面板会一直「点了报缺票」直到用户手动刷新页面。
 *
 * 错误对象上的 report / hint / attempts 是服务端排障信息，面板直接展示给用户，
 * 所以必须原样带上去，不能被包裹成一句 "请求失败"。
 */

export interface TicketCache {
  value: string;
  at: number;
}

/** 票据缓存（模块级单例，与旧实现同一个形状：{value, at}）。 */
export const TICKET_CACHE: TicketCache = { value: '', at: 0 };

const TICKET_TTL_MS = 6 * 3600 * 1000;

/**
 * 面板票据：优先宿主注入，其次 /ticket + 6 小时缓存。
 * 取不到时带空票继续 —— 服务端会明确回 401 并说清原因，比前端静默失败好排障。
 */
export async function panelTicket(): Promise<string> {
  const injected = typeof window === 'undefined' ? undefined : (window as { __CFS_TICKET__?: unknown }).__CFS_TICKET__;
  if (typeof injected === 'string' && injected !== '') return injected;
  if (TICKET_CACHE.value !== '' && Date.now() - TICKET_CACHE.at < TICKET_TTL_MS) return TICKET_CACHE.value;
  try {
    const response = await fetch('/api/comfy-studio/ticket');
    const data = await response.json();
    if (data && typeof data.ticket === 'string') {
      TICKET_CACHE.value = data.ticket;
      TICKET_CACHE.at = Date.now();
    }
  } catch {
    /* 取不到就带空票 */
  }
  return TICKET_CACHE.value;
}

/** 服务端错误体里的排障字段（面板会逐条展示）。 */
export interface ApiError extends Error {
  report?: unknown;
  hint?: string;
  attempts?: unknown[];
}

/**
 * 统一请求入口：自动带票、JSON 序列化、401 重试一次、错误体转 Error。
 * 返回值是解析后的 JSON；响应体为空时返回 undefined（与旧实现一致）。
 */
export async function api(method: string, path: string, body?: unknown, retried?: boolean): Promise<unknown> {
  const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers: {} };
  const ticket = await panelTicket();
  if (ticket !== '') init.headers['x-cfs-ticket'] = ticket;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch('/api/comfy-studio/' + path, init as RequestInit);
  // 票据过期（TTL 12h）不该让面板「点了报缺票」直到刷新页面：清缓存、重取一次、再试一次。
  if (response.status === 401 && retried !== true) {
    TICKET_CACHE.value = '';
    TICKET_CACHE.at = 0;
    return api(method, path, body, true);
  }
  const text = await response.text();
  let data: unknown;
  try {
    data = text === '' ? undefined : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const payload = data as { error?: string; report?: unknown; hint?: unknown; attempts?: unknown } | undefined;
    const error = new Error(payload && payload.error ? payload.error : 'HTTP ' + response.status) as ApiError;
    if (payload && payload.report) error.report = payload.report;
    if (payload && typeof payload.hint === 'string') error.hint = payload.hint;
    if (payload && Array.isArray(payload.attempts) && payload.attempts.length) error.attempts = payload.attempts;
    throw error;
  }
  return data;
}
