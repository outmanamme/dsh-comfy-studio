import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../../src/server/db/open.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function cleanup(root: string): void {
  // Windows 上 SQLite 句柄释放有延迟，删不掉就留给系统清理（与 host-smoke 同策略）。
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* 临时目录不影响断言 */
  }
}

test('老库带 deleted_ms：下一次 openDb 删掉该列且数据保留', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-drop-'));
  const file = join(root, 'studio.db');
  try {
    // 模拟上一版 schema 建出来的库：完整表 + deleted_ms 列。
    const first = openDb({ file, schemaFile: SCHEMA });
    first.db.exec('ALTER TABLE media ADD COLUMN deleted_ms INTEGER');
    first.db.prepare(
      'INSERT INTO media (id, kind, source, abs_path, filename, bytes, created_ms, mtime_ms) VALUES (?,?,?,?,?,?,?,?)',
    ).run('m1', 'image', 'gallery', '/x/a.png', 'a.png', 1, 1, 1);
    first.close();

    const second = openDb({ file, schemaFile: SCHEMA });
    try {
      const columns = second.db.prepare('PRAGMA table_info(media)').all() as Array<{ name: string }>;
      assert.equal(columns.some((c) => c.name === 'deleted_ms'), false, '历史列应被清掉');
      const row = second.db.prepare('SELECT filename FROM media WHERE id = ?').get('m1') as { filename?: string } | undefined;
      assert.equal(row?.filename, 'a.png', '删列不得丢数据');
    } finally {
      second.close();
    }
  } finally {
    cleanup(root);
  }
});

test('新库本来就没有该列：openDb 不报错', () => {
  const root = mkdtempSync(join(tmpdir(), 'cfs-drop-'));
  const file = join(root, 'studio.db');
  try {
    const handle = openDb({ file, schemaFile: SCHEMA });
    try {
      const columns = handle.db.prepare('PRAGMA table_info(media)').all() as Array<{ name: string }>;
      assert.equal(columns.some((c) => c.name === 'deleted_ms'), false);
      assert.ok(columns.length > 10, 'media 表应当已建好');
    } finally {
      handle.close();
    }
  } finally {
    cleanup(root);
  }
});
