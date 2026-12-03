/**
 * recipes 表（配方库）的读。列表返回可筛选的列与 bind/params/ui/output（配方运行需要），
 * raw 是整份配方 JSON 的副本（单条 10KB+），只在 getRecipe 单条里读。
 */
import type { DatabaseSync } from 'node:sqlite';

/** 列表列白名单：不含 raw。 */
const LIST_COLUMNS = 'id, kind, name, label, workflow_id, workflow_sig, base_id, bind, params, defaults, pinned, aliases, ui, output, updated_ms';

export interface RecipeListItem {
  id: string;
  kind: string;
  name: string;
  label: string | null;
  /** 参数束所属的工作流（新模型；旧配方为 null）。 */
  workflowId: string | null;
  workflowSig: string | null;
  baseId: string | null;
  bind: unknown;
  params: unknown;
  /** 不进唯一键的运行时默认值（prompt / seed / 参考图）。 */
  defaults: unknown;
  pinned: boolean;
  aliases: unknown;
  ui: unknown;
  output: unknown;
  updatedAt: string;
}

export interface RecipeFull extends RecipeListItem {
  raw: unknown;
}

export interface ListRecipesOptions {
  kind?: string;
  /** 只看挂在某条工作流下的束。 */
  workflowId?: string;
  pinned?: boolean;
  limit?: number;
  offset?: number;
  q?: string;
}

export interface ListRecipesResult {
  items: RecipeListItem[];
  total: number;
}

function toIso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text === '') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function rowToItem(row: Record<string, unknown>): RecipeListItem {
  return {
    id: String(row.id ?? ''),
    kind: String(row.kind ?? ''),
    name: String(row.name ?? ''),
    label: (row.label as string | null) ?? null,
    workflowId: (row.workflow_id as string | null) ?? null,
    workflowSig: (row.workflow_sig as string | null) ?? null,
    baseId: (row.base_id as string | null) ?? null,
    bind: parseJson(row.bind),
    params: parseJson(row.params),
    defaults: parseJson(row.defaults),
    pinned: Number(row.pinned ?? 0) === 1,
    aliases: parseJson(row.aliases),
    ui: parseJson(row.ui),
    output: parseJson(row.output),
    updatedAt: toIso(row.updated_ms as number),
  };
}

export function listRecipes(db: DatabaseSync, options: ListRecipesOptions = {}): ListRecipesResult {
  const limit = Number.isFinite(options.limit) && (options.limit as number) >= 0 ? Math.floor(options.limit as number) : 100;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0 ? Math.floor(options.offset as number) : 0;

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options.kind) { where.push('kind = ?'); params.push(options.kind); }
  if (options.workflowId) { where.push('workflow_id = ?'); params.push(options.workflowId); }
  if (typeof options.pinned === 'boolean') { where.push('pinned = ?'); params.push(options.pinned ? 1 : 0); }
  if (options.q) {
    const needle = '%' + options.q.toLowerCase() + '%';
    where.push("(lower(id) LIKE ? OR lower(name) LIKE ? OR lower(coalesce(label, '')) LIKE ? OR lower(coalesce(aliases, '')) LIKE ?)");
    params.push(needle, needle, needle, needle);
  }

  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM recipes' + whereSql).get(...params) as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT ' + LIST_COLUMNS + ' FROM recipes' + whereSql + ' ORDER BY updated_ms DESC, id DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}

export function getRecipe(db: DatabaseSync, id: string): RecipeFull | null {
  const row = db.prepare('SELECT ' + LIST_COLUMNS + ', raw FROM recipes WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  return { ...rowToItem(row), raw: parseJson(row.raw) };
}
