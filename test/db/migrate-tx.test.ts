import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, type DbHandle } from '../../src/server/db/open.ts';
import { migrateFromJson } from '../../src/server/db/migrate.ts';

const SCHEMA = join(import.meta.dirname, '../../src/server/db/schema.sql');

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'cfs-migtx-'));
  mkdirSync(join(root, 'runs'), { recursive: true });
  writeFileSync(join(root, 'runs', 'p-1.json'), JSON.stringify({
    promptId: 'p-1', at: '2026-11-20T10:00:00.000Z', status: 'done', kind: 'image',
    workflow: { 1: { class_type: 'A' } }, nodes: [], outputs: {},
  }), 'utf8');
  return root;
}

test('db.tx 的语义：回调抛错后整段回滚', () => {
  const root = makeRoot();
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    assert.throws(() => handle.tx(() => {
      handle.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('tx-probe', 'x');
      throw new Error('boom');
    }));
    const row = handle.db.prepare('SELECT v FROM meta WHERE k = ?').get('tx-probe');
    assert.equal(row, undefined, '抛错后不该留下半条写入');
  } finally {
    handle.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('migrateFromJson 把六个域包进同一个事务', () => {
  const root = makeRoot();
  const handle = openDb({ file: join(root, 'studio.db'), schemaFile: SCHEMA });
  try {
    let txCalls = 0;
    const counted: DbHandle = {
      db: handle.db,
      tx: <T,>(fn: () => T): T => { txCalls += 1; return handle.tx(fn); },
      close: () => handle.close(),
    };
    const report = migrateFromJson({ stateDir: root, db: counted });
    assert.equal(report.runs.written, 1);
    assert.equal(txCalls, 1, '一次迁移只开一个事务');
  } finally {
    handle.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
