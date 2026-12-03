import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';
import { countMedia, searchMedia } from '../../src/server/db/dao/media.ts';
import { createRunSync } from '../../src/server/services/run-sync.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* Windows 句柄延迟 */
  }
}

function sidecar(root: string, id: string, filename: string, sub = 'images'): string {
  const dir = join(root, 'outputs', sub);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, filename);
  writeFileSync(file, 'x', 'utf8');
  mkdirSync(join(root, 'outputs', '.meta'), { recursive: true });
  writeFileSync(join(root, 'outputs', '.meta', id + '.json'), JSON.stringify({
    v: 2, id, promptId: 'p-1', nodeId: '9',
    slot: { index: 0, mid: false }, kind: 'image', file, state: 'ready',
  }), 'utf8');
  return file;
}

function withDb<T>(root: string, fn: (handle: DbHandle) => T): T {
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
  }
}

test('新产物在一个同步周期内进入 media 且可被全文检索（G2 门禁）', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-msync-'));
  try {
    sidecar(root, 'm1', 'first_00001.png');
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const baseline = countMedia(handle.db);
      assert.equal(baseline, 1);

      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      sync.syncNow(); // 对齐水位与目录签名

      sidecar(root, 'm2', '雪山日出_00002.png');
      sync.syncNow();

      assert.equal(countMedia(handle.db), baseline + 1, '新产物必须被同步进来');
      const hits = searchMedia(handle.db, { q: '雪山', limit: 10 });
      assert.ok(hits.items.some((item) => item.id === 'm2'), '新产物必须能被 FTS 检索到');
    });
  } finally {
    cleanup(root);
  }
});

test('目录签名未变时 media 域零读（不每 tick 扫上万文件）', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-msync-'));
  try {
    sidecar(root, 'm1', 'first_00001.png');
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      sync.syncNow();
      const report = sync.syncNow();
      assert.equal(report?.media.read, 0, '签名不变就不该重扫 outputs');
      assert.equal(report?.media.written, 0);
    });
  } finally {
    cleanup(root);
  }
});

test('任务子目录里新增文件也能被发现（单层 mtime 签名会漏）', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-msync-'));
  try {
    sidecar(root, 'm1', 'first_00001.png');
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      sync.syncNow();

      // 侧车不参与：直接往 outputs/p-9/ 这个任务子目录里丢文件。
      const deep = join(root, 'outputs', 'p-9');
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'deep_00003.png'), 'x', 'utf8');

      sync.syncNow();
      const report = sync.syncNow();
      assert.ok(countMedia(handle.db) >= 2, '任务子目录内的新文件必须被导入');
      assert.equal(report?.media.read, 0, '变化被吸收后，下一次应当零读');
    });
  } finally {
    cleanup(root);
  }
});
