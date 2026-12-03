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
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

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
  /**
   * 只同步这些域，默认 runs + payloads + media。
   *
   * media 必须进增量：图库的全文索引由"media 落库后统一重建"维护，media 域不进同步
   * 就意味着新产物永远搜不到（只能手动跑 db:migrate）。它比 runs 贵——要扫 outputs/
   * 下每个任务子目录——所以走目录签名短路，签名没变就整域跳过。
   */
  only?: Array<'runs' | 'payloads' | 'media'>;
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

/**
 * 水位集合的键：函数名是契约的一部分。
 * 入参既可能是完整路径（migrate 侧）也可能是纯文件名（scan 侧），一律归一到 basename。
 */
export function watermarkKey(file: string): string {
  return basename(file);
}

/**
 * 增量判定三态（纯函数，便于直接用 POSIX 路径断言）。
 * 抽出来是因为真正的行为面在"等水位时按 basename 判等"，而 createRunSync 里的
 * 路径由 path.join 生成——在 Windows 上永远带反斜杠，用集成测试守不住这条。
 */
export function shouldIncludeByKey(
  watermark: number,
  atWatermark: ReadonlySet<string>,
  file: string,
  mtimeMs: number,
): boolean {
  const rounded = Math.round(mtimeMs);
  if (rounded > watermark) return true;
  if (rounded < watermark) return false;
  return !atWatermark.has(watermarkKey(file));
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

/**
 * outputs/ 的目录签名：自身 mtime + 每个一级条目的 name/mtime。
 *
 * 为什么要一级子目录：media 扫描覆盖 outputs/<promptId>/ 里的产物，往任务目录里多丢
 * 一个文件只会改**那个子目录**的 mtime，outputs/ 本身不变——只签单层会把新增全挡掉。
 * 只用 mtime 不用内容哈希：图库的正确性由迁移本身保证，这里只需要一个"变了"的信号。
 */
function outputsSignature(stateDir: string): string {
  const outputs = join(stateDir, 'outputs');
  const hash = createHash('sha1');
  // 用纳秒：毫秒精度下「同一毫秒内先写图片再写侧车」会让签名前后相同，
  // 于是 media 域整段跳过——那正是 P1 刚修掉的同型盲区，不能搬到媒体侧重演。
  const stamp = (target: string): string => {
    try {
      return statSync(target, { bigint: true }).mtimeNs.toString();
    } catch {
      return '0';
    }
  };
  hash.update(stamp(outputs));
  let entries: string[] = [];
  try {
    entries = readdirSync(outputs).sort();
  } catch {
    entries = [];
  }
  for (const name of entries) {
    hash.update(name);
    hash.update(stamp(join(outputs, name)));
  }
  return hash.digest('hex').slice(0, 16);
}

export function createRunSync(options: RunSyncOptions): RunSync {
  const { stateDir, db, intervalMs, only = ['runs', 'payloads', 'media'], onError } = options;
  const runsDir = join(stateDir, 'runs');
  const domains = new Set<'runs' | 'payloads' | 'media'>(only);
  // 初始化就对齐签名：调用方在此之前已做过全量迁移，第一次 tick 不该再重扫一遍。
  let lastOutputsSig = domains.has('media') ? outputsSignature(stateDir) : '';

  // 初始化：磁盘上已有的全部视为"已处理"（调用方在此之前应已做过一次全量迁移）。
  const initial = scan(runsDir);
  let watermark = initial.maxMs;
  let atWatermark = initial.atMax;

  let timer: NodeJS.Timeout | undefined;
  const stats: SyncStats = {
    ticks: 0, lastRunAt: null, lastDurationMs: 0, lastUpserted: 0, totalUpserted: 0, errors: [],
  };

  // 同一毫秒：只有不在"已处理集合"里的才是新的。
  // 键必须是 basename：水位集合存的是 readdirSync 出来的纯文件名，而这里的 file
  // 是 migrate.ts 传进来的完整路径。手写 split('\\') 只在 Windows 成立——
  // 换到 POSIX 上 indexOf 返回 -1，比对永远 miss，同毫秒文件会每轮重复 UPSERT。
  const shouldInclude = (file: string, mtimeMs: number): boolean =>
    shouldIncludeByKey(watermark, atWatermark, file, mtimeMs);

  const syncNow = (): MigrateReport | null => {
    const started = performance.now();
    try {
      // 轻域每 tick 都跑；media 只在目录签名变化时跑（它要扫 outputs 下每个任务目录）。
      const light = [...domains].filter((domain) => domain !== 'media');
      const report = migrateFromJson({ stateDir, db, shouldInclude, only: light });
      if (domains.has('media')) {
        const signature = outputsSignature(stateDir);
        if (signature !== lastOutputsSig) {
          const mediaReport = migrateFromJson({ stateDir, db, only: ['media'] });
          if (mediaReport !== null) {
            report.media = mediaReport.media;
            report.fts = mediaReport.fts;
            for (const message of mediaReport.errors) report.errors.push(message);
          }
          lastOutputsSig = signature;
        }
      }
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
