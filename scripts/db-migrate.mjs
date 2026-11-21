#!/usr/bin/env node
/**
 * 状态迁移 CLI（长期运维工具，不是一次性脚本）。
 *
 *   node scripts/db-migrate.mjs                 # 迁移默认 state 目录
 *   node scripts/db-migrate.mjs --state DIR     # 指定 state 目录
 *   node scripts/db-migrate.mjs --json          # 只打印报告 JSON
 *
 * 幂等：可以反复跑；已存在的行走 ON CONFLICT DO UPDATE。
 */
import { join } from 'node:path';
import { homedir } from 'node:os';

const P = new URL('../src/server/db/', import.meta.url).href;
const { openDb } = await import(P + 'open.ts');
const { migrateFromJson } = await import(P + 'migrate.ts');

const args = process.argv.slice(2);
const stateIdx = args.indexOf('--state');
const dataHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const stateDir = stateIdx >= 0 && args[stateIdx + 1] ? args[stateIdx + 1] : join(dataHome, 'comfy-studio');
const asJson = args.includes('--json');

const schemaFile = new URL('../src/server/db/schema.sql', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const dbFile = join(stateDir, 'studio.db');

const started = performance.now();
const handle = openDb({ file: dbFile, schemaFile });
const report = migrateFromJson({ stateDir, db: handle });
const elapsed = Math.round(performance.now() - started);

if (asJson) {
  console.log(JSON.stringify({ dbFile, elapsedMs: elapsed, ...report }, null, 2));
} else {
  const line = (label, c) => '  ' + label.padEnd(10) + ' read=' + String(c.read).padStart(5)
    + ' written=' + String(c.written).padStart(5) + ' skipped=' + String(c.skipped).padStart(4);
  console.log('[db-migrate] ' + dbFile + ' (' + elapsed + 'ms)');
  console.log(line('runs', report.runs));
  console.log(line('payloads', report.payloads));
  console.log(line('workflows', report.workflows));
  console.log(line('recipes', report.recipes));
  console.log(line('media', report.media));
  console.log(line('jobs', report.jobs));
  if (report.errors.length > 0) {
    console.log('[db-migrate] errors=' + report.errors.length);
    for (const err of report.errors.slice(0, 10)) console.log('  ! ' + err);
  }
}
handle.close();
