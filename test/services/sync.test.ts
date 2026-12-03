import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';
import { listRuns } from '../../src/server/db/dao/runs.ts';
import { createRunSync, shouldIncludeByKey, watermarkKey } from '../../src/server/services/run-sync.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function withDb<T>(root: string, fn: (handle: DbHandle) => T): T {
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    return fn(handle);
  } finally {
    try { handle.close(); } catch { /* 已关闭 */ }
  }
}

function seed(root: string): void {
  mkdirSync(join(root, 'runs'), { recursive: true });
  for (const id of ['p-1', 'p-2']) {
    writeFileSync(join(root, 'runs', id + '.json'), JSON.stringify({
      promptId: id, at: '2026-11-20T10:00:00.000Z', status: 'done', kind: 'image',
      workflow: { 1: { class_type: 'A' } }, nodes: [], outputs: {},
    }), 'utf8');
  }
}

function addRun(root: string, id: string, atMs: number): void {
  const file = join(root, 'runs', id + '.json');
  writeFileSync(file, JSON.stringify({
    promptId: id, at: new Date(atMs).toISOString(), status: 'done', kind: 'image',
    workflow: { 1: { class_type: 'B' } }, nodes: [], outputs: {},
  }), 'utf8');
  const seconds = atMs / 1000;
  utimesSync(file, seconds, seconds);
}

test('sync is a no-op when nothing changed since the last tick', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-sync-'));
  try {
    seed(root);
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      assert.equal(listRuns(handle.db, { limit: 50 }).total, 2);

      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      const report = sync.syncNow();
      assert.ok(report);
      assert.equal(report?.runs.written, 0, '水位之下的旧文件不应被重复写入');
      assert.equal(sync.stats().ticks, 1);
    });
  } finally {
    cleanup(root);
  }
});

test('sync picks up a run written after the watermark', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-sync-'));
  try {
    seed(root);
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      sync.syncNow();

      addRun(root, 'p-3', Date.now() + 60_000);
      const report = sync.syncNow();
      assert.equal(report?.runs.written, 1);
      assert.equal(listRuns(handle.db, { limit: 50 }).total, 3);
      assert.equal(sync.stats().lastUpserted, 1);
      assert.equal(sync.stats().totalUpserted, 1);
    });
  } finally {
    cleanup(root);
  }
});

test('sync updates an existing run instead of duplicating it', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-sync-'));
  try {
    seed(root);
    withDb(root, (handle) => {
      migrateFromJson({ stateDir: root, db: handle });
      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 0 });
      sync.syncNow();

      const at = Date.now() + 120_000;
      addRun(root, 'p-1', at);
      sync.syncNow();

      const list = listRuns(handle.db, { limit: 50 });
      assert.equal(list.total, 2, '同一 promptId 只应有一条');
      const first = list.items.find((item) => item.promptId === 'p-1');
      assert.equal(first?.at, new Date(at).toISOString(), '状态更新应被同步进库');
    });
  } finally {
    cleanup(root);
  }
});

test('watermarkKey 跨平台：POSIX 与 Windows 完整路径都归一到文件名', () => {
  assert.equal(watermarkKey('/tmp/cfs/runs/p-1.json'), 'p-1.json');
  assert.equal(watermarkKey('C:\\tmp\\cfs\\runs\\p-1.json'), 'p-1.json');
  assert.equal(watermarkKey('p-1.json'), 'p-1.json');
});

test('shouldInclude 三态：等水位时按 basename 判等（POSIX 路径也一样）', () => {
  const at = new Set(['p-1.json']);
  // 等水位 + 已在集合里 → 不是新的。旧实现（手写 lastIndexOf('\\')）在 POSIX 路径上
  // 返回 -1、slice(0) 得到整串，这里会返回 true，于是同毫秒文件每轮重复 UPSERT。
  assert.equal(shouldIncludeByKey(1000, at, '/tmp/cfs/runs/p-1.json', 1000), false);
  assert.equal(shouldIncludeByKey(1000, at, 'C:\\cfs\\runs\\p-1.json', 1000), false);
  assert.equal(shouldIncludeByKey(1000, at, '/tmp/cfs/runs/p-2.json', 1000), true, '同毫秒的另一个文件是新的');
  assert.equal(shouldIncludeByKey(1000, at, '/tmp/cfs/runs/p-1.json', 1001), true);
  assert.equal(shouldIncludeByKey(1000, at, '/tmp/cfs/runs/p-1.json', 999), false);
});

test('start/stop does not leave an interval behind', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-sync-'));
  try {
    seed(root);
    withDb(root, (handle) => {
      const sync = createRunSync({ stateDir: root, db: handle, intervalMs: 60_000 });
      sync.start();
      sync.start(); // 重复 start 不应叠加定时器
      sync.stop();
      sync.stop();
      assert.equal(sync.stats().ticks, 0, '定时器尚未触发就不该有 tick');
    });
  } finally {
    cleanup(root);
  }
});
