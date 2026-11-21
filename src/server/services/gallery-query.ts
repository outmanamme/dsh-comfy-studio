/**
 * 图库 DB 查询服务（M5-D2）。
 *
 * 目标：把 dao/media 的查询封装成「与 legacy queryGallery 逐字段同形」的结果，让
 * GET /gallery 可以开关式切换（legacy 扫盘 vs DB 查询），切换时前端一个字都不用改。
 *
 * ── legacy 返回结构（逐字段抄自源码，作为本服务的契约） ───────────────────────
 *
 * gallery.js:636-707  queryGallery(items, options) 返回：
 *   items   当前页的条目数组（下面单列）
 *   total   matched.length —— 过滤后的总数（不是当前页条数）
 *   page    夹在 1..pages 的页码（options.page 非法时回 1）
 *   pages   max(1, ceil(total / max(1, limit)))
 *   limit   夹在 0..200 的页大小（缺省 60；显式 0 = 只要计数不要条目）
 *   facets  galleryFacets(searched, {kind, source, range, link})：
 *             kindCount   {all, image, video}
 *             sourceCount {all, recipe, canvas, nometa}
 *             rangeCount  {all, today, 7d, 30d, older}
 *             linkCount   {all, linked, unlinked}
 *
 * gallery.js:101-113 / 162-176  scanGallery 的条目形状（图库的既有契约）：
 *   taskId  string   文件名 stem（uuid / 16-64 hex / <promptId>__s<node>-<idx>[.mid]），
 *                    不合这两种形状时保留整个文件名（含扩展名）
 *   kind    'image' | 'video'
 *   file    产物绝对路径
 *   url     '/api/comfy-studio/output?id=' + encodeURIComponent(taskId)；
 *           handleGallery 返回前会用 outputUrl(file)（index.js:2360-2365）覆盖它，
 *           所以对外真正下发的是「basename 的 stem 若合 /^[A-Za-z0-9_-]{1,64}$/ 就用
 *           stem，否则用整个文件名」。本服务按后者产出，与线上响应一致。
 *   mtime   new Date(stat.mtimeMs).toISOString()
 *   meta    侧车对象或 null（readMeta：缺失/损坏/非对象一律 null）
 *   size    stat.size（字节）
 *   画布条目另带 source:'canvas' 与 label:'画布'（DB 里的 source='canvas' 是侧车来源，
 *   不是 ComfyUI 画布目录扫出来的那批，所以本服务不下发这两个字段，保持与普通条目同键）
 *
 * gallery.js:516-553  attachLinks 追加的归因字段（路由传了 runsDir 才有）：
 *   link   'linked' | 'unlinked:canvas' | 'unlinked:run-pruned' | 'unlinked:no-meta' | 'unlinked:corrupt'
 *   promptId / nodeId / slot / mid  —— 按归因分支决定补几个（见 deriveGalleryLink）
 *
 * index.js:2168-2183  handleGallery 在 queryGallery 之外还发：
 *   totalAll  本次扫描到的全部产物数（与过滤无关）—— 本服务用 media 行数
 *   links     linkCounts(全量) = {total, linked, unlinked, reasons}
 *   source / range / sort / link   回显本次生效的过滤值
 *
 * ── 能力边界（写清楚，不假装） ───────────────────────────────────────────────
 *
 * 精确支持：q（FTS5；缺 media_fts 虚表时退 LIKE）、kind、promptId、limit、page/offset、
 *          sort='new'，以及 total / pages / facets / links / totalAll。
 * 上报不支持（不支持就不静默过滤，避免「总数对得上、条目却是全量」的假象）：
 *   source≠all    legacy 的 recipe/canvas/nometa 由侧车 meta.recipe 与「是否画布扫描」决定，
 *                 DB 的 source 列是来源痕迹（studio/legacy/canvas），两者不是同一个维度；
 *   range≠all     DAO 没有时间桶谓词，翻页后再过滤会让 total 与 items 互相矛盾；
 *   link≠all      归因是逐行算出来的（见 deriveGalleryLink），DAO 没有对应列；
 *   sort≠new      DAO 固定 ORDER BY created_ms DESC（legacy 默认按 mtime 倒序）。
 * 调用方拿到 supported=false 时应回退 legacy 实现，别把这份结果直接下发。
 *
 * 纯读：只碰 DB，不 stat、不 readdir、不读侧车文件。所以「DB 有行、磁盘已删」的条目
 * 会照旧返回 —— 与 legacy 只在扫描那一刻 stat 的语义一致（不重扫就不会发现缺失）。
 */
import { basename, extname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import type { DbHandle } from '../db/open.ts';
import {
  countMedia,
  ftsMatchQuery,
  listMedia,
  searchMedia,
  type MediaListItem,
} from '../db/dao/media.ts';

/* ------------------------------------------------------------ legacy 常量（对齐项） */

/** gallery.js:393-398 */
const GALLERY_MAX_LIMIT = 200;
const GALLERY_DEFAULT_LIMIT = 60;
const GALLERY_KINDS = ['all', 'image', 'video'];
const GALLERY_SOURCES = ['all', 'recipe', 'canvas', 'nometa'];
const GALLERY_RANGES = ['all', 'today', '7d', '30d'];
const GALLERY_SORTS = ['new', 'old', 'sizeDesc', 'sizeAsc'];
/** gallery.js:29 */
const GALLERY_LINKS = ['all', 'linked', 'unlinked'];

/** index.js:2363 —— /output 的 id 白名单：stem 不合规就把整个文件名当 id。 */
const URL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** gallery.js:27 产物线命名 v2。 */
const OUTPUT_ID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})__s([A-Za-z0-9_]+)-(\d+)(\.mid)?$/i;
/** gallery.js:22 老命名（纯 uuid / 16-64 位十六进制）本身就当 promptId 用。 */
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})$/i;

/**
 * 一次投影最多取多少行来算 facets / links。
 *
 * legacy 自己也封顶（index.js:2020 GALLERY_SCAN_CAP=2000 一次扫盘）；这里给到 20k，
 * 真实库 284 行远小于它。超了就标记 facets/links 为 partial，绝不静默给一半的数字。
 */
const PROJECTION_ROW_CAP = 20000;

/* ------------------------------------------------------------------------ 类型 */

export type GalleryLinkState =
  | 'linked'
  | 'unlinked:canvas'
  | 'unlinked:run-pruned'
  | 'unlinked:no-meta'
  | 'unlinked:corrupt';

/** gallery.js:101-113 的条目形状 + attachLinks 的归因字段。 */
export interface GalleryItem {
  taskId: string;
  kind: string;
  file: string;
  url: string;
  mtime: string;
  meta: unknown;
  size: number;
  link?: GalleryLinkState;
  promptId?: string;
  nodeId?: string;
  slot?: number;
  mid?: boolean;
}

export type DerivedLink = { link: GalleryLinkState } & Partial<Pick<GalleryItem, 'promptId' | 'nodeId' | 'slot' | 'mid'>>;

/** 归因用的最小行信息：items 映射与 links 聚合必须走同一条判定，否则徽标数字和列表打架。 */
interface LinkRow {
  id: string;
  source?: string | null;
  promptId?: string | null;
  nodeId?: string | null;
  slotIndex?: number | null;
  slotMid?: boolean;
  meta?: unknown;
}

/**
 * 行级归因 = deriveGalleryLink + 一条 DB 兜底。
 *
 * 兜底只在「侧车与文件名都认不出」时生效，用的是 media.prompt_id（迁移/同步已经解析
 * 出来的那列）。真实数据里这批是任务子目录产物（id 带目录前缀，legacy 的扫描根本
 * 看不到它们），所以不与 legacy 的分支冲突。
 */
export function resolveGalleryLink(row: LinkRow, alive: ReadonlySet<string>): DerivedLink {
  const derived = deriveGalleryLink({ id: row.id, source: row.source, meta: row.meta }, alive);
  const promptId = typeof row.promptId === 'string' && row.promptId !== '' ? row.promptId : null;
  if (derived.link !== 'unlinked:no-meta' || promptId === null) return derived;
  const resolved: DerivedLink = {
    link: alive.has(promptId) ? 'linked' : 'unlinked:run-pruned',
    promptId,
  };
  if (typeof row.nodeId === 'string' && row.nodeId !== '') resolved.nodeId = row.nodeId;
  resolved.slot = typeof row.slotIndex === 'number' ? row.slotIndex : -1;
  resolved.mid = row.slotMid === true;
  return resolved;
}

export interface GalleryFacets {
  kindCount: Record<string, number>;
  sourceCount: Record<string, number>;
  rangeCount: Record<string, number>;
  linkCount: Record<string, number>;
}

/** gallery.js:556-570 linkCounts 的形状。 */
export interface GalleryLinks {
  total: number;
  linked: number;
  unlinked: number;
  reasons: Record<string, number>;
}

/**
 * 与 parseGalleryParams（index.js:2087-2115）逐项对齐：
 *   needle / q      同一个东西（legacy 的字段名叫 needle，q 是 DB 侧习惯叫法）
 *   page / offset   legacy 只有 page；给 offset 时按 DB 习惯直取，page 由它反推
 *   kind / source / range / sort / link / promptId  原样收，不支持的维度见文件头
 *   includeCanvas   DB 路径不支持：media 表里没有 ComfyUI 画布目录的产物（迁移不扫那里），
 *                   ?canvas=1 的请求请回退 legacy
 *   fresh           服务不缓存，无意义，忽略
 */
export interface GalleryQueryOptions {
  /** 检索词。legacy 叫 needle（index.js:2108），两个名字都收。 */
  q?: string;
  needle?: string;
  kind?: string;
  source?: string;
  range?: string;
  link?: string;
  sort?: string;
  promptId?: string;
  /** 页大小：缺省 60，上限 200，显式 0 = 只要计数。 */
  limit?: number | string | null;
  /** legacy 的页码（1 起）。 */
  page?: number | string | null;
  /** DB 风格的偏移；给了就以它为准，page 由 offset 反推。 */
  offset?: number | null;
  /** 「今天」的基准时刻（测试注入；缺省 Date.now()）。 */
  now?: number;
  /** 是否挂归因字段。路由传了 runsDir 时 legacy 才有 link，缺省 true（对齐线上）。 */
  withLinks?: boolean;
  /** 生成媒体地址；缺省按 outputUrl 规则拼不带签名的 /output?id=。 */
  signUrl?: (id: string) => string;
}

export interface GalleryQueryResult {
  items: GalleryItem[];
  total: number;
  page: number;
  pages: number;
  limit: number;
  /** 与过滤无关的全量行数（legacy 的 totalAll = scanned.length）。 */
  totalAll: number;
  facets: GalleryFacets;
  links: GalleryLinks;
  source: string;
  range: string;
  sort: string;
  link: string;
  /** false = 有维度没实现，调用方应回退 legacy。 */
  supported: boolean;
  /** 形如 'link:unlinked' / 'facets:truncated'。 */
  unsupportedFilters: string[];
  /** 'fts' = 库上有 media_fts 可用；'like' = 缺这张虚表，q 会退到 listMedia 的 LIKE 子串匹配。 */
  searchMode: 'fts' | 'like';
  elapsedMs: number;
}

/* ------------------------------------------------------- legacy 小工具（逐字镜像） */

/** gallery.js:401-405 本地 0 点（「今天」按本机时区，不用 UTC）。 */
function startOfTodayMs(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** gallery.js:408-414 */
function rangeBucketOf(at: number, t0: number): string {
  if (!Number.isFinite(at) || at <= 0) return 'older';
  if (at >= t0) return 'today';
  if (at >= t0 - 6 * 86400000) return '7d';
  if (at >= t0 - 29 * 86400000) return '30d';
  return 'older';
}

/** gallery.js:417-422 —— 7d 含今天，30d 含今天与 7d。 */
function inRange(bucket: string, range: string): boolean {
  if (range === 'all') return true;
  if (range === 'today') return bucket === 'today';
  if (range === '7d') return bucket === 'today' || bucket === '7d';
  return bucket !== 'older';
}

/** gallery.js:483-488 */
function parseOutputId(id: string): { promptId: string; nodeId: string; index: number; mid: boolean } | undefined {
  const match = OUTPUT_ID_RE.exec(String(id ?? ''));
  if (match === null) return undefined;
  return { promptId: match[1], nodeId: match[2], index: Number(match[3]), mid: match[4] !== undefined };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** index.js:2360-2365 outputUrl 的 DB 版：id 先按 stem 白名单判定，再退回整个文件名。 */
export function mediaUrlFor(
  row: { filename?: string | null; absPath?: string | null },
  signUrl?: (id: string) => string,
): string {
  const name = basename(String(row.filename ?? '') || String(row.absPath ?? ''));
  const stem = name.slice(0, name.length - extname(name).length);
  const id = URL_ID_RE.test(stem) ? stem : name;
  const encode = (value: string): string => encodeURIComponent(value);
  return signUrl === undefined
    ? '/api/comfy-studio/output?id=' + encode(id)
    : signUrl(id);
}

/* ---------------------------------------------------------------- 归因（link） */

export interface LinkCandidate {
  id: string;
  /** 仅用于日志/调试；归因判定刻意不看它（见 deriveGalleryLink 的说明）。 */
  source?: string | null;
  /** 侧车对象（可以只是 v / promptId / taskId 三个键的投影）。 */
  meta?: unknown;
}

/**
 * gallery.js:516-553 attachLinks 的 DB 版：同样的分支、同样的键、同样的顺序。
 *
 * 唯一的信息来源是「id 形状 + 侧车」，与 legacy 完全一致；runs 存活集合由调用方给
 * （DB 里就是 runs 表的主键）。分支顺序不能动：
 *   1. v2 命名 + 侧车对不上 → unlinked:corrupt（补 promptId/nodeId/slot/mid）
 *   2. v2 命名 + run 在/不在 → linked / unlinked:run-pruned（补上四个字段）
 *   3. 老命名（纯 uuid）    → 只补 promptId 与 slot:-1（不补 nodeId/mid，与 legacy 同）
 *   4. 认不出来            → unlinked:no-meta（不补任何字段）
 *
 * 为什么没有 unlinked:canvas 这一支：legacy 只在扫 ComfyUI 自己的 output 目录时才给条目
 * 打 source:'canvas'（gallery.js:128-181 + index.js:2123 的 canvasDir opt-in），而迁移
 * 从不扫那个目录（migrate.ts:364-373 只扫 outputs/{images,videos,子目录}），所以 media
 * 表里不存在真正的画布产物 —— 这个态在 DB 路径上不可达。
 * 实测反证：真实库有 4 条侧车的 source 字段写着 'canvas'，legacy 对同样这 4 个文件仍按
 * 文件名判成 linked；早期版本照 source 列判成 unlinked:canvas，links.linked 就比 legacy
 * 少 4 条。侧车里的来源痕迹不是归属凭据。
 */
export function deriveGalleryLink(
  candidate: LinkCandidate,
  alive: ReadonlySet<string>,
): DerivedLink {
  const meta = asRecord(candidate.meta);
  const parsed = parseOutputId(String(candidate.id ?? ''));
  if (parsed !== undefined) {
    if (meta !== null && meta.v === 2 && typeof meta.promptId === 'string' && meta.promptId !== parsed.promptId) {
      return { link: 'unlinked:corrupt', promptId: parsed.promptId, nodeId: parsed.nodeId, slot: parsed.index, mid: parsed.mid };
    }
    const base = { promptId: parsed.promptId, nodeId: parsed.nodeId, slot: parsed.index, mid: parsed.mid };
    return alive.has(parsed.promptId)
      ? { ...base, link: 'linked' }
      : { ...base, link: 'unlinked:run-pruned' };
  }
  const id = String(candidate.id ?? '');
  const legacyId = meta !== null && typeof meta.promptId === 'string' && meta.promptId !== ''
    ? meta.promptId
    : (ID_LIKE.test(id) ? id : (meta !== null && ID_LIKE.test(String(meta.taskId ?? '')) ? String(meta.taskId) : ''));
  if (legacyId !== '' && alive.has(legacyId)) return { link: 'linked', promptId: legacyId, slot: -1 };
  if (legacyId !== '') return { link: 'unlinked:run-pruned', promptId: legacyId, slot: -1 };
  return { link: 'unlinked:no-meta' };
}

/* ------------------------------------------------------------------ DB 访问层 */

function asDatabase(db: DatabaseSync | DbHandle): DatabaseSync {
  const handle = db as DbHandle;
  return typeof handle?.db?.prepare === 'function' ? handle.db : db as DatabaseSync;
}

/** media_fts 是否存在：真实库还没跑过 M5-C 之后的迁移，这里必须能降级。 */
function hasMediaFts(db: DatabaseSync): boolean {
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'media_fts'",
  ).get();
  return row !== undefined;
}

/** 存活 promptId 集合（attachLinks 里 readdir(runsDir) 的 DB 等价物）。 */
function loadAliveRuns(db: DatabaseSync): Set<string> {
  const rows = db.prepare('SELECT prompt_id AS id FROM runs').all() as Array<Record<string, unknown>>;
  const alive = new Set<string>();
  for (const row of rows) {
    const id = String(row.id ?? '');
    if (id !== '') alive.add(id);
  }
  return alive;
}

interface ProjectionRow {
  id: string;
  kind: string;
  source: string;
  createdMs: number;
  promptId: string | null;
  meta: { v?: unknown; promptId?: unknown; taskId?: unknown; recipe?: unknown } | null;
}

const PROJECTION_COLUMNS = [
  'id AS id',
  'kind AS kind',
  'source AS source',
  'created_ms AS created_ms',
  'prompt_id AS prompt_id',
  /** json_valid() 先挡一道：侧车被写坏时 json_extract 会抛 malformed JSON。 */
  "CASE WHEN raw IS NULL THEN NULL WHEN json_valid(raw) THEN json_extract(raw, '$.v') END AS meta_v",
  "CASE WHEN raw IS NULL THEN NULL WHEN json_valid(raw) THEN json_extract(raw, '$.promptId') END AS meta_prompt_id",
  "CASE WHEN raw IS NULL THEN NULL WHEN json_valid(raw) THEN json_extract(raw, '$.taskId') END AS meta_task_id",
  "CASE WHEN raw IS NULL THEN NULL WHEN json_valid(raw) THEN json_extract(raw, '$.recipe') END AS meta_recipe",
].join(', ');

/**
 * 收窄谓词：与 DAO 用的那条路径一一对应。
 *
 * fts 模式抄 searchMedia 的子查询（不用 JOIN：media_fts 也有 id 列）；
 * like 模式抄 listMedia 的四列 LIKE —— 两者都与 items 的来源同源，total 才对得上。
 */
function narrowClause(mode: 'fts' | 'like', q: string): { sql: string; params: Array<string> } {
  if (q === '') return { sql: '', params: [] };
  if (mode === 'fts') {
    return { sql: 'media.id IN (SELECT id FROM media_fts WHERE media_fts MATCH ?)', params: [ftsMatchQuery(q)] };
  }
  const needle = '%' + q.toLowerCase() + '%';
  return {
    sql: "(lower(media.id) LIKE ? OR lower(media.filename) LIKE ? OR lower(coalesce(media.prompt_id, '')) LIKE ?"
      + " OR lower(coalesce(media.rel_dir, '')) LIKE ?)",
    params: [needle, needle, needle, needle],
  };
}

function projectRows(
  db: DatabaseSync,
  options: { mode: 'fts' | 'like'; q: string; promptId: string; cap: number },
): { rows: ProjectionRow[]; truncated: boolean } {
  const where: string[] = [];
  const params: Array<string | number> = [];
  const narrow = narrowClause(options.mode, options.q);
  if (narrow.sql !== '') {
    where.push(narrow.sql);
    params.push(...narrow.params);
  }
  if (options.promptId !== '') {
    where.push('media.prompt_id = ?');
    params.push(options.promptId);
  }
  const whereSql = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
  const rows = db.prepare(
    'SELECT ' + PROJECTION_COLUMNS + ' FROM media' + whereSql
    + ' ORDER BY media.created_ms DESC, media.id DESC LIMIT ?',
  ).all(...params, options.cap + 1) as Array<Record<string, unknown>>;

  const truncated = rows.length > options.cap;
  const kept = truncated ? rows.slice(0, options.cap) : rows;
  return {
    truncated,
    rows: kept.map((row) => ({
      id: String(row.id ?? ''),
      kind: String(row.kind ?? ''),
      source: String(row.source ?? ''),
      createdMs: Number(row.created_ms ?? 0),
      promptId: row.prompt_id === null || row.prompt_id === undefined ? null : String(row.prompt_id),
      meta: {
        v: row.meta_v,
        promptId: row.meta_prompt_id,
        taskId: row.meta_task_id,
        recipe: row.meta_recipe,
      },
    })),
  };
}

/** 当前页的侧车 JSON（items 要带 meta 全文，LIST_COLUMNS 白名单里没有 raw）。 */
function loadRawByIds(db: DatabaseSync, ids: string[]): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (ids.length === 0) return out;
  const marks = ids.map(() => '?').join(', ');
  const rows = db.prepare('SELECT id, raw FROM media WHERE id IN (' + marks + ')').all(...ids) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const raw = row.raw;
    if (typeof raw !== 'string' || raw === '') { out.set(String(row.id), null); continue; }
    let parsed: unknown = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    // gallery.js:59-73 readMeta：只认对象（数组与标量都当"没有侧车"）
    out.set(String(row.id), asRecord(parsed));
  }
  return out;
}

/* ------------------------------------------------------------ facets / links */

interface BucketedRow { kind: string; source: string; range: string; link: string }

/** gallery.js:586-623 galleryFacets 的等价实现（同一套交叉计数：桶 → 按当前条件求和）。 */
function buildFacets(
  rows: BucketedRow[],
  active: { kind: string; source: string; range: string; link: string },
): GalleryFacets {
  const { kind, source, range, link } = active;
  const buckets = new Map<string, number>();
  for (const row of rows) {
    const key = row.kind + '|' + row.source + '|' + row.range + '|' + row.link;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const sum = (pred: (kind: string, source: string, range: string, link: string) => boolean): number => {
    let total = 0;
    for (const [key, count] of buckets) {
      const parts = key.split('|');
      if (pred(parts[0], parts[1], parts[2], parts[3])) total += count;
    }
    return total;
  };
  const sameSource = (value: string): boolean => source === 'all' || value === source;
  const sameKind = (value: string): boolean => kind === 'all' || value === kind;
  const sameLink = (value: string): boolean => link === 'all' || value === link;

  const kindCount: Record<string, number> = {
    all: sum((_k, s, r, l) => sameSource(s) && inRange(r, range) && sameLink(l)),
  };
  for (const which of ['image', 'video']) {
    kindCount[which] = sum((k, s, r, l) => k === which && sameSource(s) && inRange(r, range) && sameLink(l));
  }
  const sourceCount: Record<string, number> = {
    all: sum((k, _s, r, l) => sameKind(k) && inRange(r, range) && sameLink(l)),
  };
  for (const which of GALLERY_SOURCES) {
    if (which === 'all') continue;
    sourceCount[which] = sum((k, s, r, l) => s === which && sameKind(k) && inRange(r, range) && sameLink(l));
  }
  const rangeCount: Record<string, number> = {};
  for (const which of GALLERY_RANGES) {
    // 注意参数顺序：inRange(桶, 生效的过滤值)。写成 inRange(which, range) 会让 range='all' 时恒真。
    rangeCount[which] = sum((k, s, r, l) => sameKind(k) && sameSource(s) && inRange(r, which) && sameLink(l));
  }
  const linkCount: Record<string, number> = {};
  for (const which of GALLERY_LINKS) {
    linkCount[which] = sum((k, s, r, l) => sameKind(k) && sameSource(s) && inRange(r, range) && (which === 'all' || l === which));
  }
  return { kindCount, sourceCount, rangeCount, linkCount };
}

/** gallery.js:556-570 linkCounts 的等价实现。 */
function buildLinks(links: string[]): GalleryLinks {
  const reasons: Record<string, number> = {};
  let linked = 0;
  for (const link of links) {
    if (link === 'linked') { linked += 1; continue; }
    const reason = link.startsWith('unlinked:') ? link.slice('unlinked:'.length) : link;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return { total: links.length, linked, unlinked: links.length - linked, reasons };
}

/** gallery.js:463-468 gallerySourceOf 的 DB 版：画布 → 侧车有 recipe → 其余都算 nometa。 */
function sourceBucketOf(row: ProjectionRow): string {
  if (row.source === 'canvas') return 'canvas';
  const recipe = row.meta?.recipe;
  return typeof recipe === 'string' && recipe !== '' ? 'recipe' : 'nometa';
}

function bucketOf(row: ProjectionRow, t0: number, alive: ReadonlySet<string>): BucketedRow {
  const derived = resolveGalleryLink(row, alive);
  return {
    kind: row.kind === 'video' ? 'video' : 'image',
    source: sourceBucketOf(row),
    range: rangeBucketOf(row.createdMs, t0),
    link: derived.link === 'linked' ? 'linked' : 'unlinked',
  };
}

/* -------------------------------------------------------------------- 入参消毒 */

function clampLimit(raw: number | string | null | undefined): number {
  // 与 gallery.js:648-653 同口径：没给 → 60；显式 0 → 0；负数/非法 → 60。
  const provided = raw !== undefined && raw !== null && raw !== '';
  const value = provided ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value >= 0
    ? Math.min(GALLERY_MAX_LIMIT, Math.trunc(value))
    : GALLERY_DEFAULT_LIMIT;
}

function pickEnum(raw: string | undefined, allowed: string[], fallback: string): string {
  return typeof raw === 'string' && allowed.includes(raw) ? raw : fallback;
}

/* ------------------------------------------------------------------------ 主入口 */

/**
 * DB 版图库查询。返回结构与 legacy queryGallery + handleGallery 拼出来的响应同形
 * （见文件头的字段清单），额外带四个自描述字段：supported / unsupportedFilters /
 * searchMode / elapsedMs —— 路由若要与 legacy 响应逐字节一致，发送前删掉它们即可。
 */
export function queryGalleryFromDb(
  db: DatabaseSync | DbHandle,
  options: GalleryQueryOptions = {},
): GalleryQueryResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const handle = asDatabase(db);

  const now = Number.isFinite(options.now) ? options.now as number : Date.now();
  const t0 = startOfTodayMs(now);
  const kind = pickEnum(options.kind, GALLERY_KINDS, 'all');
  const source = pickEnum(options.source, GALLERY_SOURCES, 'all');
  const range = pickEnum(options.range, GALLERY_RANGES, 'all');
  const link = pickEnum(options.link, GALLERY_LINKS, 'all');
  const sort = pickEnum(options.sort, GALLERY_SORTS, 'new');
  const promptId = typeof options.promptId === 'string' ? options.promptId.trim() : '';
  const needle = String(options.needle ?? options.q ?? '').trim();
  const withLinks = options.withLinks !== false;
  const limit = clampLimit(options.limit);

  // 不支持的维度：上报，但不偷偷过滤（顺序即优先级，方便调用方逐条排错）。
  const unsupportedFilters: string[] = [];
  if (source !== 'all') unsupportedFilters.push('source:' + source);
  if (range !== 'all') unsupportedFilters.push('range:' + range);
  if (link !== 'all') unsupportedFilters.push('link:' + link);
  if (sort !== 'new') unsupportedFilters.push('sort:' + sort);

  // 报的是"索引在不在"，不是"这次用没用"：真实库现在就是缺 media_fts，运维一看就知道该重跑
  // node scripts/db-migrate.mjs（schema.sql 会建虚表、migrate 会重建索引）。
  const ftsAvailable = hasMediaFts(handle);
  const searchMode: 'fts' | 'like' = ftsAvailable ? 'fts' : 'like';

  // ---- 当前页 + total：items 一律来自 DAO，q 非空走 FTS（缺表退 LIKE）----
  const daoOptions = {
    limit,
    offset: 0,
    kind: kind === 'all' ? undefined : kind,
    promptId: promptId === '' ? undefined : promptId,
    q: needle === '' ? undefined : needle,
  };
  // 为什么两次 DAO 调用：page 的夹取（1..pages）依赖 total，而 total 只由 COUNT 给定；
  // limit=0 时第二次调用根本不会发生。COUNT 走的是同一份 WHERE，index 都在。
  const daoTotal = (): number => {
    const result = needle !== '' && searchMode === 'fts'
      ? searchMedia(handle, { ...daoOptions, limit: 0 })
      : listMedia(handle, { ...daoOptions, limit: 0 });
    return result.total;
  };

  const total = daoTotal();
  // gallery.js:691-697：limit=0 时只要计数，pages/page 一律回 1（不然 pages 会变成 total）。
  const pages = limit === 0 ? 1 : Math.max(1, Math.ceil(total / Math.max(1, limit)));

  const explicitOffset = Number.isFinite(options.offset) && (options.offset as number) >= 0
    ? Math.trunc(options.offset as number)
    : null;
  let page: number;
  let offset: number;
  if (explicitOffset !== null && limit > 0) {
    offset = explicitOffset;
    page = Math.floor(offset / limit) + 1;
  } else {
    const rawPage = Number(options.page);
    page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(Math.trunc(rawPage), pages) : 1;
    offset = (page - 1) * limit;
  }

  const paged = limit === 0
    ? { items: [] as MediaListItem[], total }
    : (needle !== '' && searchMode === 'fts'
      ? searchMedia(handle, { ...daoOptions, limit, offset })
      : listMedia(handle, { ...daoOptions, limit, offset }));

  const raws = loadRawByIds(handle, paged.items.map((row) => row.id));
  const alive = loadAliveRuns(handle);

  const items: GalleryItem[] = paged.items.map((row) => {
    const meta = raws.get(row.id) ?? null;
    const item: GalleryItem = {
      taskId: row.id,
      kind: row.kind,
      file: row.absPath,
      url: mediaUrlFor(row, options.signUrl),
      // 侧车行迁移时没存 mtime（mtime_ms=0），退到 created_ms：真实库里两者只差一次迁移。
      mtime: row.mtimeAt !== '' ? row.mtimeAt : row.createdAt,
      meta,
      size: row.bytes,
    };
    if (!withLinks) return item;
    return Object.assign(item, resolveGalleryLink({ ...row, meta }, alive));
  });

  // ---- facets / links / totalAll：一次投影足够（q + promptId 之外不再收窄）----
  const all = projectRows(handle, { mode: searchMode, q: '', promptId: '', cap: PROJECTION_ROW_CAP });
  const narrowed = needle === '' && promptId === ''
    ? all
    : projectRows(handle, { mode: searchMode, q: needle, promptId, cap: PROJECTION_ROW_CAP });
  if (all.truncated || narrowed.truncated) unsupportedFilters.push('facets:truncated');

  const buckets = narrowed.rows.map((row) => bucketOf(row, t0, alive));
  const facets = buildFacets(buckets, { kind, source, range, link });
  const links = buildLinks(all.rows.map((row) => resolveGalleryLink(row, alive).link));
  const totalAll = countMedia(handle);

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  return {
    items,
    total,
    page,
    pages,
    limit,
    totalAll,
    facets,
    links,
    source,
    range,
    sort,
    link,
    supported: unsupportedFilters.length === 0,
    unsupportedFilters,
    searchMode,
    elapsedMs: Math.round(elapsed),
  };
}
