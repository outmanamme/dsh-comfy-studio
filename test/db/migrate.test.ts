import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';
import { listRuns, getRun } from '../../src/server/db/dao/runs.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** 断言失败时也要把句柄关掉，否则 Windows 上临时目录删不掉，真错误会被 EPERM 掩盖。 */
function withDb<T>(root: string, fn: (handle: DbHandle) => T): T {
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
  }
}

function seedState(): string {
  const root = mkdtempSync(join(tmpdir(), 'cfs-mig-'));
  mkdirSync(join(root, 'runs'), { recursive: true });
  mkdirSync(join(root, 'workflows'), { recursive: true });
  mkdirSync(join(root, 'recipes', 'image'), { recursive: true });
  mkdirSync(join(root, 'recipes', 'video'), { recursive: true });
  mkdirSync(join(root, 'outputs', '.meta'), { recursive: true });
  mkdirSync(join(root, 'outputs', 'images'), { recursive: true });

  writeFileSync(join(root, 'runs', 'p-1.json'), JSON.stringify({
    promptId: 'p-1', at: '2026-11-20T10:00:00.000Z', status: 'done', source: 'recipe',
    kind: 'image', recipe: 'qwen-turbo', nodeCount: 2, workflowSlim: false,
    nodes: [{ id: '1', classType: 'LoadImage', summary: 'a.png' }],
    workflow: { 1: { class_type: 'LoadImage', inputs: { image: 'a.png' } } },
    outputs: { 3: { images: [{ filename: 'a.png' }] } },
    error: null, updatedAt: '2026-11-20T10:01:00.000Z',
  }), 'utf8');

  writeFileSync(join(root, 'runs', 'p-2.json'), JSON.stringify({
    promptId: 'p-2', at: '2026-11-20T11:00:00.000Z', status: 'error', kind: 'video',
    error: { message: 'boom' }, workflow: { 1: { class_type: 'X' } }, nodes: [], outputs: {},
  }), 'utf8');

  writeFileSync(join(root, 'workflows', 'wf-1.json'), JSON.stringify({
    id: 'wf-1', name: 'W1', note: '', tags: ['t'], source: 'user',
    updatedAt: '2026-11-19T00:00:00.000Z', workflow: { 1: { class_type: 'A' }, 2: { class_type: 'B' } },
  }), 'utf8');

  writeFileSync(join(root, 'recipes', 'image', 'qwen-turbo.json'), JSON.stringify({
    id: 'qwen-turbo', kind: 'image', name: 'Qwen Turbo', label: 'Qwen',
    workflow: { 1: { class_type: 'A' } }, bind: { prompt: '1.inputs.text' }, params: { prompt: 'hi' },
  }), 'utf8');

  writeFileSync(join(root, 'outputs', '.meta', 'p-1__s3-0.json'), JSON.stringify({
    v: 2, id: 'p-1__s3-0', promptId: 'p-1', nodeId: '3', slot: { index: 0, mid: false },
    kind: 'image', file: join(root, 'outputs', 'images', 'p-1__s3-0.png'), ext: '.png',
    bytes: 1234, sha256: 'ab'.repeat(32), state: 'ready', source: 'studio', origin: 'submit',
    createdAt: '2026-11-20T10:00:30.000Z',
  }), 'utf8');

  writeFileSync(join(root, 'jobs.json'), JSON.stringify([
    { promptId: 'p-1', at: '2026-11-20T10:00:00.000Z', status: 'done', recipe: 'qwen-turbo' },
  ]), 'utf8');

  return root;
}

test('migrate imports runs, keeps heavy payload out of the hot table', () => {
  const root = seedState();
  try {
    withDb(root, (handle) => {
      const report = migrateFromJson({ stateDir: root, db: handle });
      assert.equal(report.runs.written, 2);
      assert.equal(report.payloads.written, 2);

      const list = listRuns(handle.db, { limit: 20 });
      assert.equal(list.total, 2);
      assert.deepEqual(list.items.map((r) => r.promptId), ['p-2', 'p-1']);
      assert.equal(list.items[0]?.status, 'error');
      assert.equal(list.items[0]?.errorMessage, 'boom');

      const full = getRun(handle.db, 'p-1');
      assert.ok(full);
      assert.equal(full?.workflow?.['1']?.class_type, 'LoadImage');
    });
  } finally {
    cleanup(root);
  }
});

test('migrate is idempotent: running twice does not duplicate rows', () => {
  const root = seedState();
  try {
    withDb(root, (handle) => {
      const first = migrateFromJson({ stateDir: root, db: handle });
      const second = migrateFromJson({ stateDir: root, db: handle });
      assert.equal(first.runs.written, 2);
      assert.equal(second.runs.written, 2);
      assert.equal(listRuns(handle.db, { limit: 50 }).total, 2);
    });
  } finally {
    cleanup(root);
  }
});

test('migrate imports workflows, recipes, media and jobs', () => {
  const root = seedState();
  try {
    withDb(root, (handle) => {
      const report = migrateFromJson({ stateDir: root, db: handle });
      assert.equal(report.workflows.written, 1);
      assert.equal(report.recipes.written, 1);
      assert.equal(report.media.written, 1);
      assert.equal(report.jobs.written, 1);

      const wf = handle.db.prepare('SELECT id,name,node_count FROM workflows').get() as Record<string, unknown>;
      assert.equal(wf.id, 'wf-1');
      assert.equal(wf.node_count, 2);

      const media = handle.db.prepare('SELECT id,kind,bytes,sha256 FROM media').get() as Record<string, unknown>;
      assert.equal(media.id, 'p-1__s3-0');
      assert.equal(media.bytes, 1234);
    });
  } finally {
    cleanup(root);
  }
});

test('media ids stay unique across task subdirectories with identical filenames', () => {
  const root = seedState();
  try {
    // 两个任务目录各放一份同名文件：按文件名做 id 会互相覆盖，这里必须各占一条。
    for (const task of ['aaaa-1111', 'bbbb-2222']) {
      mkdirSync(join(root, 'outputs', task), { recursive: true });
      writeFileSync(join(root, 'outputs', task, 'sdvr_src_124f.mp4'), 'x');
    }
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const rows = handle.db.prepare("SELECT id FROM media WHERE filename = 'sdvr_src_124f.mp4' ORDER BY id").all() as Array<{ id: string }>;
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map((r) => r.id), ['aaaa-1111/sdvr_src_124f', 'bbbb-2222/sdvr_src_124f']);
    });
  } finally {
    cleanup(root);
  }
});
