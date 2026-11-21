/**
 * koa 3.3 不随包发布类型（生态里的类型在 @types/koa，本仓库不引入该依赖），
 * 这里按 M3 传输层实际用到的面写最小声明。
 *
 * 只声明真正被调用 / 被 @koa/router 的声明文件引用的成员；新增用法时同步补这里，
 * 而不是把整个 @types/koa 抄进来。
 */
declare module 'koa' {
  import type { IncomingMessage, ServerResponse } from 'node:http';

  export type Next = () => Promise<unknown>;

  export interface DefaultState {
    [key: string]: unknown;
  }

  export interface DefaultContext {
    [key: string]: any;
  }

  export interface Context {
    req: any;
    res: any;
    app: Application;
    method: string;
    path: string;
    querystring: string;
    url: string;
    originalUrl: string;
    status: number;
    message: string;
    body: unknown;
    respond: boolean;
    state: DefaultState;
    request: { headers: Record<string, string | string[]> };
    response: { status: number; body: unknown };
    set(field: string, value: string | string[]): void;
    get(field: string): string;
    remove(field: string): void;
    throw(status?: number, message?: string, props?: Record<string, unknown>): never;
    assert(value: unknown, status?: number, message?: string): void;
  }

  export type Middleware<
    StateT = DefaultState,
    ContextT = DefaultContext,
    BodyT = unknown,
  > = (ctx: Context & ContextT, next: Next) => unknown;

  export type ParameterizedContext<
    StateT = DefaultState,
    ContextT = DefaultContext,
    BodyT = unknown,
  > = Context & ContextT;

  export class Application {
    constructor(options?: Record<string, unknown>);
    use(middleware: Middleware<any, any, any>): this;
    /** koa 3 的 handleRequest 返回 Promise，桥要 await 它才知道响应已经结算。 */
    callback(): (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
    listen(...args: any[]): unknown;
  }

  export default Application;
}
