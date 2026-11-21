/**
 * 装配层（M3-B）：路由表 -> connection.fetch.register 的入参。
 *
 * connection.fetch 的路由表**只按 path 去重**（rpc-host.ts:245-249），GET/POST 同路径
 * 必须合成一条，否则第二条注册抛重复、整条丢失。旧实现是 index.js 的
 * groupRoutesByPath + toFetchDispatch；这里返回同形状的数组，接线方直接
 *   for (const route of createKoaFetchHandlers(...)) registry.register({ ...route, requestBody: 'buffered' })
 * 就能把入口整体换成 Koa；要回退，改回旧的 registerHttp 即可，业务 handler 一行不动。
 *
 * 四条与旧实现对齐的约定（都有测试盯着）：
 *  1. path 顺序 = ROUTES 里首次出现的顺序；methods 顺序 = 该 path 上 ROUTES 的出现顺序
 *     —— 405 的「只支持 GET / POST」文案依赖这个顺序；
 *  2. 405 在装配层先判：这段文案是面板与工具都认的对外契约，放在这里才能独立做
 *     red-green（改一个分隔符就该有测试变红），也不让 Koa 层的实现细节决定对外文案；
 *  3. 缺省 verifyTicket 一律拒绝（401）。绝不能因为「没配校验器」就当成通过——
 *     那等于把 25 条写路由白送给本机任何进程；
 *  4. 每个 path 一个 Koa app：连接层的注册单位就是 path，拆开之后一条注册失败
 *     不会连带别的 path（旧实现逐条隔离的语义保持不变）；
 *  5. 出口按 path 二选一（M5-SSE）：streamingPaths 命中的 path 走 toStreamingFetchHandler
 *     （真 ReadableStream，handler 写完第一块就能被客户端读到），其余仍走 toFetchHandler
 *     （攒完整 body 再交）。不命中集合的 31 条 path 一行行为都不变。
 */
import { Buffer } from 'node:buffer';

import { DEFAULT_PREFIX, createApp, type AuthMode } from './http/app.ts';
import { toFetchHandler, toStreamingFetchHandler } from './http/adapters/fetch-bridge.ts';
import { PUBLIC_SUFFIXES, type RouteRow } from './http/types.ts';

export interface KoaEntryOptions {
  /** 路由表；缺省空数组（调用方不传就没有任何 path，绝不偷偷用一张内置表）。 */
  routes?: readonly RouteRow[];
  /** 票据校验；返回 undefined 表示无效。**缺省时一律拒绝**（见文件头第 3 条）。 */
  verifyTicket?: (ticket?: string) => unknown;
  /** 免票后缀集合，默认与 index.js 同源的 PUBLIC_SUFFIXES。 */
  publicSuffixes?: ReadonlySet<string>;
  /** 挂载前缀，默认 /api/comfy-studio。 */
  prefix?: string;
  /** 每请求求值：authMode 是排障开关，改配置不该要求重建 app。默认恒为 enforce。 */
  authMode?: () => 'enforce' | 'warn' | 'off';
  /** authMode=warn 时的告警出口，默认 console.warn。 */
  onWarn?: (msg: string) => void;
  /**
   * 走**流式出口**的 path（M5-SSE）。命中时该 path 用 toStreamingFetchHandler ——
   * handler 每 write 一块，客户端立刻收到一块；未命中的仍是 toFetchHandler 的缓冲路径。
   *
   * 元素两种写法都认：ROUTES 第二列的 suffix（'monitor/stream'）或装配后的完整 path
   * （'/api/comfy-studio/monitor/stream'）。缺省空集合 = 全部缓冲，与 M3 的行为逐字相同。
   */
  streamingPaths?: ReadonlySet<string>;
}

/** 与 registry.register 的入参一一对应：直接展开即可注册。 */
export interface KoaFetchRoute {
  path: string;
  methods: string[];
  fetch: (request: Request) => Promise<Response>;
}

/**
 * 缺省票据校验：任何票都判无效。
 *
 * 「没有校验器」和「校验通过」是两件事。旧实现里 verifyTicket 是模块内函数、永远存在，
 * 所以入口永远能拒绝；装配层是可选参数，若把它当成「不校验」就悄悄放宽了鉴权面，
 * 这里显式写成一个拒绝一切的校验器，把默认值钉在安全的一侧。
 */
const DENY_ALL_TICKETS = (): undefined => undefined;

/** 与旧 index.js 的 authModeOf() 缺省分支一致：读不到配置就是 enforce。 */
const DEFAULT_AUTH_MODE = (): AuthMode => 'enforce';

/** 缺省没有任何流式 path：不传就是 M3 的纯缓冲行为。 */
const EMPTY_STREAMING_PATHS: ReadonlySet<string> = new Set<string>();

/**
 * 规范化挂载前缀：'api/x/' / '/api/x' / 'api/x' 都收敛成 '/api/x'；空前缀保留空串。
 *
 * 必须与 app.ts 里的 normalizePrefix 同规则：注册给宿主的 path 若与 Koa 内部实际匹配的
 * path 差一个斜杠，请求会 404 —— 两边用同一套规则，才谈得上「换传输层不改行为」。
 */
function normalizePrefix(prefix: string | undefined): string {
  const raw = String(prefix ?? DEFAULT_PREFIX).trim();
  const trimmed = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed === '' ? '' : '/' + trimmed;
}

interface PathGroup {
  path: string;
  /** 不带挂载前缀的 suffix：streamingPaths 按它判定（与 ROUTES 第二列同形）。 */
  suffix: string;
  /** 该 path 下所有 RouteRow，原样交给 createApp（它内部还会再分组一次，这里不重复造轮子）。 */
  rows: RouteRow[];
  /** 405 文案用的方法顺序；重复声明只留首次出现的那份。 */
  methods: string[];
}

/**
 * 按 path 合并，保持 ROUTES 的首次出现顺序。
 *
 * 同 path 同 method 重复声明时：rows 全部保留（交给 createApp 的 Map.set 覆盖，
 * 与旧实现后写覆盖前写一致），methods 只留一份（否则 405 文案会重复列出同一个方法）。
 */
function groupByPath(routes: readonly RouteRow[], prefix: string): PathGroup[] {
  const byPath = new Map<string, PathGroup>();
  for (const row of routes) {
    const method = String(row[0]).toUpperCase();
    const suffix = String(row[1]);
    const path = prefix + '/' + suffix;
    let group = byPath.get(path);
    if (group === undefined) {
      group = { path, suffix, rows: [], methods: [] };
      byPath.set(path, group);
    }
    if (!group.methods.includes(method)) group.methods.push(method);
    group.rows.push(row);
  }
  return [...byPath.values()];
}

/** 405 文案：与 index.js 的 toFetchDispatch 逐字一致（'只支持 GET / POST'）。 */
export function formatAllowedMethods(methods: readonly string[]): string {
  return '只支持 ' + methods.join(' / ');
}

/** 与 index.js 的 jsonResponse 同形：405 由装配层回答，头也得跟旧实现一样。 */
function jsonResponse(status: number, body: unknown): Response {
  const text = JSON.stringify(body);
  return new Response(text, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(text)),
    },
  });
}

/**
 * 把路由表装配成 connection.fetch 的逐 path handler。
 *
 * 返回数组的顺序与旧 groupRoutesByPath 的迭代顺序一致，所以接线方的注册顺序
 * （以及日志里出现的顺序）与重构前相同，排查时不需要换一套心智模型。
 */
export function createKoaFetchHandlers(options: KoaEntryOptions = {}): KoaFetchRoute[] {
  const prefix = normalizePrefix(options.prefix);
  const groups = groupByPath(options.routes ?? [], prefix);
  const streamingPaths = options.streamingPaths ?? EMPTY_STREAMING_PATHS;

  return groups.map((group) => {
    const app = createApp({
      routes: group.rows,
      prefix,
      // 缺省值在装配层定死，而不是依赖 createApp 的默认：鉴权默认值属于装配层的契约。
      verifyTicket: options.verifyTicket ?? DENY_ALL_TICKETS,
      publicSuffixes: options.publicSuffixes ?? PUBLIC_SUFFIXES,
      authMode: options.authMode ?? DEFAULT_AUTH_MODE,
      onWarn: options.onWarn,
    });
    // 出口选择在「一个 path 一个 app」的粒度上做：流式只影响命中的那一条，
    // 其余 path 的缓冲语义（含 header 解析、错误兜底）完全不动。
    const streaming = streamingPaths.has(group.suffix) || streamingPaths.has(group.path);
    const koaFetch = streaming ? toStreamingFetchHandler(app) : toFetchHandler(app);
    const allowed = new Set(group.methods);

    return {
      path: group.path,
      methods: group.methods.slice(),
      fetch: async (request: Request): Promise<Response> => {
        const method = String(request.method ?? 'GET').toUpperCase();
        // 方法不符在进 Koa 之前就回答：文案与判定顺序（405 优先于 401）都跟旧实现一致。
        if (!allowed.has(method)) return jsonResponse(405, { error: formatAllowedMethods(group.methods) });
        return koaFetch(request);
      },
    };
  });
}
