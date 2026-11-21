/**
 * workflows 表（工作流库）的读。
 *
 * 硬约束：graph 是整张节点图，单条最大 278KB；列表查询只 SELECT 白名单列，
 * 任何「顺手把 graph 带出来」的改动都会让图库列表把几十 MB 拖进内存。
 * graph 只在 getWorkflow 单条查询里读。
 */
import type { DatabaseSync } from 'node:sqlite';

/** 列表列白名单：不含 graph。 */
const LIST_COLUMNS = 'id, name, note, tags, source, node_count, updated_ms';

export interface WorkflowListItem {
  id: string;
  name: string;
  note: string;
  tags: string[];
  source: string;
  nodeCount: number;
  updatedAt: string;
}

export interface WorkflowFull extends WorkflowListItem {
  graph: Record<string, unknown> | null;
}

export interface ListWorkflowsOptions {
  limit?: number;
  offset?: number;
  q?: string;
}

export interface ListWorkflowsResult {
  items: WorkflowListItem[];
  total: number;
}

function toIso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text === '') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function parseTags(text: unknown): string[] {
  const parsed = parseJson(text);
  return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
}

function rowToItem(row: Record<string, unknown>): WorkflowListItem {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    note: String(row.note ?? ''),
    tags: parseTags(row.tags),
    source: String(row.source ?? 'user'),
    nodeCount: Number(row.node_count ?? 0),
    updatedAt: toIso(row.updated_ms as number),
  };
}

export function listWorkflows(db: DatabaseSync, options: ListWorkflowsOptions = {}): ListWorkflowsResult {
  const limit = Number.isFinite(options.limit) && (options.limit as number) >= 0 ? Math.floor(options.limit as number) : 100;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0 ? Math.floor(options.offset as number) : 0;

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options.q) {
    const needle = '%' + options.q.toLowerCase() + '%';
    where.push("(lower(id) LIKE ? OR lower(name) LIKE ? OR lower(coalesce(note, '')) LIKE ?)");
    params.push(needle, needle, needle);
  }

  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM workflows' + whereSql).get(...params) as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT ' + LIST_COLUMNS + ' FROM workflows' + whereSql + ' ORDER BY updated_ms DESC, id DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}

export function getWorkflow(db: DatabaseSync, id: string): WorkflowFull | null {
  const row = db.prepare(
    'SELECT ' + LIST_COLUMNS + ', graph FROM workflows WHERE id = ?',
  ).get(id) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  const graph = parseJson(row.graph);
  return {
    ...rowToItem(row),
    graph: graph !== null && typeof graph === 'object' && !Array.isArray(graph) ? (graph as Record<string, unknown>) : null,
  };
}
