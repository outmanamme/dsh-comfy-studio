/**
 * 运行配置（M3）。
 *
 * 所有重构期的开关都走环境变量，默认值 = 重构前的行为，这样不设任何变量时
 * 插件跑起来与 0.3.0 完全一致。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

export type StorageMode = 'json' | 'sqlite' | 'dual';

function pick<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.includes(raw as T) ? (raw as T) : fallback;
}

function num(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export const config = {
  /** JSON = 只写 JSON（重构前行为）；sqlite = 只写库；dual = JSON 为准 + 增量同步到库 */
  storageMode: pick<StorageMode>(process.env.CFS_STORAGE, ['json', 'sqlite', 'dual'], 'dual'),
  /** JSON → SQLite 增量同步间隔；0 关闭 */
  syncIntervalMs: num(process.env.CFS_SYNC_INTERVAL_MS, 30_000),
  /** 是否把 /api/comfy-studio/* 挂到 Koa；默认关闭 = 走原来的 connection.fetch 直挂 */
  useKoa: process.env.CFS_USE_KOA === '1',
  debug: process.env.CFS_DEBUG === '1',
  dataHome: process.env.DSH_HOME || join(homedir(), '.dsh'),
} as const;

export const stateDir = (): string => join(config.dataHome, 'comfy-studio');
