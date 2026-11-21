/**
 * 传输层契约（M3）。
 *
 * 重构不重写业务：现有 handler 全是 node 形态 `(req, res)`，Koa 层通过
 * toFetchHandler 适配成 Fetch 契约。这两个类型是三条并行线的共享边界，
 * 改动它需要同时通知 http / routes / tools 三条线。
 */

/** 与重构前 index.js 里的 handler 签名逐字一致。 */
export type NodeHandler = (req: unknown, res: unknown) => unknown | Promise<unknown>;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** ROUTES 的一行：[method, suffix, handler]，suffix 相对 /api/comfy-studio/。 */
export type RouteRow = readonly [HttpMethod, string, NodeHandler];

/** 免票据的后缀（与 index.js 的 PUBLIC_SUFFIXES 同源）。 */
export const PUBLIC_SUFFIXES: ReadonlySet<string> = new Set(['status', 'output', 'view', 'ticket']);

/** 统一的错误体：与重构前 sendJson(500, { error }) 的形状一致。 */
export interface ErrorBody {
  error: string;
}
