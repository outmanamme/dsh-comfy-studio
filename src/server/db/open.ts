/**
 * SQLite 连接层（node:sqlite）。
 *
 * 为什么不需要异步 / 写队列：DatabaseSync 是同步 API，单线程下一次调用不会被
 * 其他任务打断；"读-改-写" 只要整体包在一个事务里就是原子的。异步化留到
 * 真有慢查询时再做，届时用 worker_threads，而不是在这里预埋复杂度。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface DbHandle {
  readonly db: DatabaseSync;
  /** 同步事务：fn 抛错则回滚。不可嵌套（内层直接执行）。 */
  tx<T>(fn: () => T): T;
  close(): void;
}

export interface OpenOptions {
  file: string;
  /** schema.sql 的绝对路径；给了就执行（幂等 CREATE IF NOT EXISTS）。 */
  schemaFile?: string;
  /** schema.sql 的内联内容（构建产物用，避免运行期依赖源文件路径）。 */
  schemaSql?: string;
  busyTimeoutMs?: number;
}

/**
 * 清理历史 schema 留下的列。
 *
 * DB 是派生读模型：表结构随 schema.sql 演进，但老库上的 CREATE TABLE IF NOT EXISTS
 * 不会改已有表，历史列会一直留着——而它承载的语义早已搬到文件系统层（trash + tombstone）。
 * 这里幂等探测后 DROP；失败只跳过、不抛，升级路径不能因为一句 DDL 把插件挡在门外。
 */
export function dropLegacyColumns(db: DatabaseSync): string[] {
  const dropped: string[] = [];
  const legacy: ReadonlyArray<{ table: string; column: string }> = [
    { table: 'media', column: 'deleted_ms' },
  ];
  for (const { table, column } of legacy) {
    let columns: Array<{ name?: unknown }>;
    try {
      columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name?: unknown }>;
    } catch {
      continue;
    }
    if (!columns.some((item) => item.name === column)) continue;
    try {
      db.exec('ALTER TABLE ' + table + ' DROP COLUMN ' + column);
      dropped.push(table + '.' + column);
    } catch (error) {
      // 被索引 / 视图引用时 DROP 会失败：保留该列，不阻塞打开，但必须留痕——
      // 否则「列还在」与「已删」在日志上无法区分。
      console.warn('[comfy-studio] 跳过清理 ' + table + '.' + column + '：'
        + (error instanceof Error ? error.message : String(error)));
    }
  }
  return dropped;
}

/**
 * 给老库补新列（CREATE TABLE IF NOT EXISTS 不会改已有表）。
 *
 * DB 是派生读模型：迁移会按文件全量重建，所以补列只是让老库在重建之前也别报
 * "no such column"。幂等、失败只跳过 —— 升级路径不能因为一句 DDL 把插件挡在门外。
 */
export function ensureColumns(db: DatabaseSync, table: string, columns: ReadonlyArray<{ column: string; ddl: string }>): string[] {
  const added: string[] = [];
  let existing: Array<{ name?: unknown }>;
  try {
    existing = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name?: unknown }>;
  } catch {
    return added;
  }
  const names = new Set(existing.map((item) => String(item.name ?? '')));
  for (const { column, ddl } of columns) {
    if (names.has(column)) continue;
    try {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + ddl);
      added.push(table + '.' + column);
    } catch (error) {
      console.warn('[comfy-studio] 跳过补列 ' + table + '.' + column + '：'
        + (error instanceof Error ? error.message : String(error)));
    }
  }
  return added;
}

export function openDb(options: OpenOptions): DbHandle {
  const { file, schemaFile, schemaSql, busyTimeoutMs = 5000 } = options;
  mkdirSync(dirname(file), { recursive: true });

  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = ' + String(busyTimeoutMs));

  if (schemaSql !== undefined && schemaSql.trim() !== '') {
    db.exec(schemaSql);
  } else if (schemaFile !== undefined) {
    db.exec(readFileSync(schemaFile, 'utf8'));
  }

  // 建表之后、交付之前：把上一版 schema 留下的死列清掉（幂等），再补本版新增的列。
  dropLegacyColumns(db);
  ensureColumns(db, 'recipes', [
    { column: 'workflow_id', ddl: 'TEXT' },
    { column: 'defaults', ddl: 'TEXT' },
    { column: 'pinned', ddl: 'INTEGER NOT NULL DEFAULT 0' },
    { column: 'aliases', ddl: 'TEXT' },
  ]);
  // 依赖新列的索引必须在补列之后建：写进 schema.sql 会让老库在建索引这一步就报 no such column。
  for (const ddl of [
    'CREATE INDEX IF NOT EXISTS recipes_workflow ON recipes(workflow_id, updated_ms DESC)',
    'CREATE INDEX IF NOT EXISTS recipes_name ON recipes(name)',
  ]) {
    try {
      db.exec(ddl);
    } catch {
      /* 老库结构异常时索引不是必需品，别挡启动 */
    }
  }

  let depth = 0;
  return {
    db,
    tx<T>(fn: () => T): T {
      if (depth > 0) return fn();
      depth += 1;
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* 回滚失败时保留原始错误 */ }
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close(): void {
      try { db.close(); } catch { /* 已关闭 */ }
    },
  };
}

/** 约定：<stateDir>/studio.db */
export function defaultDbFile(stateDir: string): string {
  return join(stateDir, 'studio.db');
}
