/**
 * jobs 表（任务队列快照）。替代 jobs.json：旧实现是读-改-写整个数组，
 * 并发提交会互相覆盖；这里一律 ON CONFLICT(prompt_id) 单行更新。
 */
import type { DatabaseSync } from 'node:sqlite';

export interface JobListItem {
  promptId: string;
  at: string;
  status: string | null;
  recipe: string | null;
  kind: string | null;
  file: string | null;
  note: string | null;
  payload: unknown;
}

export interface ListJobsOptions {
  limit?: number;
  offset?: number;
}

export interface ListJobsResult {
  items: JobListItem[];
  total: number;
}

export interface JobRecordInput {
  promptId: string;
  at?: string | number | Date;
  status?: string | null;
  recipe?: string | null;
  kind?: string | null;
  file?: string | null;
  note?: string | null;
  /** 对象会被 JSON.stringify；字符串按原样存（迁移进来的历史数据本来就是 JSON 文本）。 */
  payload?: unknown;
}

function toIso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text === '') return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** STRICT 表的 INTEGER 列不接受 REAL：一律四舍五入成毫秒整数。 */
function toMs(value: string | number | Date | null | undefined): number {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? Math.round(t) : 0;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : 0;
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : 0;
  }
  return 0;
}

function toPayloadText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return null; }
}

function rowToItem(row: Record<string, unknown>): JobListItem {
  return {
    promptId: String(row.prompt_id ?? ''),
    at: toIso(row.at_ms as number),
    status: (row.status as string | null) ?? null,
    recipe: (row.recipe as string | null) ?? null,
    kind: (row.kind as string | null) ?? null,
    file: (row.file as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    payload: parseJson(row.payload),
  };
}

export function listJobs(db: DatabaseSync, options: ListJobsOptions = {}): ListJobsResult {
  const limit = Number.isFinite(options.limit) && (options.limit as number) >= 0 ? Math.floor(options.limit as number) : 100;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0 ? Math.floor(options.offset as number) : 0;

  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM jobs').get() as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT prompt_id, at_ms, status, recipe, kind, file, note, payload FROM jobs ORDER BY at_ms DESC, prompt_id LIMIT ? OFFSET ?',
  ).all(limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}

export function upsertJob(db: DatabaseSync, record: JobRecordInput): void {
  const promptId = String(record.promptId ?? '');
  if (promptId === '') throw new Error('upsertJob: promptId 不能为空');
  db.prepare(`
    INSERT INTO jobs (prompt_id, at_ms, status, recipe, kind, file, note, payload)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(prompt_id) DO UPDATE SET
      at_ms=excluded.at_ms, status=excluded.status, recipe=excluded.recipe, kind=excluded.kind,
      file=excluded.file, note=excluded.note, payload=excluded.payload
  `).run(
    promptId,
    toMs(record.at),
    record.status ?? null,
    record.recipe ?? null,
    record.kind ?? null,
    record.file ?? null,
    record.note ?? null,
    toPayloadText(record.payload),
  );
}
