/**
 * 把 Koa app 挂到 DSH 的 connection.fetch 出口（M3）。
 *
 * 三条硬约束（都是从现有实现里踩出来的，不要"优化"掉）：
 *  1. connection 的路由表**只按 path 去重**，不认 method。同 path 的 GET/POST
 *     必须合并成一条注册，否则第二条抛重复、整条丢失（rpc-host.ts:245-249）。
 *  2. 每条注册各自 effect：任何一条失败只跳过这一条，不能让整个 fiber 回滚
 *     （否则 33 条路由一起消失、面板全 401）。
 *  3. 重载重叠窗口里首次注册可能失败，退一个 tick 再补一次。
 *
 * 与旧实现不同的是：所有 path 共用同一个 Fetch handler——Koa 自己按 url 路由，
 * 不需要为每条 path 生成一个闭包。
 *
 * ⚠ 当前未被装配：线上注册走 index.js 的 registerRoute()（同一套"逐条 effect + 退避重试"
 * 语义）。这里保留是为了 M3-B 的切片随时可切回来；改重试策略时两处要一起改。
 */
import type { HttpMethod, RouteRow } from './types.ts';

export interface FetchRouteRegistry {
  register(entry: {
    path: string;
    methods: string[];
    requestBody: 'buffered' | 'stream';
    fetch: (request: Request) => Promise<Response>;
  }): unknown;
}

export interface MountOptions {
  /** 形如 '/api/comfy-studio/'，末尾必须带斜杠。 */
  prefix: string;
  routes: readonly RouteRow[];
  /** 单条 path 的 Fetch 处理函数（通常就是 Koa 适配后的 handler）。 */
  handler: (request: Request) => Promise<Response>;
  /** cordis 上下文：用它的 effect 管生命周期。 */
  effect: (run: () => unknown, label: string) => void;
  onWarn?: (label: string, error: unknown) => void;
  retryDelayMs?: number;
}

export interface MountedRoute {
  path: string;
  methods: HttpMethod[];
}

/** 按 path 分组（connection 路由表只按 path 去重）。 */
export function groupRoutes(routes: readonly RouteRow[]): Map<string, HttpMethod[]> {
  const grouped = new Map<string, HttpMethod[]>();
  for (const [method, suffix] of routes) {
    const list = grouped.get(suffix) ?? [];
    if (!list.includes(method)) list.push(method);
    grouped.set(suffix, list);
  }
  return grouped;
}

/**
 * 注册全部路由。返回实际尝试注册的 path 列表（用于日志与自检）。
 */
export function mountOnConnection(registry: FetchRouteRegistry, options: MountOptions): MountedRoute[] {
  const { prefix, routes, handler, effect, onWarn, retryDelayMs = 50 } = options;
  const grouped = groupRoutes(routes);
  const mounted: MountedRoute[] = [];

  for (const [suffix, methods] of grouped) {
    const path = prefix + suffix;
    mounted.push({ path, methods });

    let retried = false;
    const attempt = (): void => {
      try {
        effect(() => {
          try {
            registry.register({ path, methods, requestBody: 'buffered', fetch: handler });
          } catch (error) {
            onWarn?.('register ' + path, error);
            if (!retried) {
              retried = true;
              const timer = setTimeout(attempt, retryDelayMs);
              timer?.unref?.();
            }
          }
        }, 'comfy-studio route ' + path);
      } catch (error) {
        onWarn?.('effect ' + path, error);
      }
    };
    attempt();
  }

  return mounted;
}
