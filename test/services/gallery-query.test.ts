/**
 * gallery-query 服务（M5-D2）测试。
 *
 * 判据不是"看起来对"，而是"与 legacy 逐字段一致"：
 * 同一批 20 个假产物同时喂给两套实现 ——
 *   legacy：scanGallery() 扫临时 outputs 目录（.meta 侧车 + runs 目录都齐）
 *   DB：    migrateFromJson() 把这批文件迁进临时 SQLite，再走 queryGalleryFromDb
 * 然后把两边的 items / total / pages / facets / links 直接 deepEqual。
 *
 * legacy 侧唯一做的加工是 url：handleGallery（index.js:2160-2167）在返回前会用
 * outputUrl(file) 覆盖 scanGallery 给的 url，这里用同一口径重算，才是在比对
 * "今天 /gallery 真正返回的条目"。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';
import {
  deriveGalleryLink,
  mediaUrlFor,
  queryGalleryFromDb,
} from '../../src/server/services/gallery-query.ts';
// legacy 纯函数直接复用：测试不进 tsc 的 program（tsconfig include 只有 src/server），
// 所以这里可以按 node 的解析规则引根目录的 .js，比对才有意义。
import { linkCounts, queryGallery, scanGallery } from '../../gallery.js';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

/* ------------------------------------------------------------------ 假产物夹具 */

const OUTPUT_ID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})__s([A-Za-z0-9_]+)-(\d+)(\.mid)?$/i;
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})$/i;

/** gallery.js:41-47 的 taskIdOf，逐字镜像（侧车键与 id 都靠它对齐）。 */
function taskIdOf(filename: string): string {
  const stem = filename.slice(0, filename.length - extname(filename).length);
  if (OUTPUT_ID_RE.test(stem)) return stem;
  return ID_LIKE.test(stem) ? stem : filename;
}

/** index.js:2360-2365 的 outputUrl，逐字镜像。 */
function outputUrl(file: string): string {
  const name = basename(String(file ?? ''));
  const stem = name.slice(0, name.length - extname(name).length);
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(stem) ? stem : name;
  return '/api/comfy-studio/output?id=' + encodeURIComponent(id);
}

const ALIVE = {
  a1: '11111111-1111-4111-8111-111111111111',
  a2: '22222222-2222-4222-8222-222222222222',
  a3: '33333333-3333-4333-8333-333333333333',
};
const DEAD = {
  d7: '77777777-7777-4777-8777-777777777777',
  d8: '88888888-8888-4888-8888-888888888888',
  d9: '99999999-9999-4999-8999-999999999999',
};
const A4 = '44444444-4444-4444-8444-444444444444';

interface Fixture {
  dir: 'images' | 'videos';
  name: string;
  /** mtime（整秒，避免 Windows 上小数毫秒在 round/truncate 之间抖动） */
  atMs: number;
  size: number;
  /** 侧车内容；undefined = 没有侧车（手工图 / 目录扫描行） */
  meta?: Record<string, unknown>;
}

const M = 1000;
const H = 3600 * M;
const D = 24 * H;

const FIXTURES: Fixture[] = [
  // —— 今天 ——
  { dir: 'images', name: ALIVE.a1 + '__s9-0.png', atMs: NOW - 60 * M, size: 1200,
    meta: { v: 2, promptId: ALIVE.a1, nodeId: '9', slot: { index: 0, mid: false }, kind: 'image' } },
  { dir: 'images', name: ALIVE.a1 + '__s9-1.png', atMs: NOW - 120 * M, size: 1201,
    meta: { v: 2, promptId: ALIVE.a1, nodeId: '9', slot: { index: 1, mid: false }, kind: 'image' } },
  { dir: 'images', name: ALIVE.a2 + '__s12-2.mid.png', atMs: NOW - 180 * M, size: 1202,
    meta: { v: 2, promptId: ALIVE.a2, nodeId: '12', slot: { index: 2, mid: true }, kind: 'image' } },
  { dir: 'images', name: DEAD.d9 + '__s9-0.png', atMs: NOW - 240 * M, size: 1203,
    meta: { v: 2, promptId: DEAD.d9, nodeId: '9', slot: { index: 0, mid: false }, kind: 'image' } },
  { dir: 'images', name: ALIVE.a3 + '.png', atMs: NOW - 300 * M, size: 1204 },
  { dir: 'images', name: DEAD.d8 + '.png', atMs: NOW - 360 * M, size: 1205 },
  { dir: 'images', name: 'handmade-sketch.png', atMs: NOW - 420 * M, size: 1206 },
  { dir: 'images', name: '雪山日出_00001.png', atMs: NOW - 480 * M, size: 1207 },
  // —— 7d ——
  { dir: 'images', name: 'h3-turbo480_00001.png', atMs: NOW - 3 * D, size: 1208 },
  { dir: 'images', name: 'h3-turbo480_00002.png', atMs: NOW - 3 * D - 60 * M, size: 1209 },
  { dir: 'images', name: A4 + '__s9-0.png', atMs: NOW - 4 * D, size: 1210,
    meta: { v: 2, promptId: ALIVE.a1, nodeId: '9', slot: { index: 0, mid: false }, kind: 'image' } },
  { dir: 'images', name: ALIVE.a2 + '__s9-0.png', atMs: NOW - 5 * D, size: 1211 },
  // —— 30d ——
  // 注意：视频的 node 号必须与 images 里的区分开 —— media.id 是主键，
  // 同名 stem 跨目录会让迁移按 id 去重（legacy 扫盘不去重），夹具就不对齐了。
  { dir: 'videos', name: ALIVE.a1 + '__s11-0.mp4', atMs: NOW - 10 * D, size: 1212,
    meta: { v: 2, promptId: ALIVE.a1, nodeId: '9', slot: { index: 0, mid: false }, kind: 'video' } },
  { dir: 'videos', name: DEAD.d7 + '__s13-3.webm', atMs: NOW - 11 * D, size: 1213,
    meta: { v: 2, promptId: DEAD.d7, nodeId: '9', slot: { index: 3, mid: false }, kind: 'video' } },
  { dir: 'videos', name: 'clip-a.webm', atMs: NOW - 12 * D, size: 1214 },
  { dir: 'images', name: ALIVE.a3 + '__s9-0.png', atMs: NOW - 13 * D, size: 1215,
    meta: { v: 2, promptId: ALIVE.a3, nodeId: '9', slot: { index: 0, mid: false }, kind: 'image', recipe: 'qwen-turbo' } },
  // —— older ——
  { dir: 'images', name: ALIVE.a3 + '__s9-1.png', atMs: NOW - 40 * D, size: 1216,
    meta: { v: 2, promptId: ALIVE.a3, nodeId: '9', slot: { index: 1, mid: false }, kind: 'image', recipe: '' } },
  { dir: 'videos', name: 'sdvr_src_124f.mp4', atMs: NOW - 41 * D, size: 1217 },
  { dir: 'images', name: ALIVE.a2 + '__s9-3.png', atMs: NOW - 42 * D, size: 1218,
    meta: { v: 2, promptId: ALIVE.a2, nodeId: '9', slot: { index: 3, mid: false }, kind: 'image', recipe: 'krea2' } },
  { dir: 'images', name: A4 + '__s9-1.png', atMs: NOW - 43 * D, size: 1219 },
];

interface Sandbox { root: string; outputs: string; metaDir: string; runsDir: string; dbFile: string }

/** 建一个与真实 state 目录同构的沙箱：outputs/{images,videos,.meta} + runs。 */
function makeSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'cfs-gq-'));
  const outputs = join(root, 'outputs');
  const metaDir = join(outputs, '.meta');
  const runsDir = join(root, 'runs');
  mkdirSync(join(outputs, 'images'), { recursive: true });
  mkdirSync(join(outputs, 'videos'), { recursive: true });
  mkdirSync(metaDir, { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  for (const fixture of FIXTURES) {
    const file = join(outputs, fixture.dir, fixture.name);
    writeFileSync(file, Buffer.alloc(fixture.size, 0x78));
    const seconds = fixture.atMs / 1000;
    utimesSync(file, seconds, seconds);
    if (fixture.meta !== undefined) {
      const taskId = taskIdOf(fixture.name);
      writeFileSync(join(metaDir, taskId + '.json'), JSON.stringify({
        v: 2, id: taskId, kind: fixture.dir === 'images' ? 'image' : 'video',
        file, ext: extname(fixture.name).toLowerCase(), bytes: fixture.size,
        createdAt: new Date(fixture.atMs).toISOString(), source: 'studio',
        state: 'ready', origin: 'tool',
        ...fixture.meta,
      }), 'utf8');
    }
  }
  for (const promptId of Object.values(ALIVE)) {
    writeFileSync(join(runsDir, promptId + '.json'), JSON.stringify({
      promptId, at: new Date(NOW - 2 * H).toISOString(), status: 'done', kind: 'image',
      recipe: 'qwen-turbo', workflow: { 1: { class_type: 'A' } }, nodes: [], outputs: {},
    }), 'utf8');
  }
  return { root, outputs, metaDir, runsDir, dbFile: join(root, 'studio.db') };
}

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** 断言失败也必须关句柄再删目录：Windows 上句柄没关，EPERM 会盖掉真错误。 */
function withSandbox<T>(fn: (box: Sandbox, handle: DbHandle) => T): T {
  const box = makeSandbox();
  const handle = openDb({ file: box.dbFile, schemaFile: SCHEMA });
  try {
    migrateFromJson({ stateDir: box.root, db: handle });
    return fn(box, handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
    cleanup(box.root);
  }
}

/** legacy 侧全量条目：cap 抬到 2000（index.js:2020 的 GALLERY_SCAN_CAP）。 */
function legacyItems(box: Sandbox) {
  return scanGallery({
    outputsDir: box.outputs,
    metaDir: box.metaDir,
    runsDir: box.runsDir,
    limit: 2000,
  }).items;
}

/** 与 handleGallery 同口径：非画布条目的 url 一律按 file 重算。 */
function asRouteServes(items: Array<Record<string, unknown>>) {
  return items.map((item) => (item.source === 'canvas' ? item : { ...item, url: outputUrl(String(item.file)) }));
}

/* ------------------------------------------------------------------------ 用例 */

test('默认查询：items / total / pages / limit / facets / links 与 legacy 逐字段一致', () => {
  withSandbox((box, handle) => {
    const legacy = queryGallery(legacyItems(box), { limit: 60, page: 1, now: NOW });
    const result = queryGalleryFromDb(handle.db, { limit: 60, now: NOW });

    assert.deepEqual(result.items, asRouteServes(legacy.items as Array<Record<string, unknown>>));
    assert.equal(result.total, legacy.total);
    assert.equal(result.total, FIXTURES.length, '20 条夹具应当全部入库并计入 total');
    assert.equal(result.page, legacy.page);
    assert.equal(result.pages, legacy.pages);
    assert.equal(result.limit, legacy.limit);
    assert.deepEqual(result.facets, legacy.facets);

    // 再来一页小的：page 里装不下全部时，total 必须仍是全量（把 total 写成 items.length
    // 的变异在这一条上必红 —— 一页装得下 20 条的默认查询抓不住它）。
    const legacyPage = queryGallery(legacyItems(box), { limit: 6, page: 2, now: NOW });
    const dbPage = queryGalleryFromDb(handle.db, { limit: 6, page: 2, now: NOW });
    assert.deepEqual(dbPage.items, asRouteServes(legacyPage.items as Array<Record<string, unknown>>));
    assert.equal(dbPage.total, FIXTURES.length);
    assert.equal(dbPage.total, legacyPage.total);
    assert.equal(dbPage.page, legacyPage.page);
    assert.equal(dbPage.pages, legacyPage.pages);
    assert.ok(dbPage.items.length < dbPage.total, '这一页必须装不下全量，否则这条断言是空转');
    assert.deepEqual(result.links, linkCounts(legacyItems(box)));
    assert.equal(result.totalAll, FIXTURES.length);
    assert.equal(result.supported, true);
    assert.deepEqual(result.unsupportedFilters, []);
  });
});

test('item 的字段集合与 legacy 完全一致（逐键断言，防止多出/少掉字段）', () => {
  withSandbox((box, handle) => {
    const legacy = queryGallery(legacyItems(box), { limit: 60, page: 1, now: NOW });
    const result = queryGalleryFromDb(handle.db, { limit: 60, now: NOW });
    const legacyKeys = Object.keys((legacy.items as Array<Record<string, unknown>>)[0]).sort();
    const dbKeys = Object.keys(result.items[0]).sort();
    assert.deepEqual(dbKeys, legacyKeys);
    // legacy 契约（gallery.js:101-113 + attachLinks）：这七个永远在，link 四个按归因补。
    for (const key of ['taskId', 'kind', 'file', 'url', 'mtime', 'meta', 'size']) {
      assert.ok(dbKeys.includes(key), '缺字段 ' + key);
    }
  });
});

test('kind 过滤与 legacy 同集，total 跟着变', () => {
  withSandbox((box, handle) => {
    const legacy = queryGallery(legacyItems(box), { kind: 'image', limit: 60, now: NOW });
    const result = queryGalleryFromDb(handle.db, { kind: 'image', now: NOW });
    assert.deepEqual(result.items, asRouteServes(legacy.items as Array<Record<string, unknown>>));
    assert.equal(result.total, legacy.total);

    const videos = queryGalleryFromDb(handle.db, { kind: 'video', now: NOW });
    assert.equal(videos.total, FIXTURES.filter((f) => f.dir === 'videos').length);
    assert.ok(videos.items.every((item) => item.kind === 'video'));
  });
});

test('q 搜索：连字符 / 中文 / 空串回退都走对路径', () => {
  withSandbox((box, handle) => {
    // 连字符：FTS5 会把它当运算符，未转义时直接报 no such column: turbo480
    const hyphen = queryGalleryFromDb(handle.db, { q: 'h3-turbo480', now: NOW });
    assert.equal(hyphen.searchMode, 'fts');
    // created_ms 倒序：00001 比 00002 新一分钟
    assert.deepEqual(hyphen.items.map((item) => item.taskId), ['h3-turbo480_00001.png', 'h3-turbo480_00002.png']);
    const hyphenLegacy = queryGallery(legacyItems(box), { query: 'h3-turbo480', limit: 60, now: NOW });
    assert.equal(hyphen.total, hyphenLegacy.total);

    // 中文：unicode61 不切 CJK，靠 ftsMatchQuery 两侧同构的切分才能子串命中
    const cjk = queryGalleryFromDb(handle.db, { q: '雪山', now: NOW });
    assert.equal(cjk.total, 1);
    assert.equal(cjk.items[0].taskId, '雪山日出_00001.png');
    assert.equal(queryGallery(legacyItems(box), { query: '雪山', limit: 60, now: NOW }).total, 1);

    // 空串 / 纯空白：回退 listMedia，等价于不带 q
    const blank = queryGalleryFromDb(handle.db, { q: '   ', now: NOW });
    const plain = queryGalleryFromDb(handle.db, { now: NOW });
    assert.equal(blank.total, plain.total);
    assert.deepEqual(blank.items.map((i) => i.taskId), plain.items.map((i) => i.taskId));
  });
});

test('q 命中 0 条时 total=0、pages=1、items 为空（不是拿全量冒充）', () => {
  withSandbox((_box, handle) => {
    const result = queryGalleryFromDb(handle.db, { q: '没有这个产物-zzz', now: NOW });
    assert.equal(result.total, 0);
    assert.equal(result.items.length, 0);
    assert.equal(result.pages, 1);
    assert.equal(result.page, 1);
  });
});

test('limit / offset / page 边界与 legacy 的分页口径一致', () => {
  withSandbox((box, handle) => {
    const all = legacyItems(box);
    const legacyAll = queryGallery(all, { limit: 2000, page: 1, now: NOW });

    // limit=0：只要计数不要条目（老接口 ?limit=0 的语义，host-smoke 有断言）
    const zero = queryGalleryFromDb(handle.db, { limit: 0, now: NOW });
    assert.deepEqual(zero.items, []);
    assert.equal(zero.total, FIXTURES.length);
    assert.equal(zero.pages, 1);
    assert.equal(zero.page, 1);
    assert.equal(zero.limit, 0);

    // 上限夹到 200（legacy GALLERY_MAX_LIMIT）
    const huge = queryGalleryFromDb(handle.db, { limit: 500, now: NOW });
    assert.equal(huge.limit, 200);
    assert.equal(huge.total, FIXTURES.length);

    // 负值/非法值回退默认 60（queryGallery 的 rawLimit >= 0 判定）
    assert.equal(queryGalleryFromDb(handle.db, { limit: -5, now: NOW }).limit, 60);
    assert.equal(queryGalleryFromDb(handle.db, { limit: 'abc', now: NOW }).limit, 60);

    // page 越界夹到 pages
    const over = queryGalleryFromDb(handle.db, { limit: 6, page: 99, now: NOW });
    assert.equal(over.page, over.pages);
    assert.equal(over.pages, Math.ceil(FIXTURES.length / 6));

    // 同数据分页拼起来 == 全量（顺序稳定，不重不漏）
    const paged: string[] = [];
    for (let page = 1; page <= over.pages; page += 1) {
      paged.push(...queryGalleryFromDb(handle.db, { limit: 6, page, now: NOW }).items.map((i) => i.taskId));
    }
    assert.deepEqual(paged, (legacyAll.items as Array<Record<string, unknown>>).map((i) => String(i.taskId)));

    // DB 风格 offset：与 legacy 全量切片对齐，page 由 offset 反推
    const offset = queryGalleryFromDb(handle.db, { limit: 3, offset: 6, now: NOW });
    assert.deepEqual(
      offset.items.map((i) => i.taskId),
      (legacyAll.items as Array<Record<string, unknown>>).slice(6, 9).map((i) => String(i.taskId)),
    );
    assert.equal(offset.page, 3);
  });
});

test('DB 没有 media_fts 时回退 LIKE（真实库当前就缺这张虚表）', () => {
  withSandbox((_box, handle) => {
    handle.db.exec('DROP TABLE media_fts');
    const result = queryGalleryFromDb(handle.db, { q: 'h3-turbo480', now: NOW });
    assert.equal(result.searchMode, 'like');
    assert.equal(result.total, 2);
    assert.deepEqual(result.items.map((i) => i.taskId).sort(), ['h3-turbo480_00001.png', 'h3-turbo480_00002.png'].sort());
  });
});

test('未支持的过滤维度如实上报，不静默忽略也不假装过滤', () => {
  withSandbox((_box, handle) => {
    for (const [key, value] of [['link', 'unlinked'], ['source', 'recipe'], ['range', '7d'], ['sort', 'sizeDesc']] as const) {
      const result = queryGalleryFromDb(handle.db, { [key]: value, now: NOW });
      assert.equal(result.supported, false, key + '=' + value + ' 应标 unsupported');
      assert.ok(
        result.unsupportedFilters.some((entry) => entry.startsWith(key + ':')),
        key + ' 应出现在 unsupportedFilters 里，实际 ' + JSON.stringify(result.unsupportedFilters),
      );
      // 上报了就别偷偷过滤：条目数仍是默认页，total 仍是全量
      assert.equal(result.total, FIXTURES.length);
    }
    // all / 默认值不产生任何上报
    const ok = queryGalleryFromDb(handle.db, { link: 'all', source: 'all', range: 'all', sort: 'new', now: NOW });
    assert.equal(ok.supported, true);
    assert.deepEqual(ok.unsupportedFilters, []);
  });
});

test('缺图（abs_path 不存在）的条目照旧返回：服务不读磁盘、不重扫', () => {
  withSandbox((box, handle) => {
    // 模拟"扫完就被删"：DB 行还在，磁盘上文件已经没了
    rmSync(join(box.outputs, 'images', 'handmade-sketch.png'), { force: true });
    const result = queryGalleryFromDb(handle.db, { limit: 2000, now: NOW });
    const item = result.items.find((entry) => entry.taskId === 'handmade-sketch.png');
    assert.ok(item, '缺图条目不能从列表里消失（legacy 只在扫描那一刻 stat）');
    assert.equal(item.link, 'unlinked:no-meta');
    assert.equal(item.size, 1206);
  });
});

test('服务自身不碰文件系统：源码里没有 node:fs / node:path 的磁盘 API', () => {
  const source = readFileSync(join(import.meta.dirname, '../../src/server/services/gallery-query.ts'), 'utf8');
  assert.ok(!/from 'node:fs'/.test(source), '服务层不许直接读盘');
  assert.ok(!/\bstatSync\b|\breaddirSync\b|\breadFileSync\b/.test(source), '服务层不许 stat / readdir / 读文件');
});

test('deriveGalleryLink 与 legacy attachLinks 的四种归因逐一吻合', () => {
  const alive = new Set([ALIVE.a1]);
  // 侧车写着 source:'canvas' 的行也照样按文件名判归因：legacy 的"画布产物"只来自扫
  // ComfyUI 的 output 目录（migrate 不扫那里），侧车里的来源痕迹不是归属凭据。
  // 真实库上这条就是 4 条差值的来源，见 gallery-query.ts 里 deriveGalleryLink 的注释。
  assert.deepEqual(
    deriveGalleryLink({ id: ALIVE.a1 + '__s9-0', source: 'canvas', meta: null }, alive),
    { link: 'linked', promptId: ALIVE.a1, nodeId: '9', slot: 0, mid: false },
  );
  // v2 命名 + run 还在
  assert.deepEqual(
    deriveGalleryLink({ id: ALIVE.a1 + '__s9-2.mid', source: 'studio', meta: null }, alive),
    { link: 'linked', promptId: ALIVE.a1, nodeId: '9', slot: 2, mid: true },
  );
  // v2 命名 + run 被剪枝
  assert.deepEqual(
    deriveGalleryLink({ id: DEAD.d9 + '__s9-0', source: 'studio', meta: null }, alive),
    { link: 'unlinked:run-pruned', promptId: DEAD.d9, nodeId: '9', slot: 0, mid: false },
  );
  // 侧车 v2 的 promptId 与文件名不一致 → corrupt（归属不可信）
  assert.deepEqual(
    deriveGalleryLink({ id: A4 + '__s9-0', source: 'studio', meta: { v: 2, promptId: ALIVE.a1 } }, alive),
    { link: 'unlinked:corrupt', promptId: A4, nodeId: '9', slot: 0, mid: false },
  );
  // 老命名（纯 uuid）本身就是 promptId
  assert.deepEqual(
    deriveGalleryLink({ id: ALIVE.a1, source: 'studio', meta: null }, alive),
    { link: 'linked', promptId: ALIVE.a1, slot: -1 },
  );
  // 认不出归属
  assert.deepEqual(
    deriveGalleryLink({ id: 'handmade-sketch.png', source: 'studio', meta: null }, alive),
    { link: 'unlinked:no-meta' },
  );
});

test('mediaUrlFor 跟着 outputUrl 的白名单规则（stem 不合规就退回文件名）', () => {
  assert.equal(
    mediaUrlFor({ filename: ALIVE.a1 + '__s9-0.png', absPath: 'C:/o/' + ALIVE.a1 + '__s9-0.png' }),
    '/api/comfy-studio/output?id=' + encodeURIComponent(ALIVE.a1 + '__s9-0'),
  );
  assert.equal(
    mediaUrlFor({ filename: 'handmade sketch.png', absPath: 'C:/o/handmade sketch.png' }),
    '/api/comfy-studio/output?id=' + encodeURIComponent('handmade sketch.png'),
  );
  // 路由可以注入 signMediaUrl（index.js:647）拿带 exp/sig 的地址
  assert.equal(
    mediaUrlFor({ filename: 'a.png', absPath: 'C:/o/a.png' }, (id: string) => 'signed:' + id),
    'signed:a',
  );
});
