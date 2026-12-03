/**
 * Koa 装配层（M3-a）。
 *
 * 行为逐条对齐 index.js 的 toFetchDispatch / registerHttp：
 *   - ROUTES 按 **path** 分组：connection 的 fetch 路由表只按 path 去重，
 *     GET/POST 同路径必须合成一条，再按方法分派；
 *   - 票据校验在 path 入口做一次：PUBLIC_SUFFIXES 免票，缺票 -> 401 + 固定文案；
 *   - **先验票、再判方法**：未声明的方法 -> 405，错误体 '只支持 A / B'（顺序 = ROUTES 里出现的顺序）。
 *     注意这条 405 在默认 transport 上到不了——宿主 rpc-host 先按 methods 过滤并回 404；
 *     它真正生效的是 webServer exact 回退分支（无 connection 的宿主）与直调测试；
 *   - 业务 handler 保持 node 形态 (req, res)，自己写响应，Koa 不再写第二遍。
 */
import { METHODS } from 'node:http';

import Koa from 'koa';
import Router from '@koa/router';

import { PUBLIC_SUFFIXES, type NodeHandler, type RouteRow } from './types.ts';

/** 与 index.js 的 TICKET_401 逐字一致（面板/工具两侧都认这段文案）。 */
export const TICKET_401_BODY: Readonly<{ error: string }> = Object.freeze({
  error: '缺少有效票据：面板操作请从 DSH 页面发起（工具调用不受影响）；也可以 GET /api/comfy-studio/ticket 取一张。',
});

/** ROUTES 的 suffix 都相对这个前缀（与 index.js 的 PREFIX 同源）。 */
export const DEFAULT_PREFIX = '/api/comfy-studio';

export type AuthMode = 'enforce' | 'warn' | 'off';

export interface CreateAppOptions {
  /** 路由表：任意 RouteRow[]，这里不硬编码任何路径。 */
  routes?: readonly RouteRow[];
  /**
   * 票据校验；返回 undefined 表示票据无效（与 index.js 的 verifyTicket 同约定）。
   * need 由本次**请求方法**决定：GET/HEAD → 'read'，其余 → 'write'。
   * 同一条 path 上的 GET 与 POST 因此会拿到不同的 need（queue / library 就是这种）。
   */
  verifyTicket?: (ticket?: string, need?: 'read' | 'write') => unknown;
  /** 免票后缀集合，默认 PUBLIC_SUFFIXES。 */
  publicSuffixes?: ReadonlySet<string>;
  /** 挂载前缀，默认 /api/comfy-studio（规范化成前后各一个斜杠的形态）。 */
  prefix?: string;
  /** 每请求求值：authMode 是排障开关，改配置不该要求重建 app。默认 enforce。 */
  authMode?: () => AuthMode;
  /** authMode=warn 时的告警出口，默认 console.warn。 */
  onWarn?: (message: string) => void;
}

interface GroupedRoute {
  path: string;
  suffix: string;
  handlers: Map<string, NodeHandler>;
}

interface ResolvedOptions {
  verifyTicket: (ticket?: string, need?: 'read' | 'write') => unknown;
  publicSuffixes: ReadonlySet<string>;
  authMode: () => AuthMode;
  onWarn: (message: string) => void;
}

/** Koa 里真正的中间件形状；用最小的结构类型，不让 @koa/router 的类型扩散进来。 */
type Middleware = (ctx: any, next: () => Promise<unknown>) => unknown;

/** app 只需要 router 的这两样。 */
interface RouterLike {
  register(path: string, methods: readonly string[], middleware: Middleware): unknown;
  routes(): Middleware;
}

/** 规范化挂载前缀：'api/x/' / '/api/x' / 'api/x' 都收敛成 '/api/x'；空前缀保留空串。 */
function normalizePrefix(prefix: string | undefined): string {
  const raw = String(prefix ?? DEFAULT_PREFIX).trim();
  const trimmed = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed === '' ? '' : '/' + trimmed;
}

/** 按 path 分组，保持 ROUTES 的首次出现顺序（405 文案依赖方法插入顺序）。 */
function groupRoutes(routes: readonly RouteRow[], prefix: string): GroupedRoute[] {
  const byPath = new Map<string, GroupedRoute>();
  for (const row of routes) {
    const method = String(row[0]).toUpperCase();
    const suffix = String(row[1]);
    const path = prefix + '/' + suffix;
    let group = byPath.get(path);
    if (group === undefined) {
      group = { path, suffix, handlers: new Map<string, NodeHandler>() };
      byPath.set(path, group);
    }
    group.handlers.set(method, row[2]);
  }
  return [...byPath.values()];
}

/** 从 node req 或 Fetch Request 上取 header（两种形态都在用，与 index.js 的 headerOf 同约定）。 */
function headerOf(req: any, name: string): string {
  const headers = req !== null && typeof req === 'object' ? req.headers : undefined;
  if (headers === undefined || headers === null) return '';
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return typeof value === 'string' ? value : '';
  }
  const value = headers[name] ?? headers[String(name).toLowerCase()];
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

/** 与 index.js 的 sendJson 逐字同形（同一份错误体，两种传输层看到的东西必须一样）。 */
function writeNodeJson(res: any, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * 业务错误 -> node 响应。与 index.js 的 fail() 对齐：
 * 带 report 的错误回 { error, report }，带数字 status 的沿用自己的 status，其余 500。
 */
function writeNodeError(res: any, error: unknown): void {
  if (res.headersSent === true || res.writableEnded === true) return;
  const record = (error ?? {}) as { status?: unknown; message?: unknown; report?: unknown };
  const status = typeof record.status === 'number' && Number.isInteger(record.status) ? record.status : 500;
  const message = error instanceof Error ? error.message : String(error);
  const hasReport = error !== null && typeof error === 'object' && 'report' in error;
  writeNodeJson(res, status, hasReport ? { error: message, report: record.report } : { error: message });
}

/** 提前返回的 JSON（405 / 401）：交给 Koa 写，省掉自己的 content-length 计算。 */
function replyJson(ctx: any, status: number, body: unknown): void {
  ctx.status = status;
  ctx.set('cache-control', 'no-store');
  ctx.body = body;
}

/** 一条 path 的多方法分派；票据校验放在这里，一条 path 只写一遍。 */
function dispatchMiddleware(group: GroupedRoute, options: ResolvedOptions): Middleware {
  return async (ctx: any) => {
    const method = String(ctx.method ?? 'GET').toUpperCase();
    const handler = group.handlers.get(method);

    // 先验票、再判方法：未声明方法不再无条件先回 405（那会让无票调用方枚举方法表）。
    // 免票 path 不受影响——它们本来就不进这段。
    const mode = options.authMode();
    const guarded = !options.publicSuffixes.has(group.suffix);
    if (guarded && mode !== 'off') {
      const need = method === 'GET' || method === 'HEAD' ? 'read' : 'write';
      const claims = options.verifyTicket(headerOf(ctx.req, 'x-cfs-ticket'), need);
      if (claims === undefined) {
        if (mode !== 'warn') {
          replyJson(ctx, 401, TICKET_401_BODY);
          return;
        }
        options.onWarn('[comfy-studio] 无票请求（authMode=warn，已放行）：' + group.suffix);
      }
    }

    if (handler === undefined) {
      replyJson(ctx, 405, { error: '只支持 ' + [...group.handlers.keys()].join(' / ') });
      return;
    }

    // handler 是 node 形态：它自己 writeHead/write/end，Koa 不要再补一遍。
    ctx.respond = false;
    try {
      await handler(ctx.req, ctx.res);
    } catch (error) {
      writeNodeError(ctx.res, error);
    } finally {
      // handler 已经写过头（含 stream.pipe(res)）就交给它自己 end：
      // 这里强行 end 会把还没流进来的字节截断。只有「什么都没写」才兜底。
      if (ctx.res.headersSent !== true && ctx.res.writableEnded !== true && ctx.res.destroyed !== true) {
        ctx.res.end();
      }
    }
  };
}

/**
 * 用一组路由构造 Koa app。
 *
 * 不调用 router.allowedMethods()：405 的文案必须与 index.js 的 toFetchDispatch 一致，
 * 所以方法判断交给 dispatch 自己（Router 只负责 path 匹配，且注册成「全部方法」）。
 */
export function createApp(options: CreateAppOptions = {}): Koa {
  const app = new Koa();
  const prefix = normalizePrefix(options.prefix);
  const resolved: ResolvedOptions = {
    verifyTicket: options.verifyTicket ?? (() => undefined),
    publicSuffixes: options.publicSuffixes ?? PUBLIC_SUFFIXES,
    authMode: options.authMode ?? (() => 'enforce'),
    onWarn: options.onWarn ?? ((message) => console.warn(message)),
  };

  const router = new Router() as unknown as RouterLike;
  for (const group of groupRoutes(options.routes ?? [], prefix)) {
    router.register(group.path, METHODS, dispatchMiddleware(group, resolved));
  }

  app.use(router.routes());
  return app;
}
