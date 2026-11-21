/**
 * runs 表的读写。列表查询只碰热表；workflow / nodes 这类大对象只在 getRun 时读侧表。
 */
import type { DatabaseSync } from 'node:sqlite';

export interface RunListItem {
  promptId: string;
  at: string;
  status: string;
  source: string | null;
  kind: string | null;
  recipe: string | null;
  nodeCount: number;
  durationSec: number | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface RunFull extends RunListItem {
  origin: string | null;
  requestId: string | null;
  clientId: string | null;
  workflowSlim: boolean;
  lostReason: string | null;
  workflow: Record<string, unknown> | null;
  nodes: unknown[] | null;
  outputs: Record<string, unknown> | null;
  params: unknown;
  executed: unknown[] | null;
  outputSlots: unknown[] | null;
}

export interface ListRunsOptions {
  limit?: number;
  offset?: number;
  status?: string;
  source?: string;
  kind?: string;
  recipe?: string;
  q?: string;
}

export interface ListRunsResult {
  items: RunListItem[];
  total: number;
}

function toIso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text === '') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function rowToItem(row: Record<string, unknown>): RunListItem {
  return {
    promptId: String(row.prompt_id ?? ''),
    at: toIso(row.at_ms as number),
    status: String(row.status ?? 'unknown'),
    source: (row.source as string | null) ?? null,
    kind: (row.kind as string | null) ?? null,
    recipe: (row.recipe as string | null) ?? null,
    nodeCount: Number(row.node_count ?? 0),
    durationSec: row.duration_sec === null || row.duration_sec === undefined ? null : Number(row.duration_sec),
    errorMessage: (row.error_msg as string | null) ?? null,
    updatedAt: toIso(row.updated_ms as number),
  };
}

export function listRuns(db: DatabaseSync, options: ListRunsOptions = {}): ListRunsResult {
  const limit = Number.isFinite(options.limit) && (options.limit as number) >= 0 ? Math.floor(options.limit as number) : 100;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0 ? Math.floor(options.offset as number) : 0;

  const where: string[] = [];
  const params: Array<string | number> = [];
  const add = (clause: string, value: string | number): void => { where.push(clause); params.push(value); };

  if (options.status) add('status = ?', options.status);
  if (options.source) add('source = ?', options.source);
  if (options.kind) add('kind = ?', options.kind);
  if (options.recipe) add('recipe = ?', options.recipe);
  if (options.q) {
    const needle = '%' + options.q.toLowerCase() + '%';
    where.push('(lower(prompt_id) LIKE ? OR lower(coalesce(recipe, \'\')) LIKE ? OR lower(coalesce(source, \'\')) LIKE ? OR lower(coalesce(kind, \'\')) LIKE ? OR lower(coalesce(error_msg, \'\')) LIKE ?)');
    params.push(needle, needle, needle, needle, needle);
  }

  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM runs' + whereSql).get(...params) as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT prompt_id, at_ms, status, source, kind, recipe, node_count, duration_sec, error_msg, updated_ms FROM runs'
    + whereSql + ' ORDER BY at_ms DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}

export function getRun(db: DatabaseSync, promptId: string): RunFull | null {
  const row = db.prepare(
    `SELECT r.prompt_id, r.at_ms, r.status, r.source, r.kind, r.recipe, r.node_count, r.duration_sec,
            r.error_msg, r.updated_ms, r.origin, r.request_id, r.client_id, r.workflow_slim, r.lost_reason,
            p.workflow, p.nodes, p.outputs, p.params, p.executed, p.output_slots
       FROM runs r LEFT JOIN run_payloads p ON p.prompt_id = r.prompt_id
      WHERE r.prompt_id = ?`,
  ).get(promptId) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  const base = rowToItem(row);
  return {
    ...base,
    origin: (row.origin as string | null) ?? null,
    requestId: (row.request_id as string | null) ?? null,
    clientId: (row.client_id as string | null) ?? null,
    workflowSlim: Number(row.workflow_slim ?? 0) === 1,
    lostReason: (row.lost_reason as string | null) ?? null,
    workflow: parseJson(row.workflow) as Record<string, unknown> | null,
    nodes: parseJson(row.nodes) as unknown[] | null,
    outputs: parseJson(row.outputs) as Record<string, unknown> | null,
    params: parseJson(row.params),
    executed: parseJson(row.executed) as unknown[] | null,
    outputSlots: parseJson(row.output_slots) as unknown[] | null,
  };
}

export function countRuns(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM runs').get() as Record<string, unknown>;
  return Number(row.c ?? 0);
}
