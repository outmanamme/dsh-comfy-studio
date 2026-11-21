/**
 * media 表（图库）的读与全文搜索。
 *
 * 列表只 SELECT 白名单列；raw 侧车只在 getMedia 单条里读。
 * 搜索走 media_fts（FTS5 / unicode61），索引内容与查询串都经同一套变换：
 *   CJK 字级切分 → 整体收成一个引号短语 → 内部双引号双写。
 * 三者缺一不可：unicode61 把连续汉字当整词（中文子串搜不到）、FTS5 把 "-" 当运算符
 * （裸查 h3-turbo480 会报 no such column: turbo480）、引号不双写会截断短语。
 */
import type { DatabaseSync } from 'node:sqlite';

/** 列表列白名单：不含 raw。 */
const LIST_COLUMN_NAMES = [
  'id', 'prompt_id', 'node_id', 'slot_index', 'slot_mid', 'kind', 'source', 'abs_path', 'rel_dir',
  'filename', 'ext', 'bytes', 'sha256', 'state', 'origin', 'created_ms', 'mtime_ms', 'width', 'height',
  'duration_ms', 'thumb_path', 'thumb_state', 'deleted_ms',
];
const LIST_COLUMNS = LIST_COLUMN_NAMES.join(', ');
/** 同一份白名单带表前缀：JOIN / 子查询里 media_fts 也有 id 列，裸列名会撞成 ambiguous。 */
const LIST_COLUMNS_QUALIFIED = LIST_COLUMN_NAMES.map((column) => 'media.' + column).join(', ');

export interface MediaListItem {
  id: string;
  promptId: string | null;
  nodeId: string | null;
  slotIndex: number | null;
  slotMid: boolean;
  kind: string;
  source: string;
  absPath: string;
  relDir: string | null;
  filename: string;
  ext: string | null;
  bytes: number;
  sha256: string | null;
  state: string | null;
  origin: string | null;
  createdAt: string;
  mtimeAt: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  thumbPath: string | null;
  thumbState: number;
  deletedAt: string;
}

export interface MediaFull extends MediaListItem {
  raw: unknown;
}

export interface ListMediaOptions {
  limit?: number;
  offset?: number;
  kind?: string;
  source?: string;
  promptId?: string;
  q?: string;
}

export interface ListMediaResult {
  items: MediaListItem[];
  total: number;
}

export interface SearchMediaOptions {
  /** 检索词。空串 / 纯空白回退到 listMedia（与升级前的行为一致）。 */
  q?: string;
  kind?: string;
  source?: string;
  promptId?: string;
  limit?: number;
  offset?: number;
}

function toIso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text === '') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function numOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/** 分页入参统一消毒：与 listMedia 保持同一套默认值，回退与直接调用行为一致。 */
function normalizePage(options: { limit?: number; offset?: number }): { limit: number; offset: number } {
  const limit = Number.isFinite(options.limit) && (options.limit as number) >= 0 ? Math.floor(options.limit as number) : 100;
  const offset = Number.isFinite(options.offset) && (options.offset as number) > 0 ? Math.floor(options.offset as number) : 0;
  return { limit, offset };
}

function rowToItem(row: Record<string, unknown>): MediaListItem {
  return {
    id: String(row.id ?? ''),
    promptId: (row.prompt_id as string | null) ?? null,
    nodeId: (row.node_id as string | null) ?? null,
    slotIndex: numOrNull(row.slot_index),
    slotMid: Number(row.slot_mid ?? 0) === 1,
    kind: String(row.kind ?? ''),
    source: String(row.source ?? ''),
    absPath: String(row.abs_path ?? ''),
    relDir: (row.rel_dir as string | null) ?? null,
    filename: String(row.filename ?? ''),
    ext: (row.ext as string | null) ?? null,
    bytes: Number(row.bytes ?? 0),
    sha256: (row.sha256 as string | null) ?? null,
    state: (row.state as string | null) ?? null,
    origin: (row.origin as string | null) ?? null,
    createdAt: toIso(row.created_ms as number),
    mtimeAt: toIso(row.mtime_ms as number),
    width: numOrNull(row.width),
    height: numOrNull(row.height),
    durationMs: numOrNull(row.duration_ms),
    thumbPath: (row.thumb_path as string | null) ?? null,
    thumbState: Number(row.thumb_state ?? 0),
    deletedAt: toIso(row.deleted_ms as number),
  };
}

export function listMedia(db: DatabaseSync, options: ListMediaOptions = {}): ListMediaResult {
  const { limit, offset } = normalizePage(options);

  const where: string[] = [];
  const params: Array<string | number> = [];
  const add = (clause: string, value: string | number): void => { where.push(clause); params.push(value); };

  if (options.kind) add('kind = ?', options.kind);
  if (options.source) add('source = ?', options.source);
  if (options.promptId) add('prompt_id = ?', options.promptId);
  if (options.q) {
    const needle = '%' + options.q.toLowerCase() + '%';
    where.push("(lower(id) LIKE ? OR lower(filename) LIKE ? OR lower(coalesce(prompt_id, '')) LIKE ? OR lower(coalesce(rel_dir, '')) LIKE ?)");
    params.push(needle, needle, needle, needle);
  }

  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM media' + whereSql).get(...params) as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT ' + LIST_COLUMNS + ' FROM media' + whereSql + ' ORDER BY created_ms DESC, id DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}

export function getMedia(db: DatabaseSync, id: string): MediaFull | null {
  const row = db.prepare(
    'SELECT ' + LIST_COLUMNS + ', raw FROM media WHERE id = ?',
  ).get(id) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  return { ...rowToItem(row), raw: parseJson(row.raw) };
}

export function countMedia(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM media').get() as Record<string, unknown>;
  return Number(row.c ?? 0);
}

/* ------------------------------------------------------------------ FTS5 全文搜索 */

/**
 * CJK（汉字 / 假名 / 谚文）逐字空格切分。
 *
 * unicode61 只按"字母段"切词，一段连续汉字是一个 token：haystack 里是 "雪山日出" 时
 * MATCH '"雪山"' 命中 0 行。切成 "雪 山 日 出" 后，查询侧同样切成短语 "雪 山"，
 * 短语匹配（相邻 token 连续）就等价于中文子串搜索。必须两侧同构，只切一边不会命中。
 */
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

export function cjkSplit(text: string): string {
  return text.replace(CJK_RE, ' $& ').replace(/\s+/g, ' ').trim();
}

/** 末尾是词字符（字母 / 数字 / CJK）才允许挂前缀星号；收尾是星号或引号时保持纯短语。 */
const WORD_TAIL_RE = /[0-9A-Za-z\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]$/;

/**
 * 把用户输入变成一个 FTS5 MATCH 可用的短语串；空白输入返回 ''（调用方据此回退）。
 *
 * 三条规则：
 *   1. 整体用双引号包成短语 —— 否则 FTS5 把 "-" / "*" / "OR" / "(" 当运算符，
 *      h3-turbo480 会直接报 "no such column: turbo480"；
 *   2. 内部双引号双写 —— 否则用户输入的引号会提前闭合短语；
 *   3. 末尾是词字符时给短语挂 "*"（前缀匹配）—— 真实库里 sdvr_src_124f.mp4 与
 *      sdvr3b-56f_00001_.mp4 并存，不加前缀时搜 "sdvr" 会漏掉 sdvr3b（token 边界不同）。
 *      非词字符收尾不挂星，`*` / `()` 这类输入依旧走纯短语，语法错误面为零。
 * SQL 元字符（' / ; / -- / % / _）在 FTS5 的字符串里没有任何特殊含义，无需额外处理。
 */
export function ftsMatchQuery(raw: string | null | undefined): string {
  const text = cjkSplit(typeof raw === 'string' ? raw : '');
  if (text === '') return '';
  const phrase = '"' + text.replace(/"/g, '""') + '"';
  return WORD_TAIL_RE.test(text) ? phrase + '*' : phrase;
}

export interface MediaHaystackRow {
  filename: string;
  relDir: string | null;
  promptId: string | null;
  kind: string;
  width: number | null;
  height: number | null;
}

/** media 行 → 索引文本。只放可搜的可读字段；不含 id / 路径（UUID 会在索引里制造噪音）。 */
export function mediaHaystack(row: MediaHaystackRow): string {
  const parts: string[] = [];
  if (row.filename !== '') parts.push(row.filename);
  if (row.relDir !== null && row.relDir !== '') parts.push(row.relDir);
  if (row.promptId !== null && row.promptId !== '') parts.push(row.promptId);
  if (row.kind !== '') parts.push(row.kind);
  if (row.width !== null) parts.push(String(row.width));
  if (row.height !== null) parts.push(String(row.height));
  return cjkSplit(parts.join(' '));
}

/** fts 行里 media 侧的可索引列。 */
const FTS_SOURCE_COLUMNS = 'id, filename, rel_dir, prompt_id, kind, width, height';

/** media 行 → fts 行（先删后插，同一个 id 永远只有一行）。 */
function indexMediaRow(
  del: ReturnType<DatabaseSync['prepare']>,
  ins: ReturnType<DatabaseSync['prepare']>,
  row: Record<string, unknown>,
): void {
  const id = String(row.id ?? '');
  del.run(id);
  ins.run(id, mediaHaystack({
    filename: String(row.filename ?? ''),
    relDir: (row.rel_dir as string | null) ?? null,
    promptId: (row.prompt_id as string | null) ?? null,
    kind: String(row.kind ?? ''),
    width: numOrNull(row.width),
    height: numOrNull(row.height),
  }));
}

/**
 * 全量重建 media_fts，返回写入行数。
 *
 * 幂等：先清空再按 media 全量生成，重复调用不会重复插入，也不会留下已改名 / 已改谓词行的旧索引。
 * 迁移与增量同步都调它——只有这一个入口，索引与 media 不会各走一套逻辑而漂移。
 */
export function rebuildMediaFts(db: DatabaseSync): number {
  const rows = db.prepare('SELECT ' + FTS_SOURCE_COLUMNS + ' FROM media').all() as Record<string, unknown>[];
  db.prepare('DELETE FROM media_fts').run();
  const insert = db.prepare('INSERT INTO media_fts (id, haystack) VALUES (?, ?)');
  const remove = db.prepare('DELETE FROM media_fts WHERE id = ?');
  for (const row of rows) indexMediaRow(remove, insert, row);
  return rows.length;
}

/**
 * 图库搜索。空白 q 回退到 listMedia（与升级前同一条 SQL 路径，不引入行为差异）。
 *
 * 走子查询而不是 JOIN：media_fts 自己也有 id 列，裸列名会撞成 ambiguous column。
 * 排序与 listMedia 一致（created_ms DESC, id DESC），分页才稳定。
 */
export function searchMedia(db: DatabaseSync, options: SearchMediaOptions = {}): ListMediaResult {
  const match = ftsMatchQuery(options.q);
  if (match === '') {
    return listMedia(db, {
      limit: options.limit,
      offset: options.offset,
      kind: options.kind,
      source: options.source,
      promptId: options.promptId,
    });
  }

  const { limit, offset } = normalizePage(options);
  const where: string[] = ['media.id IN (SELECT id FROM media_fts WHERE media_fts MATCH ?)'];
  const params: Array<string | number> = [match];
  if (options.kind) { where.push('media.kind = ?'); params.push(options.kind); }
  if (options.source) { where.push('media.source = ?'); params.push(options.source); }
  if (options.promptId) { where.push('media.prompt_id = ?'); params.push(options.promptId); }
  const whereSql = ' WHERE ' + where.join(' AND ');

  const totalRow = db.prepare('SELECT COUNT(*) AS c FROM media' + whereSql).get(...params) as Record<string, unknown>;
  const rows = db.prepare(
    'SELECT ' + LIST_COLUMNS_QUALIFIED + ' FROM media' + whereSql
    + ' ORDER BY media.created_ms DESC, media.id DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset) as Record<string, unknown>[];

  return { items: rows.map(rowToItem), total: Number(totalRow.c ?? 0) };
}
