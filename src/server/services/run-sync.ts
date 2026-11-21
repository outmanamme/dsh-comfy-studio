/**
 * JSON → SQLite 增量同步（M3 的"双写"实现）。
 *
 * 为什么不在写入点双写：现有写路径分散在 runs.js / comfy.js / gallery.js / recipes.js，
 * 逐个改成双写要动 5 个文件、几十个调用点，一处漏改就是静默的数据不一致。
 *
 * 这里改成"以 JSON 为准 + 增量追平"：
 *   - 写仍然只写 JSON（现有行为一字不改）；
 *   - 定时把新出现的 / 变了 mtime 的 JSON 文件 upsert 进库；
 *   - 读可以随时在 JSON / SQLite 之间切，切换时不存在"少写了一半"的状态。
 *
 * 增量判定用「水位 + 同水位文件名集合」，不用单纯的时间比较：
 *   mtime 精度是毫秒，两个文件同一毫秒落盘时，"严格大于水位"会漏掉后一个，
 *   "大于等于"又会把水位文件每轮重写一遍。集合法两头都不占。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { DbHandle } from '../db/open.ts';
import { migrateFromJson, type MigrateReport } from '../db/migrate.ts';

export interface SyncStats {
  ticks: number;
  lastRunAt: string | null;
  lastDurationMs: number;
  lastUpserted: number;
  totalUpserted: number;
  errors: string[];
}

export interface RunSyncOptions {
  stateDir: string;
  db: DbHandle;
  intervalMs: number;
  /** 只同步这些域，默认 runs + payloads（其余表变更频率低，全量迁移足够） */
  only?: Array<'runs' | 'payloads'>;
  onError?: (error: unknown) => void;
}

export interface RunSync {
  start(): void;
  stop(): void;
  syncNow(): MigrateReport | null;
  stats(): SyncStats;
}

interface Scan {
  maxMs: number;
  atMax: Set<string>;
}

/** 扫 runs 目录，取最大 mtime 以及恰好落在该毫秒上的文件名。 */
function scan(dir: string): Scan {
  const result: Scan = { maxMs: 0, atMax: new Set() };
  if (!existsSync(dir)) return result;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    let mtimeMs: number;
    try {
      mtimeMs = Math.round(statSync(join(dir, name)).mtimeMs);
    } catch {
      continue;
    }
    if (mtimeMs > result.maxMs) {
      result.maxMs = mtimeMs;
      result.atMax = new Set([name]);
    } else if (mtimeMs === result.maxMs) {
      result.atMax.add(name);
    }
  }
  return result;
}

export function createRunSync(options: RunSyncOptions): RunSync {
  const { stateDir, db, intervalMs, only = ['runs', 'payloads'], onError } = options;
  const runsDir = join(stateDir, 'runs');

  // 初始化：磁盘上已有的全部视为"已处理"（调用方在此之前应已做过一次全量迁移）。
  const initial = scan(runsDir);
  let watermark = initial.maxMs;
  let atWatermark = initial.atMax;

  let timer: NodeJS.Timeout | undefined;
  const stats: SyncStats = {
    ticks: 0, lastRunAt: null, lastDurationMs: 0, lastUpserted: 0, totalUpserted: 0, errors: [],
  };

  const shouldInclude = (file: string, mtimeMs: number): boolean => {
    const rounded = Math.round(mtimeMs);
    if (rounded > watermark) return true;
    if (rounded < watermark) return false;
    // 同一毫秒：只有不在"已处理集合"里的才是新的
    return !atWatermark.has(file.slice(file.lastIndexOf('\\') + 1));
  };

  const syncNow = (): MigrateReport | null => {
    const started = performance.now();
    try {
      const report = migrateFromJson({ stateDir, db, shouldInclude, only });
      const next = scan(runsDir);
      if (next.maxMs > watermark) {
        watermark = next.maxMs;
        atWatermark = next.atMax;
      }
      stats.ticks += 1;
      stats.lastRunAt = new Date().toISOString();
      stats.lastDurationMs = Math.round(performance.now() - started);
      stats.lastUpserted = report.runs.written;
      stats.totalUpserted += report.runs.written;
      if (report.errors.length > 0) stats.errors = report.errors.slice(-5);
      return report;
    } catch (error) {
      stats.errors = [error instanceof Error ? error.message : String(error)].concat(stats.errors).slice(0, 5);
      onError?.(error);
      return null;
    }
  };

  return {
    start(): void {
      if (intervalMs <= 0 || timer !== undefined) return;
      timer = setInterval(syncNow, intervalMs);
      timer.unref?.();
    },
    stop(): void {
      if (timer !== undefined) { clearInterval(timer); timer = undefined; }
    },
    syncNow,
    stats: () => ({ ...stats, errors: [...stats.errors] }),
  };
}
