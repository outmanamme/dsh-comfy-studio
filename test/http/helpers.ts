/**
 * test/http 的公共 helper：给 node 风格 handler 用的最小 req/res 工具。
 * 只给测试用，不进产物；node --test 只收 *.test.ts，本文件不会被当成用例。
 */
import type { RouteRow } from '../../src/server/http/types.ts';

/** 与 index.js 的 sendJson 同形的 JSON 响应。 */
export function writeJson(res: any, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/** 把 node 风格 req 的 body 读完（对应 index.js 的 readBody 的读取方式）。 */
export async function readText(req: any): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export function urlOf(path: string): string {
  return 'http://127.0.0.1' + path;
}

export const TICKET = 'good-ticket';

export type { RouteRow };
