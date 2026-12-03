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


/** 60 秒余量：临到期的票换来的是一次注定 401 的请求，不如当场换一张。 */
const TICKET_SKEW_MS = 60_000;

/**
 * 读票据自带的 exp（base64url(claims).mac）。解析不出来返回 0 ——
 * 那种票按「不知道到期时间」处理，仍然照旧使用，不因为解析失败就让面板停工。
 */
function ticketExpiry(ticket: string): number {
  const at = ticket.lastIndexOf('.');
  if (at <= 0) return 0;
  try {
    const base = ticket.slice(0, at).replace(/-/g, '+').replace(/_/g, '/');
    const padded = base + '='.repeat((4 - (base.length % 4)) % 4);
    const claims = JSON.parse(atob(padded)) as { exp?: unknown };
    const exp = Number(claims && claims.exp);
    return Number.isFinite(exp) && exp > 0 ? exp : 0;
  } catch { return 0; }
}

/**
 * 面板票据：优先宿主注入，其次 /ticket + 6 小时缓存。
 * 注入票带 exp 时先判一次有效期：过期或将要过期就跳过它，改向 /ticket 换一张。
 * skipInjected 给 401 重试用：那张注入票是页面加载那一刻签的（12 小时 TTL），
 * 面板常驻整夜以后必然过期，重试时若还拿它，第二次必然再 401。
 * 取不到时带空票继续 —— 服务端会明确回 401 并说清原因，比前端静默失败好排障。
 */
export async function panelTicket(skipInjected?: boolean): Promise<string> {
  const injected = typeof window === 'undefined' ? undefined : (window as { __CFS_TICKET__?: unknown }).__CFS_TICKET__;
  if (skipInjected !== true && typeof injected === 'string' && injected !== '') {
    const exp = ticketExpiry(injected);
    if (exp === 0 || exp - Date.now() > TICKET_SKEW_MS) return injected;
  }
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
export async function api(method: string, path: string, body?: unknown, retried?: boolean, timeoutMs?: number): Promise<unknown> {
  const init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal } = { method, headers: {} };
  // 重试那一次不能用注入票：它就是刚才被拒的那一张，换票只能走 /ticket。
  const ticket = await panelTicket(retried === true);
  if (ticket !== '') init.headers['x-cfs-ticket'] = ticket;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  // 慢链路（拉起 ComfyUI 可能要等网关 spawn + 冷启动）必须给上限：没有上限时请求会挂到
  // 服务端把等待耗尽，面板就一直停在「启动中…」，看起来像按钮点不动。
  if (timeoutMs !== undefined && timeoutMs > 0) init.signal = AbortSignal.timeout(timeoutMs);
  const response = await fetch('/api/comfy-studio/' + path, init as RequestInit);
  // 票据过期（TTL 12h）不该让面板「点了报缺票」直到刷新页面：清缓存、重取一次、再试一次。
  // 重试时 panelTicket(true) 跳过注入票，真正去向 /ticket 换一张。
  if (response.status === 401 && retried !== true) {
    TICKET_CACHE.value = '';
    TICKET_CACHE.at = 0;
    return api(method, path, body, true, timeoutMs);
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

/* ------------------------------------------------------------------ */
/* 参数束（params bundle）的传输形状                                     */
/* ------------------------------------------------------------------ */

/**
 * 参数束的 bind：参数名 → "节点id.输入名"（例：{width: "12.width", lora_1_name: "20.lora_name"}）。
 *
 * bind 住在**工作流**条目上，不是束上：同一张图的多个束共用一份「参数名 → 节点输入」映射，
 * 所以 POST recipe/save 允许显式带 bind（改过的工作流），不带就由服务端按节点 widget 推导
 * （参数名 = "节点id.输入名"）。
 */
export type RecipeBind = Record<string, string>;

/**
 * ui 字段描述。旧模型里 ui 单独落盘在束文件里；新模型改成「工作流 bind + 节点 widget 派生」，
 * 只有显式改过表单的工作流才带 uiOverride。所以前端拿到 ui 就用，拿不到就自己从 bind 推。
 * 这里只钉前端真正读的键，其余键原样透传（服务端派生结果还会演进）。
 */
export interface RecipeUiField {
  key: string;
  label?: string;
  type?: string;
  default?: unknown;
  options?: unknown[];
  min?: number;
  /** 数值上限；images / loras 字段用它表示「最多几张/几条」。 */
  max?: number;
  step?: number;
  rows?: number;
  required?: boolean;
  rootKind?: string;
  jsonText?: string;
  maxDepth?: number;
  /** 该参数写回节点的哪个输入（"12.width"）：CreatorField 在标签右侧把它显示给用户。 */
  bind?: string;
  [extra: string]: unknown;
}

/** 一份工作流的表单 schema（响应里的 ui）。 */
export interface RecipeUi {
  version?: number;
  fields: RecipeUiField[];
  [extra: string]: unknown;
}

/**
 * GET recipes / comfy_recipe_list 的回执。
 * 名称是模糊查：命中一律返回**集合** + total（exact:true 才要求唯一命中），
 * 所以列表页拿到多条是正常结果，不是错误。
 */
export interface RecipeListResponse<T> {
  items: T[];
  total: number;
}

/**
 * POST recipe/save 的回执。
 * - `matched:true`：这套参数组合已经有束了，服务端**复用既有那条**并保留它原来的名字
 *   （调用方给的新名字进 aliases），前端要按「已复用」而不是「已新建」来说话。
 * - `workflowCreated`：服务端顺手建了一张工作流（没传 workflowId 且没有同结构条目时）。
 */
export interface RecipeSaveResponse {
  matched?: boolean;
  id?: string;
  kind?: string;
  name?: string;
  workflowId?: string;
  workflowCreated?: boolean;
  path?: string;
  ui?: RecipeUi | null;
  warnings?: string[];
  [extra: string]: unknown;
}

/** POST recipe/pin 的回执：形状就是请求本身（幂等写）。 */
export interface RecipePinResponse {
  id: string;
  pinned: boolean;
}
