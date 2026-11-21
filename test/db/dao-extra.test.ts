import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { listMedia, getMedia, countMedia } from '../../src/server/db/dao/media.ts';
import { listWorkflows, getWorkflow } from '../../src/server/db/dao/workflows.ts';
import { listRecipes, getRecipe } from '../../src/server/db/dao/recipes.ts';
import { listJobs, upsertJob } from '../../src/server/db/dao/jobs.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** 断言失败也要关句柄，否则 Windows 上临时目录删不掉，真错误会被 EPERM 掩盖。 */
function withDb<T>(fn: (handle: DbHandle) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'cfs-dao-'));
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
    cleanup(root);
  }
}

/** 抓住 DAO 发出的 SQL：用于断言列表查询确实没读大列（raw / graph）。 */
function captureSql<T>(db: DbHandle['db'], fn: () => T): { result: T; sql: string[] } {
  const sql: string[] = [];
  const original = db.prepare.bind(db);
  (db as unknown as { prepare: unknown }).prepare = (text: string): unknown => {
    sql.push(text);
    return original(text);
  };
  try {
    return { result: fn(), sql };
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
}

/** STRICT 表：整数列一律 Math.round 后的毫秒整数。 */
function seedMedia(handle: DbHandle): void {
  const stmt = handle.db.prepare(
    `INSERT INTO media (id, prompt_id, node_id, slot_index, slot_mid, kind, source, abs_path, rel_dir,
       filename, ext, bytes, sha256, state, origin, created_ms, mtime_ms, width, height, duration_ms,
       thumb_path, thumb_state, deleted_ms, raw)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  stmt.run('m-new', 'p-1', '9', 0, 0, 'image', 'canvas', 'C:/o/c.png', 'images',
    'c.png', '.png', 300, null, 'ready', 'tool', 3000, 3000, 512, 512, null, null, 0, null, null);
  stmt.run('m-old', 'p-2', null, null, 0, 'video', 'studio', 'C:/o/b.mp4', 'videos',
    'b.mp4', '.mp4', 100, null, 'ready', 'scan', 1000, 1000, null, null, 8000, null, 0, null, null);
  stmt.run('m-mid', 'p-1', '3', 1, 1, 'image', 'legacy', 'C:/o/a.png', 'images',
    'a.png', '.png', 200, 'ab'.repeat(32), 'ready', 'submit', 2000, 2000, 256, 256, null, null, 0, null,
    JSON.stringify({ v: 2, id: 'm-mid' }));
}

test('listMedia returns newest first and keeps raw out of list items', () => {
  withDb((handle) => {
    seedMedia(handle);
    const cap = captureSql(handle.db, () => listMedia(handle.db, { limit: 10 }));
    const list = cap.result;
    // 列表 SQL 白名单：只查 media 的列，绝不 SELECT raw。
    assert.ok(cap.sql.some((s) => s.includes('FROM media') && s.startsWith('SELECT ')));
    assert.equal(cap.sql.some((s) => /\braw\b/i.test(s)), false, 'listMedia 不得 SELECT raw');
    assert.equal(list.total, 3);
    assert.deepEqual(list.items.map((m) => m.id), ['m-new', 'm-mid', 'm-old']);
    assert.equal(list.items[0]?.filename, 'c.png');
    assert.equal(list.items[0]?.bytes, 300);
    assert.equal(list.items[0]?.createdAt, new Date(3000).toISOString());
    assert.equal(list.items[0]?.thumbState, 0);
    assert.equal(Object.hasOwn(list.items[0] ?? {}, 'raw'), false);
  });
});

test('listMedia filters by kind and total counts the filtered set', () => {
  withDb((handle) => {
    seedMedia(handle);
    const images = listMedia(handle.db, { limit: 10, kind: 'image' });
    assert.equal(images.total, 2);
    assert.deepEqual(images.items.map((m) => m.id), ['m-new', 'm-mid']);

    const videos = listMedia(handle.db, { limit: 10, kind: 'video' });
    assert.equal(videos.total, 1);
    assert.equal(videos.items[0]?.id, 'm-old');
  });
});

test('listMedia filters by source, promptId and free-text q', () => {
  withDb((handle) => {
    seedMedia(handle);
    assert.equal(listMedia(handle.db, { source: 'studio' }).total, 1);
    assert.equal(listMedia(handle.db, { promptId: 'p-1' }).total, 2);
    assert.equal(listMedia(handle.db, { q: 'MP4' }).items[0]?.id, 'm-old');
    assert.equal(listMedia(handle.db, { limit: 2 }).items.length, 2);
    // 分页：offset 必须真的跳过前面的行（按 created_ms DESC 的游标）。
    assert.equal(listMedia(handle.db, { limit: 2, offset: 1 }).items[0]?.id, 'm-mid');
    assert.equal(countMedia(handle.db), 3);
  });
});

test('getMedia parses raw and returns null for unknown ids', () => {
  withDb((handle) => {
    seedMedia(handle);
    const full = getMedia(handle.db, 'm-mid');
    assert.ok(full);
    assert.deepEqual(full?.raw, { v: 2, id: 'm-mid' });
    assert.equal(full?.slotIndex, 1);
    assert.equal(full?.slotMid, true);
    assert.equal(getMedia(handle.db, 'nope'), null);
  });
});

// ---------------- workflows ----------------

/** 每条 graph 都塞 ~100KB，任何「列表顺手读了 graph」的写法都会在 SQL 捕获断言上暴露。 */
function bigGraph(tag: string): string {
  const node: Record<string, unknown> = {};
  for (let i = 0; i < 400; i += 1) {
    node[String(i)] = { class_type: tag + i, inputs: { text: 'x'.repeat(300) } };
  }
  return JSON.stringify(node);
}

function seedWorkflows(handle: DbHandle): void {
  const stmt = handle.db.prepare(
    `INSERT INTO workflows (id, name, note, tags, source, node_count, updated_ms, graph)
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  stmt.run('wf-new', '新图', 'note-a', JSON.stringify(['a', 'b']), 'user', 2, 3000, bigGraph('N'));
  stmt.run('wf-mid', '中间图', '', JSON.stringify([]), 'user', 3, 2000, bigGraph('M'));
  stmt.run('wf-old', '旧图', 'note-b', null, 'user', 1, 1000, bigGraph('O'));
}

test('listWorkflows orders by updated_ms desc and never selects the graph column', () => {
  withDb((handle) => {
    seedWorkflows(handle);
    const cap = captureSql(handle.db, () => listWorkflows(handle.db, { limit: 10 }));
    // 这条是本任务最关键的白名单断言：单条 graph 最大 278KB，列表绝不许读。
    assert.equal(cap.sql.some((s) => /\bgraph\b/i.test(s)), false, 'listWorkflows 不得 SELECT graph');
    assert.equal(cap.result.total, 3);
    assert.deepEqual(cap.result.items.map((w) => w.id), ['wf-new', 'wf-mid', 'wf-old']);
    assert.equal(Object.hasOwn(cap.result.items[0] ?? {}, 'graph'), false);
    assert.deepEqual(cap.result.items[0]?.tags, ['a', 'b']);
    assert.equal(cap.result.items[0]?.nodeCount, 2);
    assert.equal(cap.result.items[0]?.updatedAt, new Date(3000).toISOString());
  });
});

test('listWorkflows filters by q and honours limit', () => {
  withDb((handle) => {
    seedWorkflows(handle);
    assert.equal(listWorkflows(handle.db, { q: '中间' }).total, 1);
    assert.equal(listWorkflows(handle.db, { q: 'NOTE-B' }).items[0]?.id, 'wf-old');
    assert.equal(listWorkflows(handle.db, { limit: 2 }).items.length, 2);
    assert.equal(listWorkflows(handle.db, { limit: 2 }).total, 3);
  });
});

test('getWorkflow parses graph only for a single row', () => {
  withDb((handle) => {
    seedWorkflows(handle);
    const wf = getWorkflow(handle.db, 'wf-new');
    assert.ok(wf);
    assert.equal(wf?.name, '新图');
    const graph = wf?.graph as Record<string, { class_type: string }>;
    assert.equal(graph['0']?.class_type, 'N0');
    assert.equal(Object.keys(graph).length, 400);
    assert.equal(getWorkflow(handle.db, 'nope'), null);
  });
});

// ---------------- recipes ----------------

function seedRecipes(handle: DbHandle): void {
  const stmt = handle.db.prepare(
    `INSERT INTO recipes (id, kind, name, label, workflow_sig, base_id, bind, params, ui, output, updated_ms, raw)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  stmt.run('r-new', 'image', 'krea2-halfbody', 'Krea2 半身', null, null,
    JSON.stringify({ prompt: '1.inputs.text' }), JSON.stringify({ prompt: 'hi' }), null, null, 3000,
    JSON.stringify({ id: 'r-new', kind: 'image', name: 'krea2-halfbody', workflow: { 1: { class_type: 'A' } } }));
  stmt.run('r-mid', 'video', 'h3-turbo480', 'H3 480P', 'wf-abc', 'wf-abc',
    JSON.stringify({ duration_seconds: '5.inputs.d' }), JSON.stringify({ duration_seconds: 5 }), null, null, 2000,
    JSON.stringify({ id: 'r-mid', kind: 'video', name: 'h3-turbo480', workflow: { 1: { class_type: 'B' } } }));
  stmt.run('r-old', 'image', 'qwen-turbo', 'Qwen', null, null, null, null, null, null, 1000,
    JSON.stringify({ id: 'r-old', kind: 'image', name: 'qwen-turbo', workflow: {} }));
}

test('listRecipes filters by kind, newest first, and stays off the raw column', () => {
  withDb((handle) => {
    seedRecipes(handle);
    const cap = captureSql(handle.db, () => listRecipes(handle.db, { limit: 10 }));
    assert.equal(cap.sql.some((s) => /\braw\b/i.test(s)), false, 'listRecipes 不得 SELECT raw');
    assert.equal(cap.result.total, 3);
    assert.deepEqual(cap.result.items.map((r) => r.id), ['r-new', 'r-mid', 'r-old']);

    const images = listRecipes(handle.db, { kind: 'image' });
    assert.equal(images.total, 2);
    assert.deepEqual(images.items.map((r) => r.id), ['r-new', 'r-old']);
    assert.equal(listRecipes(handle.db, { q: 'H3' }).items[0]?.id, 'r-mid');
  });
});

test('getRecipe parses raw and the bind/params columns', () => {
  withDb((handle) => {
    seedRecipes(handle);
    const full = getRecipe(handle.db, 'r-mid');
    assert.ok(full);
    assert.deepEqual(full?.bind, { duration_seconds: '5.inputs.d' });
    assert.deepEqual(full?.params, { duration_seconds: 5 });
    assert.equal(full?.baseId, 'wf-abc');
    const raw = full?.raw as { workflow: { '1': { class_type: string } } };
    assert.equal(raw.workflow['1']?.class_type, 'B');
    assert.equal(getRecipe(handle.db, 'nope'), null);
  });
});

// ---------------- jobs ----------------

function seedJobs(handle: DbHandle): void {
  const stmt = handle.db.prepare(
    'INSERT INTO jobs (prompt_id, at_ms, status, recipe, kind, file, note, payload) VALUES (?,?,?,?,?,?,?,?)',
  );
  stmt.run('j-new', 3000, 'done', 'qwen-turbo', 'image', null, null, JSON.stringify({ promptId: 'j-new', nodeCount: 3 }));
  stmt.run('j-mid', 2000, null, null, 'canvas', null, null, null);
  stmt.run('j-old', 1000, 'error', null, 'video', 'a.mp4', 'note', null);
}

test('listJobs returns newest first, honours limit and counts all rows', () => {
  withDb((handle) => {
    seedJobs(handle);
    const all = listJobs(handle.db, {});
    assert.equal(all.total, 3);
    assert.deepEqual(all.items.map((j) => j.promptId), ['j-new', 'j-mid', 'j-old']);
    assert.deepEqual(all.items[0]?.payload, { promptId: 'j-new', nodeCount: 3 });
    assert.equal(all.items[0]?.at, new Date(3000).toISOString());

    const limited = listJobs(handle.db, { limit: 2 });
    assert.equal(limited.items.length, 2);
    assert.equal(limited.total, 3);
  });
});

test('upsertJob updates one row in place instead of appending (old jobs.json race)', () => {
  withDb((handle) => {
    seedJobs(handle);
    upsertJob(handle.db, { promptId: 'j-new', at: 4000, status: 'running', kind: 'image' });
    let rows = handle.db.prepare("SELECT prompt_id, at_ms, status, kind FROM jobs WHERE prompt_id = 'j-new'").all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'running');
    assert.equal(rows[0]?.at_ms, 4000);

    upsertJob(handle.db, { promptId: 'j-new', at: 4000, status: 'done', note: '第二次' });
    rows = handle.db.prepare("SELECT status, note FROM jobs WHERE prompt_id = 'j-new'").all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'done');
    assert.equal(rows[0]?.note, '第二次');
    assert.equal(listJobs(handle.db, {}).total, 3);
  });
});

test('upsertJob rounds fractional milliseconds into INTEGER columns and accepts ISO at', () => {
  withDb((handle) => {
    const iso = '2026-11-20T10:00:00.000Z';
    upsertJob(handle.db, { promptId: 'j-int', at: 1234.7 });
    upsertJob(handle.db, { promptId: 'j-iso', at: iso });
    const rows = handle.db.prepare("SELECT prompt_id, at_ms FROM jobs WHERE prompt_id IN ('j-int','j-iso')").all() as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((r) => [String(r.prompt_id), Number(r.at_ms)]));
    assert.equal(byId.get('j-int'), 1235);
    assert.equal(byId.get('j-iso'), Date.parse(iso));
  });
});
