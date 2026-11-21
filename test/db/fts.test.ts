import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import {
  cjkSplit,
  ftsMatchQuery,
  mediaHaystack,
  rebuildMediaFts,
  searchMedia,
  listMedia,
} from '../../src/server/db/dao/media.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** 断言失败也必须关句柄再删目录：Windows 上句柄没关，临时目录删不掉，EPERM 会盖掉真错误。 */
function withDb<T>(fn: (handle: DbHandle) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'cfs-fts-'));
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
    cleanup(root);
  }
}

const INSERT_MEDIA = `
  INSERT INTO media (id, prompt_id, node_id, slot_index, slot_mid, kind, source, abs_path, rel_dir,
    filename, ext, bytes, sha256, state, origin, created_ms, mtime_ms, width, height, duration_ms,
    thumb_path, thumb_state, deleted_ms, raw)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

interface SeedRow {
  id: string;
  filename: string;
  relDir: string | null;
  promptId: string | null;
  kind: string;
  createdMs: number;
  width?: number | null;
  height?: number | null;
}

/** 直接插 media（不走迁移），size/duration 固定，唯一变量是搜索要用的那几个字段。 */
function seed(handle: DbHandle, rows: SeedRow[]): void {
  const stmt = handle.db.prepare(INSERT_MEDIA);
  for (const row of rows) {
    stmt.run(
      row.id, row.promptId, null, null, 0, row.kind, 'studio', 'C:/o/' + row.filename, row.relDir,
      row.filename, '.png', 100, null, 'ready', 'scan',
      Math.round(row.createdMs), Math.round(row.createdMs),
      row.width ?? null, row.height ?? null, null, null, 0, null, null,
    );
  }
}

const ROWS: SeedRow[] = [
  { id: 'm-h3', filename: 'h3-turbo480_00001.png', relDir: 'images', promptId: 'p1', kind: 'image', createdMs: 6000, width: 832, height: 480 },
  { id: 'm-snow', filename: '雪山日出_00002.png', relDir: '雪山', promptId: 'p2', kind: 'image', createdMs: 5000, width: 512, height: 512 },
  { id: 'm-sdvr', filename: 'sdvr_src_124f.mp4', relDir: 'videos', promptId: 'p3', kind: 'video', createdMs: 4000, width: 640, height: 480 },
  { id: 'm-beach', filename: 'Sunset BEACH batch7.png', relDir: 'images', promptId: 'p1', kind: 'image', createdMs: 3000, width: 1024, height: 768 },
  { id: 'm-wave', filename: 'wave_batch7.mp4', relDir: 'videos', promptId: 'p4', kind: 'video', createdMs: 2000, width: 1280, height: 720 },
  // token 边界不同：搜 "sdvr" 时 sdvr_src_* 是独立 token，sdvr3b 只有前缀能命中。
  { id: 'm-sdvr3b', filename: 'sdvr3b-56f_00001_.mp4', relDir: 'videos', promptId: 'p3', kind: 'video', createdMs: 1500, width: 640, height: 480 },
  { id: 'm-quote', filename: 'say "hi" now.png', relDir: 'images', promptId: 'p5', kind: 'image', createdMs: 1000, width: 256, height: 256 },
];

function seeded(handle: DbHandle): DbHandle {
  seed(handle, ROWS);
  rebuildMediaFts(handle.db);
  return handle;
}

/* ------------------------------------------------------------------ 查询串转义 */

test('ftsMatchQuery wraps the whole query as one quoted phrase', () => {
  assert.equal(ftsMatchQuery('h3-turbo480'), '"h3-turbo480"*');
  assert.equal(ftsMatchQuery('star*name'), '"star*name"*');
  assert.equal(ftsMatchQuery('abc'), '"abc"*');
});

test('ftsMatchQuery only appends the prefix star after a word character', () => {
  // 非词字符收尾不挂星：这些输入若拼成 "()"* / "*"* 会造成 FTS5 语法错误面。
  assert.equal(ftsMatchQuery('()'), '"()"');
  assert.equal(ftsMatchQuery('*'), '"*"');
  assert.equal(ftsMatchQuery('"'), '""""');
  assert.equal(ftsMatchQuery("'; DROP TABLE media; --"), '"' + "'; DROP TABLE media; --" + '"');
});

test('ftsMatchQuery doubles inner double quotes', () => {
  // 末尾是引号（非词字符），因此只加倍引号、不挂前缀星号。
  assert.equal(ftsMatchQuery('say "hi"'), '"say ""hi"""');
});

test('ftsMatchQuery space-separates CJK so unicode61 can match substrings', () => {
  // unicode61 把连续汉字当一个整词（实测："雪山" 不命中 "雪山日出"），
  // 所以入库与查询两侧都按字切开，短语匹配才等价于中文子串搜索。
  assert.equal(ftsMatchQuery('雪山'), '"雪 山"*');
  assert.equal(cjkSplit('雪山日出'), '雪 山 日 出');
  assert.equal(cjkSplit('abc'), 'abc');
  assert.equal(cjkSplit(''), '');
  assert.equal(cjkSplit('雪山 abc'), '雪 山 abc');
});

test('ftsMatchQuery keeps SQL metacharacters literal (no syntax error surface)', () => {
  // 单引号 / 分号 / 注释符 / 百分号 / 下划线：全在引号短语里，对 FTS5 都是普通字符。
  assert.equal(ftsMatchQuery('50%_off'), '"50%_off"*');
});

test('ftsMatchQuery returns empty string for blank input (caller falls back)', () => {
  assert.equal(ftsMatchQuery(''), '');
  assert.equal(ftsMatchQuery('   '), '');
  assert.equal(ftsMatchQuery('\t\n '), '');
});

/* ------------------------------------------------------------------ 搜索 */

test('searchMedia matches token prefixes (sdvr finds sdvr3b)', () => {
  withDb((handle) => {
    seeded(handle);
    // 真实库存量里 sdvr_src_124f.mp4 与 sdvr3b-56f_00001_.mp4 并存：
    // 纯短语只命中前者，前缀星号让 "sdvr" 同时召回两条。
    assert.deepEqual(
      searchMedia(handle.db, { q: 'sdvr' }).items.map((m) => m.id),
      ['m-sdvr', 'm-sdvr3b'],
    );
    assert.equal(searchMedia(handle.db, { q: 'sdvr3b' }).total, 1);
  });
});

test('searchMedia matches hyphenated filenames', () => {
  withDb((handle) => {
    seeded(handle);
    // 裸查询 h3-turbo480 会被 FTS5 当成列限定 / 运算符（no such column: turbo480）。
    const hit = searchMedia(handle.db, { q: 'h3-turbo480' });
    assert.deepEqual(hit.items.map((m) => m.id), ['m-h3']);
    assert.equal(hit.total, 1);
  });
});

test('searchMedia finds CJK substrings', () => {
  withDb((handle) => {
    seeded(handle);
    assert.deepEqual(searchMedia(handle.db, { q: '雪山' }).items.map((m) => m.id), ['m-snow']);
    assert.deepEqual(searchMedia(handle.db, { q: '日出' }).items.map((m) => m.id), ['m-snow']);
    assert.deepEqual(searchMedia(handle.db, { q: '雪山日出' }).items.map((m) => m.id), ['m-snow']);
  });
});

test('searchMedia is case-insensitive for latin text', () => {
  withDb((handle) => {
    seeded(handle);
    assert.deepEqual(searchMedia(handle.db, { q: 'sunset beach' }).items.map((m) => m.id), ['m-beach']);
    assert.deepEqual(searchMedia(handle.db, { q: 'SUNSET' }).items.map((m) => m.id), ['m-beach']);
    assert.deepEqual(searchMedia(handle.db, { q: 'Batch7' }).items.map((m) => m.id), ['m-beach', 'm-wave']);
  });
});

test('searchMedia returns nothing for an unknown term', () => {
  withDb((handle) => {
    seeded(handle);
    const miss = searchMedia(handle.db, { q: 'no-such-thing-here' });
    assert.deepEqual(miss.items, []);
    assert.equal(miss.total, 0);
  });
});

test('searchMedia survives every quoted-metacharacter query without throwing', () => {
  withDb((handle) => {
    seeded(handle);
    const queries = ['"', '*', '-', '()', ';', '\'', '%', '_', '\\', 'a"b', 'say "hi" now',
      "'; DROP TABLE media; --", '中 文', '"雪山"', '--', 'NEAR(', '^', 'AND OR NOT'];
    for (const q of queries) {
      assert.doesNotThrow(() => searchMedia(handle.db, { q }), 'query should not throw: ' + q);
    }
    // 元字符查询之后 media 与 fts 都还在。
    const count = handle.db.prepare('SELECT COUNT(*) AS c FROM media').get() as { c: number };
    assert.equal(Number(count.c), ROWS.length);
    assert.deepEqual(searchMedia(handle.db, { q: '"hi"' }).items.map((m) => m.id), ['m-quote']);
  });
});

test('searchMedia paginates newest-first', () => {
  withDb((handle) => {
    seeded(handle);
    const page1 = searchMedia(handle.db, { q: 'images', limit: 2, offset: 0 });
    const page2 = searchMedia(handle.db, { q: 'images', limit: 2, offset: 2 });
    assert.equal(page1.total, 3);
    assert.deepEqual(page1.items.map((m) => m.id), ['m-h3', 'm-beach']);
    assert.deepEqual(page2.items.map((m) => m.id), ['m-quote']);
    assert.equal(page2.total, 3);
  });
});

test('searchMedia combines with the kind filter', () => {
  withDb((handle) => {
    seeded(handle);
    assert.equal(searchMedia(handle.db, { q: 'batch7' }).total, 2);
    assert.deepEqual(searchMedia(handle.db, { q: 'batch7', kind: 'video' }).items.map((m) => m.id), ['m-wave']);
    assert.deepEqual(searchMedia(handle.db, { q: 'batch7', kind: 'image' }).items.map((m) => m.id), ['m-beach']);
    assert.equal(searchMedia(handle.db, { q: 'batch7', kind: 'audio' }).total, 0);
  });
});

test('searchMedia falls back to listMedia when q is blank', () => {
  withDb((handle) => {
    seeded(handle);
    const all = listMedia(handle.db, { limit: 10 });
    for (const q of ['', '   ', undefined]) {
      const got = searchMedia(handle.db, { q, limit: 10 });
      assert.deepEqual(got.items.map((m) => m.id), all.items.map((m) => m.id));
      assert.equal(got.total, all.total);
    }
    // 回退路径同样尊重 kind。
    const videos = searchMedia(handle.db, { q: '  ', kind: 'video', limit: 10 });
    assert.deepEqual(videos.items.map((m) => m.id), ['m-sdvr', 'm-wave', 'm-sdvr3b']);
  });
});

test('searchMedia keeps raw out of results (same shape as listMedia)', () => {
  withDb((handle) => {
    seeded(handle);
    const hit = searchMedia(handle.db, { q: 'h3' });
    assert.equal(hit.items.length, 1);
    assert.equal(Object.hasOwn(hit.items[0] as object, 'raw'), false);
    assert.equal(hit.items[0]?.filename, 'h3-turbo480_00001.png');
    assert.equal(hit.items[0]?.width, 832);
  });
});

/* ------------------------------------------------------------------ 索引维护 */

test('rebuildMediaFts is idempotent and reflects media updates', () => {
  withDb((handle) => {
    seed(handle, ROWS);
    assert.equal(rebuildMediaFts(handle.db), ROWS.length);
    assert.equal(rebuildMediaFts(handle.db), ROWS.length, '第二次 rebuild 不重复插入');
    const rows = handle.db.prepare('SELECT COUNT(*) AS c FROM media_fts').get() as { c: number };
    assert.equal(Number(rows.c), ROWS.length);

    handle.db.prepare('UPDATE media SET filename = ? WHERE id = ?').run('renamed-zeppelin.png', 'm-h3');
    rebuildMediaFts(handle.db);
    assert.deepEqual(searchMedia(handle.db, { q: 'zeppelin' }).items.map((m) => m.id), ['m-h3']);
    assert.equal(searchMedia(handle.db, { q: 'h3-turbo480' }).total, 0);
  });
});

test('mediaHaystack carries the searchable columns only', () => {
  const hay = mediaHaystack({
    filename: 'h3-turbo480_00001.png', relDir: 'images', promptId: 'p1', kind: 'image', width: 832, height: 480,
  });
  assert.match(hay, /h3-turbo480_00001\.png/);
  assert.match(hay, /images/);
  assert.match(hay, /p1/);
  assert.match(hay, /832/);
  assert.match(hay, /480/);
  assert.equal(mediaHaystack({ filename: 'x.png', relDir: null, promptId: null, kind: 'image', width: null, height: null }), 'x.png image');
});

/* ------------------------------------------------------------------ 迁移 */

function seedState(): string {
  const root = mkdtempSync(join(tmpdir(), 'cfs-fts-mig-'));
  mkdirSync(join(root, 'outputs', '.meta'), { recursive: true });
  mkdirSync(join(root, 'outputs', 'images'), { recursive: true });
  mkdirSync(join(root, 'outputs', '雪山'), { recursive: true });
  writeFileSync(join(root, 'outputs', '.meta', 'p-1__s3-0.json'), JSON.stringify({
    v: 2, id: 'p-1__s3-0', promptId: 'p-1', nodeId: '3', slot: { index: 0, mid: false },
    kind: 'image', file: join(root, 'outputs', 'images', 'h3-turbo480_00001.png'), ext: '.png',
    bytes: 1234, sha256: 'ab'.repeat(32), state: 'ready', source: 'studio', origin: 'submit',
    createdAt: '2026-11-20T10:00:30.000Z',
  }), 'utf8');
  writeFileSync(join(root, 'outputs', '雪山', '雪山日出.png'), 'x');
  return root;
}

test('migrate fills media_fts and stays idempotent across reruns', () => {
  const root = seedState();
  try {
    const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
    try {
      const first = migrateFromJson({ stateDir: root, db: handle });
      const mediaCount = handle.db.prepare('SELECT COUNT(*) AS c FROM media').get() as { c: number };
      assert.equal(first.media.written, 2);
      assert.equal(Number(mediaCount.c), 2);
      assert.equal(first.fts.written, 2);
      assert.equal(first.fts.read, 2);

      const ftsCount = handle.db.prepare('SELECT COUNT(*) AS c FROM media_fts').get() as { c: number };
      assert.equal(Number(ftsCount.c), 2);

      assert.deepEqual(searchMedia(handle.db, { q: 'h3-turbo480' }).items.map((m) => m.id), ['p-1__s3-0']);
      assert.deepEqual(searchMedia(handle.db, { q: '雪山日出' }).items.map((m) => m.id), ['雪山/雪山日出']);

      const second = migrateFromJson({ stateDir: root, db: handle });
      assert.equal(second.fts.written, 2);
      const again = handle.db.prepare('SELECT COUNT(*) AS c FROM media_fts').get() as { c: number };
      assert.equal(Number(again.c), 2, '重复迁移不得重复插入 fts 行');
    } finally {
      try { handle.close(); } catch { /* 已关闭 */ }
    }
  } finally {
    cleanup(root);
  }
});

test('migrate only=media still populates fts', () => {
  const root = seedState();
  try {
    const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
    try {
      const report = migrateFromJson({ stateDir: root, db: handle, only: ['media'] });
      assert.equal(report.fts.written, 2);
      assert.deepEqual(searchMedia(handle.db, { q: 'sdvr' }).total, 0);
      assert.deepEqual(searchMedia(handle.db, { q: 'h3' }).items.map((m) => m.id), ['p-1__s3-0']);
    } finally {
      try { handle.close(); } catch { /* 已关闭 */ }
    }
  } finally {
    cleanup(root);
  }
});
