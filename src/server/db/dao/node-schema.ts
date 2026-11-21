/**
 * node_schema 表（/object_info 的节点 schema 持久化缓存）的读写。
 *
 * 一行的 payload 就是一整份 StoredRecord 的 JSON 文本（version / baseUrl /
 * fetchedAt / nodes），由 NodeSchemaCache 生成，本层不解释它的内容——除了
 * 读出来时确认它还能解析。真实 payload 是 MB 级，所以只做单行读写，
 * 没有任何列表查询会顺手把它带出来。
 *
 * 读结果必须是三种状态而不是「值或 null」：损坏的记录如果被静默当成
 * 空，缓存层会永远走不到「覆盖重取」，那张坏行就地变成永久毒药。
 */
import type { DatabaseSync } from 'node:sqlite';

export interface NodeSchemaRow {
  baseUrl: string;
  fetchedMs: number;
  /** payload 原文（JSON 文本），原样返回给调用方，不做二次序列化。 */
  text: string;
}

export type NodeSchemaLookup =
  | { kind: 'missing' }
  | (NodeSchemaRow & { kind: 'ok'; value: unknown })
  | (NodeSchemaRow & { kind: 'corrupt'; error: string });

/** 与 NodeSchemaCache 的 normalizeBaseUrl 同一规则：尾斜杠不是不同的实例。 */
function normalizeBaseUrl(baseUrl: string): string {
  const key = String(baseUrl ?? '').replace(/\/+$/, '');
  if (key.trim() === '') throw new Error('node-schema: baseUrl 不能为空');
  return key;
}

/** STRICT 表的 INTEGER 列不接受 REAL：毫秒一律四舍五入。 */
function toMs(fetchedMs: number): number {
  if (typeof fetchedMs !== 'number' || !Number.isFinite(fetchedMs)) {
    throw new TypeError('node-schema: fetchedMs 必须是有限数字');
  }
  return Math.round(fetchedMs);
}

export function getNodeSchema(db: DatabaseSync, baseUrl: string): NodeSchemaLookup {
  const key = normalizeBaseUrl(baseUrl);
  const row = db.prepare('SELECT base_url, fetched_ms, payload FROM node_schema WHERE base_url = ?')
    .get(key) as Record<string, unknown> | undefined;
  if (row === undefined) return { kind: 'missing' };

  const text = typeof row.payload === 'string' ? row.payload : String(row.payload ?? '');
  const base: NodeSchemaRow = { baseUrl: String(row.base_url ?? key), fetchedMs: Number(row.fetched_ms ?? 0), text };
  try {
    return { kind: 'ok', ...base, value: JSON.parse(text) };
  } catch (error) {
    return { kind: 'corrupt', ...base, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 整行覆盖写：schema 表只有单行单值，UPSERT 比「先删后插」少一次写。 */
export function putNodeSchema(db: DatabaseSync, baseUrl: string, payload: string, fetchedMs: number): void {
  const key = normalizeBaseUrl(baseUrl);
  if (typeof payload !== 'string') throw new TypeError('node-schema: payload 必须是 JSON 文本');
  db.prepare(`
    INSERT INTO node_schema (base_url, fetched_ms, payload)
    VALUES (?,?,?)
    ON CONFLICT(base_url) DO UPDATE SET
      fetched_ms = excluded.fetched_ms,
      payload = excluded.payload
  `).run(key, toMs(fetchedMs), payload);
}

/** @returns 是否真的删掉了一行（invalidate 之后调用方据此判断）。 */
export function deleteNodeSchema(db: DatabaseSync, baseUrl: string): boolean {
  const key = normalizeBaseUrl(baseUrl);
  const result = db.prepare('DELETE FROM node_schema WHERE base_url = ?').run(key);
  return Number(result.changes ?? 0) > 0;
}

export function countNodeSchemas(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM node_schema').get() as Record<string, unknown>;
  return Number(row.c ?? 0);
}
