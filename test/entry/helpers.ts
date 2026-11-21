/**
 * test/entry 的公共工具。
 *
 * 两件事，缺一不可：
 *  1. 在装载 index.js **之前**把 DSH_HOME 指到临时目录：comfy.js 在模块求值时就把
 *     STATE_DIR 定死成 <DSH_HOME>/comfy-studio，晚一步就会读写真实的
 *     ~/.dsh/comfy-studio（847MB 媒体 + 真实运行记录）。所以 env 在模块顶层设置，
 *     index.js 用动态 import 装载。
 *  2. 给 node 形态 handler 造最小 req、收响应，供 parity 的「旧路径」一侧使用。
 *
 * 类型一律 any：index.js 是纯 JS，仓库没开 allowJs（tsc 的 include 也只收 src/server）。
 */
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { CaptureResponse } from '../../src/server/http/adapters/fetch-bridge.ts';

/** 每个测试文件一个独立 HOME（node --test 默认一个文件一个子进程，天然隔离）。 */
export const TEST_HOME = join(tmpdir(), 'cfs-entry-tests', String(process.pid));
mkdirSync(TEST_HOME, { recursive: true });
process.env.DSH_HOME = TEST_HOME;

let legacyModule: any;

/** 装载 index.js，拿到真实的 ROUTES / verifyTicket / issueTicket。 */
export async function loadLegacy(): Promise<any> {
  if (legacyModule === undefined) {
    const url = pathToFileURL(join(import.meta.dirname, '..', '..', 'index.js')).href;
    legacyModule = await import(url);
  }
  return legacyModule;
}

/** 临时把 PATH 掐空：nvidia-smi / netstat 的读数每次都不一样，对照测试不能被实时值搅乱。 */
export async function withEmptyPath<T>(run: () => Promise<T>): Promise<T> {
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
}

/** 造一个 handler 认识的 node 请求：url 是 pathname+search，body 走可迭代流。 */
export function nodeRequest(url: string, method: string, headers: Record<string, string>, body?: string): any {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  const req: any = stream;
  req.method = method.toUpperCase();
  req.url = url;
  req.headers = { ...headers };
  req.httpVersion = '1.1';
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.socket = { remoteAddress: '127.0.0.1', encrypted: false };
  return req;
}

/** 等 end() 之后的字节真的落进 CaptureResponse（Writable 的 _write 是异步的）。 */
export function settle(res: CaptureResponse): Promise<void> {
  if (res.writableFinished || res.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => {
      res.off('finish', done);
      res.off('close', done);
      resolve();
    };
    res.once('finish', done);
    res.once('close', done);
  });
}

export interface NodeReply {
  status: number;
  body: string;
  headers: Record<string, string | string[]>;
}

/**
 * 直接调旧 ROUTES 里的 node handler。
 *
 * 错误收口复刻 index.js 的 toFetchRoute：ComfyError 的 status 优先、其余 500、
 * body 一律 { error }（带 report 的错误多带一个字段）。parity 里 handleRun 的
 * 404 正好走这条路，所以这段不是摆设。
 */
export async function callNodeHandler(
  handler: any,
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<NodeReply> {
  const res = new CaptureResponse();
  try {
    await handler(nodeRequest(url, method, headers, body), res);
  } catch (error: any) {
    if (!res.headersSent) {
      const status = typeof error?.status === 'number' ? error.status : 500;
      const hasReport = error !== null && typeof error === 'object' && 'report' in error;
      res.sendJson(status, hasReport ? { error: error?.message ?? String(error), report: error.report } : { error: error?.message ?? String(error) });
    }
  }
  await settle(res);
  return { status: res.statusCode, body: res.bodyBuffer().toString('utf8'), headers: res.getHeaders() };
}
