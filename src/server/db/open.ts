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
